import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ImePack, KeyboardAction, MainContext, PadInput, PadKey } from '@konkon-lab/foxpanel-sdk';
import { T9_KEYS } from '../components/_shared/t9-keys.ts';
import { SHOWN } from '../components/pad-input/src/channels.ts';
import { langStep, type LangState } from '../components/pad-input/src/lang.ts';
import padMain from '../components/pad-input/src/main.ts';
import { FLOW, keyRows, padInput, platesOf, sceneOf, t9Of, wheelOf, type Flow, type KbView } from '../components/pad-input/src/flow.ts';
import { hostOf, NO_HOST, readHost } from '../components/pad-input/src/state.ts';
import type { WheelSlot } from '../components/pad-input/src/view.ts';
import { parseManifest } from '../src/shared/manifest.ts';

const IDLE: KbView = { ready: true, composition: '', candidates: [], more: false, text: '' };
// 正在拼写 jin，候选由 words 给出，index 从 0 开始
const typing = (words: readonly string[], more = false, composition = 'jin'): KbView => (
  { ready: true, composition, candidates: words.map((text, index) => ({ index, text })), more, text: '大家好，' }
);
const WORDS = ['今天', '今', '进', '近', '金', '尽', '仅', '林', '临', '琳', '紧', '斤', '津', '锦', '晋', '筋'];

const key = (hand: 'left' | 'right', k: PadKey, down = true): PadInput => ({ kind: 'key', hand, key: k, down });
const tilt = (slot: number | null): PadInput => ({ kind: 'tilt', slot });
// 依次处理一组事件，返回最终状态和发给输入法的全部操作
function run(kb: KbView, events: readonly PadInput[], flow: Flow = FLOW): { flow: Flow; acts: KeyboardAction[] } {
  const acts: KeyboardAction[] = [];
  let f = flow;
  for (const e of events) {
    const step = padInput(f, kb, e);
    f = step.flow;
    acts.push(...step.acts);
  }
  return { flow: f, acts };
}
// 轮盘的文字表示：功能格写作 [词]，空格子写作 _
const say = (slots: readonly WheelSlot[]): string[] => slots.map(s => s.word ? `[${s.word}]` : s.text ?? '_');

test('轮盘：未拼字时为常用标点、发送(正下方)、空格和 123', () => {
  assert.deepEqual(say(wheelOf(FLOW, IDLE)), ['，', '。', '？', '！', '[send]', '～', '[space]', '[digits]']);
});

test('轮盘：拼字时第一批为 7 个候选，左上为「更多」；之后每批 6 个，正左为「返回」；最后一批不足的格为空，没有更多候选时左上为空', () => {
  const kb = typing(WORDS);
  assert.deepEqual(say(wheelOf(FLOW, kb)), ['今天', '今', '进', '近', '金', '尽', '仅', '[more]']);
  assert.deepEqual(say(wheelOf({ ...FLOW, batch: 1 }, kb)), ['林', '临', '琳', '紧', '斤', '津', '[back]', '[more]']);
  assert.deepEqual(say(wheelOf({ ...FLOW, batch: 2 }, kb)), ['锦', '晋', '筋', '_', '_', '_', '[back]', '_']);
  assert.deepEqual(say(wheelOf({ ...FLOW, batch: 2 }, typing(WORDS, true))).at(-1), '[more]');
  assert.deepEqual(say(wheelOf(FLOW, typing(['今天', '今']))), ['今天', '今', '_', '_', '_', '_', '_', '_']);
});

test('轮盘：数字页为 1、0、.、:、发送、-、空格和「拼音」，拼字时相同', () => {
  const digits = { ...FLOW, digits: true };
  assert.deepEqual(say(wheelOf(digits, IDLE)), ['1', '0', '.', ':', '[send]', '-', '[space]', '[pinyin]']);
  assert.deepEqual(say(wheelOf(digits, typing(WORDS))), say(wheelOf(digits, IDLE)));
});

test('按键：输入按键牌上标示的内容，八个键对应九宫格的八组字母；按下时发送，松开时不发送；按下右摇杆删除一个字符，左摇杆不处理', () => {
  const pressed = (['trigger', 'high', 'low', 'grip'] as const).flatMap(k => [key('left', k), key('left', k, false), key('right', k), key('right', k, false)]);
  const codes = run(IDLE, pressed).acts.map(a => (a.kind === 'key' ? a.code : a.kind));
  assert.deepEqual(codes, ['KeyG', 'KeyM', 'KeyA', 'KeyT', 'KeyD', 'KeyW', 'KeyJ', 'KeyP']);
  assert.deepEqual(run(IDLE, [key('right', 'stick'), key('left', 'stick')]).acts, [{ kind: 'key', code: 'Backspace', shift: false }]);
});

test('按键：数字页插入按键牌上的数字，排列与手机九宫格一致', () => {
  const digits = { ...FLOW, digits: true };
  const texts = run(IDLE, [key('left', 'high'), key('left', 'trigger'), key('right', 'low'), key('right', 'grip')], digits).acts;
  assert.deepEqual(texts, ['2', '4', '9', '7'].map(text => ({ kind: 'text', text })));
});

test('按键：按下的行高亮，松开后恢复；数字页的按键牌显示数字', () => {
  const held = run(IDLE, [key('left', 'trigger'), key('right', 'low')]).flow;
  const rows = platesOf(held);
  assert.deepEqual(rows.map(side => side.map(r => `${r.key} ${r.text}${r.down ? ' *' : ''}`)), [
    ['trigger GHI *', 'Y ABC', 'X DEF', 'grip JKL'],
    ['trigger MNO', 'B TUV', 'A WXYZ *', 'grip PQRS'],
  ]);
  assert.deepEqual(platesOf(run(IDLE, [key('left', 'trigger'), key('left', 'trigger', false)]).flow)[0][0]?.down, false);
  assert.deepEqual(platesOf({ ...FLOW, digits: true }).map(side => side.map(r => r.text)), [['4', '2', '3', '5'], ['6', '8', '9', '7']]);
});

test('按键：Index 手柄双手的面键均为 B、A；对照表与按键牌使用同一份数据', () => {
  assert.deepEqual(keyRows('left', 'index').map(r => r.label), ['trigger', 'B', 'A', 'grip']);
  assert.deepEqual(keyRows('left', 'touch').map(r => r.label), ['trigger', 'Y', 'X', 'grip']);
  assert.deepEqual(keyRows('right', null).map(r => `${r.label} ${r.text} ${r.digit}`), ['trigger MNO 6', 'B TUV 8', 'A WXYZ 9', 'grip PQRS 7']);
  assert.deepEqual(platesOf(FLOW, 'index')[0].map(r => r.key), ['trigger', 'B', 'A', 'grip']);
});

test('显示方的状态：panels 的状态收窄为是否已连接和手柄的种类；无法识别的种类为 null，没有状态时视为未连接', () => {
  assert.deepEqual(hostOf({ connected: true, controller: 'vive', panels: [] }), { connected: true, controller: 'vive' });
  assert.deepEqual([hostOf(null), hostOf({ connected: 1, controller: 'gamepad' })], [NO_HOST, NO_HOST]);
  assert.deepEqual([readHost({ connected: false, controller: 'index' }), readHost({ controller: 'index' }), readHost('x')], [{ connected: false, controller: 'index' }, null, null]);
});

test('右摇杆：推向一格时仅选中(输入栏预览)，回中时确认；保持推动时可切换到其他格；推向空格子时忽略', () => {
  const kb = typing(WORDS);
  const pushed = run(kb, [tilt(1)]);
  assert.deepEqual([pushed.flow.hit, pushed.acts], [1, []]);
  const scene = sceneOf(pushed.flow, kb, true, true);
  assert.deepEqual([scene.hit, scene.preview, scene.middle, scene.text], [1, '今', 'jin', '大家好，']);
  assert.deepEqual(run(kb, [tilt(1), tilt(2), tilt(null)]).acts, [{ kind: 'select', index: 2 }]);
  const empty = typing(['今天', '今']);
  assert.deepEqual(run(empty, [tilt(3)]).flow.hit, null);
  assert.deepEqual(run(empty, [tilt(3), tilt(null)]).acts, []);
});

test('候选：「更多」「返回」切换批次，选中候选、输入或删除字母后回到第一批；选择第二批的候选时返回其自身的 index', () => {
  const kb = typing(WORDS);
  const more = run(kb, [tilt(7), tilt(null)]).flow;
  assert.equal(more.batch, 1);
  assert.deepEqual(run(kb, [tilt(2), tilt(null)], more), { flow: { ...more, batch: 0 }, acts: [{ kind: 'select', index: 9 }] });
  assert.equal(run(kb, [tilt(6), tilt(null)], more).flow.batch, 0);
  assert.equal(run(kb, [key('left', 'high')], more).flow.batch, 0);
  assert.equal(run(kb, [key('right', 'stick')], more).flow.batch, 0);
});

test('未拼字时：标点直接插入，空格插入空格，发送；123 切换到数字页，「拼音」切换回字母页', () => {
  assert.deepEqual(run(IDLE, [tilt(0), tilt(null), tilt(3), tilt(null), tilt(6), tilt(null), tilt(4), tilt(null)]).acts, [
    { kind: 'text', text: '，' }, { kind: 'text', text: '！' }, { kind: 'text', text: ' ' }, { kind: 'send' },
  ]);
  const digits = run(IDLE, [tilt(7), tilt(null)]).flow;
  assert.equal(digits.digits, true);
  assert.deepEqual(run(IDLE, [tilt(1), tilt(null), tilt(2), tilt(null)], digits).acts, [{ kind: 'text', text: '0' }, { kind: 'text', text: '.' }]);
  assert.equal(run(IDLE, [tilt(7), tilt(null)], digits).flow.digits, false);
  // 选中标点时输入栏不显示预览
  assert.equal(sceneOf(run(IDLE, [tilt(0)]).flow, IDLE, true, true).preview, '');
});

test('画面：没有启用九宫格语言或输入法未就绪时输入栏显示提示；关闭按键提示时不显示按键牌', () => {
  assert.deepEqual([sceneOf(FLOW, IDLE, true, false).notice, sceneOf(FLOW, { ...IDLE, ready: false }, true, true).notice, sceneOf(FLOW, IDLE, true, true).notice], ['noT9', 'notReady', null]);
  assert.equal(sceneOf(FLOW, IDLE, false, true).hints, false);
});

// 一种语言：所用的布局名、rime 方案
const pack = (id: string, layoutName: string, schema = 'clover'): ImePack => ({
  id, name: id, layout: `${layoutName}.a`, layoutName, short: id, lang: 'zh-Hans', modes: [{ id: '', label: id }], engine: 'rime', schema, enter: 'rime', latin: false,
});

test('语言：进入时切换到九宫格语言，退出时切回；已是九宫格语言、没有启用九宫格语言时不切换', () => {
  const packs = [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS)];
  const idle: LangState = { shown: false, entered: false, kept: null };
  const entered = langStep({ ...idle, shown: true }, { lang: 'a.zh', packs });
  assert.deepEqual(entered, { state: { shown: true, entered: true, kept: 'a.zh' }, lang: 'a.t9' });
  // 语言切换后的状态通知不再引起切换
  assert.deepEqual(langStep(entered.state, { lang: 'a.t9', packs }), { state: entered.state, lang: null });
  assert.deepEqual(langStep({ ...entered.state, shown: false }, { lang: 'a.t9', packs }), { state: idle, lang: 'a.zh' });
  // 期间已换成别的语言、原来的语言已停用：不切回
  assert.deepEqual(langStep({ ...entered.state, shown: false }, { lang: 'a.en', packs }), { state: idle, lang: null });
  assert.deepEqual(langStep({ ...entered.state, shown: false }, { lang: 'a.t9', packs: packs.slice(1) }), { state: idle, lang: null });
  assert.equal(langStep({ ...idle, shown: true }, { lang: 'a.t9', packs }).lang, null);
  assert.deepEqual(langStep({ ...idle, shown: true }, { lang: 'a.zh', packs: packs.slice(0, 1) }), { state: { ...idle, shown: true }, lang: null });
});

test('语言：九宫格语言有几种时，当前已是其中一种则不切换，否则切换到第一种；期间换成另一种九宫格语言，退出时仍切回', () => {
  const packs = [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS), pack('b.t9', T9_KEYS)];
  const idle: LangState = { shown: false, entered: false, kept: null };
  assert.deepEqual(langStep({ ...idle, shown: true }, { lang: 'b.t9', packs }), { state: { shown: true, entered: true, kept: null }, lang: null });
  const entered = langStep({ ...idle, shown: true }, { lang: 'a.zh', packs });
  assert.deepEqual([entered.lang, entered.state.kept], ['a.t9', 'a.zh']);
  assert.deepEqual(langStep({ ...entered.state, shown: false }, { lang: 'b.t9', packs }), { state: idle, lang: 'a.zh' });
});

test('语言：键盘状态未就绪时保留待切回的语言；重新加载后仍处于手柄输入时不覆盖它', () => {
  const packs = [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS)];
  const saved: LangState = { shown: false, entered: false, kept: 'a.zh' };
  for (const kb of [null, { lang: '', packs: [] }]) assert.deepEqual(langStep(saved, kb), { state: saved, lang: null });
  const again = langStep({ ...saved, shown: true }, { lang: 'a.t9', packs });
  assert.deepEqual(again, { state: { shown: true, entered: true, kept: 'a.zh' }, lang: null });
  assert.equal(langStep({ ...again.state, shown: false }, { lang: 'a.t9', packs }).lang, 'a.zh');
});

test('主进程部分：按面板的显示状态切换语言，待切回的语言保存在组件数据中；重新加载后仍可切回', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const packs = [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS)];
  const data =new Map<string, unknown>();
  const acts: unknown[] = [];
  const published: unknown[] = [];   // 经 ctx.state 发布的显示方状态
  const state = { lang: 'a.zh', packs };
  const load = async (): Promise<(on: boolean) => void> => {
    const listeners = new Map<string, (v: unknown) => void>();
    const watchers: (() => void)[] = [];
    const keyboard = {
      state, watch: (fn: () => void) => { watchers.push(fn); },
      tell: (_: string, a: { lang: string }) => {
        acts.push(a);
        state.lang = a.lang;
        for (const fn of watchers) fn();
      },
    };
    padMain.apply({
      relay: { use: (name: string) => (name === 'keyboard' ? keyboard : { state: null, watch() { /* 没有显示方 */ }, tell() { /* 没有显示方 */ } }) },
      bus: { on: (channel: string, fn: (v: unknown) => void) => { listeners.set(channel, fn); }, send() { /* 页面不在测试范围内 */ } },
      state: { set: (v: unknown) => { published.push(v); } },
      storage: { get: async (k: string) => data.get(k) ?? null, set: async (k: string, v: unknown) => { data.set(k, v); }, delete: async (k: string) => { data.delete(k); } },
      log: (text: string) => assert.fail(text),
      effect: (fn: () => unknown) => { fn(); },
    } as unknown as MainContext);
    await new Promise(resolve => { setImmediate(resolve); });
    return on => listeners.get(SHOWN)?.(on);
  };
  const first = await load();
  assert.deepEqual(published, [hostOf(null)]);
  first(true);
  assert.deepEqual([acts, [...data.values()]], [[{ kind: 'lang', lang: 'a.t9' }], ['a.zh']]);
  // 手柄输入期间主进程部分重新加载：页面答复之前不切换，答复后仍为手柄输入，退出时切回
  const again = await load();
  assert.equal(state.lang, 'a.t9');
  again(true);
  assert.deepEqual([state.lang, acts.length], ['a.t9', 1]);
  again(false);
  assert.deepEqual([state.lang, data.size], ['a.zh', 0]);
  // 手柄输入期间程序退出，再次启动且没有页面答复
  again(true);
  await load();
  t.mock.timers.tick(2999);
  assert.equal(state.lang, 'a.t9');
  t.mock.timers.tick(1);
  assert.deepEqual([state.lang, data.size], ['a.zh', 0]);
});

test('九宫格语言：按布局名 t9-keys 查找，与 rime 方案和输入引擎无关；当前语言是其中一种时为它，否则为第一种；一种都没有时为 null', () => {
  const outside: ImePack = { id: 'x.engine:nine', name: '九', layout: 'a.nine', layoutName: T9_KEYS, short: '九', lang: 'zh-Hans', modes: [{ id: 'default', label: '九' }], engine: 'external' };
  const packs = [pack('a.zh', 'full-keys', 't9_pinyin'), pack('a.t9', T9_KEYS), outside];
  assert.deepEqual(['a.zh', 'a.t9', outside.id, ''].map(lang => t9Of(packs, lang)?.id), ['a.t9', 'a.t9', outside.id, 'a.t9']);
  assert.equal(t9Of(packs.slice(0, 1), 'a.zh'), null);
});

test('清单：手柄输入面板切分为输入栏(跟随头显)、左手按键牌、右手按键牌和轮盘(均跟随右手)四块，各块的范围与画面中的位置一致；安装后默认停用', () => {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'pad-input', 'component.json'), 'utf8')));
  if (!r.ok) assert.fail(r.errors.join('；'));
  const { panel, enabled, requires, main, window } = r.manifest;
  assert.deepEqual([enabled, requires, main, window, panel?.width, panel?.height, panel?.focusable], [false, { keyboard: {}, [T9_KEYS]: {}, panels: { optional: true }, components: { optional: true } },'main.js', 'window.js', 600, 340, false]);
  assert.deepEqual(panel?.pieces.map(p => [p.anchor, p.rect]), [
    ['head', [0, 280, 416, 60]], ['left', [0, 0, 160, 230]], ['right', [160, 0, 160, 230]], ['right', [320, 0, 280, 280]],
  ]);
});
