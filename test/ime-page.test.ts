import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { isReactive, nextTick, reactive, ref, watch } from 'vue';
import type { KbService, KeyboardAction, KeyboardState, KeyboardStatus, Locale, OverlayOptions, OverlayService, PageContext } from '@konkon-lab/foxpanel-sdk';
import { EMPTY_KEYBOARD } from '../components/ime/src/empty.ts';
import imePage from '../components/ime/src/page.ts';
import { statusNotice } from '../components/ime/src/veil.ts';
import { TEXT } from '../components/ime/src/words.ts';
import { createRelay, type RelayApi } from '../src/panel/relay.ts';
import { loadPage, type LoadedComponent } from './component-context.ts';
import { withGlobals } from './page-globals.ts';

// 模拟面板页面：远程服务使用页面宿主的实现，连接到模拟的 window.fox；push 按宿主的方式推送状态(每次均为新对象)
interface Rig {
  relay: PageContext['relay'];
  panel: { visible: boolean; pieced: boolean };   // 面板的状态(响应式)
  used: string[];
  called: [string, string, unknown[], boolean][];
  events: unknown[][];                     // 页面部分发的事件(名字和参数)
  failures: string[];
  veils: string[];                         // 弹层的开和关(「open 选项」「close」)
  selects: [string, string | null][];      // 通知面板各插槽所用的部件，按通知先后排列
  push(state: KeyboardState | null): void;
  say(state: unknown): void;               // 远程服务 dictation 的提供方发布一份状态(null = 没有提供方)
  load(): Promise<KbService>;              // 加载页面部分，返回它提供的 kb；测试结束时卸载
  unload(): Promise<void>;                 // 卸载页面部分
}

// answer = 远程服务的调用返回的结果
function rig(t: TestContext, answer?: unknown): Rig {
  const used: Rig['used'] = [];
  const called: Rig['called'] = [];
  const events: unknown[][] = [];
  const failures: string[] = [];
  const veils: string[] = [];
  const selects: Rig['selects'] = [];
  const listeners: Parameters<RelayApi['onRelay']>[0][] = [];
  let loaded: LoadedComponent | null = null;
  const fox: RelayApi = {
    relayUse: name => {
      used.push(name);
      return Promise.resolve();
    },
    relayCall: (name, method, args, wait) => {
      called.push([name, method, args, wait]);
      return Promise.resolve(answer);
    },
    onRelay: fn => { listeners.push(fn); },
  };
  const relay = createRelay(fox, (what, e) => failures.push(`${what}: ${String(e)}`));
  const panel = reactive({ select: (slot: string, id: string | null) => { selects.push([slot, id]); }, visible: true, pieced: false });
  // 弹层只记开和关，不画内容
  const overlay = {
    open: (_render: unknown, options?: OverlayOptions) => {
      veils.push(`open ${JSON.stringify(options)}`);
      return () => { veils.push('close'); };
    },
  };
  // 在页面部分的上下文里监听它发出的事件
  const watched = {
    inject: imePage.inject,
    apply: (ctx: PageContext) => {
      ctx.on('kb/change', state => { events.push(['kb/change', state]); });
      ctx.on('kb/page', dir => { events.push(['kb/page', dir]); });
      imePage.apply(ctx);
    },
  };
  return {
    relay, panel, used, called, events, failures, veils, selects,
    push: state => { for (const fn of listeners) fn('keyboard', structuredClone(state), state ? 'yanuo.ime' : null); },
    say: state => { for (const fn of listeners) fn('dictation', structuredClone(state), state === null ? null : 'a.asr'); },
    load: async () => {
      loaded = await loadPage(t, watched, { relay, panel }, { provided: { overlay, i18n: { locale: 'zh-Hans' } } });
      return (loaded.service('kb') ?? assert.fail('页面部分没有提供 kb')) as KbService;
    },
    unload: async () => { await loaded?.unload(); },
  };
}

const keyboard = (patch: Partial<KeyboardState> = {}): KeyboardState => ({ ...EMPTY_KEYBOARD, status: 'ready', ...patch });
const EN = { ...EMPTY_KEYBOARD.pack, id: 'test.en', short: 'EN', lang: 'en', modes: [{ id: 'letter', label: 'Letters', key: 'L', lang: 'en', direct: true }] };

test('输入法的页面部分：订阅远程服务 keyboard 并提供 kb；状态到之前是空状态', async t => {
  const r = rig(t);
  const kb = await r.load();
  assert.deepEqual(r.used, ['keyboard', 'dictation']);
  assert.ok(isReactive(kb.state));
  assert.deepEqual(JSON.parse(JSON.stringify(kb.state)), JSON.parse(JSON.stringify(EMPTY_KEYBOARD)));
  assert.equal(kb.state.status, 'deploying');
  assert.equal(kb.pack.lang, 'und');
  assert.equal(kb.mode, kb.state.mode);
  assert.deepEqual(r.events, []);
});

test('输入法的页面部分：状态始终是同一个响应式对象，内容与远程服务同步；提供者不可用时恢复为空状态，恢复后重新同步', async t => {
  const r = rig(t);
  const kb = await r.load();
  const state = kb.state;
  const empty = structuredClone(EMPTY_KEYBOARD);

  r.push(keyboard({ lang: EN.id, packs: [EN], pack: EN, mode: EN.modes[0]!, text: 'ab', caret: 2, uiLang: 'en' }));
  assert.equal(kb.state, state);
  assert.deepEqual([state.status, state.text, state.caret, state.uiLang, kb.pack.id, kb.mode.id], ['ready', 'ab', 2, 'en', 'test.en', 'letter']);

  r.push(null);
  assert.equal(kb.state, state);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), JSON.parse(JSON.stringify(empty)));

  r.push(keyboard({ text: 'c' }));
  assert.equal(kb.state, state);
  assert.deepEqual([state.status, state.text], ['ready', 'c']);
  // 空状态本身没有被写过
  assert.deepEqual(EMPTY_KEYBOARD, empty);
  assert.deepEqual(r.failures, []);
});

test('输入法的页面部分：只有内容变了的字段触发依赖', async t => {
  const r = rig(t);
  const kb = await r.load();
  const first = keyboard({ packs: [EN], pack: EN, text: 'a', caret: 1, candidates: [{ index: 0, text: '你' }], outputs: [{ id: 'o', name: 'O', on: true }] });
  r.push(first);
  const fired: string[] = [];
  const fields = ['status', 'packs', 'pack', 'mode', 'candidates', 'outputs', 'settings', 'text', 'caret'] as const;
  const stops = fields.map(f => watch(() => kb.state[f], () => fired.push(f), { flush: 'sync' }));
  const packs = kb.state.packs;

  // 只打了一个字：对象字段在新状态里都是新对象，内容没变
  r.push({ ...first, text: 'ab', caret: 2 });
  assert.deepEqual(fired, ['text', 'caret']);
  assert.equal(kb.state.packs, packs);

  fired.length = 0;
  r.push({ ...first, text: 'ab', caret: 2, candidates: [{ index: 0, text: '好' }], settings: { ...first.settings, autoSend: true } });
  assert.deepEqual(fired, ['candidates', 'settings']);
  assert.deepEqual([kb.state.candidates[0]?.text, kb.state.settings.autoSend], ['好', true]);

  // 完全相同的状态：不触发任何依赖
  fired.length = 0;
  r.push({ ...first, text: 'ab', caret: 2, candidates: [{ index: 0, text: '好' }], settings: { ...first.settings, autoSend: true } });
  assert.deepEqual(fired, []);

  // 提供者不可用：恢复为空状态，值变化的字段和对象字段(替换为空状态中的对象)各触发一次
  r.push(null);
  assert.deepEqual(fired, ['status', 'packs', 'pack', 'mode', 'text', 'caret', 'candidates', 'outputs', 'settings']);
  for (const stop of stops) stop();
});

test('输入法的页面部分：状态里的 idleKey 与远程服务同步，序号变化才触发依赖，提供者不可用时为 null', async t => {
  const r = rig(t);
  const kb = await r.load();
  assert.equal(kb.state.idleKey, null);
  r.push(keyboard());
  const seen: (number | null)[] = [];
  const stop = watch(() => kb.state.idleKey, v => seen.push(v?.seq ?? null), { flush: 'sync' });
  r.push(keyboard({ idleKey: { seq: 1, key: 'Backspace', repeat: false } }));
  r.push(keyboard({ idleKey: { seq: 1, key: 'Backspace', repeat: false }, text: 'a' }));
  r.push(keyboard({ idleKey: { seq: 2, key: 'Backspace', repeat: true } }));
  assert.deepEqual([seen, kb.state.idleKey], [[1, 2], { seq: 2, key: 'Backspace', repeat: true }]);
  r.push(null);
  assert.deepEqual([seen, kb.state.idleKey], [[1, 2, null], null]);
  stop();
});

test('输入法的页面部分：页面已有键盘状态时，加载后直接采用该状态', async t => {
  const r = rig(t);
  // 页面中其他代码正在使用同一远程服务，状态已送达
  const remote = r.relay.use('keyboard');
  r.push(keyboard({ text: 'x' }));
  assert.equal(remote.state?.text, 'x');
  const kb = await r.load();
  assert.deepEqual([kb.state.status, kb.state.text], ['ready', 'x']);
  assert.deepEqual(r.used, ['keyboard', 'dictation']);
});

test('输入法的页面部分：kb.voice 是语音输入提供方状态里收窄后的音量和倒计时，响应式；没有提供方或不合约定时两项均为 null', async t => {
  const r = rig(t);
  const kb = await r.load();
  assert.ok(isReactive(kb.voice));
  assert.deepEqual({ ...kb.voice }, { level: null, ending: null });
  r.say({ waits: true, level: 0.4, ending: null });
  assert.deepEqual({ ...kb.voice }, { level: 0.4, ending: null });
  r.say({ waits: true, level: 3, ending: { left: 900, span: 1500 } });
  assert.deepEqual({ ...kb.voice }, { level: 1, ending: { left: 900, span: 1500 } });
  // 剩余时间不超过总时长；格式不对的倒计时、不是数字的音量不用
  r.say({ level: -1, ending: { left: 2000, span: 1500 } });
  assert.deepEqual({ ...kb.voice }, { level: 0, ending: { left: 1500, span: 1500 } });
  for (const bad of [{ level: '0.5', ending: { left: -1, span: 1500 } }, { level: Number.NaN, ending: { left: 1, span: 0 } }, { ending: 'soon' }, {}, 'x']) {
    r.say(bad);
    assert.deepEqual({ ...kb.voice }, { level: null, ending: null }, JSON.stringify(bad));
  }
  r.say({ waits: true, level: 0.2, ending: null });
  r.say(null);
  assert.deepEqual({ ...kb.voice }, { level: null, ending: null });
});

test('输入法的页面部分：每次收到状态时发出 kb/change(附带 kb 的状态)，翻页时发出 kb/page', async t => {
  const r = rig(t);
  const kb = await r.load();
  r.push(keyboard({ text: 'a' }));
  r.push(null);
  assert.deepEqual(r.events.map(e => e[0]), ['kb/change', 'kb/change']);
  assert.ok(r.events.every(e => e[1] === kb.state));
  kb.page(1);
  kb.page(-1);
  assert.deepEqual(r.events.slice(2), [['kb/page', 1], ['kb/page', -1]]);
});

test('输入法的页面部分：操作按发出的先后交给宿主，不等结果；开关输出是一个 output 操作', async t => {
  const r = rig(t);
  const kb = await r.load();
  assert.equal(kb.act({ kind: 'key', code: 'KeyA', shift: false }), undefined);
  kb.setOutput('a.out', false);
  kb.act({ kind: 'send' });
  assert.deepEqual(r.called, [
    ['keyboard', 'act', [{ kind: 'key', code: 'KeyA', shift: false }], false],
    ['keyboard', 'act', [{ kind: 'output', id: 'a.out', on: false }], false],
    ['keyboard', 'act', [{ kind: 'send' }], false],
  ]);
});

test('输入法的页面部分：部署中(含无状态)期间显示一层不可关闭的提示，部署完成后关闭，提供者不可用时重新显示', async t => {
  const r = rig(t);
  await r.load();
  // 加载时还没有状态：立即盖上
  assert.deepEqual(r.veils, ['open {"dismiss":false}']);
  r.push(keyboard({ status: 'deploying' }));
  assert.equal(r.veils.length, 1);
  r.push(keyboard({ text: 'a' }));
  assert.deepEqual(r.veils.slice(1), ['close']);
  // 部署好之后的状态变化不动提示
  r.push(keyboard({ text: 'ab' }));
  assert.equal(r.veils.length, 2);
  // 输入法进程退出或重新部署时显示提示，恢复后关闭
  r.push(null);
  r.push(keyboard({ status: 'deploying' }));
  r.push(keyboard());
  assert.deepEqual(r.veils.slice(2), ['open {"dismiss":false}', 'close']);
});

test('输入法的页面部分：切成几块显示的面板不显示部署中和无法使用的提示', async t => {
  const r = rig(t);
  r.panel.pieced = true;
  await r.load();
  r.push(keyboard({ status: 'deploying' }));
  r.push(keyboard({ status: 'failed' }));
  assert.deepEqual(r.veils, []);
});

test('输入引擎的提示：部署中的一层遮挡点击，无法使用的一层不遮挡；状态变化时更换，文字随界面语言变化', async t => {
  interface El { className: string; textContent: string; style: Record<string, string>; children: El[]; append(...els: El[]): void }
  const el = (): El => {
    const children: El[] = [];
    return { className: '', textContent: '', style: {}, children, append: (...els) => { children.push(...els); } };
  };
  const layers: El[] = [];   // 显示着的弹层
  const i18n = reactive<{ locale: Locale }>({ locale: 'zh-Hans' });
  const status = ref<KeyboardStatus>('deploying');
  const overlay: OverlayService = {
    open: render => {
      const layer = el();
      layers.push(layer);
      const cleanup = render(layer as unknown as HTMLElement, () => undefined);
      return () => {
        cleanup?.();
        layers.splice(layers.indexOf(layer), 1);
      };
    },
  };
  const { unload } = await withGlobals(t, { document: { createElement: el } }, () => loadPage(t, {
    inject: ['overlay', 'i18n'],
    apply: ctx => { ctx.effect(() => statusNotice(ctx, () => status.value)); },
  }, {}, { provided: { overlay, i18n } }));
  const shown = (): unknown[] => layers.map(l => [l.style['pointerEvents'] ?? 'auto', l.children[0]?.className, l.children[0]?.textContent]);
  assert.deepEqual(shown(), [['auto', 'ime-deploying', TEXT['zh-Hans'].deploying]]);
  status.value = 'failed';
  assert.deepEqual(shown(), [['none', 'ime-failed', TEXT['zh-Hans'].failed]]);
  i18n.locale = 'ja';
  await nextTick();
  assert.deepEqual(shown(), [['none', 'ime-failed', TEXT.ja.failed]]);
  status.value = 'ready';
  assert.deepEqual(shown(), []);
  status.value = 'failed';
  await unload();
  assert.deepEqual(shown(), []);
});

test('输入法的页面部分：加载时已部署完成则不显示提示；依赖宿主的 overlay 和 i18n', async t => {
  const r = rig(t);
  r.relay.use('keyboard');
  r.push(keyboard());
  await r.load();
  assert.deepEqual(r.veils, []);
  assert.deepEqual(imePage.inject, ['overlay', 'i18n']);
});

test('输入法的页面部分：提示的文字五种界面语言都有，互不相同', () => {
  const words = (['zh-Hans', 'zh-Hant', 'ja', 'en', 'ko'] as const).flatMap(lang => [TEXT[lang].deploying, TEXT[lang].failed]);
  assert.equal(new Set(words).size, 10);
  assert.ok(words.every(Boolean));
});

test('输入法的页面部分：操作原样转交给远程服务，是否连发由发操作的组件标明', async t => {
  const r = rig(t);
  const kb = await r.load();
  const acts: KeyboardAction[] = [
    { kind: 'key', code: 'Backspace', shift: false }, { kind: 'key', code: 'Backspace', shift: false, repeat: true },
    { kind: 'key', code: 'ArrowLeft', shift: false }, { kind: 'key', code: 'ArrowLeft', shift: false }, { kind: 'text', text: 'a' },
  ];
  for (const a of acts) kb.act(a);
  assert.deepEqual(r.called, acts.map(a => ['keyboard', 'act', [a], false]));
});

test('输入法的页面部分：把当前语言的键盘布局通知面板(layout 插槽所用部件)；语言或布局变化时才重新通知，无布局时通知 null', async t => {
  const r = rig(t);
  await r.load();
  assert.deepEqual(r.selects, [['layout', null]]);
  r.push(keyboard({ pack: { ...EN, layout: 'a.keys' } }));
  await nextTick();
  r.push(keyboard({ pack: { ...EN, layout: 'a.keys' }, text: 'hi' }));
  await nextTick();
  assert.deepEqual(r.selects.slice(1), [['layout', 'a.keys']]);
  r.push(keyboard({ pack: { ...EN, id: 'test.nine', layout: 'a.nine' } }));
  await nextTick();
  r.push(null);
  await nextTick();
  assert.deepEqual(r.selects.slice(2), [['layout', 'a.nine'], ['layout', null]]);
});

test('输入法的页面部分：面板收起、页面部分卸载时告诉输入法；续取候选等宿主的结果，格式不对的当作取完', async t => {
  const r = rig(t);
  const kb = await r.load();
  r.panel.visible = false;
  await nextTick();
  assert.deepEqual(r.called, [['keyboard', 'act', [{ kind: 'hidden' }], false]]);
  r.panel.visible = true;
  await nextTick();
  assert.equal(r.called.length, 1);
  assert.deepEqual(await kb.candidateSlice(3), { items: [], next: null });
  assert.deepEqual(r.called.at(-1), ['keyboard', 'candidateSlice', [3, 200], true]);
  await kb.candidateSlice(3, 12);
  assert.deepEqual(r.called.at(-1), ['keyboard', 'candidateSlice', [3, 12], true]);
  await r.unload();
  assert.deepEqual(r.called.at(-1), ['keyboard', 'act', [{ kind: 'hidden' }], false]);
});

test('输入法的页面部分：续取位置未前进时视为已取完', async t => {
  const kb = await rig(t, { items: [{ index: 3, text: '泥' }], next: 4 }).load();
  assert.deepEqual(await kb.candidateSlice(3), { items: [{ index: 3, text: '泥' }], next: 4 });
  assert.deepEqual(await kb.candidateSlice(4), { items: [{ index: 3, text: '泥' }], next: null });
});
