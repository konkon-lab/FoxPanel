// 截图翻译的主窗口部分和结果面板：读本组件的状态、经总线发送操作；文案中引用的名称与其自身写法一致；面板依据状态显示。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { nextTick, reactive, shallowRef } from 'vue';
import './window-a-stub.ts';
import type { BusService, Locale, PageContext, PanelsState, Text } from '@konkon-lab/foxpanel-sdk';
import { MODELS, OP, PROMPT } from '../components/screen-translate/src/channels.ts';
import { PACKS } from '../components/screen-translate/src/ocr-models.ts';
import panel from '../components/screen-translate/src/panel.ts';
import { DEFAULT_PROMPT } from '../components/screen-translate/src/prompt.ts';
import { IDLE_SHOT, type Item, type Shared, type ShotFault, type ShotPhase } from '../components/screen-translate/src/state.ts';
import { parseManifest, textOf } from '../src/shared/manifest.ts';
import { LOCALES } from '../src/shared/public/base.ts';
import { APP } from './screen-translate-helpers.ts';

const { default: own } = await import('../components/screen-translate/src/locales.ts');
const { messages: modelFiles } = await import('../components/_shared/window/model-files.ts');
const view = await import('../components/screen-translate/src/view.ts');

const DIR = path.resolve(import.meta.dirname, '..', 'components', 'screen-translate');
const MANIFEST = parseManifest(JSON.parse(fs.readFileSync(path.join(DIR, 'component.json'), 'utf8')));

const STATE_OK: Shared = {
  connected: true, shot: IDLE_SHOT, reader: 'standard',
  library: { packs: PACKS.map(pack => ({ pack, total: 10, have: 0, ready: false, removable: false })), downloading: null, downloadFault: null },
  engineFault: null, prompt: DEFAULT_PROMPT, promptIsDefault: true,
  translator: { id: null, name: null, prompt: null },
};

test('主窗口部分：读本组件的状态，校验通过后才采用；操作发送给主进程部分', () => {
  const sent: [string, unknown][] = [];
  const value = shallowRef<unknown>(null);
  const listener = (data: unknown): void => { value.value = data; };
  view.send(MODELS, 'early');   // 尚未接上时不发送
  view.connect({
    state: { value },
    bus: {
      on: () => assert.fail('不听总线'),
      send: (channel: string, data?: unknown) => { sent.push([channel, data]); },
    } as unknown as BusService,
  });
  assert.deepEqual([view.SELF, sent, view.local.value], [APP, [], null]);
  listener(STATE_OK);
  listener({ ...STATE_OK, reader: 'latin' });
  listener({ library: 'x' });
  assert.deepEqual(view.local.value, STATE_OK);
  listener({ ...STATE_OK, translator: { id: 'x.mt', name: { en: 'X' }, prompt: false } });
  assert.deepEqual(view.local.value?.translator, { id: 'x.mt', name: { en: 'X' }, prompt: false });
  view.send(PROMPT, { text: 'be brief' });
  view.send(MODELS, { action: 'download', pack: 'korean' });
  assert.deepEqual(sent, [[PROMPT, { text: 'be brief' }], [MODELS, { action: 'download', pack: 'korean' }]]);
});

test('文案：各组模型的名字和清单里 reader 的选项名一样；reader 的说明里「模型文件」一节的名字和那一节的标题一样', () => {
  if (!MANIFEST.ok) assert.fail(MANIFEST.errors.join('；'));
  const reader = MANIFEST.manifest.settings.find(d => d.key === 'reader');
  assert.ok(reader?.type === 'select');
  const hint = reader.description;
  assert.ok(typeof hint === 'object');
  for (const lang of LOCALES) {
    for (const pack of PACKS) {
      const name: Text | undefined = reader.options.find(o => o.value === pack)?.label;
      assert.equal(own[lang][`st.${pack}`], typeof name === 'object' ? name[lang] : name, `${lang} ${pack}`);
    }
    assert.ok((hint[lang] ?? '').includes(modelFiles[lang]['mf.title']), `${lang} ${hint[lang]}`);
  }
});

test('文案：没选翻译服务、翻译服务没运行的提示里带着占位，五种语言的键一样', () => {
  for (const lang of LOCALES) {
    assert.deepEqual(Object.keys(own[lang]), Object.keys(own['zh-Hans']), lang);
    for (const key of ['st.translator', 'st.notRunning'] as const) assert.ok(own[lang][key].includes('{name}'), `${lang} ${key}`);
    assert.ok(own[lang]['st.engineFault'].includes('{text}'), lang);
  }
});

// ---------- 结果面板 ----------

// 模拟的页面元素：仅包含面板用到的接口
class FakeElement {
  readonly tag: string;
  className = '';
  textContent = '';
  type = '';
  disabled = false;
  ariaLabel = '';
  readonly style: Record<string, string> = {};
  children: FakeElement[] = [];
  private readonly listeners: (() => void)[] = [];

  constructor(tag: string) {
    this.tag = tag;
  }

  append(...nodes: FakeElement[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: FakeElement[]): void { this.children = nodes; }
  addEventListener(_type: string, fn: () => void): void { this.listeners.push(fn); }
  click(): void { if (!this.disabled) for (const fn of this.listeners) fn(); }

  // 这个元素里类名是 name 的各个元素
  all(name: string): FakeElement[] {
    return this.children.flatMap(c => [...(c.className.split(' ').includes(name) ? [c] : []), ...c.all(name)]);
  }
  one(name: string): FakeElement { return this.all(name)[0] ?? assert.fail(`没有 .${name}`); }
}

// 在假的上下文里跑面板的插件
function mountPanel(locale: Locale = 'zh-Hans') {
  (globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeElement(tag) };
  const root = new FakeElement('div');
  const look = reactive({ locale, panels: null as PanelsState | null });
  const value = shallowRef<unknown>(null);   // 本组件的状态(ctx.state.value)
  const p = {
    root,
    look,
    sent: [] as [string, unknown][],
    told: [] as unknown[][],
    hides: 0,
    push: (state: unknown): void => { value.value = state; },
    status: (): string => root.one('st-status').textContent,
    buttons: (): FakeElement[] => root.one('st-acts').children,
    rows: (): string[][] => root.all('st-item').map(row => row.children.map(c => `${c.className}: ${c.textContent}`)),
    // 面板附着在 anchor 上
    anchored(anchor: string): void {
      look.panels = { panels: [{ id: APP, anchor }, { id: 'x.other', anchor: 'world' }] } as unknown as PanelsState;
    },
  };
  panel.apply({
    bus: {
      on: () => assert.fail('面板不听总线'),
      send: (channel: string, data?: unknown) => { p.sent.push([channel, data]); },
    },
    state: { value },
    relay: { use: (name: string) => ({ get state() { return look.panels; }, tell: (...args: unknown[]) => { p.told.push([name, ...args]); } }) },
    effect: (fn: () => () => void) => { fn(); },
    slot: { el: root, mount: (render: (el: FakeElement) => (() => void) | void) => render(root) ?? (() => undefined) },
    i18n: { get locale() { return look.locale; }, text: (t: Text) => textOf(t, look.locale) },
    panel: { id: APP, hide: () => { p.hides++; } },
  } as unknown as PageContext);
  return p;
}

const shot = (phase: Exclude<ShotPhase, 'failed'>, items: Item[] = []): Shared => ({ ...STATE_OK, shot: { phase, items, original: false } });
const failed = (fault: ShotFault, items: Item[] = []): Shared => ({ ...STATE_OK, shot: { phase: 'failed', fault, items, original: false } });
const HELLO: Item = { status: 'done', original: 'Hello', translated: '你好' };

test('面板：读本组件的状态，没收到过时等组件响应；状态行显示本次截图的进度，失败时显示原因', async () => {
  const p = mountPanel();
  assert.deepEqual([p.sent, p.status(), p.root.one('st-title').textContent], [[], '正在等待组件响应', '截图翻译']);
  const says = async (state: Shared): Promise<string> => {
    p.push(state);
    await nextTick();
    return p.status();
  };
  assert.equal(await says(STATE_OK), '双手按住握把取景，按扳机截图');
  assert.equal(await says({ ...STATE_OK, connected: false }), '未连接 SteamVR');
  assert.equal(await says(shot('settling')), '正在截图');
  assert.equal(await says(shot('grabbing')), '正在截图');
  assert.equal(await says(shot('reading')), '正在识别文字');
  assert.equal(await says(shot('translating', [HELLO, { status: 'skipped', original: '1' }, { status: 'pending', original: 'b' }])), '正在翻译 2 / 3');
  const done = shot('done', [HELLO]);
  assert.equal(await says(done), '翻译完成');
  assert.equal(await says({ ...done, shot: { ...done.shot, original: true } }), '翻译完成 · 当前显示原文');
  assert.equal(await says(shot('done')), '未识别到文字');
  // 主进程部分重载期间(状态清空)：保留上一份
  p.push(null);
  await nextTick();
  assert.equal(p.status(), '未识别到文字');
  assert.equal(await says(failed('view')), '截图范围不在视野内');
  assert.equal(await says(failed('image')), '未取得画面，请稍后重试');
  assert.equal(await says(failed('show', [HELLO])), '无法显示结果，请重新截图');
  assert.deepEqual(p.rows(), [['st-original: Hello', 'st-result: 你好']]);
  assert.equal(await says(failed('ocr')), '文字识别失败。请确认模型已下载；已开启「显卡加速」时可关闭后重试。原因见运行日志');
  // 未通过校验的状态不予采用
  assert.equal(await says({ ...STATE_OK, reader: 'latin' } as unknown as Shared), '文字识别失败。请确认模型已下载；已开启「显卡加速」时可关闭后重试。原因见运行日志');
  p.look.locale = 'en';
  await nextTick();
  assert.deepEqual([p.status(), p.root.one('st-title').textContent], ['Text recognition failed. Check that the model is downloaded, or turn off GPU acceleration and try again. See Logs for the reason', 'Screenshot translation']);
});

test('面板：每段一条，显示原文和译文；无需翻译、待翻译、翻译失败的段落在译文位置显示说明', async () => {
  const p = mountPanel();
  p.push(shot('done', [
    HELLO,
    { status: 'skipped', original: '12:30' },
    { status: 'pending', original: 'World' },
    { status: 'failed', original: 'Long…', fault: 'long', detail: '600 chars, at most 500 per segment' },
    { status: 'failed', original: 'Bye', fault: 'unselected', detail: 'no translator is selected' },
    { status: 'failed', original: 'Hi', fault: 'stopped', detail: 'x.mt is not running' },
    { status: 'failed', original: 'Oops', fault: 'error', detail: 'x.mt did not answer in 12s' },
  ]));
  await nextTick();
  assert.deepEqual(p.rows(), [
    ['st-original: Hello', 'st-result: 你好'],
    ['st-original: 12:30', 'st-note: 无需翻译'],
    ['st-original: World', 'st-note: …'],
    ['st-original: Long…', 'st-note: 文字过长，未翻译'],
    ['st-original: Bye', 'st-note: 未选用翻译服务，请在「截图翻译」的设置中选择'],
    ['st-original: Hi', 'st-note: 所选的翻译服务未运行，请在主窗口的「组件」页确认其已启用'],
    ['st-original: Oops', 'st-note: 翻译失败：x.mt did not answer in 12s'],
  ]);
});

test('面板：清空操作发送给主进程部分(尚未截图时不可用)；附着在左手与留在空间中的切换交由显示方处理；收起', async () => {
  const p = mountPanel();
  const [move, clear] = p.buttons();
  assert.ok(move && clear);
  p.push(STATE_OK);
  await nextTick();
  assert.deepEqual([clear.textContent, clear.disabled, move.disabled], ['清空', true, true]);
  clear.click();
  move.click();
  assert.deepEqual([p.sent.length, p.told], [0, []]);
  p.push(shot('done'));
  p.anchored('left');
  await nextTick();
  assert.deepEqual([clear.disabled, move.disabled, move.textContent], [false, false, '留在空间中']);
  clear.click();
  move.click();
  assert.deepEqual([p.sent.at(-1), p.told], [[OP, { op: 'clear' }], [['panels', 'set', APP, { anchor: 'world' }]]]);
  p.anchored('world');
  await nextTick();
  assert.equal(move.textContent, '附着到左手');
  move.click();
  assert.deepEqual(p.told.at(-1), ['panels', 'set', APP, { anchor: 'left' }]);
  p.root.one('icon-btn').click();
  assert.equal(p.hides, 1);
});
