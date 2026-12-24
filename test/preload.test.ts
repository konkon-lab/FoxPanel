// 页面和主进程之间的通道的两端：在假的 electron 里运行两个 preload，与启动后的核心注册的通道、策略表对照；主进程一侧出错时页面得到的错误文字。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createIpc, POLICY, type Channel, type IpcHandler, type IpcMainLike } from '../src/main/ipc.ts';
import type { SenderKind, Senders } from '../src/main/senders.ts';
import type { LogEntry } from '../src/shared/public/base.ts';
import { IPC, PAGE_IPC } from '../src/shared/types.ts';
import { BOARD, coreRig, MEDIA, SVC, WINDOW } from './core-rig.ts';

type Api = Record<string, (...args: unknown[]) => unknown>;

// 当前 preload 交给页面的接口、调用过的通道和方式(「invoke / send 通道」)、监听的通道；
// thrown 是主进程一侧抛出的错误，为 null 时等待结果的调用成功，结果是通道名和参数
const seen = { exposed: [] as [string, Api][], calls: [] as string[], heard: [] as string[], thrown: null as unknown };
const KEY = 'foxpanel.test.preload';
Object.assign(globalThis, { [Symbol.for(KEY)]: {
  contextBridge: { exposeInMainWorld: (name: string, api: Api) => { seen.exposed.push([name, api]); } },
  ipcRenderer: {
    // 失败时的文字与 Electron 给出的格式相同
    invoke: (channel: string, ...args: unknown[]) => {
      seen.calls.push(`invoke ${channel}`);
      return seen.thrown === null ? Promise.resolve([channel, ...args]) : Promise.reject(new Error(`Error invoking remote method '${channel}': ${String(seen.thrown)}`));
    },
    send: (channel: string) => { seen.calls.push(`send ${channel}`); },
    on: (channel: string) => { seen.heard.push(channel); },
  },
} });
const STUB = `data:text/javascript,${encodeURIComponent(['contextBridge', 'ipcRenderer'].map(n => `export const ${n} = globalThis[Symbol.for('${KEY}')].${n};`).join('\n'))}`;
registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'electron' ? { url: STUB, shortCircuit: true } : nextResolve(specifier, context)),
});

// 运行一个 preload，把 window.fox 的各接口调用一次(on 开头的登记一个回调)
async function run(load: () => Promise<unknown>): Promise<{ api: Api; keys: string[]; calls: string[]; heard: string[] }> {
  Object.assign(seen, { exposed: [], calls: [], heard: [] });
  await load();
  const [[name, api] = assert.fail('没有交给页面的接口'), ...more] = seen.exposed;
  assert.deepEqual([name, more], ['fox', []]);
  for (const [key, fn] of Object.entries(api)) fn(...(key.startsWith('on') ? [() => undefined] : []));
  return { api, keys: Object.keys(api).sort(), calls: seen.calls, heard: seen.heard };
}
const page = await run(() => import('../src/preload/page.ts'));
const main = await run(() => import('../src/preload/preload.ts'));

// 各通道的权限；页面能调用的通道，其余只由主进程推送
const table = (names: Record<string, string>): Map<string, typeof POLICY[Channel]> => new Map(Object.entries(names).map(([name, channel]) => [channel, POLICY[name as Channel]]));
const POLICIES = table({ ...IPC, ...PAGE_IPC });
const PAGE_POLICIES = table(PAGE_IPC);
const channels = (policies: typeof POLICIES, callable: boolean): string[] => [...policies].filter(([, p]) => (p.kinds.length > 0) === callable).map(([channel]) => channel).sort();
const unique = (list: readonly string[]): string[] => [...new Set(list)].sort();
// 「方式 通道」中的通道
const channelOf = (call: string): string => call.slice(call.indexOf(' ') + 1);

test('窄 preload：window.fox 上只有 PageApi 的接口，没有组件管理、应用设置、窗口控制、目录、市场、更新的接口；使用 PAGE_IPC 的全部通道，不使用其他通道', () => {
  assert.deepEqual(page.keys, [
    'busListen', 'busSend', 'hide', 'logWrite', 'look', 'onBus', 'onLook', 'onRelay', 'onSignal', 'onState', 'onVisible', 'plan', 'relayCall', 'relayUse', 'resize', 'setDark', 'stateList', 'storageCall',
  ]);
  assert.deepEqual([page.calls.map(channelOf).sort(), page.heard.sort()], [channels(PAGE_POLICIES, true), channels(PAGE_POLICIES, false)]);
});

test('核心注册的通道：与两个 preload 调用的通道和方式一致；每个通道按策略表中对应的一条核对发送方和第一个参数', async t => {
  t.mock.method(console, 'log', () => undefined);
  const handlers = new Map<string, IpcHandler>();
  const registered: string[] = [];
  const add = (way: string) => (channel: string, fn: IpcHandler): void => {
    registered.push(`${way} ${channel}`);
    handlers.set(channel, fn);
  };
  let senders: Senders | undefined;
  const r = coreRig(t, {}, { ipcMain: { handle: add('invoke'), on: add('send') }, limitPermissions: s => { senders = s; } });
  await r.start();
  assert.deepEqual(registered.sort(), unique([...main.calls, ...page.calls]));
  assert.deepEqual(registered.map(channelOf).sort(), channels(POLICIES, true));
  assert.deepEqual(unique([...main.heard, ...page.heard]), channels(POLICIES, false));

  // 按策略表注册的另一份：两份收到同样的消息，拒绝的原因应相同。各消息均不进入处理函数
  const pages: Record<SenderKind, number> = { window: WINDOW, media: MEDIA, panel: 50, canvas: 51 };
  const UNKNOWN = 99;
  if (!senders) assert.fail('核心没有登记页面');
  senders.addPanel(pages.panel, BOARD, [BOARD], []);
  senders.addCanvas(pages.canvas, SVC, []);
  const expected: string[] = [];
  const reference = new Map<string, IpcHandler>();
  const put: IpcMainLike['handle'] = (channel, fn) => { reference.set(channel, fn); };
  const ipc = createIpc({ ipcMain: { handle: put, on: put }, senders, now: () => 0, log: text => { expected.push(text); } });
  const frame = {};
  for (const [channel, policy] of POLICIES) {
    if (!policy.kinds.length) continue;
    ipc.handle(channel, policy, () => assert.fail('不应进入处理函数'));
    const invoked = registered.includes(`invoke ${channel}`);
    const send = (id: number, senderFrame: unknown): void => {
      const e = { sender: { id, mainFrame: frame }, senderFrame };
      assert.throws(() => reference.get(channel)?.(e), { message: `不允许调用 ${channel}` });
      if (invoked) assert.throws(() => handlers.get(channel)?.(e), { message: `不允许调用 ${channel}` });
      else handlers.get(channel)?.(e);
    };
    // 从子框架发：允许的页面以「不是主框架」拒绝，其余以「不允许的页面」拒绝
    for (const id of [UNKNOWN, ...Object.values(pages)]) send(id, {});
    // 从主框架发，第一个参数不合格；主窗口不核对参数
    if (policy.first) for (const kind of policy.kinds) if (kind !== 'window') send(pages[kind], frame);
  }
  const lines = handlers.get(IPC.logList)?.({ sender: { id: WINDOW, mainFrame: frame }, senderFrame: frame }) as LogEntry[];
  assert.ok(expected.length > registered.length * 5);
  assert.deepEqual(lines.map(l => l.text).filter(text => text.startsWith('ipc ')), expected);
});

for (const [name, { api }, saves] of [['主窗口', main, ['setApp', 'setLanguage', 'compSet']], ['面板页面', page, ['storageCall', 'relayCall']]] as const) {
  test(`${name}的 preload：等待结果的接口失败时，错误文字没有 Electron 加的前缀`, async t => {
    t.after(() => { seen.thrown = null; });
    seen.thrown = new Error('disk full');
    const failed: string[] = [];
    for (const [key, fn] of Object.entries(api)) {
      const result = fn();
      if (!(result instanceof Promise)) continue;
      await assert.rejects(result, { message: 'disk full' }, key);
      failed.push(key);
    }
    assert.deepEqual(saves.filter(key => !failed.includes(key)), []);
  });
}

test('preload：错误的名称和错误码不带给页面，没有文字的错误给出名称；成功时结果和参数原样', async t => {
  t.after(() => { seen.thrown = null; });
  const setApp = (patch: unknown): unknown => main.api['setApp']?.(patch);
  const cases: [unknown, string][] = [
    [new TypeError('bad patch'), 'bad patch'],
    ['TypeError [ERR_INVALID_ARG_TYPE]: bad path', 'bad path'],
    [new Error('EPERM: rename\nconfig.json'), 'EPERM: rename\nconfig.json'],
    [new Error('无法保存：Error: disk full'), '无法保存：Error: disk full'],
    [new Error(''), 'Error'],
    ['refused', 'refused'],
  ];
  for (const [error, message] of cases) {
    seen.thrown = error;
    await assert.rejects(setApp({}) as Promise<unknown>, { message });
  }
  seen.thrown = null;
  assert.deepEqual(await setApp({ zoom: 1 }), ['app:set', { zoom: 1 }]);
});
