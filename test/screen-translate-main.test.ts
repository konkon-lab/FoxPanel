// 截图翻译的主进程部分(components/screen-translate/src/main.ts)和清单：SteamVR、显卡、识别文字的工作线程、翻译服务、
// 译文页都用假的，从取景手势走到译文显示出来。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AppInfo, CanvasOptions, Locale, MainContext, TranslatorState } from '@konkon-lab/foxpanel-sdk';
import type { Sheet } from '../components/screen-translate/src/blocks.ts';
import { DRAWN, MODELS, OP, PROMPT, SHEET, SHEET_READY } from '../components/screen-translate/src/channels.ts';
import { FakeSnapBackend } from '../components/screen-translate/src/fake.ts';
import { IDLE_MS, mount, SHEET_ENTRY } from '../components/screen-translate/src/main.ts';
import type { Link } from '../components/screen-translate/src/ocr-client.ts';
import { PACKS, packsOf, READERS, RTL_PACKS, type Pack } from '../components/screen-translate/src/ocr-models.ts';
import type { FromWorker, Line, Setup, ToWorker } from '../components/screen-translate/src/ocr-protocol.ts';
import { MERGES } from '../components/screen-translate/src/paragraphs.ts';
import { DEFAULT_PROMPT, PROMPT_KEY } from '../components/screen-translate/src/prompt.ts';
import { ACTION_FRAME, ACTION_SHOOT, ACTION_STICK } from '../components/screen-translate/src/session.ts';
import { ALIGNS, COLOR_MODES, COLORS, PINS, RANGES, readSettings, TARGETS } from '../components/screen-translate/src/settings.ts';
import { READ_MS, SETTLE_TICKS } from '../components/screen-translate/src/shot.ts';
import { readState, type Shared } from '../components/screen-translate/src/state.ts';
import { defaultConfig, parseManifest, textOf } from '../src/shared/manifest.ts';
import { LOCALES } from '../src/shared/types.ts';
import { APP, DEVICE, FakeFeed, fakeClock, HEAD, LEFT, RIGHT, ROLE, settle, SOURCE, TICK } from './screen-translate-helpers.ts';
import { placeholder, tempDir } from './tts-local-helpers.ts';

const DIR = path.resolve(import.meta.dirname, '..', 'components', 'screen-translate');
const RAW: unknown = JSON.parse(fs.readFileSync(path.join(DIR, 'component.json'), 'utf8'));
const OTHER = 'x.mt';   // 测试里生效的翻译服务
const STATE = '(ctx.state)';   // 经 ctx.state 发布的状态在 sent 里记作这个频道名，和总线消息排在一起

// 等待 ok 为真：定时器由手动推进，此处逐轮让出执行权，等待磁盘操作完成
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (ok()) return;
    await settle();
  }
  assert.fail(`等待超时：${what}`);
}

// ---------- 清单 ----------

test('清单：合格；装上时关着、自己一个进程、带面板(附着在左手、抬手才显示)；会用 translator 和 panels，不提供、不必需别的服务', () => {
  const r = parseManifest(RAW);
  if (!r.ok) assert.fail(r.errors.join('；'));
  const m = r.manifest;
  assert.deepEqual([m.id, m.version, m.enabled, m.main, m.process, m.window], [APP, '1.0.4', false, 'main.js', 'own', 'window.js']);
  assert.deepEqual([m.uses, m.provides, m.requires], [['translator', 'panels'], undefined, undefined]);
  assert.deepEqual([m.panel?.page, m.panel?.anchor, m.panel?.glance], ['panel.js', 'left', true]);
  assert.deepEqual(m.sections.map(s => [s.title === undefined ? undefined : textOf(s.title, 'zh-Hans'), s.keys]), [
    [undefined, ['target', 'eye', 'merge', 'reader', 'blockInput', 'threads']],
    ['译文显示', ['pin', 'hideOnMove', 'backdrop', 'align', 'textColor', 'textColorValue', 'backColor', 'backColorValue', 'triggerToggle']],
    ['取景', ['markColor', 'markOpacity', 'gripForce', 'holdMs']],
    ['识别', ['contrast', 'sharpen', 'denoise', 'gpu', 'mergeLineGap', 'mergeSameRow', 'mergeTilt', 'mergeVerticalRatio']],
  ]);
  const pkg = JSON.parse(fs.readFileSync(path.join(DIR, 'package.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual([pkg['name'], pkg['dependencies']], ['@konkon-lab/foxpanel-component-screen-translate', undefined]);
});

test('清单：名字、说明、各设置项和各选项的文案五种语言都写了', () => {
  let texts = 0;
  const walk = (v: unknown, at: string): void => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${at}[${i}]`));
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if ('zh-Hans' in o) {
      texts++;
      assert.deepEqual(Object.keys(o), [...LOCALES], at);
      for (const lang of LOCALES) assert.ok(typeof o[lang] === 'string' && o[lang].trim() !== '', `${at}.${lang}`);
      return;
    }
    for (const [k, x] of Object.entries(o)) walk(x, `${at}.${k}`);
  };
  walk(RAW, '');
  const r = parseManifest(RAW);
  if (!r.ok) assert.fail(r.errors.join('；'));
  // 名字、说明、三个节标题，各项设置的名字和说明，再加各选项的名字
  const { settings } = r.manifest;
  const options = settings.reduce((n, d) => n + (d.type === 'select' ? d.options.length : 0), 0);
  assert.equal(texts, 2 + 3 + settings.length * 2 + options);
});

test('清单：各设置项能选的值和默认值，和源码里的收窄一样', () => {
  const r = parseManifest(RAW);
  if (!r.ok) assert.fail(r.errors.join('；'));
  const values = (key: string): unknown[] => {
    const d = r.manifest.settings.find(x => x.key === key);
    return d?.type === 'select' ? [d.default, ...d.options.map(o => o.value)] : [];
  };
  assert.deepEqual(values('target'), ['auto', 'auto', ...TARGETS]);
  assert.deepEqual(values('eye'), ['left', 'left', 'right']);
  assert.deepEqual(values('merge'), ['standard', ...MERGES]);
  assert.deepEqual(values('reader'), ['standard', ...PACKS]);
  assert.deepEqual(values('pin'), ['world', ...PINS]);
  assert.deepEqual(values('align'), ['auto', ...ALIGNS]);
  assert.deepEqual([values('textColor'), values('backColor')], [['auto', ...COLOR_MODES], ['auto', ...COLOR_MODES]]);
});

test('清单：数字的范围和默认值、颜色的默认值，和源码里的一样；自定的颜色和合并条件只在选了自定时显示', () => {
  const r = parseManifest(RAW);
  if (!r.ok) assert.fail(r.errors.join('；'));
  const { settings } = r.manifest;
  const numbers = settings.flatMap(d => (d.type === 'number' && d.key !== 'threads' ? [[d.key, { min: d.min, max: d.max, fallback: d.default }]] : []));
  assert.deepEqual(Object.fromEntries(numbers), RANGES);
  assert.deepEqual(settings.flatMap(d => (d.type === 'number' && d.slider ? [d.key] : [])), ['backdrop', 'markOpacity', 'gripForce']);
  const colors = settings.flatMap(d => (d.type === 'text' ? [[d.key, d.default]] : []));
  assert.deepEqual(Object.fromEntries(colors), COLORS);
  assert.deepEqual(Object.fromEntries(settings.flatMap(d => (d.visible ? [[d.key, d.visible]] : []))), {
    hideOnMove: { pin: ['world'] },
    textColorValue: { textColor: ['custom'] },
    backColorValue: { backColor: ['custom'] },
    mergeLineGap: { merge: ['custom'] }, mergeSameRow: { merge: ['custom'] }, mergeTilt: { merge: ['custom'] }, mergeVerticalRatio: { merge: ['custom'] },
  });
  // 清单的默认值收窄出来和什么都没设置时一样
  assert.deepEqual(readSettings(defaultConfig(settings), 'ja'), readSettings({}, 'ja'));
});

// ---------- 装配 ----------

interface Call {
  args: [string, string, string];   // 原文、目标语言、提示词
  resolve(text: string): void;
  reject(error: Error): void;
}

// 已装配的测试环境：假的宿主服务、SteamVR、显卡、工作线程、翻译服务。standard 模型组(给定 pack 时为该组)和运行库在临时文件夹中放置占位文件；
// pinError 给了时主线程加载运行库抛出这个错误
interface RigSetup {
  locale?: Locale;
  config?: Record<string, unknown>;
  models?: boolean;
  pack?: Pack;
  runtime?: boolean;
  saved?: unknown;
  pinError?: string;
}
function rig(t: TestContext, setup: RigSetup = {}) {
  const clock = fakeClock(t);
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const root = tempDir(t);
  const appDir = path.join(root, 'app');
  const dataDir = path.join(root, 'data');
  const modelDir = path.join(dataDir, 'screen-translate', 'models');
  if (setup.runtime !== false) placeholder(path.join(appDir, 'vendor', 'ocr'), 'onnxruntime.dll', 1);
  if (setup.models !== false) for (const f of packsOf()[setup.pack ?? 'standard']) placeholder(modelDir, f.name, f.bytes);

  const backend = new FakeSnapBackend();
  backend.hz = 100;
  backend.prepare = vr => {
    vr.setPose(0, HEAD);
    vr.setRole(ROLE.left, DEVICE.left);
    vr.setRole(ROLE.right, DEVICE.right);
    vr.setPose(DEVICE.left, LEFT);
    vr.setPose(DEVICE.right, RIGHT);
  };

  const listeners = new Map<string, ((data: unknown) => void)[]>();
  const storage = new Map<string, unknown>(setup.saved === undefined ? [] : [[PROMPT_KEY, setup.saved]]);
  const info: AppInfo = { version: '0.3.0', packaged: false, locale: setup.locale ?? 'ja', components: [] };
  const r = {
    backend,
    appDir,
    modelDir,
    logs: [] as string[],
    sent: [] as [string, unknown][],              // 发到总线上的和发布的状态，按次序
    storage,
    feeds: [] as FakeFeed[],
    opened: [] as [string, CanvasOptions][],
    statuses: [] as unknown[],
    setups: [] as Setup[],                        // 起工作线程时给的
    pinned: [] as string[],                       // 各次在主线程加载运行库时给的路径
    posts: [] as ToWorker[],                      // 发给工作线程的
    calls: [] as Call[],                          // 交给翻译服务的
    provider: OTHER as string | null,
    translatorState: { prompt: true } as TranslatorState | null,
    info,
    dispose: (): Promise<void> => Promise.resolve(),
    answer: (_m: FromWorker): void => assert.fail('工作线程未启动'),
    down: (_error: string | null): void => {},
    watchers: [] as (() => void)[],               // 翻译服务的状态的订阅
    appWatchers: [] as ((info: AppInfo) => void)[],
    get vr() { return backend.links.at(-1)?.vr ?? assert.fail('没连上'); },
    get gpu() { return backend.links.at(-1)?.gpu ?? assert.fail('没连上'); },
    get feed() { return r.feeds.at(-1) ?? assert.fail('译文页没开'); },
    get overlay() { return r.vr.find(`${APP}:result`) ?? assert.fail('没有译文的悬浮窗口'); },
    // 页面或主窗口发来一条总线消息
    emit(channel: string, data?: unknown): void {
      for (const fn of listeners.get(channel) ?? []) fn(data);
    },
    // 最近发布的状态
    state(): Shared {
      const last = r.sent.findLast(([channel]) => channel === STATE);
      return readState(last?.[1]) ?? assert.fail('没发布过合格的状态');
    },
    sheets: (): Sheet[] => r.sent.filter(([channel]) => channel === SHEET).map(([, data]) => data as Sheet),
    // 走 n 帧
    step(n = 1): void {
      for (let i = 0; i < n; i++) {
        clock.now += TICK;
        t.mock.timers.tick(TICK);
      }
    },
    wait(ms: number): void {
      clock.now += ms;
      t.mock.timers.tick(ms);
    },
    // 两只握把按住到取景框出现，按一下扳机截图，推进至取图的帧；松开全部按键
    capture(): void {
      for (const side of ['left', 'right'] as const) r.vr.press(ACTION_FRAME, SOURCE[side], true);
      r.step(26);
      r.vr.press(ACTION_SHOOT, SOURCE.right, true);
      r.step(1);
      for (const side of ['left', 'right'] as const) r.vr.press(ACTION_FRAME, SOURCE[side], false);
      r.vr.press(ACTION_SHOOT, SOURCE.right, false);
      r.step(SETTLE_TICKS + 1);
    },
    // 截图并走到识别：工作线程收到的那一条
    async toReading(): Promise<Extract<ToWorker, { kind: 'read' }>> {
      r.capture();
      r.step(1);
      await settle();
      const read = r.posts.findLast(m => m.kind === 'read');
      return read ?? assert.fail(`没开始识别：${r.logs.join(' | ')}`);
    },
    // 截图并识别出这几行，推进至首段交给翻译服务
    async toTranslating(lines: Line[]): Promise<void> {
      const read = await r.toReading();
      r.answer({ kind: 'lines', job: read.job, lines, bitmap: read.bitmap, detMs: 1, recMs: 2 });
      await settle();
    },
    // 生效的翻译服务换了、或它发布了状态
    setTranslator(provider: string | null, state: TranslatorState | null): void {
      r.provider = provider;
      r.translatorState = state;
      for (const fn of [...r.watchers]) fn();
    },
    // 停用：工作线程收到关掉之后退出
    async finish(): Promise<void> {
      const closing = r.dispose();
      await settle();
      r.down(null);
      await closing;
    },
    setLocale(locale: Locale): void {
      info.locale = locale;
      for (const fn of [...r.appWatchers]) fn(info);
    },
  };
  const link: Link = {
    post: m => { r.posts.push(m); },
    onMessage: fn => { r.answer = fn; },
    onDown: fn => { r.down = fn; },
    close: () => Promise.resolve(),
  };
  const ctx = {
    id: APP,
    config: setup.config ?? { merge: 'none' },
    dataDir,
    appDir,
    log: (text: string, level?: string) => { r.logs.push(level && level !== 'info' ? `${level}: ${text}` : text); },
    bus: {
      send: (channel: string, data?: unknown) => { r.sent.push([channel, structuredClone(data)]); },
      on: (channel: string, fn: (data: unknown) => void) => {
        listeners.set(channel, [...listeners.get(channel) ?? [], fn]);
        return () => undefined;
      },
    },
    state: {
      set: (data: unknown) => { r.sent.push([STATE, structuredClone(data)]); },
    },
    storage: {
      get: (key: string) => Promise.resolve(storage.get(key) ?? null),
      set: (key: string, value: unknown) => { storage.set(key, value); return Promise.resolve(); },
      delete: (key: string) => { storage.delete(key); return Promise.resolve(); },
    },
    status: { set: (item: unknown) => { r.statuses.push(item); } },
    app: { info, watch: (fn: (info: AppInfo) => void) => { r.appWatchers.push(fn); return () => undefined; } },
    relay: {
      use: (name: string) => {
        assert.equal(name, 'translator');
        return {
          get provider() { return r.provider; },
          get state() { return r.translatorState; },
          watch: (fn: () => void) => { r.watchers.push(fn); return () => undefined; },
          call: (method: string, text: string, target: string, prompt: string) => {
            assert.equal(method, 'translate');
            return new Promise<string>((resolve, reject) => { r.calls.push({ args: [text, target, prompt], resolve, reject }); });
          },
        };
      },
    },
    canvas: {
      open: (entry: string, options: CanvasOptions) => {
        r.opened.push([entry, options]);
        const feed = new FakeFeed();
        r.feeds.push(feed);
        return feed;
      },
    },
    effect: (fn: () => () => Promise<void>) => { r.dispose = fn(); },
  };
  mount(ctx as unknown as MainContext, {
    backend,
    dir: DIR,
    worker: s => {
      // 起工作线程之前主线程先加载运行库
      assert.equal(r.pinned.length, r.setups.length + 1);
      r.setups.push(s);
      return link;
    },
    pin: dll => {
      r.pinned.push(dll);
      if (setup.pinError !== undefined) throw new Error(setup.pinError);
    },
    koffi: () => 'file:///app/node_modules/koffi/index.js',
    fetch: () => Promise.reject(new Error('offline')),
    space: () => Promise.resolve(1024 ** 4),
  });
  return r;
}

const line = (text: string, row: number): Line => {
  const top = 12 + row * 3;
  return { text, score: 1, rtl: false, quad: [12, top, 70, top, 70, top + 2, 12, top + 2] };
};

test('加载：连上 SteamVR，应用清单和动作清单在组件包的 vr 文件夹里；发布一份状态', async t => {
  const r = rig(t);
  await settle();
  const [options] = r.backend.options;
  assert.deepEqual([options?.appKey, options?.appManifest, options?.actionManifest], [APP, path.join(DIR, 'vr', 'manifest.vrmanifest'), path.join(DIR, 'vr', 'actions.json')]);
  assert.ok(fs.existsSync(options?.appManifest ?? '') && fs.existsSync(options?.actionManifest ?? ''));
  const s = r.state();
  assert.deepEqual([s.connected, s.shot.phase, s.reader, s.downloading, s.downloadFault, s.engineFault, s.prompt, s.promptIsDefault], [true, 'idle', 'standard', null, null, null, DEFAULT_PROMPT, true]);
  assert.deepEqual(s.packs.map(p => [p.pack, p.ready]), PACKS.map(pack => [pack, pack === 'standard']));
  assert.deepEqual(s.translator, { id: OTHER, name: null, prompt: true });
  assert.deepEqual([r.overlay.visible, r.opened, r.setups], [false, [], []]);
  await r.finish();
});

test('从取景到译文：截图、识别、逐段翻译，目标语言跟着界面语言，提示词交给用得上它的翻译服务；译文页画好后显示', async t => {
  const r = rig(t);
  await settle();
  await r.toTranslating([line('Hello', 0), line('2024', 1), line('World', 2)]);
  // 工作线程：程序自带的 koffi、运行库、线程数，用 standard 那组模型和它的字典
  assert.deepEqual(r.setups, [{ koffi: 'file:///app/node_modules/koffi/index.js', dll: path.join(r.appDir, 'vendor', 'ocr', 'onnxruntime.dll'), threads: 4, gpu: false }]);
  const read = r.posts.find(m => m.kind === 'read');
  assert.deepEqual(read?.reader, {
    det: path.join(r.modelDir, READERS.standard.det.name), rec: path.join(r.modelDir, READERS.standard.rec.name),
    dict: path.join(r.appDir, 'vendor', 'ocr', 'dict', READERS.standard.dict), rtl: false,
  });
  assert.deepEqual(r.pinned, [path.join(r.appDir, 'vendor', 'ocr', 'onnxruntime.dll')]);
  assert.ok((read?.bitmap.width ?? 0) > 32 && read?.bitmap.rgba.length === (read?.bitmap.width ?? 0) * (read?.bitmap.height ?? 0) * 4);
  // 译文页只开一次：包里的 canvas.js，纹理倍数 1、帧率上限 10
  assert.deepEqual(r.opened, [[SHEET_ENTRY, { width: 1280, height: 853, scale: 1, fps: 10 }]]);
  assert.deepEqual(r.calls.map(c => c.args), [['Hello', 'ja', DEFAULT_PROMPT]]);
  assert.deepEqual(r.state().shot.items.map(i => i.status), ['pending', 'pending', 'pending']);
  r.calls[0]?.resolve('こんにちは');
  await settle();
  assert.deepEqual(r.state().shot.items.map(i => i.status), ['done', 'skipped', 'pending']);
  r.calls[1]?.resolve('世界');
  await settle();
  const s = r.state();
  assert.deepEqual([s.shot.phase, s.shot.items.map(i => i.translated)], ['done', ['こんにちは', null, '世界']]);
  const sheet = r.sheets().at(-1);
  assert.deepEqual([sheet?.width, sheet?.height, sheet?.blocks.map(b => b.text)], [1280, 853, ['こんにちは', '世界']]);
  // 回执和它之后的一帧到了，译文显示在取景矩形后面 1.5 米处
  assert.equal(r.overlay.visible, false);
  r.emit(DRAWN, { rev: sheet?.rev, width: 1280, height: 853 });
  r.feed.push(1, 1280, 853);
  r.step(2);
  assert.deepEqual([r.overlay.visible, r.feed.released, Math.round(r.overlay.pose[11] * 100) / 100], [true, [1], -1.5]);
  // 同样的原文再截一次：用缓存里的译文，不再交给翻译服务
  await r.toTranslating([line('Hello', 0)]);
  await settle();
  assert.deepEqual([r.calls.length, r.state().shot.items.map(i => i.translated), r.opened.length, r.feed.sizes], [2, ['こんにちは'], 1, [[1280, 853]]]);
  await r.finish();
});

test('识别前的处理：已启用的处理项随位图交给工作线程，均未启用时不做任何处理', async t => {
  const plain = rig(t);
  await settle();
  assert.deepEqual((await plain.toReading()).enhance, { contrast: false, sharpen: false, denoise: false });
  await plain.finish();
});

test('识别前的处理：开了提高对比度和降噪的，工作线程收到的写着这两样', async t => {
  const r = rig(t, { config: { merge: 'none', contrast: true, denoise: true } });
  await settle();
  assert.deepEqual((await r.toReading()).enhance, { contrast: true, sharpen: false, denoise: true });
  await r.finish();
});

// 截图、译出一段，译文显示出来
async function shown(r: ReturnType<typeof rig>): Promise<void> {
  await r.toTranslating([line('Hello', 0)]);
  r.calls.at(-1)?.resolve('こんにちは');
  await settle();
  r.emit(DRAWN, { rev: r.sheets().at(-1)?.rev, width: 1280, height: 853 });
  r.feed.push(1, 1280, 853);
  r.step(2);
  assert.equal(r.overlay.visible, true);
}

test('扳机切换：启用且显示译文时按扳机，译文页改为显示原文、状态随之更新，再次按下切回译文；未显示译文时按下不计，截图时的那次按键不计', async t => {
  const r = rig(t, { config: { merge: 'none', triggerToggle: true } });
  await settle();
  const pull = (): void => {
    r.vr.press(ACTION_SHOOT, SOURCE.left, true);
    r.step();
    r.vr.press(ACTION_SHOOT, SOURCE.left, false);
    r.step();
  };
  const now = (): unknown[] => [r.state().shot.original, r.sheets().at(-1)?.blocks.map(b => b.text)];
  pull();
  assert.deepEqual([r.state().shot.original, r.sheets()], [false, []]);
  await shown(r);
  assert.deepEqual(now(), [false, ['こんにちは']]);
  pull();
  assert.deepEqual([now(), r.overlay.visible, r.vr.priority], [[true, ['Hello']], true, 0]);
  pull();
  assert.deepEqual(now(), [false, ['こんにちは']]);
  r.emit(OP, { op: 'clear' });
  const sheets = r.sheets().length;
  pull();
  assert.deepEqual([r.state().shot.original, r.sheets().length], [false, sheets]);
  await r.finish();
});

test('扳机切换：译文页被宿主回收后按扳机不切换，状态仍标记为显示译文', async t => {
  const r = rig(t, { config: { merge: 'none', triggerToggle: true } });
  await settle();
  await shown(r);
  r.feed.tell('gone', 'crashed');
  const sheets = r.sheets().length;
  r.vr.press(ACTION_SHOOT, SOURCE.left, true);
  r.step(2);
  assert.deepEqual([r.overlay.visible, r.state().shot.original, r.sheets().length], [true, false, sheets]);
  await r.finish();
});

test('移动时收起译文：默认启用；关闭时、跟随视线时不收起', async t => {
  for (const [config, stays] of [[{}, false], [{ hideOnMove: false }, true], [{ pin: 'head' }, true]] as const) {
    const r = rig(t, { config: { merge: 'none', ...config } });
    await settle();
    await shown(r);
    r.vr.tilt(ACTION_STICK, SOURCE.left, { x: 0, y: 1 });
    r.step(2);
    assert.deepEqual([r.overlay.visible, r.state().shot.phase, r.state().shot.items[0]?.translated], [stays, 'done', 'こんにちは']);
    await r.finish();
    t.mock.reset();
    t.mock.timers.reset();
  }
});

test('扳机切换：关着(默认)时按扳机什么都不变', async t => {
  const r = rig(t);
  await settle();
  await shown(r);
  const sheets = r.sheets().length;
  r.vr.press(ACTION_SHOOT, SOURCE.left, true);
  r.step(2);
  assert.deepEqual([r.state().shot.original, r.sheets().length], [false, sheets]);
  await r.finish();
});

test('跟随视线：译文跟着头显，在视野正中 1.5 米处；底色的不透明度发给译文页', async t => {
  const r = rig(t, { config: { merge: 'none', pin: 'head', backdrop: 0.5 } });
  await settle();
  await shown(r);
  assert.deepEqual([r.overlay.device, r.overlay.pose.map(v => Math.round(v * 100) / 100 + 0), r.sheets().at(-1)?.backdrop], [0, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -1.5], 0.5]);
  await r.finish();
});

test('目标语言：设置里选了的用它；跟随界面语言的，界面语言变了跟着变', async t => {
  const fixed = rig(t, { config: { target: 'fr', merge: 'none' }, locale: 'ko' });
  await settle();
  await fixed.toTranslating([line('Hello', 0)]);
  assert.deepEqual(fixed.calls.map(c => c.args[1]), ['fr']);
  await fixed.finish();
});

test('目标语言跟随界面语言：界面语言变了之后的截图用新的', async t => {
  const r = rig(t, { locale: 'zh-Hant' });
  await settle();
  await r.toTranslating([line('Hello', 0)]);
  r.setLocale('en');
  await r.toTranslating([line('こんにちは', 0)]);
  assert.deepEqual(r.calls.map(c => c.args.slice(0, 2)), [['Hello', 'zh-Hant'], ['こんにちは', 'en']]);
  await r.finish();
});

test('翻译服务：状态标明不使用提示词的不传递提示词；状态随生效的提供方更新；无生效提供方时各段翻译失败', async t => {
  const r = rig(t);
  await settle();
  r.info.components = [{ id: OTHER, name: { en: 'Other MT' } }] as unknown as AppInfo['components'];
  r.setTranslator(OTHER, { prompt: false });
  assert.deepEqual(r.state().translator, { id: OTHER, name: { en: 'Other MT' }, prompt: false });
  await r.toTranslating([line('Hello', 0)]);
  assert.deepEqual(r.calls.map(c => c.args), [['Hello', 'ja', '']]);
  r.setTranslator(OTHER, null);
  assert.deepEqual(r.state().translator, { id: OTHER, name: { en: 'Other MT' }, prompt: null });
  await r.toTranslating([line('World', 0)]);
  assert.deepEqual([r.calls.length, r.state().shot.items.map(i => [i.status, i.fault, i.detail])], [1, [['failed', 'translator', `${OTHER} is not running`]]]);
  r.setTranslator(null, null);
  assert.deepEqual(r.state().translator, { id: null, name: null, prompt: null });
  await r.toTranslating([line('Again', 0)]);
  assert.deepEqual(r.state().shot.items.map(i => i.detail), ['no translator is selected']);
  assert.deepEqual(r.logs.filter(l => l.startsWith('warn: cannot translate')), [`warn: cannot translate: ${OTHER} is not running`, 'warn: cannot translate: no translator is selected']);
  await r.finish();
});

test('提示词：读取已保存的提示词使用；保存后立即用于下一次翻译并写入组件数据，超过 1000 字的截断至 1000 字；null 恢复为默认提示词', async t => {
  const r = rig(t, { saved: ' keep character names ' });
  await settle();
  assert.deepEqual([r.state().prompt, r.state().promptIsDefault], ['keep character names', false]);
  r.emit(PROMPT, { text: '  be brief  ' });
  await settle();
  assert.deepEqual([r.state().prompt, r.storage.get(PROMPT_KEY)], ['be brief', 'be brief']);
  await r.toTranslating([line('Hello', 0)]);
  assert.deepEqual(r.calls.map(c => c.args), [['Hello', 'ja', 'be brief']]);
  r.emit(PROMPT, { text: '长'.repeat(1300) });
  await settle();
  assert.deepEqual([[...r.state().prompt].length, [...(r.storage.get(PROMPT_KEY) as string)].length], [1000, 1000]);
  const sent = r.sent.length;
  for (const bad of [undefined, 5, { text: 5 }, {}]) r.emit(PROMPT, bad);
  assert.equal(r.sent.length, sent);
  r.emit(PROMPT, null);
  await settle();
  assert.deepEqual([r.state().prompt, r.state().promptIsDefault, r.storage.has(PROMPT_KEY)], [DEFAULT_PROMPT, true, false]);
  // 空的提示词也是用回默认的
  r.emit(PROMPT, { text: '   ' });
  await settle();
  assert.deepEqual([r.state().promptIsDefault, r.storage.has(PROMPT_KEY)], [true, false]);
  await r.finish();
});

test('提示词：已保存的提示词读取完成前发生修改时，读取结果不覆盖修改', async t => {
  const r = rig(t, { saved: 'old' });
  r.emit(PROMPT, { text: 'new' });
  await settle();
  assert.deepEqual([r.state().prompt, r.storage.get(PROMPT_KEY)], ['new', 'new']);
  await r.finish();
});

test('译文页加载好时把现在的内容再发一次；面板上清空后译文收起、状态回到还没截过', async t => {
  const r = rig(t);
  await settle();
  await r.toTranslating([line('Hello', 0)]);
  r.calls[0]?.resolve('こんにちは');
  await settle();
  const before = r.sheets();
  r.emit(SHEET_READY);
  assert.deepEqual([r.sheets().length, r.sheets().at(-1)], [before.length + 1, before.at(-1)]);
  r.emit(OP, { op: 'wipe' });
  assert.equal(r.state().shot.phase, 'done');
  r.emit(OP, { op: 'clear' });
  assert.deepEqual([r.state().shot, r.sheets().at(-1)?.blocks, r.overlay.visible], [{ phase: 'idle', fault: null, items: [], original: false }, [], false]);
  await r.finish();
});

test('识别从右往左书写文字的模型组：交给工作线程的模型组标记 rtl', async t => {
  assert.deepEqual([...RTL_PACKS], ['arabic']);
  const r = rig(t, { pack: 'arabic', config: { merge: 'none', reader: 'arabic' } });
  await settle();
  const read = await r.toReading();
  assert.deepEqual(read.reader, {
    det: path.join(r.modelDir, READERS.arabic.det.name), rec: path.join(r.modelDir, READERS.arabic.rec.name),
    dict: path.join(r.appDir, 'vendor', 'ocr', 'dict', READERS.arabic.dict), rtl: true,
  });
  await r.finish();
});

test('显卡加速：设置开启时交给工作线程的配置为使用显卡，运行库保持不变', async t => {
  const on = rig(t, { config: { gpu: true } });
  await settle();
  await on.toReading();
  const dll = path.join(on.appDir, 'vendor', 'ocr', 'onnxruntime.dll');
  assert.deepEqual([on.setups.map(s => [s.dll, s.gpu]), on.pinned], [[[dll, true]], [dll]]);
  await on.finish();
});

test('主线程加载不了运行库时记一行警告，工作线程照常起(加载不了的原因由它报)', async t => {
  const r = rig(t, { pinError: 'cannot load the library' });
  await settle();
  await r.toReading();
  assert.deepEqual([r.pinned.length, r.setups.length], [1, 1]);
  assert.ok(r.logs.includes('warn: cannot keep onnxruntime loaded: cannot load the library'), r.logs.join(' | '));
  await r.finish();
});

test('无法识别：该组模型未下载完整、运行库缺失时本次截图失败(ocr)，记录一行日志，不改用其他组、不启动工作线程', async t => {
  const missing = rig(t, { models: false });
  await settle();
  missing.capture();
  missing.step(1);
  await settle();
  assert.deepEqual([missing.state().shot.phase, missing.state().shot.fault, missing.setups.length], ['failed', 'ocr', 0]);
  assert.ok(missing.logs.includes('error: capture failed (ocr): the standard models are not downloaded'), missing.logs.join(' | '));
  await missing.finish();
});

test('识别不了：运行库不在时状态里写着原因', async t => {
  const r = rig(t, { runtime: false });
  await settle();
  const file = path.join(r.appDir, 'vendor', 'ocr', 'onnxruntime.dll');
  assert.equal(r.state().engineFault, `${file} is missing`);
  r.capture();
  r.step(1);
  await settle();
  assert.deepEqual([r.state().shot.fault, r.setups.length], ['ocr', 0]);
  assert.ok(r.logs.includes(`error: capture failed (ocr): ${file} is missing`));
  await r.finish();
});

test('取图途中断开：眼睛图像已释放，本次截图失败(image)；显卡设备随后释放', async t => {
  const r = rig(t);
  await settle();
  const { gpu, vr } = r;
  gpu.busy = true;
  r.capture();
  assert.deepEqual([r.state().shot.phase, gpu.images.map(i => i.closed)], ['grabbing', [false, false]]);
  const calls = r.backend.calls.length;
  vr.emit(700);   // VREvent_Quit
  r.step(1);
  assert.deepEqual([gpu.images.map(i => i.closed), gpu.disposed, gpu.live(), r.state().connected, r.state().shot.fault], [[true, true], true, [], false, 'image']);
  const after = r.backend.calls.slice(calls).map(c => c.name);
  assert.ok(after.indexOf('dispose') > after.lastIndexOf('release'));
  await r.finish();
});

test('模型文件：删除一组时待工作线程释放模型后方可删除；闲置 5 分钟后令工作线程释放模型；停用时关闭工作线程', async t => {
  const r = rig(t);
  await settle();
  await r.toTranslating([]);
  assert.deepEqual(r.posts.map(m => m.kind), ['read']);
  r.wait(IDLE_MS - 1);
  assert.equal(r.posts.length, 1);
  r.wait(1);
  assert.deepEqual([IDLE_MS, r.posts.map(m => m.kind)], [300_000, ['read', 'unload']]);
  r.answer({ kind: 'unloaded' });
  r.emit(MODELS, { action: 'remove', pack: 'standard' });
  await settle();
  const file = path.join(r.modelDir, READERS.standard.rec.name);
  assert.deepEqual([r.posts.map(m => m.kind), fs.existsSync(file)], [['read', 'unload', 'unload'], true]);
  r.answer({ kind: 'unloaded' });
  await until('删掉模型文件', () => !fs.existsSync(file) && !r.state().packs.some(p => p.ready));
  assert.deepEqual([fs.existsSync(file), r.state().packs.find(p => p.pack === 'standard')?.ready], [false, false]);
  for (const bad of [null, { action: 'remove', pack: 'latin' }, { action: 'burn' }]) r.emit(MODELS, bad);
  const closing = r.dispose();
  await settle();
  assert.equal(r.posts.at(-1)?.kind, 'close');
  r.down(null);
  await closing;
  assert.equal(r.backend.links[0]?.gpu.disposed, true);
});

test('识别工作线程出错后：下一次截图改用新线程；识别超时的线程同样予以替换', async t => {
  const r = rig(t);
  await settle();
  await r.toReading();
  r.down('out of memory');
  await settle();
  assert.deepEqual([r.state().shot.fault, r.state().engineFault, r.setups.length], ['ocr', 'recognition thread stopped: out of memory', 1]);
  await r.toTranslating([]);
  assert.deepEqual([r.setups.length, r.pinned.length, r.state().shot.phase, r.state().engineFault], [2, 2, 'done', null]);
  assert.ok(r.logs.includes('warn: the recognition thread is replaced: recognition thread stopped: out of memory'));

  await r.toReading();
  r.wait(READ_MS);
  await settle();
  assert.deepEqual([r.state().shot.fault, r.posts.slice(-2).map(m => m.kind)], ['ocr', ['cancel', 'close']]);
  assert.ok(r.logs.includes(`error: capture failed (ocr): recognition did not finish in ${READ_MS} ms`));
  assert.ok(r.logs.includes(`warn: the recognition thread is replaced: recognition did not finish in ${READ_MS} ms`));
  r.down(null);
  await r.toTranslating([]);
  assert.deepEqual([r.setups.length, r.state().shot.phase], [3, 'done']);
  await r.finish();
});

test('停用时正在识别：不因断开另行记录失败日志', async t => {
  const r = rig(t);
  await settle();
  await r.toReading();
  await r.finish();
  assert.deepEqual(r.logs.filter(l => l.includes('capture failed')), []);
});

test('模型文件：下载失败的原因写进状态', async t => {
  const r = rig(t, { models: false });
  await settle();
  r.emit(MODELS, { action: 'download', pack: 'korean' });
  await until('下载失败', () => r.state().downloadFault !== null && r.state().downloading === null);
  assert.deepEqual([r.state().downloadFault?.kind, r.state().downloading], ['other', null]);
  await r.finish();
});
