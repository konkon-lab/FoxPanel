import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller, KeyboardCalls, KeyboardState, OscArg, RecognizerCalls, RecognizerState } from '@konkon-lab/foxpanel-sdk';
import { SETTLE_MS } from '../components/_shared/chosen.ts';
import { MIC, MIC_ERROR, PCM, READY } from '../components/asr/src/channels.ts';
import { AUTO_STOPS, autoStopMs, levelOf, Quiet, SOUND_LEVEL } from '../components/asr/src/level.ts';
import asrPlugin from '../components/asr/src/main.ts';
import { MODES, shape } from '../components/asr/src/punctuation.ts';
import { readState, Results, textBefore, type Now, type Step } from '../components/asr/src/results.ts';
import { shapeOf } from '../src/shared/manifest.ts';
import { configOf, manifestOf, optionsOf } from './component-config.ts';
import { loadMain } from './component-context.ts';
import { fakeRemote } from './remote-helpers.ts';
import { ServedRelay } from './served-relay.ts';

const FRAME_BYTES = 3200;   // 100 毫秒的 16 kHz 单声道 16 位 PCM
const LOADED_AT = 1000;     // 测试里组件加载时的毫秒时间：第一次识别的编号是它加 1
const FIRST = LOADED_AT + 1;
const CALLER: Caller = { component: 'yanuo.ime', where: 'process' };
const MUTE = '/avatar/parameters/MuteSelf';

// 要音频的识别服务发布的一份状态
const st = (seq: number, session: number, text: string, final: boolean, failed = 0, done = 0) => ({ audio: true, seq, session, text, final, failed, done });
const EMPTY = st(0, 0, '', false);
// 语音输入组件不在收音时发布的状态
const IDLE = { waits: true, level: null, ending: null };
// 告知键盘语音输入在别处停止、这一次的结果已到齐
const ENDED = [['dictationEnded'], ['dictationSettled']];

test('语音输入的清单：选用识别服务为一个 provider 设置项，指向 recognizer；跟随静音键默认开启、说完自动发送默认关闭；提供 dictation，含媒体页部分，安装后默认停用', () => {
  const m = manifestOf('components/asr');
  const def = m.settings.find(d => d.key === 'provider');
  assert.deepEqual([def?.type, def?.type === 'provider' && def.service], ['provider', 'recognizer']);
  assert.deepEqual(m.settings.map(d => d.key), ['provider', 'micDevice', 'followMute', 'autoSend', 'autoStop', 'punctuation']);
  assert.deepEqual(optionsOf('components/asr', 'punctuation'), [...MODES]);
  assert.deepEqual(optionsOf('components/asr', 'autoStop'), [...AUTO_STOPS]);
  assert.deepEqual([configOf('components/asr')['punctuation'], configOf('components/asr')['autoStop']], ['smart', '3']);
  const followMute = m.settings.find(d => d.key === 'followMute');
  const autoSend = m.settings.find(d => d.key === 'autoSend');
  assert.deepEqual([followMute?.type, followMute?.type === 'toggle' && followMute.default], ['toggle', true]);
  assert.deepEqual([autoSend?.type, autoSend?.type === 'toggle' && autoSend.default], ['toggle', false]);
  assert.deepEqual([m.id, shapeOf(m).form, m.enabled, m.main, m.media, m.window], ['yanuo.asr', 'service', false, 'main.js', 'media.js', undefined]);
  assert.deepEqual([m.provides, m.requires], [{ dictation: {} }, { recognizer: { optional: true }, keyboard: { optional: true }, osc: { optional: true } }]);
});

// ---------- 选用的识别服务的状态处理 ----------

// 处于语音输入、当前为第 7 次、仅采用第 5 次及以后的结果
const LIVE: Now = { session: 7, floor: 5, on: true, autoSend: false, mode: 'smart', before: null };
const dictated = (text: string): Step => ({ kind: 'dictated', text, final: false });
const insert = (text: string): Step => ({ kind: 'insert', text });
// 当前识别的整句：仅此一步
const spoken = (text: string): Step[] => [{ kind: 'dictated', text, final: true }];

// 已读取一份无结果状态(首次状态)的 Results
function seen(): Results {
  const r = new Results();
  assert.deepEqual(r.read(EMPTY, LIVE), []);
  return r;
}

test('识别服务的状态收窄：七个字段均合规才有效；四个数值须为非负安全整数', () => {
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
    { seq: 1, session: 1, text: 'a', final: true, failed: 0, done: 0 }, { audio: true, seq: 1, session: 1, text: 'a', final: true, failed: 0 },
    { ...st(1, 1, 'a', true), done: -1 }, { ...st(1, 1, 'a', true), done: '1' }, { ...st(1, 1, 'a', true), audio: 1 }, { ...st(1, 1, 'a', true), audio: 'no' },
  ];
  for (const raw of bad) assert.equal(readState(raw), null, JSON.stringify(raw));
});

test('状态中的结果：当前识别且处于语音输入时，半句和整句均交给键盘，整句标为说完，文字去除首尾空白；空半句照常发送，空整句视为无结果', () => {
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, ' 你 ', false), LIVE), [dictated('你')]);
  assert.deepEqual(r.read(st(2, 7, '你好？\n', true), LIVE), spoken('你好？'));
  assert.deepEqual(r.read(st(3, 7, '  ', false), LIVE), [dictated('')]);
  assert.deepEqual(r.read(st(4, 7, '', false), LIVE), [dictated('')]);
  assert.deepEqual(r.read(st(5, 7, ' \n ', true), LIVE), []);
  assert.deepEqual(r.read(st(6, 7, '', true), LIVE), []);
});

test('状态中的结果：更早的识别仅采用非空整句，以 insert 插入，不影响当前显示的半句；当前识别停止后仅采用非空整句，仍标为说完交给键盘', () => {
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
  assert.deepEqual(r.read(st(7, 7, '这一次的一句', true), stopped), spoken('这一次的一句'));
});

test('状态中的结果：编号低于 floor 或大于当前识别编号的均不采用，序号仍予记录', () => {
  const r = seen();
  assert.deepEqual(r.read(st(1, 4, '取消过的', true), LIVE), []);
  assert.deepEqual(r.read(st(2, 0, '没有编号的', true), LIVE), []);
  assert.deepEqual(r.read(st(3, 8, '还没开始的', true), LIVE), []);
  assert.deepEqual(r.read(st(4, 8, '还没开始的半句', false), LIVE), []);
  // 同一份状态再次到达时，不因条件变化而被采用
  assert.deepEqual(r.read(st(4, 8, '还没开始的半句', false), { ...LIVE, session: 8 }), []);
  assert.deepEqual(r.read(st(5, 5, '刚好在 floor 上', true), LIVE), [insert('刚好在 floor 上')]);
  // floor 高于当前识别编号(放弃之后、下一次开始之前)：均不采用
  const dropped = { ...LIVE, floor: 8, on: false };
  assert.deepEqual(r.read(st(6, 7, '取消的那一次', true), dropped), []);
});

test('状态中的结果：说完自动发送——采用的非空整句之后附加一次发送，半句、空整句、未采用的结果不发送', () => {
  const auto = { ...LIVE, autoSend: true };
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, '半句', false), auto), [dictated('半句')]);
  assert.deepEqual(r.read(st(2, 7, '一句。', true), auto), [...spoken('一句'), { kind: 'send' }]);
  assert.deepEqual(r.read(st(3, 7, '  ', true), auto), []);
  assert.deepEqual(r.read(st(4, 7, '', false), auto), [dictated('')]);
  assert.deepEqual(r.read(st(5, 6, '停下之后才出的', true), auto), [insert('停下之后才出的'), { kind: 'send' }]);
  assert.deepEqual(r.read(st(6, 6, '停下之后的半句', false), auto), []);
  assert.deepEqual(r.read(st(7, 4, 'floor 以下的', true), auto), []);
  assert.deepEqual(r.read(st(8, 7, '停下之后', true), { ...auto, on: false }), [...spoken('停下之后'), { kind: 'send' }]);
});

test('标点方式：智能只移除句末单个句号；完整只给说完且句末没有标点的一句补句号；空格代替断句的标点、数字和单词里的保留；不显示句末标点移除句末连续的标点', () => {
  const all = (text: string, final = true): string[] => MODES.map(mode => shape(text, mode, final).text);
  //                                              smart             full              space           bare
  assert.deepEqual(all('今天好累，明天再说。'), ['今天好累，明天再说', '今天好累，明天再说。', '今天好累 明天再说', '今天好累，明天再说']);
  assert.deepEqual(all('今天好累。明天再说'), ['今天好累。明天再说', '今天好累。明天再说。', '今天好累 明天再说', '今天好累。明天再说']);
  assert.deepEqual(all('真的吗？！'), ['真的吗？！', '真的吗？！', '真的吗', '真的吗']);
  assert.deepEqual(all('等等...'), ['等等...', '等等...', '等等', '等等']);
  assert.deepEqual(all('Hello, world.'), ['Hello, world', 'Hello, world.', 'Hello world', 'Hello, world']);
  assert.deepEqual(all('Hello world'), ['Hello world', 'Hello world.', 'Hello world', 'Hello world']);
  assert.deepEqual(all('3.5 米，10:30 到。'), ['3.5 米，10:30 到', '3.5 米，10:30 到。', '3.5 米 10:30 到', '3.5 米，10:30 到']);
  assert.deepEqual(all('안녕하세요'), ['안녕하세요', '안녕하세요.', '안녕하세요', '안녕하세요']);
  assert.deepEqual(all('。'), ['', '。', '', '']);
  assert.deepEqual(all(''), ['', '', '', '']);
  // 没说完的半句不补句号，其余相同
  assert.deepEqual(all('你好，世界', false), ['你好，世界', '你好，世界', '你好 世界', '你好，世界']);
  // 句末被移除的部分
  assert.deepEqual(MODES.map(mode => shape('好吗？', mode, true).cut), ['', '', ' ', '？']);
  assert.deepEqual(MODES.map(mode => shape('好。', mode, true).cut), ['。', '', ' ', '。']);
  assert.deepEqual(MODES.map(mode => shape('好', mode, true).cut), ['', '', '', '']);
});

test('键盘状态里光标之前的文字：不合约定、有选区或有输入中的内容时为 null', () => {
  const state = { text: '你好世界', caret: 2, selStart: 2, selEnd: 2, composition: '' };
  assert.equal(textBefore(state), '你好');
  for (const raw of [null, undefined, 'x', {}, { dictating: true }, { ...state, text: 5 }, { ...state, caret: -1 }, { ...state, selEnd: 4 }, { ...state, composition: 'ni' }]) {
    assert.equal(textBefore(raw), null, JSON.stringify(raw));
  }
});

test('状态中的结果：句末被移除的标点仅在输入框仍以该句结尾时补在下一句之前；自动发送、识别服务不可用之后不补；空半句不补', () => {
  const at = (before: string | null, more: Partial<Now> = {}): Now => ({ ...LIVE, before, ...more });
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, '第一句。', true), at('')), spoken('第一句'));
  assert.deepEqual(r.read(st(2, 7, '', false), at('第一句')), [dictated('')]);
  assert.deepEqual(r.read(st(3, 7, '第二', false), at('第一句')), [dictated('。第二')]);
  assert.deepEqual(r.read(st(4, 7, '第二', false), at(null)), [dictated('第二')]);
  assert.deepEqual(r.read(st(5, 7, '第二句', true), at('前面第一句')), spoken('。第二句'));
  // 第二句没有移除标点：之后不补
  assert.deepEqual(r.read(st(6, 7, '第三句。', true), at('前面第一句。第二句')), spoken('第三句'));
  assert.deepEqual(r.read(st(7, 6, '更早的一句', true), at('第三句')), [insert('。更早的一句')]);

  // 自动发送：每句各自发送，不补
  const auto = seen();
  assert.deepEqual(auto.read(st(1, 7, '第一句。', true), at('', { autoSend: true })), [...spoken('第一句'), { kind: 'send' }]);
  assert.deepEqual(auto.read(st(2, 7, '第二句。', true), at('第一句', { autoSend: true })), [...spoken('第二句'), { kind: 'send' }]);

  // 识别服务不可用之后不补
  const gone = seen();
  assert.deepEqual(gone.read(st(1, 7, '第一句。', true), at('')), spoken('第一句'));
  gone.read(null, at('第一句'));
  gone.read(EMPTY, at('第一句'));
  assert.deepEqual(gone.read(st(1, 7, '第二句', true), at('第一句')), spoken('第二句'));

  // 不显示句末标点：问号同样补回
  const bare = seen();
  assert.deepEqual(bare.read(st(1, 7, '好吗？', true), at('', { mode: 'bare' })), spoken('好吗'));
  assert.deepEqual(bare.read(st(2, 7, '好。', true), at('好吗', { mode: 'bare' })), spoken('？好'));
});

test('状态中的结果：首次读取的状态仅记录序号，不采用其结果；重复序号不采用', () => {
  const r = new Results();
  assert.deepEqual(r.read(st(5, 7, '加载之前就有的', true), LIVE), []);
  assert.deepEqual(r.read(st(5, 7, '加载之前就有的', true), LIVE), []);
  assert.deepEqual(r.read(st(6, 7, '新的', true), LIVE), spoken('新的'));
  // 名单重发：同一份、同一个序号换了内容的都不用
  assert.deepEqual(r.read(st(6, 7, '新的', true), LIVE), []);
  assert.deepEqual(r.read(st(6, 7, '别的', true), LIVE), []);
  assert.deepEqual(r.read(st(7, 7, '再一句', true), LIVE), spoken('再一句'));
});

test('状态中的结果：不在名单中、状态为 null 后重新计数——恢复后的首份状态仅记录序号，小于此前的序号正常采用', () => {
  const r = seen();
  assert.deepEqual(r.read(st(9, 7, '第九条', true), LIVE), [{ kind: 'warn', text: 'results skipped: seq 0 -> 9' }, ...spoken('第九条')]);
  for (const gone of [null, undefined]) {
    assert.deepEqual(r.read(gone, LIVE), []);
    // 恢复时附带的结果不采用
    assert.deepEqual(r.read(st(2, 7, '重新登记之前的', true), LIVE), []);
    assert.deepEqual(r.read(st(3, 7, '第三条', true), LIVE), spoken('第三条'));
    assert.deepEqual(r.read(null, LIVE), []);
    assert.deepEqual(r.read(null, LIVE), []);
    assert.deepEqual(r.read(EMPTY, LIVE), []);
    assert.deepEqual(r.read(st(1, 7, '第一条', true), LIVE), spoken('第一条'));
  }
});

test('状态中的结果：不符合约定的状态予以忽略，已记录的序号和首次状态标记保持不变', () => {
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, '一', true), LIVE), spoken('一'));
  for (const junk of ['x', 5, [], {}, { ...st(9, 7, '坏的', true), final: 'yes' }, { ...st(9, 7, '坏的', true), failed: -1 }]) {
    assert.deepEqual(r.read(junk, LIVE), []);
  }
  // 未归零：已采用的条目重复到达时不采用，后续条目正常处理
  assert.deepEqual(r.read(st(1, 7, '一', true), LIVE), []);
  assert.deepEqual(r.read(st(2, 7, '二', true), LIVE), spoken('二'));

  // 首次有效状态之前到达的无效状态不计为首次状态
  const fresh = new Results();
  assert.deepEqual(fresh.read({ seq: 'x' }, LIVE), []);
  assert.deepEqual(fresh.read(st(4, 7, '之前的', true), LIVE), []);
  assert.deepEqual(fresh.read(st(5, 7, '新的', true), LIVE), spoken('新的'));
});

test('状态中的结果：序号增量大于 1 时记录一条警告并照常采用结果，序号减小时记录一条警告且不采用；两类警告每次加载各仅记录一次', () => {
  const r = seen();
  assert.deepEqual(r.read(st(1, 7, '一', false), LIVE), [dictated('一')]);
  assert.deepEqual(r.read(st(3, 7, '三', false), LIVE), [{ kind: 'warn', text: 'results skipped: seq 1 -> 3' }, dictated('三')]);
  assert.deepEqual(r.read(st(6, 7, '六', false), LIVE), [dictated('六')]);
  assert.deepEqual(r.read(st(4, 7, '四', true), LIVE), [{ kind: 'warn', text: 'seq went back: 6 -> 4' }]);
  assert.deepEqual(r.read(st(5, 7, '五', true), LIVE), []);
  // 已记录的序号未随之减小
  assert.deepEqual(r.read(st(6, 7, '六', false), LIVE), []);
  assert.deepEqual(r.read(st(7, 7, '七', true), LIVE), spoken('七'));
  // 归零后恢复，警告同样不重复
  r.read(null, LIVE);
  r.read(EMPTY, LIVE);
  assert.deepEqual(r.read(st(5, 7, '五', true), LIVE), spoken('五'));
  assert.deepEqual(r.read(st(2, 7, '二', true), LIVE), []);
});

test('状态中的 failed：处于语音输入且等于当前识别编号时才有效，与序号无关，首次状态同样检查；排在该状态的结果之后', () => {
  const r = new Results();
  assert.deepEqual(r.read(st(4, 7, '之前的', true, 7), LIVE), [{ kind: 'failed' }]);
  // 未处于语音输入或属于其他识别的不计
  assert.deepEqual(r.read(st(4, 7, '之前的', true, 7), { ...LIVE, on: false }), []);
  assert.deepEqual(r.read(st(4, 7, '之前的', true, 6), LIVE), []);
  assert.deepEqual(r.read(st(4, 7, '之前的', true, 8), LIVE), []);
  // 序号重复或减小时同样检查
  assert.deepEqual(r.read(st(4, 6, '之前的', true, 7), LIVE), [{ kind: 'failed' }]);
  assert.deepEqual(r.read(st(2, 6, '变小的', true, 7), LIVE), [{ kind: 'warn', text: 'seq went back: 4 -> 2' }, { kind: 'failed' }]);
  assert.deepEqual(r.read(st(5, 7, '最后半句', false, 7), LIVE), [dictated('最后半句'), { kind: 'failed' }]);
  assert.deepEqual(r.read(EMPTY, LIVE), []);
});

// ---------- 主进程部分 ----------

// 发往键盘的调用：当前识别说完的一句
const said = (text: string): unknown[] => ['dictated', text, true];

// 已启用模拟时钟和定时器的测试
const timed = new WeakSet<TestContext>();

// 加载语音输入组件的主进程部分(加载时的毫秒时间为 LOADED_AT)：设置中选用的识别服务为 b.asr，config 中的值覆盖默认值；
// first 为加载时 b.asr 已发布的状态(不给 = 尚无生效的识别服务)。生效的识别服务由 set 更新、b.asr 的状态由 publish 更新(均模拟宿主调用回调)，
// 发往识别服务的调用记录在 calls 中(当时生效的识别服务、方法名、参数)；
// 发给远程服务 keyboard 的调用记在 tells 里，keyboard 给一份键盘状态并叫回调；组件对 dictation 的登记在 relay 中，activate 告知登记生效(为假：转为待命)，
// call 由 caller 发起一次调用，start、stop 由输入法组件发起；总线上发的记在 bus 里，deliver 像媒体页部分那样往总线发；
// osc 给一个 OSC 值，oscCount 为 OSC 的订阅数；unload 卸载组件
async function mount(t: TestContext, config: Record<string, unknown> = {}, first?: unknown) {
  if (!timed.has(t)) t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: LOADED_AT });
  timed.add(t);
  const { remote, calls, set } = fakeRemote<RecognizerState, RecognizerCalls>({ tell: () => undefined });
  if (first !== undefined) set('b.asr', first);
  const kb = fakeRemote<KeyboardState, KeyboardCalls>({ tell: (...call): void => { m.tells.push(call); } });
  kb.set('yanuo.ime');
  const relay = new ServedRelay('yanuo.asr');
  const listeners: [string, (data: unknown) => void][] = [];
  const oscListeners: [string, (value: OscArg) => void][] = [];
  const m = {
    set, relay, calls,
    bus: [] as [string, unknown][],
    logs: [] as string[],
    tells: [] as unknown[][],
    publish: (state: unknown): void => set('b.asr', state),
    keyboard: (state: Partial<KeyboardState> | null): void => kb.set('yanuo.ime', state),
    activate: (on: boolean): void => relay.activate('dictation', on),
    call: (caller: Caller, method: string, ...args: unknown[]): Promise<unknown> => relay.call('dictation', caller, method, ...args),
    start: (): void => { void m.call(CALLER, 'start'); },
    stop: (): void => { void m.call(CALLER, 'stop'); },
    deliver: (channel: string, data: unknown): void => { for (const [c, fn] of listeners) if (c === channel) fn(data); },
    frame: (): void => m.deliver(PCM, new ArrayBuffer(FRAME_BYTES)),
    osc: (address: string, value: OscArg): void => { for (const [a, fn] of [...oscListeners]) if (a === address) fn(value); },
    oscCount: (): number => oscListeners.length,
    // 清空已记录内容，继续观察后续事件
    clear: (): void => { for (const kept of [m.bus, m.logs, m.calls, m.tells]) kept.length = 0; },
  };
  const { unload } = await loadMain(t, asrPlugin, {
    id: 'yanuo.asr',
    config: configOf('components/asr', { provider: 'b.asr', followMute: false, ...config }),
    bus: {
      send: (channel, data) => { m.bus.push([channel, data]); },
      on: (channel, fn) => { listeners.push([channel, fn]); return () => undefined; },
    },
    relay: {
      use: (name, options) => {
        assert.equal(options, undefined);
        return name === 'recognizer' ? remote : name === 'keyboard' ? kb.remote : assert.fail(`use ${name}`);
      },
      serve: relay.serve,
    },
    log: (text, level = 'info') => { m.logs.push(level === 'info' ? text : `${level} ${text}`); },
  }, {
    owned: relay.owned,
    provided: {
      osc: {
        on: (address, fn) => {
          const entry: [string, (value: OscArg) => void] = [address, fn];
          oscListeners.push(entry);
          return () => { oscListeners.splice(oscListeners.indexOf(entry), 1); };
        },
      },
    },
  });
  await new Promise(resolve => setImmediate(resolve));   // 取用 osc 的部分在组件加载之后启动
  return Object.assign(m, { unload });
}

// 已连接识别服务 b.asr(其已发布一份无结果状态)的语音输入组件，登记已生效，日志已清空
async function ready(t: TestContext, config: Record<string, unknown> = {}) {
  const asr = await mount(t, config);
  asr.publish(EMPTY);
  asr.activate(true);
  assert.deepEqual(asr.logs, ['using b.asr']);
  asr.clear();
  return asr;
}

test('语音输入：选用的识别服务生效且可用时才登记为语音输入的提供方，未选择、不可用或生效的是其他识别服务时不登记', async t => {
  const none = await mount(t, { provider: '' });
  none.set('a.asr', EMPTY);
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual([none.relay.open, none.relay.published, none.logs], [[], [], ['warn no recognizer is selected']]);

  const asr = await mount(t);
  assert.deepEqual([asr.relay.open, asr.logs], [[], []]);
  asr.set('a.asr', EMPTY);
  asr.publish(null);
  assert.deepEqual(asr.relay.open, []);
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual(asr.logs, ['warn b.asr is not running']);
  asr.publish(EMPTY);
  assert.deepEqual([asr.relay.open, asr.relay.published, asr.relay.closed], [['dictation'], [['dictation', IDLE]], 0]);
  // 所选识别服务重复发布时不重新登记；其退出时撤销登记，恢复后重新登记
  asr.publish(st(1, 5, 'x', true));
  asr.publish(st(2, 5, 'y', true));
  assert.deepEqual([asr.relay.open.length, asr.relay.closed], [1, 0]);
  asr.set(null);
  assert.deepEqual([asr.relay.open.length, asr.relay.closed], [0, 1]);
  asr.publish(EMPTY);
  assert.deepEqual([asr.relay.open.length, asr.relay.published.length, asr.relay.closed], [1, 2, 1]);
  assert.deepEqual(asr.logs.slice(1), ['using b.asr', 'warn b.asr stopped', 'using b.asr']);
  // 未调用键盘和识别服务
  assert.deepEqual([asr.tells, asr.calls], [[], []]);

  // 加载时该服务已生效并已发布状态：立即登记
  const loaded = await mount(t, {}, EMPTY);
  assert.deepEqual([loaded.relay.open, loaded.logs], [['dictation'], ['using b.asr']]);
});

test('语音输入：开始时发送 begin 并开启麦克风，再次触发时关闭麦克风并发送 end；编号自加载时的毫秒时间起每次加 1；仅在语音输入期间传送音频帧', async t => {
  const asr = await ready(t);
  asr.frame();
  asr.stop();
  assert.deepEqual([asr.calls, asr.bus], [[], []]);

  asr.start();
  assert.deepEqual([asr.calls, asr.bus], [[['b.asr', 'begin', FIRST]], [[MIC, true]]]);
  asr.frame();
  // 视图仅取其覆盖的区段；非二进制数据予以丢弃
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
  // 按钮触发的开始、停止无需通知键盘
  assert.deepEqual([asr.tells, asr.logs], [[], []]);
});

test('语音输入：选用的识别服务不需要音频(audio 为假)——不开启麦克风、不传送音频帧，begin、end、cancel 和结果照常；媒体页部分报告加载完成时也不开启', async t => {
  const asr = await mount(t);
  const own = { ...EMPTY, audio: false };
  asr.publish(own);
  asr.clear();

  asr.start();
  asr.frame();
  asr.deliver(READY, undefined);
  assert.deepEqual([asr.calls, asr.bus], [[['b.asr', 'begin', FIRST]], []]);
  asr.stop();
  asr.publish({ ...own, seq: 1, session: FIRST, text: '停下之后的一句', final: true });
  assert.deepEqual([asr.calls.slice(1), asr.bus, asr.tells], [[['b.asr', 'end', FIRST]], [[MIC, false]], [said('停下之后的一句')]]);

  // 键盘没有状态了：取消这一次
  asr.clear();
  asr.start();
  asr.keyboard(null);
  assert.deepEqual([asr.calls, asr.bus], [[['b.asr', 'begin', FIRST + 1], ['b.asr', 'cancel', FIRST + 1]], [[MIC, false]]]);

  // 识别服务自行停止：通知键盘语音输入结束
  asr.keyboard({ dictating: false });
  asr.clear();
  asr.start();
  asr.publish({ ...own, seq: 1, session: FIRST, text: '停下之后的一句', final: true, failed: FIRST + 2 });
  assert.deepEqual([asr.bus, asr.tells, asr.logs], [[[MIC, false]], ENDED, ['warn b.asr stopped recognizing']]);

  // 其状态变为需要音频后，下一次识别开启麦克风
  asr.clear();
  asr.publish({ ...own, audio: true, seq: 1, session: FIRST, text: '停下之后的一句', final: true, failed: FIRST + 2 });
  asr.start();
  asr.frame();
  assert.deepEqual([asr.calls, asr.bus], [[['b.asr', 'begin', FIRST + 3], ['b.asr', 'audio', FIRST + 3, new Uint8Array(FRAME_BYTES)]], [[MIC, true]]]);
});

test('语音输入：所选识别服务的状态不符合约定时收到开始请求——记录一条警告，通知键盘语音输入结束，不发送 begin、不开启麦克风', async t => {
  const asr = await ready(t);
  asr.publish({ seq: 0, session: 0, text: '', final: false, failed: 0 });
  asr.clear();
  asr.start();
  asr.frame();
  assert.deepEqual([asr.tells, asr.calls, asr.bus], [ENDED, [], []]);
  assert.deepEqual(asr.logs, ['warn b.asr: the published state does not follow the recognizer contract']);
});

test('语音输入：加载时关闭一次麦克风；媒体页部分报告加载完成——语音输入期间开启麦克风，否则不作处理', async t => {
  const asr = await mount(t);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [], []]);
  asr.publish(EMPTY);
  asr.deliver(READY, undefined);
  assert.deepEqual(asr.bus, [[MIC, false]]);

  // 语音输入期间页面重载：仅开启麦克风，本次识别继续接收音频，不通知键盘和识别服务
  asr.start();
  asr.clear();
  asr.deliver(READY, undefined);
  asr.deliver(READY, undefined);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, true], [MIC, true]], [], []]);
  asr.frame();
  assert.deepEqual(asr.calls, [['b.asr', 'audio', FIRST, new Uint8Array(FRAME_BYTES)]]);

  // 说话结束、已放弃或识别服务自行停止后均不开启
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

test('语音输入：页面发的开始、停止不做', async t => {
  const asr = await ready(t);
  for (const page of [{ component: 'yanuo.shell-classic', where: 'panel' }, { component: '', where: 'media' }] as Caller[]) {
    await asr.call(page, 'start');
    await asr.call(page, 'stop');
  }
  assert.deepEqual([asr.calls, asr.bus, asr.tells], [[], [], []]);
});

test('语音输入：当前识别的半句和整句以 dictated 交给键盘；停止后产生的整句同样交给键盘，半句不采用；更早一次的整句以 insert 插入；低于 floor 或尚未开始的不采用', async t => {
  const asr = await ready(t);
  asr.start();
  asr.publish(st(1, FIRST, ' 你 ', false));
  asr.publish(st(2, FIRST, '你好。', true));
  asr.publish(st(3, FIRST, '  ', false));
  asr.publish(st(4, FIRST, ' ', true));
  assert.deepEqual(asr.tells, [['dictated', '你', false], said('你好'), ['dictated', '', false]]);

  asr.stop();
  asr.tells.length = 0;
  asr.publish(st(5, FIRST, '迟到的半句', false));
  asr.publish(st(6, FIRST, ' 迟到的一句 ', true));
  assert.deepEqual(asr.tells, [said('迟到的一句')]);

  // 随即再次开始：上一次的整句以 insert 插入，本次的以 dictated 交给键盘
  asr.start();
  asr.tells.length = 0;
  asr.publish(st(7, FIRST, '上一次的', true));
  asr.publish(st(8, FIRST + 1, '这一次的', true));
  asr.publish(st(9, FIRST + 2, '还没开始的', true));
  asr.publish(st(10, LOADED_AT, '加载之前的', true));
  asr.publish(st(11, 0, '没有编号的', true));
  assert.deepEqual(asr.tells, [['insert', '上一次的'], said('这一次的')]);
  assert.deepEqual(asr.logs, []);
});

test('语音输入：说完自动发送——每采用一句非空整句后随即发送；停止后产生的整句同样发送', async t => {
  const asr = await ready(t, { autoSend: true });
  const send = ['act', { kind: 'send' }];
  asr.start();
  asr.publish(st(1, FIRST, '半句', false));
  asr.publish(st(2, FIRST, '一句。', true));
  asr.publish(st(3, FIRST, ' ', true));
  asr.stop();
  asr.publish(st(4, FIRST, '半句', false));
  asr.publish(st(5, FIRST, '停下之后的一句', true));
  asr.publish(st(6, FIRST, '', true));
  assert.deepEqual(asr.tells, [['dictated', '半句', false], said('一句'), send, said('停下之后的一句'), send]);

  const plain = await ready(t);
  plain.start();
  plain.publish(st(1, FIRST, '一句。', true));
  plain.stop();
  plain.publish(st(2, FIRST, '又一句', true));
  assert.deepEqual(plain.tells, [said('一句'), said('又一句')]);
});

// 输入框里只有 text、光标在末尾、不在输入中的键盘状态
const box = (text: string, dictating = true) => ({ dictating, text, caret: text.length, selStart: text.length, selEnd: text.length, composition: '' });

test('语音输入：标点方式取自设置；输入框仍以上一句结尾时，上一句句末被移除的标点补在下一句和它的半句之前，输入框变化后不补', async t => {
  const asr = await ready(t);
  asr.start();
  asr.publish(st(1, FIRST, '今天好累。', true));
  asr.keyboard(box('今天好累'));
  asr.publish(st(2, FIRST, '明天', false));
  asr.publish(st(3, FIRST, '明天再说。', true));
  asr.keyboard(box('今天好累。明天再说'));
  asr.publish(st(4, FIRST, '真的吗？', true));
  // 输入框已被修改
  asr.keyboard(box('别的'));
  asr.publish(st(5, FIRST, '好。', true));
  assert.deepEqual(asr.tells, [said('今天好累'), ['dictated', '。明天', false], said('。明天再说'), said('。真的吗？'), said('好')]);

  const spaced = await ready(t, { punctuation: 'space' });
  spaced.start();
  spaced.publish(st(1, FIRST, '你好，世界。', true));
  spaced.keyboard(box('你好 世界'));
  spaced.publish(st(2, FIRST, '再见', true));
  assert.deepEqual(spaced.tells, [said('你好 世界'), said(' 再见')]);

  const full = await ready(t, { punctuation: 'full' });
  full.start();
  full.publish(st(1, FIRST, '你好', false));
  full.publish(st(2, FIRST, '你好', true));
  assert.deepEqual(full.tells, [['dictated', '你好', false], said('你好。')]);

  await assert.rejects(mount(t, { punctuation: 'none' }), /setting "punctuation"/);
});

test('语音输入：加载时所选识别服务已有的结果不采用；重复序号不采用；不符合约定的状态予以忽略；序号跳增、减小各记录一条警告', async t => {
  const asr = await mount(t, {}, st(8, FIRST, '加载之前的', true));
  assert.deepEqual(asr.tells, []);
  asr.clear();
  asr.start();
  // 加载时的状态视为首次状态：其后的下一条正常采用
  asr.publish(st(9, FIRST, '新的', true));
  asr.publish(st(9, FIRST, '新的', true));
  assert.deepEqual(asr.tells, [said('新的')]);

  for (const junk of ['x', 0, [], {}, { ...st(10, FIRST, '坏的', true), text: 5 }, { ...st(10, FIRST, '坏的', true), seq: -1 }]) asr.publish(junk);
  asr.publish(st(9, FIRST, '新的', true));
  assert.deepEqual([asr.tells.length, asr.relay.open.length, asr.logs], [1, 1, []]);
  asr.publish(st(12, FIRST, '跳过了两条', true));
  asr.publish(st(11, FIRST, '倒回去的', true));
  asr.publish(st(15, FIRST, '又跳了', true));
  asr.publish(st(13, FIRST, '又倒回去', true));
  assert.deepEqual(asr.tells.slice(1), [said('跳过了两条'), said('又跳了')]);
  assert.deepEqual(asr.logs, ['warn b.asr: results skipped: seq 9 -> 12', 'warn b.asr: seq went back: 12 -> 11']);
});

test('语音输入：所选识别服务停止——关闭麦克风、取消本次识别、撤销语音输入登记；其恢复后重新计数，恢复时附带的结果不采用', async t => {
  const asr = await ready(t);
  asr.start();
  asr.publish(st(6, FIRST, '第六条', true));
  asr.clear();

  // 重新登记但尚未发布
  asr.publish(null);
  assert.deepEqual([asr.bus, asr.calls, asr.relay.open.length, asr.logs], [[[MIC, false]], [['b.asr', 'cancel', FIRST]], 0, ['warn b.asr stopped']]);
  asr.frame();
  assert.equal(asr.calls.length, 1);
  // 恢复时附带上一次识别的结果
  asr.publish(st(2, FIRST, '回来时带着的', true));
  assert.deepEqual([asr.relay.open.length, asr.tells], [1, []]);
  // 上一次识别的结果低于 floor，之后产生的也不采用
  asr.publish(st(3, FIRST, '取消的那一次', true));
  assert.deepEqual(asr.tells, []);

  asr.clear();
  asr.start();
  assert.deepEqual(asr.calls, [['b.asr', 'begin', FIRST + 1]]);
  // 小于停止前记录的序号，正常采用
  asr.publish(st(4, FIRST + 1, '回来之后的', true));
  assert.deepEqual([asr.tells, asr.logs], [[said('回来之后的')], []]);
});

test('语音输入：语音输入期间改选其他识别服务——关闭麦克风、撤销登记，新生效的识别服务的结果不采用，也不向其发送音频', async t => {
  const asr = await ready(t);
  asr.start();
  asr.bus.length = 0;
  asr.set('a.asr', st(50, FIRST, '别家的', true));
  assert.deepEqual([asr.bus, asr.relay.open.length, asr.logs], [[[MIC, false]], 0, ['warn b.asr stopped']]);
  asr.calls.length = 0;
  asr.frame();
  asr.set('a.asr', st(51, FIRST, '别家的又一句', true));
  assert.deepEqual([asr.calls, asr.tells], [[], []]);
});

test('语音输入：识别服务自行停止(failed 为当前识别编号)——关闭麦克风、记录一条警告、通知键盘语音输入结束；属于其他识别或非语音输入期间的不计', async t => {
  const asr = await ready(t);
  asr.publish({ ...EMPTY, failed: FIRST });
  assert.deepEqual([asr.tells, asr.bus], [[], []]);
  asr.start();
  asr.publish(st(1, FIRST, '半句', false, LOADED_AT));
  asr.clear();

  asr.publish(st(1, FIRST, '半句', false, FIRST));
  assert.deepEqual([asr.bus, asr.logs, asr.tells, asr.calls], [[[MIC, false]], ['warn b.asr stopped recognizing'], ENDED, []]);
  // 此后的帧不再传送，同一份状态重复到达时不重复处理，停止时也不发送 end
  asr.frame();
  asr.publish(st(1, FIRST, '半句', false, FIRST));
  asr.stop();
  assert.deepEqual([asr.bus.length, asr.tells.length, asr.calls], [1, 2, []]);
  // 其后产生的整句仍正常插入
  asr.publish(st(2, FIRST, '最后一句', true, FIRST));
  assert.deepEqual(asr.tells.slice(2), [said('最后一句')]);

  // 未填写密钥等导致无法开始的情况：下一次仍可正常开始
  asr.clear();
  asr.start();
  asr.publish(st(2, FIRST, '最后一句', true, FIRST + 1));
  assert.deepEqual([asr.calls, asr.bus, asr.tells], [[['b.asr', 'begin', FIRST + 1]], [[MIC, true], [MIC, false]], ENDED]);
});

// 一帧 100 毫秒的音频：各采样的幅度为满幅的 amplitude 倍(方波)
function tone(amplitude: number): ArrayBuffer {
  const pcm = new Int16Array(FRAME_BYTES / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(amplitude * 0x7fff) * (i % 2 ? -1 : 1);
  return pcm.buffer;
}
const LOUD = tone(0.2);     // 有声音的一帧
const SILENT = tone(0);     // 没有声音的一帧

test('音量：均方根换成分贝后映射到 0–1，静音为 0，越响越大；界线以上的一帧算有声音', () => {
  const level = (amplitude: number): number => levelOf(new Uint8Array(tone(amplitude)));
  assert.deepEqual([level(0), levelOf(new Uint8Array(0)), levelOf(new Uint8Array(1))], [0, 0, 0]);
  assert.equal(level(1), 1);
  assert.ok(level(0.001) < SOUND_LEVEL && level(0.003) < SOUND_LEVEL, '底噪不算声音');
  assert.ok(level(0.02) > SOUND_LEVEL && level(0.2) > level(0.02), '说话算声音');
  // 视图仅取其自身范围
  const padded = new Uint8Array(FRAME_BYTES * 3);
  padded.set(new Uint8Array(LOUD), FRAME_BYTES);
  assert.equal(levelOf(padded.subarray(FRAME_BYTES, FRAME_BYTES * 2)), level(0.2));
  assert.deepEqual(AUTO_STOPS.map(autoStopMs), [null, 3000, 5000, 10000]);
});

test('没有声音的计时：满一半起给出倒计时，满时限时结束；有声音的一帧使计时归零', () => {
  const q = new Quiet(1000);
  const feed = (level: number, frames: number): boolean[] => Array.from({ length: frames }, () => q.frame(level, 100));
  assert.deepEqual([feed(0, 4), q.ending], [[false, false, false, false], null]);
  feed(0, 1);
  assert.deepEqual(q.ending, { left: 500, span: 500 });
  feed(0, 3);
  assert.deepEqual(q.ending, { left: 200, span: 500 });
  feed(1, 1);
  assert.equal(q.ending, null);
  assert.deepEqual(feed(0, 10), [false, false, false, false, false, false, false, false, false, true]);
  assert.deepEqual(q.ending, { left: 0, span: 500 });
});

test('语音输入：收音期间每帧发布音量，说话结束后音量归为 null；连续没有声音满自动结束的时间时按说话结束处理并通知键盘，满一半起发布倒计时', async t => {
  const asr = await ready(t);
  const voice = (): unknown => asr.relay.published.at(-1)?.[1];
  asr.start();
  asr.deliver(PCM, LOUD);
  assert.deepEqual(voice(), { waits: true, level: levelOf(new Uint8Array(LOUD)), ending: null });
  // 默认 3 秒：1.4 秒时尚无倒计时，1.5 秒起有
  for (let i = 0; i < 14; i++) asr.deliver(PCM, SILENT);
  assert.deepEqual(voice(), { waits: true, level: 0, ending: null });
  asr.deliver(PCM, SILENT);
  assert.deepEqual(voice(), { waits: true, level: 0, ending: { left: 1500, span: 1500 } });
  // 再有声音：倒计时取消，重新计时
  asr.deliver(PCM, LOUD);
  assert.deepEqual((voice() as { ending: unknown }).ending, null);
  asr.clear();
  for (let i = 0; i < 29; i++) asr.deliver(PCM, SILENT);
  assert.deepEqual([asr.tells, (voice() as { ending: unknown }).ending], [[], { left: 100, span: 1500 }]);
  asr.deliver(PCM, SILENT);
  assert.deepEqual([asr.tells, asr.bus, asr.calls.at(-1), asr.logs], [[['dictationEnded']], [[MIC, false]], ['b.asr', 'end', FIRST], ['no sound: stopped listening']]);
  assert.deepEqual(voice(), IDLE);
  // 结束之后的帧不再发布音量
  const published = asr.relay.published.length;
  asr.deliver(PCM, LOUD);
  assert.equal(asr.relay.published.length, published);
});

test('语音输入：按住开始的一次和设置为不自动结束时，没有声音也不结束', async t => {
  const held = await ready(t);
  await held.call(CALLER, 'start', true);
  for (let i = 0; i < 80; i++) held.deliver(PCM, SILENT);
  assert.deepEqual([held.tells, held.relay.published.at(-1)?.[1]], [[], { waits: true, level: 0, ending: null }]);
  held.stop();
  assert.deepEqual(held.calls.at(-1), ['b.asr', 'end', FIRST]);

  const off = await ready(t, { autoStop: 'off' });
  off.start();
  for (let i = 0; i < 150; i++) off.deliver(PCM, SILENT);
  assert.deepEqual([off.tells, off.bus], [[], [[MIC, true]]]);

  // 10 秒：9.9 秒时仍在收音
  const long = await ready(t, { autoStop: '10' });
  long.start();
  for (let i = 0; i < 99; i++) long.deliver(PCM, SILENT);
  assert.deepEqual(long.tells, []);
  long.deliver(PCM, SILENT);
  assert.deepEqual(long.tells, [['dictationEnded']]);
});

test('语音输入：说话结束后，这一次的结果出完(done)或失败(failed)时告知键盘一次；其他识别的编号、再次开始之后的不告知', async t => {
  const asr = await ready(t);
  asr.start();
  asr.stop();
  asr.publish(st(1, FIRST, '停下之后的一句', true));
  asr.publish(st(1, FIRST, '停下之后的一句', true, 0, LOADED_AT));
  assert.deepEqual(asr.tells, [said('停下之后的一句')]);
  asr.publish(st(1, FIRST, '停下之后的一句', true, 0, FIRST));
  asr.publish(st(1, FIRST, '停下之后的一句', true, 0, FIRST));
  assert.deepEqual(asr.tells.slice(1), [['dictationSettled']]);

  // 等待结果时识别失败
  asr.clear();
  asr.start();
  asr.stop();
  asr.publish(st(1, FIRST, '停下之后的一句', true, FIRST + 1, FIRST));
  assert.deepEqual(asr.tells, [['dictationSettled']]);

  // 等待结果期间再次开始：前一次出完时不告知，由新的一次告知
  asr.clear();
  asr.start();
  asr.stop();
  asr.start();
  asr.publish(st(1, FIRST, '停下之后的一句', true, FIRST + 1, FIRST + 2));
  assert.deepEqual(asr.tells, []);
  asr.stop();
  asr.publish(st(1, FIRST, '停下之后的一句', true, FIRST + 1, FIRST + 3));
  assert.deepEqual(asr.tells, [['dictationSettled']]);
});

test('语音输入：麦克风无法打开——记录错误，语音输入期间关闭麦克风、发送 end 并通知键盘语音输入结束', async t => {
  const asr = await ready(t);
  asr.deliver(MIC_ERROR, 'early');
  assert.deepEqual([asr.logs, asr.bus, asr.calls, asr.tells], [['error cannot open microphone: early'], [], [], []]);
  asr.start();
  asr.clear();
  asr.deliver(MIC_ERROR, 'Permission denied');
  asr.deliver(MIC_ERROR, 'again');
  assert.deepEqual(asr.logs, ['error cannot open microphone: Permission denied', 'error cannot open microphone: again']);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [['b.asr', 'end', FIRST]], [['dictationEnded']]]);
});

test('语音输入：键盘状态消失(输入法组件停用或停止运行)——关闭麦克风、取消本次识别，其结果此后不采用；说完后等待结果的一次同样取消，没有未放弃的识别时不发送取消', async t => {
  const asr = await ready(t);
  asr.start();
  asr.keyboard({ dictating: true });
  asr.keyboard({ dictating: true });
  asr.clear();
  asr.keyboard(null);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [['b.asr', 'cancel', FIRST]], []]);
  asr.frame();
  asr.publish(st(1, FIRST, '取消的那一次', true));
  assert.deepEqual([asr.calls.length, asr.tells, asr.relay.open.length], [1, [], 1]);

  // 已停止且结果尚未产生：键盘状态消失后，该次识别同样取消，结果不采用；键盘状态再次为空时没有可取消的
  asr.start();
  asr.stop();
  asr.clear();
  asr.keyboard(null);
  asr.keyboard(null);
  assert.deepEqual([asr.bus, asr.calls], [[[MIC, false], [MIC, false]], [['b.asr', 'cancel', FIRST + 1]]]);
  asr.publish(st(2, FIRST + 1, '键盘没了之后才出的', true));
  // 等待结果的那一次被取消：告知一次结果已到齐，取消的结果不采用
  assert.deepEqual(asr.tells, [['dictationSettled']]);
  // 键盘恢复后，下一次识别正常进行
  asr.keyboard({ dictating: false });
  asr.start();
  asr.publish(st(3, FIRST + 2, '新的', true));
  assert.deepEqual(asr.tells.slice(1), [said('新的')]);
});

test('语音输入：语音输入期间键盘状态显示未处于语音输入——按说话结束处理(关闭麦克风、发送 end)，继续等待结果；键盘状态显示处于语音输入而本组件未处于语音输入时不作处理', async t => {
  const asr = await ready(t);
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
  assert.deepEqual(asr.tells, [said('说完的')]);
});

test('语音输入：语音输入的登记转为待命——关闭麦克风、取消本次识别；组件卸载时同理', async t => {
  const asr = await ready(t);
  asr.start();
  asr.clear();
  asr.activate(false);
  assert.deepEqual([asr.bus, asr.calls, asr.tells], [[[MIC, false]], [['b.asr', 'cancel', FIRST]], []]);
  asr.publish(st(1, FIRST, '取消的那一次', true));
  assert.deepEqual(asr.tells, []);

  const gone = await ready(t);
  gone.start();
  gone.frame();
  gone.clear();
  await gone.unload();
  assert.deepEqual([gone.bus, gone.calls, gone.tells], [[[MIC, false]], [['b.asr', 'cancel', FIRST]], []]);

  // 没在语音输入时卸载：只关麦克风
  const idle = await ready(t);
  await idle.unload();
  assert.deepEqual([idle.bus, idle.calls], [[[MIC, false]], []]);
});

test('语音输入：跟随 VRChat 静音键——取消静音时若未处于语音输入则开始，静音时若处于语音输入则停止；键盘无状态、语音输入登记未生效或已撤销时不作处理', async t => {
  const toggle = ['act', { kind: 'dictate' }];
  const asr = await ready(t, { followMute: true });
  asr.osc(MUTE, false);
  assert.deepEqual(asr.tells, []);

  asr.keyboard({ dictating: false });
  asr.activate(false);
  asr.osc(MUTE, false);
  assert.deepEqual(asr.tells, []);
  asr.activate(true);
  asr.osc(MUTE, true);
  asr.osc('/avatar/parameters/Other', false);
  assert.deepEqual(asr.tells, []);
  asr.osc(MUTE, false);
  assert.deepEqual(asr.tells, [toggle]);

  asr.keyboard({ dictating: true });
  asr.osc(MUTE, 0);
  assert.deepEqual(asr.tells, [toggle]);
  asr.osc(MUTE, 1);
  asr.osc(MUTE, true);
  assert.deepEqual(asr.tells, [toggle, toggle, toggle]);

  // 所选识别服务退出、登记撤销：不作处理；恢复并重新登记、登记生效后正常处理
  asr.set(null);
  asr.osc(MUTE, true);
  assert.deepEqual(asr.tells, [toggle, toggle, toggle]);
  asr.publish(EMPTY);
  asr.osc(MUTE, true);
  assert.equal(asr.tells.length, 3);
  asr.activate(true);
  asr.osc(MUTE, true);
  assert.equal(asr.tells.length, 4);

  await asr.unload();
  assert.equal(asr.oscCount(), 0);

  // 从未可用的不作处理；未启用跟随静音键时不订阅 OSC
  const waiting = await mount(t, { followMute: true });
  waiting.keyboard({ dictating: false });
  assert.equal(waiting.oscCount(), 1);
  waiting.osc(MUTE, false);
  assert.deepEqual(waiting.tells, []);
  const off = await mount(t, { followMute: false });
  assert.equal(off.oscCount(), 0);
});
