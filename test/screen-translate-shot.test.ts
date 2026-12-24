// 截图流程(components/screen-translate/src/shot.ts)：取图、识别、翻译、角标和译文页均使用模拟实现，逐帧推进。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import type { Mat34 } from '../components/_shared/mat.ts';
import type { TranslatorFault } from '../components/_shared/translator-client.ts';
import type { Block } from '../components/screen-translate/src/blocks.ts';
import { cropBox, quadOf, sheetSize, type Rect } from '../components/screen-translate/src/frame.ts';
import type { GrabResult } from '../components/screen-translate/src/grab.ts';
import type { Line } from '../components/screen-translate/src/ocr-protocol.ts';
import { readSettings } from '../components/screen-translate/src/settings.ts';
import { textWeight } from '../components/_shared/language.ts';
import { joined, PART_WEIGHT, partsOf } from '../components/screen-translate/src/split.ts';
import { FAIL_STREAK, MAX_CHARS, MAX_SEGMENTS, READ_MS, ReadTimeout, SETTLE_TICKS, Shot } from '../components/screen-translate/src/shot.ts';
import { IDLE_SHOT } from '../components/screen-translate/src/state.ts';
import { defaultRect, settle, VIEW } from './screen-translate-helpers.ts';

const RECT = defaultRect();
const BOX = cropBox(VIEW, RECT) ?? assert.fail('取景矩形不在图像里');
const BITMAP: Bitmap = { width: BOX.right - BOX.left, height: BOX.bottom - BOX.top, rgba: new Uint8Array((BOX.right - BOX.left) * (BOX.bottom - BOX.top) * 4) };
const DONE: GrabResult = { kind: 'done', bitmap: BITMAP, box: BOX, view: VIEW, pair: null };
const GONE = 'steamvr disconnected';   // 断开的原因

// 位图中自上而下第 row 行的一行文字(各行间距较大，不会合并)
const line = (text: string, row: number): Line => {
  const top = 10 + row * 1.5;
  return { text, rtl: false, quad: [10, top, 60, top, 60, top + 1, 10, top + 1] };
};

// 一次还没结果的调用
interface Asked<A, R> {
  args: A;
  resolve(value: R): void;
  reject(error: Error): void;
}

// 一套假依赖：取图、识别和翻译的调用记下来，取图的结果是 grabbed(为 null 时由测试给)，识别和翻译的由测试给
function rig() {
  const r = {
    logs: [] as string[],
    trail: [] as string[],                       // 识别的矩形(busy 有，not busy 无)和译文页的调用，按次序
    busy: null as Rect | null,                   // 最近一次给出的识别的矩形
    drawn: [] as Block[][],                      // 各次 draw 的内容
    heads: [] as Mat34[],                        // 各次 open 给的头显的姿态
    published: 0,
    grabbed: DONE as GrabResult | null,
    grabs: [] as Asked<AbortSignal, GrabResult>[],
    reads: [] as Asked<AbortSignal, Line[]>[],
    asked: [] as Asked<[string, string], string>[],
    measured: [] as number[],                    // 各次计算平面时传入的行数
    surface: Promise.resolve<Rect | null>(null), // 计算平面的结果
    unavailable: null as TranslatorFault | null,
    timers: [] as { ms: number; run(): void; cancelled: boolean }[],   // 各次 after 设置的计时，由测试触发到期
    failOpen: null as Error | null,              // 不是 null 时译文页的 open 抛出它
    failDraw: null as Error | null,              // 不是 null 时译文页的 draw 抛出它
    settings: readSettings({ merge: 'none' }, 'zh-Hans'),
    shot: null as unknown as Shot,
    // 走 n 帧
    tick(n = 1): void {
      for (let i = 0; i < n; i++) r.shot.tick();
    },
    // 截图并走到取图开始，取图的结果由返回值给
    toGrabbing(): Asked<AbortSignal, GrabResult> {
      r.grabbed = null;
      r.shot.capture(RECT);
      r.tick(SETTLE_TICKS + 1);
      r.grabbed = DONE;
      return r.grabs.at(-1) ?? assert.fail('没开始取图');
    },
    // 截图并走到识别开始
    async toReading(): Promise<Asked<AbortSignal, Line[]>> {
      r.shot.capture(RECT);
      r.tick(SETTLE_TICKS + 1);
      await settle();
      return r.reads.at(-1) ?? assert.fail('没开始识别');
    },
    // 截图、识别出这几行，走到翻译开始
    async toTranslating(lines: Line[]): Promise<void> {
      (await r.toReading()).resolve(lines);
      await settle();
    },
    phases: (): string => `${r.shot.state.phase} ${r.shot.state.fault ?? '-'}`,
    statuses: (): string[] => r.shot.state.items.map(i => (i.status === 'failed' ? `failed ${i.fault}` : i.status)),
  };
  r.shot = new Shot({
    grab: (_rect, signal) => new Promise((resolve, reject) => {
      r.grabs.push({ args: signal, resolve, reject });
      signal.addEventListener('abort', () => reject(signal.reason as Error));
      if (r.grabbed) resolve(r.grabbed);
    }),
    // 识别出的各行由测试给，交回的位图是发去识别的那一张
    read: (bitmap, signal) => new Promise((resolve, reject) => {
      r.reads.push({ args: signal, resolve: lines => resolve({ lines, bitmap }), reject });
      signal.addEventListener('abort', () => reject(signal.reason as Error));
    }),
    surface: (_grabbed, lines) => {
      r.measured.push(lines.length);
      return r.surface;
    },
    unavailable: () => r.unavailable,
    translate: (text, target) => new Promise((resolve, reject) => { r.asked.push({ args: [text, target], resolve, reject }); }),
    settings: () => r.settings,
    after: (ms, run) => {
      const timer = { ms, run, cancelled: false };
      r.timers.push(timer);
      return () => { timer.cancelled = true; };
    },
    busy: rect => {
      r.busy = rect;
      r.trail.push(rect ? 'busy' : 'not busy');
    },
    sheet: {
      open: (quad, size) => {
        if (r.failOpen) throw r.failOpen;
        r.trail.push(`sheet.open ${size.width}x${size.height} ${quad.meters.toFixed(3)}`);
        r.heads.push(quad.head);
      },
      draw: blocks => {
        if (r.failDraw) throw r.failDraw;
        r.trail.push('sheet.draw');
        r.drawn.push(blocks);
      },
      show: on => { r.trail.push(`sheet.show ${on}`); },
      clear: () => { r.trail.push('sheet.clear'); },
    },
    publish: () => { r.published++; },
    log: (text, level) => { r.logs.push(level ? `${level}: ${text}` : text); },
  });
  return r;
}

test('截图：隐藏上一次的译文，等待 3 帧后取图；取图后角标变色、译文页就位', async () => {
  const r = rig();
  assert.deepEqual([SETTLE_TICKS, r.shot.state], [3, IDLE_SHOT]);
  r.shot.capture(RECT);
  assert.deepEqual([r.trail, r.phases(), r.published], [['not busy', 'sheet.clear', 'sheet.show true'], 'settling -', 1]);
  r.tick(3);
  assert.deepEqual([r.grabs.length, r.phases()], [0, 'settling -']);
  r.grabbed = null;
  r.tick();
  // 取图期间的帧不再次请求取图
  r.tick(5);
  await settle();
  assert.deepEqual([r.grabs.length, r.phases(), r.reads.length], [1, 'grabbing -', 0]);
  r.grabs[0]?.resolve(DONE);
  await settle();
  const size = sheetSize(RECT);
  // 矩形离眼睛 0.4 米，译文推到 1.5 米处：宽 0.3 × 1.5 / 0.4 米
  assert.deepEqual([r.trail.slice(3), r.busy], [['busy', `sheet.open ${size.width}x${size.height} 1.125`], RECT]);
  assert.deepEqual([r.phases(), r.reads.length], ['reading -', 1]);
  r.tick(5);
  assert.equal(r.grabs.length, 1);
});

test('取图失败：取景矩形超出图像(view)、未取得图像(image)、取图或译文页抛出异常(image)，各记录一行日志，隐藏角标和译文', async () => {
  const r = rig();
  for (const [end, phase, log] of [
    [grab => grab.resolve({ kind: 'failed', fault: 'view', detail: 'frame is outside the 200x200 eye image' }), 'failed view', 'warn: capture failed (view): frame is outside the 200x200 eye image'],
    [grab => grab.resolve({ kind: 'failed', fault: 'image', detail: 'no eye image after 10 tries' }), 'failed image', 'error: capture failed (image): no eye image after 10 tries'],
    [grab => grab.reject(new Error('malformed matrix')), 'failed image', 'error: capture failed (image): malformed matrix'],
    [grab => {
      r.failOpen = new Error('too many canvas pages');
      grab.resolve(DONE);
    }, 'failed image', 'error: capture failed (image): too many canvas pages'],
  ] as [(grab: Asked<AbortSignal, GrabResult>) => void, string, string][]) {
    r.logs.length = 0;
    end(r.toGrabbing());
    await settle();
    assert.deepEqual([r.phases(), r.logs, r.trail.slice(-2), r.busy, r.reads.length], [phase, [log], ['not busy', 'sheet.clear'], null, 0]);
  }
});

test('识别出错视为失败(ocr)；未识别到文字时直接完成，不生成段落', async () => {
  const r = rig();
  (await r.toReading()).reject(new Error('the standard models are not downloaded'));
  await settle();
  assert.deepEqual([r.phases(), r.logs, r.trail.slice(-2)], ['failed ocr', ['error: capture failed (ocr): the standard models are not downloaded'], ['not busy', 'sheet.clear']]);

  const none = rig();
  await none.toTranslating([]);
  assert.deepEqual([none.phases(), none.shot.state.items, none.drawn, none.trail.slice(-2), none.asked.length], ['done -', [], [[]], ['sheet.draw', 'not busy'], 0]);
});

test('合并段落使用设置中的条件：预设条件下无法合并的两行，在自定义放宽行距后合并为一段并翻译', async () => {
  // 两行高 10、之间空 20：行距是行高的 2 倍
  const far: Line[] = [10, 40].map((top, i) => ({ text: i ? 'world' : 'hello', rtl: false, quad: [10, top, 60, top, 60, top + 10, 10, top + 10] }));
  const originals = async (config: Record<string, unknown>): Promise<string[]> => {
    const r = rig();
    r.settings = readSettings(config, 'zh-Hans');
    await r.toTranslating(far);
    return r.shot.state.items.map(i => i.original);
  };
  assert.deepEqual(await originals({ merge: 'wide' }), ['hello', 'world']);
  assert.deepEqual(await originals({ merge: 'custom' }), ['hello', 'world']);
  assert.deepEqual(await originals({ merge: 'custom', mergeLineGap: 2.5 }), ['hello world']);
  // 不是自定时不看这几项
  assert.deepEqual(await originals({ merge: 'standard', mergeLineGap: 2.5 }), ['hello', 'world']);
});

test('逐段翻译：上一段得到结果后才提交下一段；每段得到结果后重绘译文页并发布一次状态；首次绘制完成后隐藏角标', async () => {
  const r = rig();
  await r.toTranslating([line('Hello', 0), line('World', 1), line('Bye', 2)]);
  assert.deepEqual([r.phases(), r.statuses(), r.asked.map(a => a.args)], ['translating -', ['pending', 'pending', 'pending'], [['Hello', 'zh-Hans']]]);
  // 还没有译文的段画虚线框(text 为 null)
  assert.deepEqual([r.drawn.length, r.drawn[0]?.map(b => b.text), r.trail.slice(-2)], [1, [null, null, null], ['sheet.draw', 'not busy']]);
  assert.ok(r.logs.includes('read 3 segments, translating to zh-Hans'));
  const before = r.published;
  r.asked[0]?.resolve('你好');
  await settle();
  assert.deepEqual([r.statuses(), r.asked.map(a => a.args[0]), r.drawn.length, r.published - before], [['done', 'pending', 'pending'], ['Hello', 'World'], 2, 1]);
  assert.deepEqual(r.drawn[1]?.map(b => b.text), ['你好', null, null]);
  r.asked[1]?.resolve('世界');
  await settle();
  assert.equal(r.phases(), 'translating -');
  r.asked[2]?.resolve('再见');
  await settle();
  assert.deepEqual([r.phases(), r.shot.state.items.map(i => i.translated), r.drawn.length, r.published - before], ['done -', ['你好', '世界', '再见'], 4, 3]);
  // 各块自上而下，位置在页面里，颜色是 '#rrggbb'
  const blocks = r.drawn[3] ?? [];
  assert.deepEqual(blocks.map(b => b.text), ['你好', '世界', '再见']);
  for (const b of blocks) assert.ok(b.width > 0 && b.height > 0 && /^#[0-9a-f]{6}$/.test(b.bg) && /^#[0-9a-f]{6}$/.test(b.fg));
  assert.ok((blocks[0]?.y ?? 0) < (blocks[1]?.y ?? 0) && (blocks[1]?.y ?? 0) < (blocks[2]?.y ?? 0));
});

test('无需翻译和过长的段落不提交给翻译服务；某段翻译失败不影响后续段落；这些段落不在译文页上绘制', async () => {
  const r = rig();
  const long = 'word '.repeat(MAX_CHARS / 5 + 1);
  await r.toTranslating([line('12:30', 0), line(long, 1), line('你好世界', 2), line('Hello', 3), line('World', 4)]);
  assert.deepEqual([MAX_CHARS, r.asked.map(a => a.args[0])], [500, ['Hello']]);
  r.asked[0]?.reject(new Error('x.mt did not answer in 12s'));
  await settle();
  r.asked[1]?.resolve('世界');
  await settle();
  assert.deepEqual([r.phases(), r.statuses()], ['done -', ['skipped', 'failed long', 'skipped', 'failed error', 'done']]);
  const [, tooLong, , errored] = r.shot.state.items;
  assert.deepEqual([[...(tooLong?.original ?? '')].length, tooLong?.detail, errored?.detail], [MAX_CHARS, `${long.trim().length} chars, at most 500 per segment`, 'x.mt did not answer in 12s']);
  assert.deepEqual(r.logs.filter(l => l.startsWith('warn')), ['warn: translation failed: x.mt did not answer in 12s']);
  assert.deepEqual(r.drawn.at(-1)?.map(b => b.text), ['世界']);
});

test('长段落的拆分：在句末断开并尽量合并，其次在逗号、空白处断开，均没有时按长度截断；内容不增减', () => {
  assert.deepEqual(partsOf('短句。'), ['短句。']);
  const sentence = `${'字'.repeat(69)}。`;
  assert.deepEqual(partsOf(sentence.repeat(5)), [sentence.repeat(2), sentence.repeat(2), sentence]);
  const clause = `${'字'.repeat(99)}，`;
  assert.deepEqual(partsOf(clause.repeat(3)), [clause, clause, clause]);
  // 句末标点后的引号和连续的标点不与句子分开
  const quoted = `「${'字'.repeat(70)}。」`;
  assert.deepEqual(partsOf(quoted.repeat(4)), [quoted.repeat(2), quoted.repeat(2)]);
  assert.deepEqual(partsOf(`${'字'.repeat(150)}！？${'字'.repeat(30)}`), [`${'字'.repeat(150)}！？`, '字'.repeat(30)]);
  const words = 'word '.repeat(99).trim();
  const parts = partsOf(words);
  assert.equal(parts.join(' '), words);
  assert.ok(parts.length === 2 && parts.every(p => textWeight(p) <= PART_WEIGHT && p.endsWith('word')));
  assert.deepEqual(partsOf('字'.repeat(400)).map(p => p.length), [160, 160, 80]);
  assert.equal(partsOf('v1.2 is out. Get it now.').length, 1);
  assert.deepEqual([joined(['一。', '二。'], 'zh-Hans'), joined(['One.', 'Two.'], 'en'), joined(['하나.', '둘.'], 'ko')], ['一。二。', 'One. Two.', '하나. 둘.']);
});

test('长段落：分几次依次提交，译文接成一段后显示；其中一次出错时整段记为失败，其余部分不再提交', async () => {
  const sentence = `${'x'.repeat(199)}.`;
  const r = rig();
  await r.toTranslating([line(`${sentence} ${sentence}`, 0)]);
  assert.deepEqual(r.asked.map(a => a.args[0]), [sentence]);
  r.asked[0]?.resolve('一。');
  await settle();
  assert.deepEqual([r.asked.length, r.statuses()], [2, ['pending']]);
  r.asked[1]?.resolve('二。');
  await settle();
  assert.deepEqual([r.statuses(), r.shot.state.items[0]?.translated], [['done'], '一。二。']);

  const broken = rig();
  await broken.toTranslating([line(`${sentence} ${sentence}`, 0)]);
  broken.asked[0]?.reject(new Error('timeout'));
  await settle();
  assert.deepEqual([broken.asked.length, broken.statuses()], [1, ['failed error']]);

  const replaced = rig();
  await replaced.toTranslating([line(`${sentence} ${sentence}`, 0)]);
  replaced.shot.clear();
  replaced.asked[0]?.resolve('一。');
  await settle();
  assert.equal(replaced.asked.length, 1);
});

const UNSELECTED: TranslatorFault = { kind: 'unselected', text: 'no translator is selected' };
const STOPPED: TranslatorFault = { kind: 'stopped', text: 'x.mt is not running' };

test('翻译服务未选用或未运行：需要翻译的段落均以该原因标记为失败，仅记录一行日志，不调用翻译；无需翻译的段落不受影响', async () => {
  for (const { kind, text } of [UNSELECTED, STOPPED]) {
    const r = rig();
    r.unavailable = { kind, text };
    await r.toTranslating([line('Hello', 0), line('2024', 1), line('World', 2)]);
    assert.deepEqual([r.phases(), r.statuses(), r.asked.length], ['done -', [`failed ${kind}`, 'skipped', `failed ${kind}`], 0]);
    assert.deepEqual(r.logs.filter(l => l.startsWith('warn')), [`warn: cannot translate: ${text}`]);
    assert.deepEqual(r.shot.state.items.map(i => i.detail), [text, null, text]);
  }
});

test('超过 40 段时只留前 40 段并记一行警告', async () => {
  const r = rig();
  r.unavailable = UNSELECTED;
  await r.toTranslating(Array.from({ length: MAX_SEGMENTS + 5 }, (_, i) => line(`Line ${i}`, i * 0.5)));
  assert.deepEqual([MAX_SEGMENTS, r.shot.state.items.length, r.shot.state.items.at(-1)?.original], [40, 40, 'Line 39']);
  assert.ok(r.logs.includes('warn: 45 segments found, only the first 40 are kept'));
});

test('翻译途中再截图：记一行日志，旧的在途结果回来后不用、不画、不发布', async () => {
  const r = rig();
  await r.toTranslating([line('Hello', 0), line('World', 1)]);
  const old = r.asked[0];
  r.shot.capture(RECT);
  assert.ok(r.logs.includes('capture replaced, dropped 2 pending segments'));
  assert.deepEqual([r.phases(), r.shot.state.items, r.trail.slice(-2)], ['settling -', [], ['sheet.clear', 'sheet.show true']]);
  const [draws, published] = [r.drawn.length, r.published];
  old?.resolve('你好');
  await settle();
  assert.deepEqual([r.drawn.length, r.published, r.asked.length, r.phases()], [draws, published, 1, 'settling -']);
});

test('识别途中再截图：前一次的识别被中止，它的结果不用；取图途中再截图：前一次的取图被中止，它的结果不用', async () => {
  const r = rig();
  const first = await r.toReading();
  r.shot.capture(RECT);
  assert.deepEqual([first.args.aborted, r.logs], [true, ['capture replaced, dropped 0 pending segments']]);
  await settle();
  assert.equal(r.phases(), 'settling -');
  const grab = r.toGrabbing();
  assert.deepEqual([r.phases(), grab.args.aborted], ['grabbing -', false]);
  r.shot.capture(RECT);
  assert.equal(grab.args.aborted, true);
  await settle();
  assert.deepEqual([r.phases(), r.reads.length, r.logs.filter(l => l.includes('failed'))], ['settling -', 1, []]);
});

test('切换：已有译文的段落改为显示原文，待翻译的段落仍显示虚线框，再次切换恢复译文；状态中记录当前显示的内容', async () => {
  const r = rig();
  await r.toTranslating([line('Hello', 0), line('World', 1), line('2024', 2)]);
  r.asked[0]?.resolve('你好');
  await settle();
  const [draws, published] = [r.drawn.length, r.published];
  r.shot.flip();
  assert.deepEqual([r.shot.state.original, r.drawn.at(-1)?.map(b => b.text), r.drawn.length - draws, r.published - published], [true, ['Hello', null, null], 1, 1]);
  // 画着原文时又有一段译好：它也画原文
  r.asked[1]?.resolve('世界');
  await settle();
  assert.deepEqual([r.phases(), r.shot.state.original, r.drawn.at(-1)?.map(b => b.text)], ['done -', true, ['Hello', 'World']]);
  r.shot.flip();
  assert.deepEqual([r.shot.state.original, r.drawn.at(-1)?.map(b => b.text)], [false, ['你好', '世界']]);
});

test('切换：识别未完成或清空后不切换；重新截图、断开或失败时恢复显示译文', async () => {
  const r = rig();
  r.shot.flip();
  await r.toReading();
  r.shot.flip();
  assert.deepEqual([r.shot.state.original, r.drawn.length], [false, 0]);
  r.reads[0]?.resolve([line('Hello', 0)]);
  await settle();
  r.shot.flip();
  r.shot.capture(RECT);
  assert.equal(r.shot.state.original, false);

  const off = rig();
  await off.toTranslating([line('Hello', 0)]);
  off.asked[0]?.resolve('你好');
  await settle();
  off.shot.flip();
  off.shot.detached(GONE);
  assert.deepEqual([off.phases(), off.shot.state.original, off.shot.state.items.length], ['done -', false, 1]);

  const failing = rig();
  await failing.toTranslating([line('Hello', 0)]);
  failing.shot.flip();
  failing.failDraw = new Error('cannot send');
  failing.asked[0]?.resolve('你好');
  await settle();
  assert.deepEqual([failing.phases(), failing.shot.state.original], ['failed show', false]);
});

test('显示设置：对齐方式遵循设置，自动时按原文排列；指定的文字颜色和底色应用于每个区块', async () => {
  const lines = (): Line[] => [
    { text: 'A longer line', rtl: false, quad: [10, 10, 70, 10, 70, 14, 10, 14] },
    { text: 'short', rtl: false, quad: [30, 15, 50, 15, 50, 19, 30, 19] },
  ];
  const drawn = async (config: Record<string, unknown>): Promise<unknown> => {
    const r = rig();
    r.settings = readSettings(config, 'zh-Hans');
    await r.toTranslating(lines());
    return r.drawn.at(-1)?.map(b => [b.align, b.bg, b.fg]);
  };
  // 位图全黑：自动的底色是黑，字色是白
  assert.deepEqual(await drawn({}), [['center', '#000000', '#ffffff']]);
  assert.deepEqual(await drawn({ align: 'right', textColor: 'custom', textColorValue: '#112233', backColor: 'custom', backColorValue: '#ddeeff' }), [['right', '#ddeeff', '#112233']]);
});

test('测得文字所在的平面：译文页移至该平面，各段的位置按平面上的矩形换算；无法计算时留在原处；未识别到文字时不计算', async () => {
  const on: Rect = { ...RECT, center: [RECT.center[0] * 10, 1.6 + (RECT.center[1] - 1.6) * 10, RECT.center[2] * 10], width: RECT.width * 10, height: RECT.height * 10 };
  const size = sheetSize(RECT);
  const r = rig();
  await r.toTranslating([line('Hello', 0)]);
  const plain = r.drawn.at(-1);
  assert.deepEqual([r.measured, r.trail.filter(s => s.startsWith('sheet.open')).length], [[1], 1]);
  r.surface = Promise.resolve(on);
  await r.toTranslating([line('Hello', 0)]);
  assert.equal(r.trail.filter(s => s.startsWith('sheet.open')).at(-1), `sheet.open ${size.width}x${size.height} ${quadOf(on).meters.toFixed(3)}`);
  // 矩形沿视线放大后，文字在页面上的位置不变
  const [a, b] = [plain?.[0], r.drawn.at(-1)?.[0]];
  assert.ok(a && b && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.width - b.width) < 1e-6 && Math.abs(a.y - b.y) < 1e-6);
  await r.toTranslating([]);
  assert.deepEqual(r.measured, [1, 1]);
});

test('计算平面期间再次截图：前一次的结果作废', async () => {
  const r = rig();
  let resolve: (rect: Rect | null) => void = () => {};
  r.surface = new Promise(done => { resolve = done; });
  (await r.toReading()).resolve([line('Hello', 0)]);
  await settle();
  r.shot.capture(RECT);
  const before = r.trail.length;
  resolve(RECT);
  await settle();
  assert.deepEqual([r.trail.length, r.phases(), r.asked.length], [before, 'settling -', 0]);
});

test('移动：译文收起且本次截图之后不再显示，识别和翻译照常完成；尚未取得图像时不受影响；再次截图恢复显示', async () => {
  const r = rig();
  r.shot.leave();
  r.shot.capture(RECT);
  r.shot.leave();
  assert.deepEqual(r.logs, []);
  r.tick(SETTLE_TICKS + 1);
  await settle();
  r.surface = Promise.resolve(RECT);
  r.trail.length = 0;
  r.shot.leave();
  r.shot.leave();
  assert.deepEqual([r.trail, r.logs], [['not busy', 'sheet.clear'], ['the player moved, translation hidden']]);
  r.reads.at(-1)?.resolve([line('Hello', 0)]);
  await settle();
  r.asked.at(-1)?.resolve('你好');
  await settle();
  r.shot.flip();
  assert.deepEqual([r.phases(), r.shot.state.items[0]?.translated, r.shot.state.original, r.drawn], ['done -', '你好', false, []]);
  assert.ok(!r.trail.some(s => s.startsWith('sheet.open') || s === 'busy'));
  await r.toTranslating([line('Hello', 0)]);
  assert.equal(r.drawn.length, 1);
});

test('移动：取图期间推动摇杆同样收起；当前显示原文时状态恢复为译文', async () => {
  const r = rig();
  const grab = r.toGrabbing();
  assert.equal(r.phases(), 'grabbing -');
  r.shot.leave();
  grab.resolve(DONE);
  await settle();
  assert.deepEqual([r.phases(), r.busy, r.trail.some(s => s.startsWith('sheet.open'))], ['reading -', null, false]);
  await r.toTranslating([line('Hello', 0)]);
  r.asked.at(-1)?.resolve('你好');
  await settle();
  r.shot.flip();
  assert.equal(r.shot.state.original, true);
  r.shot.leave();
  assert.equal(r.shot.state.original, false);
});

test('识别期间断开后重新连接：不在新的连接中显示译文，结果仅列在面板中', async () => {
  const r = rig();
  const read = await r.toReading();
  r.shot.detached(GONE);
  r.trail.length = 0;
  r.surface = Promise.resolve(RECT);
  read.resolve([line('Hello', 0)]);
  await settle();
  r.asked.at(-1)?.resolve('你好');
  await settle();
  assert.deepEqual([r.phases(), r.drawn, r.trail.filter(s => s.startsWith('sheet.'))], ['done -', [], []]);
});

test('译文页的位置采用取图时头显的姿态', async () => {
  const r = rig();
  await r.toReading();
  assert.deepEqual(r.heads, [VIEW.head]);
});

test('清空：作废进行中的流程，隐藏角标和译文，恢复到初始状态；之后的帧不执行任何操作', async () => {
  const r = rig();
  await r.toTranslating([line('Hello', 0)]);
  r.shot.clear();
  assert.deepEqual([r.shot.state, r.trail.slice(-2)], [IDLE_SHOT, ['not busy', 'sheet.clear']]);
  const published = r.published;
  r.asked[0]?.resolve('你好');
  await settle();
  r.tick(5);
  assert.deepEqual([r.shot.state, r.published, r.grabs.length], [IDLE_SHOT, published, 1]);
});

test('取景时隐藏译文，取消取景时恢复显示', () => {
  const r = rig();
  r.shot.framing(true);
  r.shot.framing(false);
  assert.deepEqual(r.trail, ['sheet.show false', 'sheet.show true']);
});

test('识别的矩形：取图完成起给出，不受取景影响；识别结束、失败、移动、清空、再次截图、断开、停用时清除', async () => {
  const framed = rig();
  const grab = framed.toGrabbing();
  framed.shot.framing(true);
  assert.deepEqual([framed.phases(), framed.busy], ['grabbing -', null]);
  grab.resolve(DONE);
  await settle();
  assert.deepEqual([framed.phases(), framed.busy], ['reading -', RECT]);
  framed.shot.framing(false);
  assert.equal(framed.busy, RECT);

  const ends: Record<string, (r: ReturnType<typeof rig>, reading: Asked<AbortSignal, Line[]>) => void> = {
    'translating -': (_r, reading) => reading.resolve([line('Hello', 0)]),
    'failed ocr': (_r, reading) => reading.reject(new Error('the standard models are not downloaded')),
    'idle -': r => r.shot.clear(),
    'settling -': r => r.shot.capture(RECT),
  };
  for (const [phases, end] of Object.entries(ends)) {
    const r = rig();
    end(r, await r.toReading());
    await settle();
    assert.deepEqual([r.phases(), r.busy], [phases, null]);
  }
  // 识别仍在进行，角标不再显示
  for (const end of [(r: ReturnType<typeof rig>) => r.shot.leave(), (r: ReturnType<typeof rig>) => r.shot.detached(GONE), (r: ReturnType<typeof rig>) => r.shot.stop()]) {
    const r = rig();
    await r.toReading();
    end(r);
    assert.deepEqual([r.phases(), r.busy], ['reading -', null]);
  }
});

test('识别超过 30 秒未返回结果：中止本次识别并视为失败(ocr)；已返回结果的不再计时', async () => {
  const r = rig();
  const reading = await r.toReading();
  assert.deepEqual([READ_MS, r.timers.map(t => [t.ms, t.cancelled])], [30_000, [[30_000, false]]]);
  r.timers[0]?.run();
  await settle();
  assert.ok(reading.args.reason instanceof ReadTimeout);
  assert.deepEqual([r.phases(), r.logs, r.timers[0]?.cancelled], ['failed ocr', ['error: capture failed (ocr): recognition did not finish in 30000 ms'], true]);

  const quick = rig();
  await quick.toTranslating([line('Hello', 0)]);
  assert.deepEqual(quick.timers.map(t => t.cancelled), [true]);
});

test('翻译服务连续 3 段出错：其余待翻译段落不再提交，以最后一次错误标记为失败，仅额外记录一行日志；无需翻译的段落不受影响', async () => {
  const r = rig();
  await r.toTranslating([line('One', 0), line('Two', 1), line('Three', 2), line('2024', 3), line('Four', 4), line('Five', 5)]);
  for (const i of [0, 1, 2]) {
    r.asked[i]?.reject(new Error(`timeout ${i}`));
    await settle();
  }
  assert.deepEqual([FAIL_STREAK, r.asked.length, r.phases()], [3, 3, 'done -']);
  assert.deepEqual(r.statuses(), ['failed error', 'failed error', 'failed error', 'skipped', 'failed error', 'failed error']);
  assert.deepEqual(r.shot.state.items.map(i => i.detail), ['timeout 0', 'timeout 1', 'timeout 2', null, 'timeout 2', 'timeout 2']);
  assert.deepEqual(r.logs.filter(l => l.startsWith('warn')), [
    'warn: translation failed: timeout 0', 'warn: translation failed: timeout 1', 'warn: translation failed: timeout 2',
    'warn: 3 segments in a row failed, the other 3 are not sent to the translator',
  ]);

  // 中间有一段翻译成功时重新计数
  const mixed = rig();
  await mixed.toTranslating([line('One', 0), line('Two', 1), line('Three', 2), line('Four', 3), line('Five', 4)]);
  for (const answer of [null, null, '三', null, null]) {
    const asked = mixed.asked.at(-1);
    if (answer === null) asked?.reject(new Error('timeout'));
    else asked?.resolve(answer);
    await settle();
  }
  assert.deepEqual([mixed.asked.length, mixed.statuses()], [5, ['failed error', 'failed error', 'done', 'failed error', 'failed error']]);
});

test('识别完成但译文页无法绘制：视为失败(show)，记录一行日志', async () => {
  const r = rig();
  r.failDraw = new Error('the canvas page is gone');
  await r.toTranslating([line('Hello', 0)]);
  assert.deepEqual([r.phases(), r.logs.at(-1), r.asked.length], ['failed show', 'error: capture failed (show): the canvas page is gone', 0]);
});

test('断开：进行中的识别和翻译正常完成；组件停用后断开不记录日志', async () => {
  const r = rig();
  const reading = await r.toReading();
  r.shot.detached(GONE);
  assert.deepEqual([r.phases(), reading.args.aborted, r.logs], ['reading -', false, []]);
  reading.resolve([line('Hello', 0), line('World', 1)]);
  await settle();
  r.shot.detached(GONE);
  r.asked[0]?.resolve('你好');
  await settle();
  r.asked[1]?.resolve('世界');
  await settle();
  assert.deepEqual([r.phases(), r.shot.state.items.map(i => i.translated)], ['done -', ['你好', '世界']]);

  const stopped = rig();
  const grab = stopped.toGrabbing();
  const published = stopped.published;
  stopped.shot.stop();
  stopped.shot.detached(GONE);
  await settle();
  assert.deepEqual([grab.args.aborted, stopped.logs, stopped.published], [true, [], published]);
});

test('断开：隐藏后等待期间、取图期间的本次截图视为失败(image)，取图被中止；已有的结果保留；停用后进行中的结果不发布', async () => {
  const waiting = rig();
  waiting.shot.capture(RECT);
  waiting.shot.detached(GONE);
  waiting.tick(SETTLE_TICKS + 1);
  assert.deepEqual([waiting.phases(), waiting.grabs.length], ['failed image', 0]);

  const r = rig();
  const grab = r.toGrabbing();
  r.shot.detached(GONE);
  await settle();
  assert.deepEqual([r.phases(), grab.args.aborted, r.logs], ['failed image', true, ['warn: capture failed (image): steamvr disconnected']]);

  const done = rig();
  await done.toTranslating([line('Hello', 0)]);
  done.asked[0]?.resolve('你好');
  await settle();
  done.shot.detached(GONE);
  assert.deepEqual([done.phases(), done.statuses()], ['done -', ['done']]);

  const stopped = rig();
  await stopped.toTranslating([line('Hello', 0)]);
  const published = stopped.published;
  stopped.shot.stop();
  stopped.asked[0]?.resolve('你好');
  await settle();
  assert.equal(stopped.published, published);
});
