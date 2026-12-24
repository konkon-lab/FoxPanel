import test from 'node:test';
import assert from 'node:assert/strict';
import { isReactive, watchEffect } from 'vue';
import type { Caller, CanvasContext, KeyboardState, KeyboardStatus, PageContext, PageRelayService, RelayService } from '@konkon-lab/foxpanel-sdk';
import { EMPTY_KEYBOARD } from '../components/ime/src/empty.ts';
import { createRelay, type RelayApi } from '../src/panel/relay.ts';

// 模拟 window.fox：记录订阅和调用；push 模拟宿主推送状态(每次均为新对象)和生效提供方的组件 id
interface Rig {
  relay: PageRelayService;
  used: [string, boolean][];
  called: unknown[][];                              // 交给宿主的调用，连同传进来的全部参数
  failures: string[];                               // 传给 failed 的内容(「操作: 错误」)
  refuse: Set<string>;                              // 宿主拒绝的服务名
  answer: (method: string) => unknown;              // 等结果的调用的结果
  push(name: string, state: unknown, provider?: unknown): void;   // 未提供 provider 时：状态非 null 则为 a.ime，否则为 null
}

function rig(): Rig {
  const used: Rig['used'] = [];
  const called: Rig['called'] = [];
  const failures: string[] = [];
  const refuse = new Set<string>();
  const listeners: Parameters<RelayApi['onRelay']>[0][] = [];
  const r: Rig = {
    relay: undefined as unknown as PageRelayService, used, called, failures, refuse,
    answer: method => `done ${method}`,
    push: (name, state, provider = state === null || state === undefined ? null : 'a.ime') => {
      for (const fn of listeners) fn(name, structuredClone(state), provider as string | null);
    },
  };
  const fox: RelayApi = {
    relayUse: (name, on) => {
      used.push([name, on]);
      return refuse.has(name) ? Promise.reject(new Error(`不允许调用 relay:use`)) : Promise.resolve();
    },
    relayCall: (...all) => {
      const [name, method, , wait] = all;
      called.push(all);
      if (refuse.has(name)) return Promise.reject(new Error(`不允许调用 relay:call`));
      return Promise.resolve(wait ? r.answer(method) : undefined);
    },
    onRelay: fn => { listeners.push(fn); },
  };
  r.relay = createRelay(fox, (what, e) => failures.push(`${what}: ${e instanceof Error ? e.message : String(e)}`));
  return r;
}

const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const keyboard = (patch: Partial<KeyboardState> = {}): KeyboardState => ({ ...EMPTY_KEYBOARD, ...patch });

test('页面的远程服务：同一个名字只向宿主订阅一次，这一页的组件共用；状态到之前为 null', () => {
  const r = rig();
  const a = r.relay.use('keyboard');
  const b = r.relay.use('keyboard');
  assert.deepEqual(r.used, [['keyboard', true]]);
  assert.deepEqual([a.state, b.state], [null, null]);
  r.push('keyboard', keyboard({ text: 'x' }));
  assert.equal(a.state?.text, 'x');
  assert.equal(a.state, b.state);
  // 舍弃未订阅服务名的状态
  r.push('panels', { stowed: true });
  assert.equal(a.state?.text, 'x');
});

test('页面的远程服务：状态为响应式，新状态只更新内容变化的字段；提供者消失时变为 null，重新出现后为新对象', async () => {
  const r = rig();
  const remote = r.relay.use('keyboard');
  const seen: string[] = [];
  let textRuns = 0;
  let candRuns = 0;
  watchEffect(() => { seen.push(remote.state === null ? 'null' : `status:${remote.state.status}`); });
  watchEffect(() => { textRuns++; void remote.state?.text; });
  watchEffect(() => { candRuns++; void (remote.state as Partial<KeyboardState> | null)?.candidates?.length; });
  // 每次重新读取(断言为 null 后类型不会随之收窄)
  const now = (): Readonly<KeyboardState> | null => remote.state;
  r.push('keyboard', keyboard({ text: 'a', candidates: [{ index: 0, text: '啊' }] }));
  await tick();
  assert.ok(isReactive(remote.state));
  assert.deepEqual([seen, textRuns, candRuns], [['null', 'status:deploying'], 2, 2]);
  const first = remote.state;
  // 仅 text 变化：读取候选的副作用不重新执行；对象不变
  r.push('keyboard', keyboard({ text: 'ab', candidates: [{ index: 0, text: '啊' }] }));
  await tick();
  assert.deepEqual([remote.state?.text, textRuns, candRuns, remote.state === first], ['ab', 3, 2, true]);
  // 再次推送相同内容：均不重新执行
  r.push('keyboard', keyboard({ text: 'ab', candidates: [{ index: 0, text: '啊' }] }));
  await tick();
  assert.deepEqual([textRuns, candRuns, seen.length], [3, 2, 2]);
  // 新状态里没有的字段删掉
  r.push('keyboard', { text: 'ab' });
  await tick();
  assert.deepEqual(remote.state, { text: 'ab' });
  // 提供者消失后重新出现
  r.push('keyboard', null);
  await tick();
  assert.equal(now(), null);
  r.push('keyboard', keyboard({ status: 'ready' }));
  await tick();
  assert.deepEqual([now()?.status, now() === first], ['ready', false]);
  assert.deepEqual(seen, ['null', 'status:deploying', 'status:undefined', 'null', 'status:ready']);
});

test('页面的远程服务：状态非对象(数组、字符串)时整体替换', () => {
  const r = rig();
  // 约定之外的名字：这里只看状态的形状，不看类型
  const remote = (r.relay as unknown as { use(name: string): { readonly state: unknown } }).use('clock');
  r.push('clock', '12:00');
  assert.equal(remote.state, '12:00');
  r.push('clock', [1, 2]);
  assert.deepEqual(remote.state, [1, 2]);
  r.push('clock', { h: 12 });
  assert.deepEqual(remote.state, { h: 12 });
  r.push('clock', undefined);
  assert.equal(remote.state, null);
});

test('页面的远程服务：watch 在每次收到状态时调用，取消后不再调用；单个回调抛出异常不影响其他回调', () => {
  const r = rig();
  const remote = r.relay.use('keyboard');
  const got: string[] = [];
  const off = remote.watch(s => got.push(`a:${s?.text ?? 'null'}`));
  remote.watch(() => { throw new Error('boom'); });
  remote.watch(s => got.push(`b:${s?.text ?? 'null'}`));
  assert.deepEqual(got, []);
  r.push('keyboard', keyboard({ text: 'x' }));
  r.push('keyboard', null);
  off();
  off();
  r.push('keyboard', keyboard({ text: 'y' }));
  assert.deepEqual(got, ['a:x', 'b:x', 'a:null', 'b:null', 'b:y']);
  assert.deepEqual(r.failures, ['relay keyboard: boom', 'relay keyboard: boom', 'relay keyboard: boom']);
});

test('页面的远程服务：call 等待宿主返回结果，tell 不等待、按发出顺序交给宿主；宿主拒绝的订阅和 tell 交给 failed', async () => {
  const r = rig();
  const remote = r.relay.use('keyboard');
  remote.tell('act', { kind: 'key', code: 'KeyA', shift: false });
  remote.tell('insert', 'x');
  const answered = remote.call('insert', 'y');
  remote.tell('dictationEnded');
  assert.deepEqual(r.called, [
    ['keyboard', 'act', [{ kind: 'key', code: 'KeyA', shift: false }], false],
    ['keyboard', 'insert', ['x'], false],
    ['keyboard', 'insert', ['y'], true],
    ['keyboard', 'dictationEnded', [], false],
  ]);
  assert.equal(await answered, 'done insert');
  await tick();
  assert.deepEqual(r.failures, []);
  // 宿主拒绝(这一页的组件没在清单里写这个名字)：订阅和 tell 的错误交给 failed，call 的错误给调用方
  const other = rig();
  other.refuse.add('keyboard');
  const refused = other.relay.use('keyboard');
  refused.tell('insert', 'x');
  await assert.rejects(refused.call('insert', 'y'), /不允许调用 relay:call/);
  await tick();
  assert.deepEqual(other.failures, ['relay keyboard: 不允许调用 relay:use', 'relay keyboard.insert: 不允许调用 relay:call']);
  assert.equal(refused.state, null);
});

test('页面的远程服务：只有 use，不能提供，也不能订阅全部提供方', () => {
  assert.deepEqual(Object.keys(rig().relay), ['use']);
});

test('页面的远程服务：生效的提供方为响应式，宿主推送时随之更新；状态回调执行时读取到的已是新值；非字符串值视为无提供方', async () => {
  const r = rig();
  const remote = r.relay.use('keyboard');
  const seen: (string | null)[] = [];
  const atWatch: string[] = [];
  watchEffect(() => { seen.push(remote.provider); });
  remote.watch(s => atWatch.push(`${s === null ? 'null' : 'state'} by ${remote.provider}`));
  // 状态仍为 null 而提供方已存在；状态到达而提供方不变：依赖提供方的不重新计算
  r.push('keyboard', null, 'a.ime');
  await tick();
  r.push('keyboard', keyboard({ text: 'x' }), 'a.ime');
  await tick();
  assert.deepEqual(seen, [null, 'a.ime']);
  // 换了提供方(状态内容没变)、没有提供方了、发来的不是字符串
  r.push('keyboard', keyboard({ text: 'x' }), 'b.ime');
  await tick();
  r.push('keyboard', null, null);
  await tick();
  r.push('keyboard', keyboard(), 'a.ime');
  await tick();
  r.push('keyboard', keyboard(), 7);
  await tick();
  assert.deepEqual(seen, [null, 'a.ime', 'b.ime', null, 'a.ime', null]);
  assert.deepEqual(atWatch, ['null by a.ime', 'state by a.ime', 'state by b.ime', 'null by null', 'state by a.ime', 'state by null']);
  // 本页组件共用：另一组件取得的把手读取到相同值；未订阅服务名的不影响该值
  r.push('keyboard', keyboard(), 'b.ime');
  r.push('panels', {}, 'a.vr');
  assert.deepEqual([remote.provider, r.relay.use('keyboard').provider], ['b.ime', 'b.ime']);
});

test('页面的远程服务：交给宿主的调用不含等待时间', async () => {
  const r = rig();
  const remote = r.relay.use('keyboard');
  assert.equal(await remote.call('insert', 'y'), 'done insert');
  remote.tell('insert', 'x');
  assert.deepEqual(r.called, [['keyboard', 'insert', ['y'], true], ['keyboard', 'insert', ['x'], false]]);
  assert.deepEqual(r.used, [['keyboard', true]]);
});

// 类型：页面里的 ctx.relay 只有 use(名字)，不收选项
export function typedPage(page: PageContext, canvas: CanvasContext): void {
  for (const relay of [page.relay, canvas.relay]) {
    relay.use('keyboard').tell('insert', 'x');
    // @ts-expect-error 页面里的 use 没有选项
    relay.use('keyboard', { waitMs: 30_000 });
  }
}
export const pageMember = (name: keyof PageContext['relay'] | keyof CanvasContext['relay']): 'use' => name;

// 类型：约定好的服务按 RemoteMap 检查方法名和参数
export function typed(relay: RelayService): void {
  const kb = relay.use('keyboard');
  kb.tell('act', { kind: 'send' });
  kb.tell('dictated', 'text', true);
  void kb.call('insert', 'x').then((r: void) => r);
  const status: KeyboardStatus | undefined = kb.state?.status;
  void status;
  const provider: string | null = kb.provider;
  void provider;
  // @ts-expect-error 生效的提供方只读
  kb.provider = 'a.ime';
  relay.use('keyboard', { waitMs: 30_000 });
  void relay.every('output', { waitMs: 30_000 }).call('a.out', 'send', { text: '', spoken: '', notify: true });
  // @ts-expect-error 没有这个选项
  relay.use('keyboard', { wait: 30_000 });
  // @ts-expect-error 没有这个服务
  relay.use('nope');
  // @ts-expect-error 没有这个方法
  kb.tell('nope');
  // @ts-expect-error 参数类型不对
  kb.tell('insert', 5);
  // @ts-expect-error 少了参数
  kb.tell('dictated', 'text');
  const serving = relay.serve('keyboard', {
    candidateSlice: () => undefined,
    act: (caller: Caller, a: unknown) => void [caller, a],
    insert: () => undefined,
    dictated: () => undefined,
    dictationEnded: () => undefined,
  });
  serving.publish(EMPTY_KEYBOARD);
  // @ts-expect-error 状态的类型不对
  serving.publish({ status: 'ready' });
  // @ts-expect-error 少了方法
  relay.serve('keyboard', { act: () => undefined });
}
