import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Caller, MainContext } from '@konkon-lab/foxpanel-sdk';
import { SETTLE_MS } from '../components/_shared/chosen.ts';
import { MIC, MIC_ERROR, PCM, READY } from '../components/asr/src/channels.ts';
import asrPlugin from '../components/asr/src/main.ts';
import { readState, Results, type Now, type Step } from '../components/asr/src/results.ts';
import { parseManifest, shapeOf } from '../src/shared/manifest.ts';

const FRAME_BYTES = 3200;   // 100 毫秒的 16 kHz 单声道 16 位 PCM
const LOADED_AT = 1000;     // 测试里组件加载时的毫秒时间：第一次识别的编号是它加 1
const FIRST = LOADED_AT + 1;
const CALLER: Caller = { component: 'yanuo.ime', where: 'process' };
const MUTE = '/avatar/parameters/MuteSelf';

// 要音频的识别服务发布的一份状态
const st = (seq: number, session: number, text: string, final: boolean, failed = 0) => ({ audio: true, seq, session, text, final, failed });
const EMPTY = st(0, 0, '', false);

test('语音输入的清单：选用哪个识别服务是一个 provider 设置项，指着 recognizer；跟随静音键默认开、说完自动发送默认关；提供 dictation，带媒体页部分，装上时关着', () => {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'asr', 'component.json'), 'utf8'));
  const r = parseManifest(raw);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const m = r.manifest;
  const def = m.settings.find(d => d.key === 'provider');
  assert.deepEqual([def?.type, def?.type === 'provider' && def.service], ['provider', 'recognizer']);
  assert.deepEqual(m.settings.map(d => d.key), ['provider', 'micDevice', 'followMute', 'autoSend']);
  const followMute = m.settings.find(d => d.key === 'followMute');
  const autoSend = m.settings.find(d => d.key === 'autoSend');
  assert.deepEqual([followMute?.type, followMute?.type === 'toggle' && followMute.default], ['toggle', true]);
  assert.deepEqual([autoSend?.type, autoSend?.type === 'toggle' && autoSend.default], ['toggle', false]);
  assert.deepEqual([m.id, shapeOf(m).form, m.enabled, m.main, m.media, m.window], ['yanuo.asr', 'service', false, 'main.js', 'media.js', undefined]);
  assert.deepEqual([m.provides, m.requires, m.uses], [['dictation'], undefined, ['recognizer', 'keyboard', 'osc']]);
});

// ---------- 选用那一家的状态怎么用 ----------

// 在语音输入、当前是第 7 次、第 5 次起的结果才要
const LIVE: Now = { session: 7, floor: 5, on: true, autoSend: false };
const dictated = (text: string): Step => ({ kind: 'dictated', text });
const insert = (text: string): Step => ({ kind: 'insert', text });
// 当前这一次并且在语音输入时说完的一句：清掉显示着的半句，再插入
const spoken = (text: string): Step[] => [dictated(''), insert(text)];

// 读过一份没有结果的状态(第一眼)的 Results
function seen(): Results {
  const r = new Results();
  assert.deepEqual(r.read(EMPTY, LIVE), []);
  return r;
}

test('识别服务的状态收窄：六个字段都对才算；三个数要是非负安全整数', () => {
  assert.deepEqual(readState({ ...st(3, 7, '好', true, 2), more: 1 }), st(3, 7, '好', true, 2));
  assert.deepEqual(readState(EMPTY), EMPTY);
  assert.deepEqual(readState({ ...EMPTY, audio: false }), { ...EMPTY, audio: false });
  const bad: unknown[] = [
    undefined, null, 'x', 5, [], [st(1, 1, 'a', true)], {},
    { ...st(1, 1, 'a', true), seq: '1' }, { ...st(1, 1, 'a', true), seq: -1 }, { ...st(1, 1, 'a', true), seq: 1.5 },
    { ...st(1, 1, 'a', true), seq: Number.MAX_SAFE_INTEGER + 1 }, { ...st(1, 1, 'a', true), session: null }, { ...st(1, 1, 'a', true), session: -3 },
    { ...st(1, 1, 'a', true), failed: Number.NaN }, { ...st(1, 1, 'a', true), failed: undefined },
    { ...st(1, 1, 'a', true), text: 5 }, { ...st(1, 1, 'a', true), text: null }, { ...st(1, 1, 'a', true), final: 'yes' }, { ...st(1, 1, 'a', true), final: 1 },
    { audio: true, seq: 1, session: 1, text: 'a', final: true }, { audio: true, seq: 1, session: 1, text: 'a', failed: 0 },
    { seq: 1, session: 1, text: 'a', final: true, failed: 0 }, { ...st(1, 1, 'a', true), audio: 1 }, { ...st(1, 1, 'a', true), audio: 'no' },
  ];
  for (const raw of bad) assert.equal(readState(raw), null, JSON.stringify(raw));
});

test('状态里的结果：当前这一次并且在语音输入的——半句交给键盘显示，整句清掉半句再插入，文字去首尾空白；空的半句照发，空的整句当没有', () => {
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, ' 你 ', false), LIVE), [dictated('你')]);
  assert.deepEqual(r.read(st(2, 7, '你好。\n', true), LIVE), [dictated(''), insert('你好。')]);
  assert.deepEqual(r.read(st(3, 7, '  ', false), LIVE), [dictated('')]);
  assert.deepEqual(r.read(st(4, 7, '', false), LIVE), [dictated('')]);
  assert.deepEqual(r.read(st(5, 7, ' \n ', true), LIVE), []);
  assert.deepEqual(r.read(st(6, 7, '', true), LIVE), []);
});

test('状态里的结果：已经停下的那一次只用说完的非空一句，只插入、不碰显示着的半句；当前这一次停下之后也一样', () => {
  const r = seen();
  // 第 6 次已经停下，第 7 次在语音输入
  assert.deepEqual(r.read(st(1, 6, '上一次的半句', false), LIVE), []);
  assert.deepEqual(r.read(st(2, 6, ' 上一次的一句 ', true), LIVE), [insert('上一次的一句')]);
  assert.deepEqual(r.read(st(3, 6, '   ', true), LIVE), []);
  assert.deepEqual(r.read(st(4, 5, '再上一次', true), LIVE), [insert('再上一次')]);
  // 第 7 次也停下了
  const stopped = { ...LIVE, on: false };
  assert.deepEqual(r.read(st(5, 7, '半句', false), stopped), []);
  assert.deepEqual(r.read(st(6, 7, '', false), stopped), []);
  assert.deepEqual(r.read(st(7, 7, '这一次的一句', true), stopped), [insert('这一次的一句')]);
});

test('状态里的结果：编号在 floor 以下、比当前这一次大的都不用，序号照记', () => {
  const r = seen();
  assert.deepEqual(r.read(st(1, 4, '取消过的', true), LIVE), []);
  assert.deepEqual(r.read(st(2, 0, '没有编号的', true), LIVE), []);
  assert.deepEqual(r.read(st(3, 8, '还没开始的', true), LIVE), []);
  assert.deepEqual(r.read(st(4, 8, '还没开始的半句', false), LIVE), []);
  // 同一份再来不会因为换了情形被用上
  assert.deepEqual(r.read(st(4, 8, '还没开始的半句', false), { ...LIVE, session: 8 }), []);
  assert.deepEqual(r.read(st(5, 5, '刚好在 floor 上', true), LIVE), [insert('刚好在 floor 上')]);
  // floor 抬过当前这一次(不要了之后、下一次开始之前)：什么都不用
  const dropped = { ...LIVE, floor: 8, on: false };
  assert.deepEqual(r.read(st(6, 7, '取消的那一次', true), dropped), []);
});

test('状态里的结果：说完自动发送——用了的非空整句后面跟一个发送，半句、空的整句、没用的结果不发送', () => {
  const auto = { ...LIVE, autoSend: true };
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, '半句', false), auto), [dictated('半句')]);
  // 发送前面是键盘一定收下的插入
  assert.deepEqual(r.read(st(2, 7, '一句。', true), auto), [dictated(''), insert('一句。'), { kind: 'send' }]);
  assert.deepEqual(r.read(st(3, 7, '  ', true), auto), []);
  assert.deepEqual(r.read(st(4, 7, '', false), auto), [dictated('')]);
  assert.deepEqual(r.read(st(5, 6, '停下之后才出的', true), auto), [insert('停下之后才出的'), { kind: 'send' }]);
  assert.deepEqual(r.read(st(6, 6, '停下之后的半句', false), auto), []);
  assert.deepEqual(r.read(st(7, 4, 'floor 以下的', true), auto), []);
  assert.deepEqual(r.read(st(8, 7, '停下之后', true), { ...auto, on: false }), [insert('停下之后'), { kind: 'send' }]);
});

test('状态里的结果：第一眼看到的状态只记序号、不用它的结果；同一个序号再来不用', () => {
  const r = new Results();
  assert.deepEqual(r.read(st(5, 7, '加载之前就有的', true), LIVE), []);
  assert.deepEqual(r.read(st(5, 7, '加载之前就有的', true), LIVE), []);
  assert.deepEqual(r.read(st(6, 7, '新的', true), LIVE), spoken('新的'));
  // 名单重发：同一份、同一个序号换了内容的都不用
  assert.deepEqual(r.read(st(6, 7, '新的', true), LIVE), []);
  assert.deepEqual(r.read(st(6, 7, '别的', true), LIVE), []);
  assert.deepEqual(r.read(st(7, 7, '再一句', true), LIVE), spoken('再一句'));
});

test('状态里的结果：不在名单里、状态是 null 之后从头数——回来的第一份只记序号，比之前小的序号照常用', () => {
  const r = seen();
  assert.deepEqual(r.read(st(9, 7, '第九条', true), LIVE), [{ kind: 'warn', text: 'results skipped: seq 0 -> 9' }, ...spoken('第九条')]);
  for (const gone of [null, undefined]) {
    assert.deepEqual(r.read(gone, LIVE), []);
    // 回来时带着的结果不用
    assert.deepEqual(r.read(st(2, 7, '重新登记之前的', true), LIVE), []);
    assert.deepEqual(r.read(st(3, 7, '第三条', true), LIVE), spoken('第三条'));
    assert.deepEqual(r.read(null, LIVE), []);
    assert.deepEqual(r.read(null, LIVE), []);
    assert.deepEqual(r.read(EMPTY, LIVE), []);
    assert.deepEqual(r.read(st(1, 7, '第一条', true), LIVE), spoken('第一条'));
  }
});

test('状态里的结果：不合约定的状态这一份忽略，记着的序号和「第一眼」都不动', () => {
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, '一', true), LIVE), spoken('一'));
  for (const junk of ['x', 5, [], {}, { ...st(9, 7, '坏的', true), final: 'yes' }, { ...st(9, 7, '坏的', true), failed: -1 }]) {
    assert.deepEqual(r.read(junk, LIVE), []);
  }
  // 没有归零：用过的那一条再来不用，下一条照常
  assert.deepEqual(r.read(st(1, 7, '一', true), LIVE), []);
  assert.deepEqual(r.read(st(2, 7, '二', true), LIVE), spoken('二'));

  // 第一眼之前来的坏状态不算第一眼
  const fresh = new Results();
  assert.deepEqual(fresh.read({ seq: 'x' }, LIVE), []);
  assert.deepEqual(fresh.read(st(4, 7, '之前的', true), LIVE), []);
  assert.deepEqual(fresh.read(st(5, 7, '新的', true), LIVE), spoken('新的'));
});

test('状态里的结果：序号一次跳了不止 1 记一行警告、结果照用，序号变小记一行警告、不用；两种警告一次加载里各只记一次', () => {
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, '一', false), LIVE), [dictated('一')]);
  assert.deepEqual(r.read(st(3, 7, '三', false), LIVE), [{ kind: 'warn', text: 'results skipped: seq 1 -> 3' }, dictated('三')]);
  assert.deepEqual(r.read(st(6, 7, '六', false), LIVE), [dictated('六')]);
  assert.deepEqual(r.read(st(4, 7, '四', true), LIVE), [{ kind: 'warn', text: 'seq went back: 6 -> 4' }]);
  assert.deepEqual(r.read(st(5, 7, '五', true), LIVE), []);
  // 记着的没有跟着变小
  assert.deepEqual(r.read(st(6, 7, '六', false), LIVE), []);
  assert.deepEqual(r.read(st(7, 7, '七', true), LIVE), spoken('七'));
  // 归零再回来之后警告也不重复
  r.read(null, LIVE);
  r.read(EMPTY, LIVE);
  assert.deepEqual(r.read(st(5, 7, '五', true), LIVE), spoken('五'));
  assert.deepEqual(r.read(st(2, 7, '二', true), LIVE), []);
});

test('状态里的 failed：在语音输入并且等于当前这一次的编号才算，和序号无关，第一眼的状态也看；排在这一份的结果后面', () => {
  const r = new Results();
  assert.deepEqual(r.read(st(4, 7, '之前的', true, 7), LIVE), [{ kind: 'failed' }]);
  // 没在语音输入、是别的一次的不算
  assert.deepEqual(r.read(st(4, 7, '之前的', true, 7), { ...LIVE, on: false }), []);
  assert.deepEqual(r.read(st(4, 7, '之前的', true, 6), LIVE), []);
  assert.deepEqual(r.read(st(4, 7, '之前的', true, 8), LIVE), []);
  // 同一个序号再来、序号变小时照样看
  assert.deepEqual(r.read(st(4, 6, '之前的', true, 7), LIVE), [{ kind: 'failed' }]);
  assert.deepEqual(r.read(st(2, 6, '变小的', true, 7), LIVE), [{ kind: 'warn', text: 'seq went back: 4 -> 2' }, { kind: 'failed' }]);
  assert.deepEqual(r.read(st(5, 7, '最后半句', false, 7), LIVE), [dictated('最后半句'), { kind: 'failed' }]);
  assert.deepEqual(r.read(EMPTY, LIVE), []);
});

// ---------- 主进程部分 ----------

// 一个识别服务：组件 id 和它发布的状态(null = 登记了还没发布)
interface Provider {
  component: string;
  state: unknown;
}

type Impl = Record<string, (caller: Caller, ...args: unknown[]) => unknown>;

// 发给键盘的调用：清掉显示着的半句
const WIPE = ['dictated', '', false];

// 已经换上假的时钟和定时器的测试
const timed = new WeakSet<TestContext>();

// 语音输入组件的主进程部分接在假的上下文上(加载时的毫秒时间是 LOADED_AT)：设置里选用的识别服务是 b.asr，config 里的盖过去；
// first 是加载时名单里已有的。识别服务的名单用 list 换、b.asr 的状态用 publish 换(都像宿主那样叫回调)，发给它们的调用记在 calls 里；
// 发给远程服务 keyboard 的调用记在 tells 里，keyboard 给一份键盘状态并叫回调；组件对 dictation 的登记记在 open(登记着的实现)、
// served(每次登记发布的状态)、closed(撤掉的次数)里，last 是最近一次登记的实现(撤掉之后也留着)，activate 给登记换生效没有并叫回调；
// 总线上发的记在 bus 里，deliver 像媒体页部分那样往总线发；osc 给一个 OSC 值；dispose 做组件卸载时的清理
function mount(t: TestContext, config: Record<string, unknown> = {}, first: Provider[] = []) {
  if (!timed.has(t)) t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: LOADED_AT });
  timed.add(t);
  const settings: Record<string, unknown> = { provider: 'b.asr', followMute: false, ...config };
  const everyWatchers = new Set<(list: readonly Provider[]) => void>();
  const keyboardWatchers: ((state: unknown) => void)[] = [];
  const activeWatchers = new Map<Impl, ((on: boolean) => void)[]>();
  const listeners: [string, (data: unknown) => void][] = [];
  const oscListeners: [string, (value: unknown) => void][] = [];
  const disposers: (() => void)[] = [];
  const effect = (make: () => () => void): void => { disposers.push(make()); };
  const m = {
    providers: first,
    kbState: null as { dictating: boolean } | null,
    active: true,
    open: [] as Impl[],
    last: undefined as Impl | undefined,
    served: [] as [string, unknown][],
    closed: 0,
    bus: [] as [string, unknown][],
    logs: [] as string[],
    calls: [] as unknown[][],
    tells: [] as unknown[][],
    list: (providers: Provider[]): void => {
      m.providers = providers;
      for (const fn of [...everyWatchers]) fn(providers);
    },
    publish: (state: unknown): void => m.list([{ component: 'a.asr', state: st(50, FIRST, '别家的', true) }, { component: 'b.asr', state }]),
    keyboard: (state: { dictating: boolean } | null): void => {
      m.kbState = state;
      for (const fn of keyboardWatchers) fn(state);
    },
    activate: (on: boolean): void => {
      m.active = on;
      for (const impl of m.open) for (const fn of activeWatchers.get(impl) ?? []) fn(on);
    },
    start: (): void => { for (const impl of m.open) impl['start']?.(CALLER); },
    stop: (): void => { for (const impl of m.open) impl['stop']?.(CALLER); },
    deliver: (channel: string, data: unknown): void => { for (const [c, fn] of listeners) if (c === channel) fn(data); },
    frame: (): void => m.deliver(PCM, new ArrayBuffer(FRAME_BYTES)),
    osc: (address: string, value: unknown): void => { for (const [a, fn] of [...oscListeners]) if (a === address) fn(value); },
    dispose: (): void => { for (const d of disposers.splice(0)) d(); },
    // 记下的东西清空，接着看后面发生的
    clear: (): void => { for (const kept of [m.bus, m.logs, m.calls, m.tells]) kept.length = 0; },
  };
  const ctx = {
    id: 'yanuo.asr',
    config: settings,
    bus: {
      send: (channel: string, data?: unknown) => { m.bus.push([channel, data]); },
      on: (channel: string, fn: (data: unknown) => void) => { listeners.push([channel, fn]); return () => undefined; },
    },
    relay: {
      use: (name: string) => {
        assert.equal(name, 'keyboard');
        return {
          get state() { return m.kbState; },
          provider: 'yanuo.ime',
          watch: (fn: (state: unknown) => void) => { keyboardWatchers.push(fn); return () => undefined; },
          tell: (...call: unknown[]) => { m.tells.push(call); },
          call: () => assert.fail('语音输入组件不等键盘的结果'),
        };
      },
      every: (name: string, options?: unknown) => {
        assert.deepEqual([name, options], ['recognizer', undefined]);
        return {
          get list() { return m.providers; },
          watch: (fn: (list: readonly Provider[]) => void) => {
            everyWatchers.add(fn);
            return () => { everyWatchers.delete(fn); };
          },
          tell: (...call: unknown[]) => { m.calls.push(call); },
          call: () => assert.fail('语音输入组件不等识别服务的结果'),
        };
      },
      serve: (name: string, impl: Impl) => {
        assert.equal(name, 'dictation');
        m.open.push(impl);
        m.last = impl;
        return {
          get active() { return m.active && m.open.includes(impl); },
          watch: (fn: (on: boolean) => void) => {
            activeWatchers.set(impl, [...(activeWatchers.get(impl) ?? []), fn]);
            return () => undefined;
          },
          publish: (state: unknown) => { m.served.push([name, state]); },
          close: () => {
            const at = m.open.indexOf(impl);
            if (at < 0) return;
            m.open.splice(at, 1);
            m.closed++;
          },
        };
      },
    },
    log: (text: string, level = 'info') => { m.logs.push(level === 'info' ? text : `${level} ${text}`); },
    effect,
    // 跟随静音键的那一段要 osc：给它一个带 osc 的子上下文
    inject: (names: string[], fn: (inner: unknown) => void) => {
      assert.deepEqual(names, ['osc']);
      assert.notEqual(settings['followMute'], false, '没开跟随静音，不该要 osc');
      fn({
        effect,
        osc: {
          on: (address: string, f: (value: unknown) => void) => {
            const entry: [string, (value: unknown) => void] = [address, f];
            oscListeners.push(entry);
            return () => { oscListeners.splice(oscListeners.indexOf(entry), 1); };
          },
        },
      });
    },
  };
  asrPlugin.apply(ctx as unknown as MainContext);
  return m;
}

// 接上了识别服务 b.asr(它发布过一份没有结果的状态)的语音输入组件，日志清空
function ready(t: TestContext, config: Record<string, unknown> = {}) {
  const asr = mount(t, config);
  asr.publish(EMPTY);
  assert.deepEqual(asr.logs, ['using b.asr']);
  asr.clear();
  return asr;
}

test('语音输入：订阅识别服务的全部提供方；选用的那一家接上了才登记成语音输入的提供方，没选、没接上时不登记，不换成别的', t => {
  const none = mount(t, { provider: '' });
  none.list([{ component: 'a.asr', state: EMPTY }, { component: 'b.asr', state: EMPTY }]);
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual([none.open.length, none.served, none.logs], [0, [], ['warn no recognizer is selected']]);

  const asr = mount(t);
  assert.deepEqual([asr.open.length, asr.logs], [0, []]);
  asr.list([{ component: 'a.asr', state: EMPTY }]);
  asr.list([{ component: 'a.asr', state: EMPTY }, { component: 'b.asr', state: null }]);
  assert.equal(asr.open.length, 0);
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual(asr.logs, ['warn b.asr is not running']);
  asr.publish(EMPTY);
  assert.deepEqual([asr.open.length, asr.served, asr.closed], [1, [['dictation', {}]], 0]);
  // 那一家再怎么发布都不重新登记；它没了才撤掉，回来再登记
  asr.publish(st(1, 5, 'x', true));
  asr.publish(st(2, 5, 'y', true));
  assert.deepEqual([asr.open.length, asr.closed], [1, 0]);
  asr.list([{ component: 'a.asr', state: EMPTY }]);
  assert.deepEqual([asr.open.length, asr.closed], [0, 1]);
  asr.publish(EMPTY);
  assert.deepEqual([asr.open.length, asr.served.length, asr.closed], [1, 2, 1]);
  assert.deepEqual(asr.logs.slice(1), ['using b.asr', 'warn b.asr stopped', 'using b.asr']);
  // 没用到键盘、没碰识别服务
  assert.deepEqual([asr.tells, asr.calls], [[], []]);

  // 加载时名单里已经有它：马上登记
  const loaded = mount(t, {}, [{ component: 'b.asr', state: EMPTY }]);
  assert.deepEqual([loaded.open.length, loaded.logs], [1, ['using b.asr']]);
});

test('语音输入：开始发 begin 并开麦克风，再按一次关麦克风发 end；编号从加载时的毫秒时间起每次加 1；帧只在语音输入时送', t => {
  const asr = ready(t);
  asr.frame();
  asr.stop();
  assert.deepEqual([asr.calls, asr.bus], [[], []]);

  asr.start();
  assert.deepEqual([asr.calls, asr.bus], [[['b.asr', 'begin', FIRST]], [[MIC, true]]]);
  asr.frame();
  // 视图只取它自己的那一段；不是二进制数据的丢掉
  asr.deliver(PCM, new Uint8Array(new ArrayBuffer(FRAME_BYTES * 3), FRAME_BYTES, 64));
  asr.deliver(PCM, 'not audio');
  assert.deepEqual(asr.calls.slice(1), [['b.asr', 'audio', FIRST, new Uint8Array(FRAME_BYTES)], ['b.asr', 'audio', FIRST, new Uint8Array(64)]]);

  asr.stop();
  asr.stop();
  asr.frame();
  assert.deepEqual([asr.calls.slice(3), asr.bus], [[['b.asr', 'end', FIRST]], [[MIC, true], [MIC, false]]]);

  asr.clear();
  asr.start();
  asr.frame();
  asr.stop();
  assert.deepEqual(asr.calls, [['b.asr', 'begin', FIRST + 1], ['b.asr', 'audio', FIRST + 1, new Uint8Array(FRAME_BYTES)], ['b.asr', 'end', FIRST + 1]]);
  // 按钮的开始、停止不用告诉键盘
  assert.deepEqual([asr.tells, asr.logs], [[], []]);
});

test('语音输入：选用的那一家不要音频(audio 为假)——不开麦克风、不送帧，begin、end、cancel 和结果照常；媒体页部分报加载好了也不开', t => {
  const asr = mount(t);
  const own = { ...EMPTY, audio: false };
  asr.publish(own);
  asr.clear();

  asr.start();
  asr.frame();
  asr.deliver(READY, undefined);
  assert.deepEqual([asr.calls, asr.bus], [[['b.asr', 'begin', FIRST]], []]);
  asr.stop();
  asr.publish({ ...own, seq: 1, session: FIRST, text: '停下之后的一句', final: true });
  assert.deepEqual([asr.calls.slice(1), asr.bus, asr.tells], [[['b.asr', 'end', FIRST]], [[MIC, false]], [['insert', '停下之后的一句']]]);

  // 键盘没有状态了：取消这一次
  asr.clear();
  asr.start();
  asr.keyboard(null);
  assert.deepEqual([asr.calls, asr.bus], [[['b.asr', 'begin', FIRST + 1], ['b.asr', 'cancel', FIRST + 1]], [[MIC, false]]]);

  // 识别方自己停了：告诉键盘语音输入结束
  asr.keyboard({ dictating: false });
  asr.clear();
  asr.start();
  asr.publish({ ...own, seq: 1, session: FIRST, text: '停下之后的一句', final: true, failed: FIRST + 2 });
  assert.deepEqual([asr.bus, asr.tells, asr.logs], [[[MIC, false]], [['dictationEnded']], ['warn b.asr stopped recognizing']]);

  // 它改成要音频之后的下一次开麦克风
  asr.clear();
  asr.publish({ ...own, audio: true, seq: 1, session: FIRST, text: '停下之后的一句', final: true, failed: FIRST + 2 });
  asr.start();
  asr.frame();
  assert.deepEqual([asr.calls, asr.bus], [[['b.asr', 'begin', FIRST + 3], ['b.asr', 'audio', FIRST + 3, new Uint8Array(FRAME_BYTES)]], [[MIC, true]]]);
});

test('语音输入：选用的那一家的状态不合约定时来了开始——记一行警告，告诉键盘语音输入结束，不发 begin、不开麦克风', t => {
  const asr = ready(t);
  asr.publish({ seq: 0, session: 0, text: '', final: false, failed: 0 });
  asr.clear();
  asr.start();
  asr.frame();
  assert.deepEqual([asr.tells, asr.calls, asr.bus], [[['dictationEnded']], [], []]);
  assert.deepEqual(asr.logs, ['warn b.asr: the published state does not follow the recognizer contract']);
});

test('语音输入：加载时关一次麦克风；媒体页部分报加载好了——在语音输入时把麦克风开上，没在语音输入时不动', t => {
  const asr = mount(t);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [], []]);
  asr.publish(EMPTY);
  asr.deliver(READY, undefined);
  assert.deepEqual(asr.bus, [[MIC, false]]);

  // 在语音输入时页面重载：只把麦克风开上，这一次接着收音频，不告诉键盘和识别服务
  asr.start();
  asr.clear();
  asr.deliver(READY, undefined);
  asr.deliver(READY, undefined);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, true], [MIC, true]], [], []]);
  asr.frame();
  assert.deepEqual(asr.calls, [['b.asr', 'audio', FIRST, new Uint8Array(FRAME_BYTES)]]);

  // 说完了、不要了、识别方自己停了之后都不开
  const idle = (): void => {
    asr.clear();
    asr.deliver(READY, undefined);
    assert.deepEqual([asr.bus, asr.calls, asr.tells], [[], [], []]);
  };
  asr.stop();
  idle();
  asr.start();
  asr.keyboard(null);
  idle();
  asr.keyboard({ dictating: false });
  asr.start();
  asr.publish({ ...EMPTY, failed: FIRST + 2 });
  idle();
});

test('语音输入：选用的那一家没接上时来了开始——告诉键盘语音输入结束，不开麦克风', t => {
  const asr = ready(t);
  asr.list([{ component: 'a.asr', state: EMPTY }]);
  asr.clear();
  // 登记撤掉之前就在路上的那一个 start
  asr.last?.['start']?.(CALLER);
  assert.deepEqual([asr.tells, asr.calls, asr.bus], [[['dictationEnded']], [], []]);
  asr.frame();
  asr.last?.['stop']?.(CALLER);
  assert.deepEqual([asr.calls, asr.bus], [[], []]);
});

test('语音输入：页面发的开始、停止不做', t => {
  const asr = ready(t);
  for (const page of [{ component: 'yanuo.shell-classic', where: 'panel' }, { component: '', where: 'media' }] as Caller[]) {
    asr.last?.['start']?.(page);
    asr.last?.['stop']?.(page);
  }
  assert.deepEqual([asr.calls, asr.bus, asr.tells], [[], [], []]);
});

test('语音输入：当前这一次的半句交给键盘显示，整句清掉半句再用 insert 插入；停下之后才出的整句只插入，半句不用；floor 以下、还没开始的不用', t => {
  const asr = ready(t);
  asr.start();
  asr.publish(st(1, FIRST, ' 你 ', false));
  asr.publish(st(2, FIRST, '你好。', true));
  asr.publish(st(3, FIRST, '  ', false));
  asr.publish(st(4, FIRST, ' ', true));
  assert.deepEqual(asr.tells, [['dictated', '你', false], WIPE, ['insert', '你好。'], WIPE]);

  asr.stop();
  asr.tells.length = 0;
  asr.publish(st(5, FIRST, '迟到的半句', false));
  asr.publish(st(6, FIRST, ' 迟到的一句 ', true));
  assert.deepEqual(asr.tells, [['insert', '迟到的一句']]);

  // 马上又开始：上一次的整句只插入，这一次的整句前面清掉半句
  asr.start();
  asr.tells.length = 0;
  asr.publish(st(7, FIRST, '上一次的', true));
  asr.publish(st(8, FIRST + 1, '这一次的', true));
  asr.publish(st(9, FIRST + 2, '还没开始的', true));
  asr.publish(st(10, LOADED_AT, '加载之前的', true));
  asr.publish(st(11, 0, '没有编号的', true));
  assert.deepEqual(asr.tells, [['insert', '上一次的'], WIPE, ['insert', '这一次的']]);
  assert.deepEqual(asr.logs, []);
});

test('语音输入：说完自动发送——每用一句说完的非空结果接着发送，发送前面是 insert；停下之后才出的也发送', t => {
  const asr = ready(t, { autoSend: true });
  const send = ['act', { kind: 'send' }];
  asr.start();
  asr.publish(st(1, FIRST, '半句', false));
  asr.publish(st(2, FIRST, '一句。', true));
  asr.publish(st(3, FIRST, ' ', true));
  asr.stop();
  asr.publish(st(4, FIRST, '半句', false));
  asr.publish(st(5, FIRST, '停下之后的一句', true));
  asr.publish(st(6, FIRST, '', true));
  assert.deepEqual(asr.tells, [['dictated', '半句', false], WIPE, ['insert', '一句。'], send, ['insert', '停下之后的一句'], send]);

  const plain = ready(t);
  plain.start();
  plain.publish(st(1, FIRST, '一句。', true));
  plain.stop();
  plain.publish(st(2, FIRST, '又一句', true));
  assert.deepEqual(plain.tells, [WIPE, ['insert', '一句。'], ['insert', '又一句']]);
});

test('语音输入：加载时那一家已有的结果不用；同一个序号再来(名单重发)不用；不合约定的状态忽略；序号跳了、变小各记一行警告', t => {
  const asr = mount(t, {}, [{ component: 'b.asr', state: st(8, FIRST, '加载之前的', true) }]);
  assert.deepEqual(asr.tells, []);
  asr.clear();
  asr.start();
  // 加载时那一份算第一眼：紧接着的下一条照常用
  asr.publish(st(9, FIRST, '新的', true));
  asr.publish(st(9, FIRST, '新的', true));
  // 别的提供方发布、名单顺序变了：同一份状态又来一次
  asr.list([{ component: 'b.asr', state: st(9, FIRST, '新的', true) }, { component: 'c.asr', state: EMPTY }]);
  assert.deepEqual(asr.tells, [WIPE, ['insert', '新的']]);

  for (const junk of ['x', 0, [], {}, { ...st(10, FIRST, '坏的', true), text: 5 }, { ...st(10, FIRST, '坏的', true), seq: -1 }]) asr.publish(junk);
  asr.publish(st(9, FIRST, '新的', true));
  assert.deepEqual([asr.tells.length, asr.open.length, asr.logs], [2, 1, []]);
  asr.publish(st(12, FIRST, '跳过了两条', true));
  asr.publish(st(11, FIRST, '倒回去的', true));
  asr.publish(st(15, FIRST, '又跳了', true));
  asr.publish(st(13, FIRST, '又倒回去', true));
  assert.deepEqual(asr.tells.slice(2), [WIPE, ['insert', '跳过了两条'], WIPE, ['insert', '又跳了']]);
  assert.deepEqual(asr.logs, ['warn b.asr: results skipped: seq 9 -> 12', 'warn b.asr: seq went back: 12 -> 11']);
});

test('语音输入：那一家停了——关麦克风、取消这一次、撤掉语音输入的登记；它回来之后从头数，回来时带着的结果不用', t => {
  const asr = ready(t);
  asr.start();
  asr.publish(st(6, FIRST, '第六条', true));
  asr.clear();

  asr.list([{ component: 'a.asr', state: EMPTY }]);
  assert.deepEqual([asr.bus, asr.calls, asr.open.length, asr.logs], [[[MIC, false]], [['b.asr', 'cancel', FIRST]], 0, ['warn b.asr stopped']]);
  asr.frame();
  assert.equal(asr.calls.length, 1);
  // 再登记还没发布、带着之前那一次的结果回来
  asr.list([{ component: 'b.asr', state: null }]);
  asr.publish(st(2, FIRST, '回来时带着的', true));
  assert.deepEqual([asr.open.length, asr.tells], [1, []]);
  // 之前那一次的结果在 floor 以下，之后才出也不用
  asr.publish(st(3, FIRST, '取消的那一次', true));
  assert.deepEqual(asr.tells, []);

  asr.clear();
  asr.start();
  assert.deepEqual(asr.calls, [['b.asr', 'begin', FIRST + 1]]);
  // 比停之前记着的序号小，照常用
  asr.publish(st(4, FIRST + 1, '回来之后的', true));
  assert.deepEqual([asr.tells, asr.logs], [[WIPE, ['insert', '回来之后的']], []]);
});

test('语音输入：识别方自己停了(failed 是当前这一次)——关麦克风、记一行警告、告诉键盘语音输入结束；别的一次的、没在语音输入时的不算', t => {
  const asr = ready(t);
  asr.publish({ ...EMPTY, failed: FIRST });
  assert.deepEqual([asr.tells, asr.bus], [[], []]);
  asr.start();
  asr.publish(st(1, FIRST, '半句', false, LOADED_AT));
  asr.clear();

  asr.publish(st(1, FIRST, '半句', false, FIRST));
  assert.deepEqual([asr.bus, asr.logs, asr.tells, asr.calls], [[[MIC, false]], ['warn b.asr stopped recognizing'], [['dictationEnded']], []]);
  // 之后的帧不送，再来同一份不重复，停止也不发 end
  asr.frame();
  asr.publish(st(1, FIRST, '半句', false, FIRST));
  asr.stop();
  assert.deepEqual([asr.bus.length, asr.tells.length, asr.calls], [1, 1, []]);
  // 它之后才出的整句照样插入
  asr.publish(st(2, FIRST, '最后一句', true, FIRST));
  assert.deepEqual(asr.tells.slice(1), [['insert', '最后一句']]);

  // 没填密钥那样一开始就没法开始的：下一次照常能开始
  asr.clear();
  asr.start();
  asr.publish(st(2, FIRST, '最后一句', true, FIRST + 1));
  assert.deepEqual([asr.calls, asr.bus, asr.tells], [[['b.asr', 'begin', FIRST + 1]], [[MIC, true], [MIC, false]], [['dictationEnded']]]);
});

test('语音输入：麦克风打不开——记错误，在语音输入时关麦克风、发 end 并告诉键盘语音输入结束', t => {
  const asr = ready(t);
  asr.deliver(MIC_ERROR, 'early');
  assert.deepEqual([asr.logs, asr.bus, asr.calls, asr.tells], [['error cannot open microphone: early'], [], [], []]);
  asr.start();
  asr.clear();
  asr.deliver(MIC_ERROR, 'Permission denied');
  asr.deliver(MIC_ERROR, 'again');
  assert.deepEqual(asr.logs, ['error cannot open microphone: Permission denied', 'error cannot open microphone: again']);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [['b.asr', 'end', FIRST]], [['dictationEnded']]]);
});

test('语音输入：键盘没有状态了(输入法组件关了、停了)——关麦克风、取消这一次，它的结果之后不用；没在语音输入时不发取消', t => {
  const asr = ready(t);
  asr.start();
  asr.keyboard({ dictating: true });
  asr.keyboard({ dictating: true });
  asr.clear();
  asr.keyboard(null);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [['b.asr', 'cancel', FIRST]], []]);
  asr.frame();
  asr.publish(st(1, FIRST, '取消的那一次', true));
  assert.deepEqual([asr.calls.length, asr.tells, asr.open.length], [1, [], 1]);

  // 已经停下、结果还没出：键盘没了，那一次的结果也不用
  asr.start();
  asr.stop();
  asr.clear();
  asr.keyboard(null);
  assert.deepEqual([asr.bus, asr.calls], [[[MIC, false]], []]);
  asr.publish(st(2, FIRST + 1, '键盘没了之后才出的', true));
  assert.deepEqual(asr.tells, []);
  // 键盘回来后的下一次照常
  asr.keyboard({ dictating: false });
  asr.start();
  asr.publish(st(3, FIRST + 2, '新的', true));
  assert.deepEqual(asr.tells, [WIPE, ['insert', '新的']]);
});

test('语音输入：在语音输入时键盘说没在语音输入——按说完了收场(关麦克风、发 end)，结果照常等；键盘说在语音输入、自己没在语音输入时不动', t => {
  const asr = ready(t);
  asr.keyboard({ dictating: false });
  asr.keyboard({ dictating: true });
  assert.deepEqual([asr.bus, asr.calls], [[], []]);
  asr.start();
  asr.keyboard({ dictating: true });
  asr.clear();
  asr.keyboard({ dictating: false });
  asr.keyboard({ dictating: false });
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [['b.asr', 'end', FIRST]], []]);
  asr.publish(st(1, FIRST, '说完的', true));
  assert.deepEqual(asr.tells, [['insert', '说完的']]);
});

test('语音输入：语音输入的登记变成等着——关麦克风、取消这一次；组件卸载时也一样', t => {
  const asr = ready(t);
  asr.start();
  asr.activate(true);
  asr.clear();
  asr.activate(false);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [['b.asr', 'cancel', FIRST]], []]);
  asr.publish(st(1, FIRST, '取消的那一次', true));
  assert.deepEqual(asr.tells, []);

  const gone = ready(t);
  gone.start();
  gone.frame();
  gone.clear();
  gone.dispose();
  assert.deepEqual([gone.bus, gone.calls, gone.tells], [[[MIC, false]], [['b.asr', 'cancel', FIRST]], []]);

  // 没在语音输入时卸载：只关麦克风
  const idle = ready(t);
  idle.dispose();
  assert.deepEqual([idle.bus, idle.calls], [[[MIC, false]], []]);
});

test('语音输入：跟随 VRChat 静音键——取消静音时没在语音输入就开，静音时在语音输入就停；键盘没有状态、语音输入的登记没生效或撤掉了时不动', t => {
  const toggle = ['act', { kind: 'dictate' }];
  const asr = ready(t, { followMute: true });
  asr.osc(MUTE, false);
  assert.deepEqual(asr.tells, []);

  asr.kbState = { dictating: false };
  asr.active = false;
  asr.osc(MUTE, false);
  assert.deepEqual(asr.tells, []);
  asr.active = true;
  asr.osc(MUTE, true);
  asr.osc('/avatar/parameters/Other', false);
  assert.deepEqual(asr.tells, []);
  asr.osc(MUTE, false);
  assert.deepEqual(asr.tells, [toggle]);

  asr.kbState = { dictating: true };
  asr.osc(MUTE, 0);
  assert.deepEqual(asr.tells, [toggle]);
  asr.osc(MUTE, 1);
  asr.osc(MUTE, true);
  assert.deepEqual(asr.tells, [toggle, toggle, toggle]);

  // 选用的那一家没了，登记撤掉：不动；回来再登记后照常
  asr.list([]);
  asr.osc(MUTE, true);
  assert.deepEqual(asr.tells, [toggle, toggle, toggle]);
  asr.publish(EMPTY);
  asr.osc(MUTE, true);
  assert.equal(asr.tells.length, 4);

  asr.dispose();
  asr.osc(MUTE, true);
  assert.equal(asr.tells.length, 4);

  // 没接上过的不动；关着跟随静音键的不要 osc(要了就失败)
  const waiting = mount(t, { followMute: true });
  waiting.kbState = { dictating: false };
  waiting.osc(MUTE, false);
  assert.deepEqual(waiting.tells, []);
  mount(t, { followMute: false });
});
