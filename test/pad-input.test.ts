import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ImePack, KeyboardAction, PadInput, PadKey } from '@konkon-lab/foxpanel-sdk';
import { T9_KEYS } from '../components/_shared/t9-keys.ts';
import { langStep, type LangState } from '../components/pad-input/src/lang.ts';
import padMain from '../components/pad-input/src/main.ts';
import { FLOW, keyRows, padInput, platesOf, sceneOf, t9Of, wheelOf, type Flow, type KbView } from '../components/pad-input/src/flow.ts';
import { hostOf, inPad, NO_HOST, readHost } from '../components/pad-input/src/state.ts';
import type { KeyLabel, WheelSlot } from '../components/pad-input/src/view.ts';
import { Owned } from '../src/component-host/owned.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { loadMain, type LoadedComponent } from './component-context.ts';

const IDLE: KbView = { status: 'ready', composition: '', candidates: [], more: false, text: '' };
// 正在拼写 jin，候选由 words 给出，index 从 0 开始
const typing = (words: readonly string[], more = false, composition = 'jin'): KbView => (
  { status: 'ready', composition, candidates: words.map((text, index) => ({ index, text })), more, text: '大家好，' }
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
const say = (slots: readonly WheelSlot[]): string[] => slots.map(s => (s === null ? '_' : 'word' in s ? `[${s.word}]` : s.text));
// 键的名称的文字表示
const name = (label: KeyLabel): string => ('word' in label ? label.word : label.text);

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
  assert.deepEqual(rows.map(side => side.map(r => `${name(r.key)} ${r.text}${r.down ? ' *' : ''}`)), [
    ['trigger GHI *', 'Y ABC', 'X DEF', 'grip JKL'],
    ['trigger MNO', 'B TUV', 'A WXYZ *', 'grip PQRS'],
  ]);
  assert.deepEqual(platesOf(run(IDLE, [key('left', 'trigger'), key('left', 'trigger', false)]).flow)[0][0]?.down, false);
  assert.deepEqual(platesOf({ ...FLOW, digits: true }).map(side => side.map(r => r.text)), [['4', '2', '3', '5'], ['6', '8', '9', '7']]);
});

test('按键：Index 手柄双手的面键均为 B、A；对照表与按键牌使用同一份数据', () => {
  assert.deepEqual(keyRows('left', 'index').map(r => r.label), [{ word: 'trigger' }, { text: 'B' }, { text: 'A' }, { word: 'grip' }]);
  assert.deepEqual(keyRows('left', 'touch').map(r => name(r.label)), ['trigger', 'Y', 'X', 'grip']);
  assert.deepEqual(keyRows('right', null).map(r => `${name(r.label)} ${r.text} ${r.digit}`), ['trigger MNO 6', 'B TUV 8', 'A WXYZ 9', 'grip PQRS 7']);
  assert.deepEqual(platesOf(FLOW, 'index')[0].map(r => name(r.key)), ['trigger', 'B', 'A', 'grip']);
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
  const noticeOf = (status: KbView['status'], t9: boolean): string | null => sceneOf(FLOW, { ...IDLE, status }, true, t9).notice;
  assert.deepEqual([noticeOf('failed', false), noticeOf('deploying', true), noticeOf('failed', true), noticeOf('ready', true)], ['noT9', 'notReady', 'failed', null]);
  assert.equal(sceneOf(FLOW, IDLE, false, true).hints, false);
});

// 一种语言：所用的布局名、rime 方案
const pack = (id: string, layoutName: string, schema = 'clover'): ImePack => ({
  id, name: id, layout: `${layoutName}.a`, layoutName, short: id, lang: 'zh-Hans', modes: [{ id: '', label: id, key: '', lang: 'zh-Hans' }], engine: 'rime', schema, enter: 'rime', latin: false,
});

test('语言：进入时切换到九宫格语言，退出时切回；已是九宫格语言、没有启用九宫格语言时不切换', () => {
  const packs = [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS)];
  const idle: LangState = { entered: false, kept: null };
  const entered = langStep(idle, true, { lang: 'a.zh', packs });
  assert.deepEqual(entered, { state: { entered: true, kept: 'a.zh' }, lang: 'a.t9' });
  // 语言切换后的状态通知不再引起切换
  assert.deepEqual(langStep(entered.state, true, { lang: 'a.t9', packs }), { state: entered.state, lang: null });
  assert.deepEqual(langStep(entered.state, false, { lang: 'a.t9', packs }), { state: idle, lang: 'a.zh' });
  // 期间已换成别的语言：不切回
  assert.deepEqual(langStep(entered.state, false, { lang: 'a.en', packs }), { state: idle, lang: null });
  assert.equal(langStep(idle, true, { lang: 'a.t9', packs }).lang, null);
  assert.deepEqual(langStep(idle, true, { lang: 'a.zh', packs: packs.slice(0, 1) }), { state: idle, lang: null });
});

test('语言：九宫格语言有几种时，当前已是其中一种则不切换，否则切换到第一种；期间换成另一种九宫格语言，退出时仍切回', () => {
  const packs = [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS), pack('b.t9', T9_KEYS)];
  const idle: LangState = { entered: false, kept: null };
  assert.deepEqual(langStep(idle, true, { lang: 'b.t9', packs }), { state: { entered: true, kept: null }, lang: null });
  const entered = langStep(idle, true, { lang: 'a.zh', packs });
  assert.deepEqual([entered.lang, entered.state.kept], ['a.t9', 'a.zh']);
  assert.deepEqual(langStep(entered.state, false, { lang: 'b.t9', packs }), { state: idle, lang: 'a.zh' });
});

test('语言：键盘状态未就绪时保留待切回的语言；重新加载后仍处于手柄输入时不覆盖它', () => {
  const packs = [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS)];
  const saved: LangState = { entered: false, kept: 'a.zh' };
  for (const kb of [null, { lang: '', packs: [] }]) assert.deepEqual(langStep(saved, false, kb), { state: saved, lang: null });
  const again = langStep(saved, true, { lang: 'a.t9', packs });
  assert.deepEqual(again, { state: { entered: true, kept: 'a.zh' }, lang: null });
  assert.equal(langStep(again.state, false, { lang: 'a.t9', packs }).lang, 'a.zh');
});

test('语言：退出时原来的语言不在键盘的语言中则保留，可用后切回；此间换成别的语言则作废', () => {
  const packs = [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS)];
  const waiting: LangState = { entered: false, kept: 'b.ime:pinyin' };
  assert.deepEqual(langStep({ ...waiting, entered: true }, false, { lang: 'a.t9', packs }), { state: waiting, lang: null });
  assert.deepEqual(langStep(waiting, false, { lang: 'a.t9', packs: [...packs, pack('b.ime:pinyin', 'full-keys')] }), { state: { entered: false, kept: null }, lang: 'b.ime:pinyin' });
  assert.deepEqual(langStep(waiting, false, { lang: 'a.zh', packs }), { state: { entered: false, kept: null }, lang: null });
});

test('是否处于手柄输入：panels 的状态指明的面板是本组件的才算；没有状态、格式无效时不处于手柄输入', () => {
  assert.deepEqual([{ pad: 'a.pad' }, { pad: 'b.pad' }, { pad: null }, { pad: true }, {}, null, 'a.pad'].map(raw => inPad(raw, 'a.pad')), [true, false, false, false, false, false, false]);
});

// 一次加载取得的远程服务把手：push 给出新的状态；组件的订阅记在 owned 里，卸载后取消
class Handle {
  state: unknown;
  private readonly watchers = new Set<(state: unknown) => void>();
  private readonly owned: Owned;
  constructor(owned: Owned, state: unknown = null) {
    this.owned = owned;
    this.state = state;
  }
  watch(fn: (state: unknown) => void): () => void {
    this.watchers.add(fn);
    return this.owned.add(() => this.watchers.delete(fn));
  }
  push(state: unknown): void {
    this.state = state;
    for (const fn of this.watchers) fn(state);
  }
}

// 主进程部分的一套环境：组件数据、键盘的语言、显示方的状态跨多次加载保留。组件的请求按次序处理：
// 订阅 panels 时回复当前状态，读取组件数据时回复数据
function padRig(t: TestContext) {
  const data = new Map<string, unknown>();
  const acts: unknown[] = [];        // 发给输入法的操作
  const published: unknown[] = [];   // 经 ctx.state 发布的显示方状态
  const lang = { lang: 'a.zh', packs: [pack('a.zh', 'full-keys'), pack('a.t9', T9_KEYS)] };
  let display: unknown = null;       // 显示方发布的状态；null = 没有显示方
  let panels = new Handle(new Owned());   // 最近一次加载的把手
  let typing = new Handle(new Owned());
  let loaded: LoadedComponent | null = null;
  // 加载组件；已加载时先卸载
  const load = async (): Promise<void> => {
    await loaded?.unload();
    const requests: (() => void)[] = [];
    const owned = new Owned();
    const keyboard = typing = new Handle(owned, lang);
    const remote = panels = new Handle(owned);
    loaded = await loadMain(t, padMain, {
      id: 'a.pad',
      relay: {
        use(name) {
          if (name === 'keyboard') {
            return Object.assign(keyboard, {
              tell: (_: string, a: { lang: string }) => {
                acts.push(a);
                lang.lang = a.lang;
                keyboard.push(lang);
              },
            });
          }
          requests.push(() => remote.push(display));
          return remote;
        },
      },
      bus: { on: () => () => undefined },   // 主窗口部分不在测试范围内
      state: { set: v => { published.push(v); } },
      storage: {
        get: k => new Promise(resolve => { requests.push(() => resolve(data.get(k) ?? null)); }),
        set: async (k, v) => { data.set(k, v); }, delete: async k => { data.delete(k); },
      },
      log: text => assert.fail(text),
    }, { owned });
    for (const answer of requests) {
      answer();
      await new Promise(resolve => { setImmediate(resolve); });
    }
  };
  // 显示方发布状态：pad 是正处于手柄输入的面板；不给参数 = 显示方停止
  const show = (pad?: string | null): void => {
    display = pad === undefined ? null : { connected: true, controller: 'touch', pad };
    panels.push(display);
  };
  // 键盘增加一种语言并发布状态
  const addLang = (added: ImePack): void => {
    lang.packs.push(added);
    typing.push(lang);
  };
  const unload = async (): Promise<void> => { await loaded?.unload(); };
  return { load, unload, show, addLang, acts, published, data, lang };
}

test('主进程部分：按显示方发布的状态在进入手柄输入时切换语言，退出时切回，待切回的语言保存在组件数据中；别的面板处于手柄输入时不切换', async t => {
  const rig = padRig(t);
  await rig.load();
  rig.show('b.pad');
  assert.deepEqual([rig.acts, rig.published.at(-1)], [[], { connected: true, controller: 'touch' }]);
  rig.show('a.pad');
  assert.deepEqual([rig.acts, [...rig.data.values()]], [[{ kind: 'lang', lang: 'a.t9' }], ['a.zh']]);
  rig.show(null);
  assert.deepEqual([rig.lang.lang, rig.acts.length, rig.data.size], ['a.zh', 2, 0]);
});

test('主进程部分：手柄输入期间重新加载时不切换，退出时切回；显示方在手柄输入期间停止时切回', async t => {
  const rig = padRig(t);
  await rig.load();
  rig.show('a.pad');
  await rig.load();
  assert.deepEqual([rig.lang.lang, rig.acts.length, rig.data.size], ['a.t9', 1, 1]);
  rig.show(null);
  assert.deepEqual([rig.lang.lang, rig.data.size], ['a.zh', 0]);
  rig.show('a.pad');
  rig.show();
  assert.deepEqual([rig.lang.lang, rig.data.size], ['a.zh', 0]);
});

test('主进程部分：手柄输入期间程序退出，再次启动时没有显示方或未处于手柄输入，加载后即切回', async t => {
  for (const pad of [undefined, null]) {
    const rig = padRig(t);
    rig.lang.lang = 'a.t9';
    rig.data.set('previousLang', 'a.zh');
    rig.show(pad);
    await rig.load();
    assert.deepEqual([rig.acts, rig.data.size], [[{ kind: 'lang', lang: 'a.zh' }], 0], String(pad));
  }
});

test('主进程部分：程序再次启动时，原来的语言由尚未登记的外接输入引擎提供：保留在组件数据中，登记后切回', async t => {
  const rig = padRig(t);
  rig.lang.lang = 'a.t9';
  rig.data.set('previousLang', 'b.ime:pinyin');
  await rig.load();
  assert.deepEqual([rig.acts, [...rig.data.values()]], [[], ['b.ime:pinyin']]);
  rig.addLang(pack('b.ime:pinyin', 'full-keys'));
  assert.deepEqual([rig.acts, rig.data.size], [[{ kind: 'lang', lang: 'b.ime:pinyin' }], 0]);
});

test('主进程部分：卸载后显示方和键盘的状态变化均不处理：不切换语言，不发布状态，待切回的语言仍在组件数据中', async t => {
  const rig = padRig(t);
  await rig.load();
  rig.show('a.pad');
  await rig.unload();
  const published = rig.published.length;
  rig.show(null);
  rig.addLang(pack('b.t9', T9_KEYS));
  assert.deepEqual([rig.lang.lang, rig.acts.length, rig.published.length, [...rig.data.values()]], ['a.t9', 1, published, ['a.zh']]);
});

test('九宫格语言：按布局名 t9-keys 查找，与 rime 方案和输入引擎无关；当前语言是其中一种时为它，否则为第一种；一种都没有时为 null', () => {
  const outside: ImePack = { id: 'x.engine:nine', name: '九', layout: 'a.nine', layoutName: T9_KEYS, short: '九', lang: 'zh-Hans', modes: [{ id: 'default', label: '九', key: '九', lang: 'zh-Hans' }], engine: 'external' };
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
