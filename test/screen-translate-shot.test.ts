// 截图流程(components/screen-translate/src/shot.ts)：取图、识别、翻译、角标和译文页均使用模拟实现，逐帧推进。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import type { Mat34 } from '../components/_shared/openvr/mat.ts';
import type { Block } from '../components/screen-translate/src/blocks.ts';
import { cropBox, quadOf, sheetSize, type Rect } from '../components/screen-translate/src/frame.ts';
import type { GrabStep } from '../components/screen-translate/src/grab.ts';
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
const DONE: GrabStep = { kind: 'done', bitmap: BITMAP, box: BOX, view: VIEW, pair: null };
const PENDING: GrabStep = { kind: 'pending' };

// 位图中自上而下第 row 行的一行文字(各行间距较大，不会合并)
const line = (text: string, row: number): Line => {
  const top = 10 + row * 1.5;
  return { text, score: 1, rtl: false, quad: [10, top, 60, top, 60, top + 1, 10, top + 1] };
};

// 一次还没结果的调用
interface Asked<A, R> {
  args: A;
  resolve(value: R): void;
  reject(error: Error): void;
}

// 一套假依赖：取图的各步由 steps 给(用完了一直是最后一步)，识别和翻译的调用记下来、由测试给结果
function rig() {
  const r = {
    logs: [] as string[],
    trail: [] as string[],                       // 角标和译文页的调用，按次序
    drawn: [] as Block[][],                      // 各次 draw 的内容
    heads: [] as Mat34[],                        // 各次 open 给的头显的姿态
    published: 0,
    steps: [DONE] as (GrabStep | Error)[],
    grabs: 0,                                    // 开始过几次取图
    stepped: 0,                                  // 取图走过几步
    cancelled: 0,
    connected: true,
    reads: [] as Asked<AbortSignal, Line[]>[],
    asked: [] as Asked<[string, string], string>[],
    measured: [] as number[],                    // 各次计算平面时传入的行数
    surface: Promise.resolve<Rect | null>(null), // 计算平面的结果
    unavailable: null as string | null,
    timers: [] as { ms: number; run(): void; cancelled: boolean }[],   // 各次 after 设置的计时，由测试触发到期
    failDraw: null as Error | null,              // 不是 null 时译文页的 draw 抛出它
    settings: readSettings({ merge: 'none' }, 'zh-Hans'),
    shot: null as unknown as Shot,
    // 走 n 帧
    tick(n = 1): void {
      for (let i = 0; i < n; i++) r.shot.tick();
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
    grab: () => {
      if (!r.connected) return null;
      r.grabs++;
      return {
        step: () => {
          r.stepped++;
          const step = r.steps.length > 1 ? r.steps.shift() : r.steps[0];
          if (step instanceof Error) throw step;
          return step ?? PENDING;
        },
        cancel: () => { r.cancelled++; },
      };
    },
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
    marks: { busy: () => { r.trail.push('marks.busy'); }, hide: () => { r.trail.push('marks.hide'); } },
    sheet: {
      open: (quad, size) => {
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
  assert.deepEqual([r.trail, r.phases(), r.published], [['sheet.clear', 'sheet.show true'], 'settling -', 1]);
  r.tick(3);
  assert.deepEqual([r.grabs, r.phases()], [0, 'settling -']);
  r.steps = [PENDING, PENDING, DONE];
  r.tick();
  assert.deepEqual([r.grabs, r.stepped, r.phases()], [1, 1, 'grabbing -']);
  r.tick();
  assert.equal(r.phases(), 'grabbing -');
  r.tick();
  const size = sheetSize(RECT);
  // 矩形离眼睛 0.4 米，译文推到 1.5 米处：宽 0.3 × 1.5 / 0.4 米
  assert.deepEqual(r.trail.slice(2), ['marks.busy', `sheet.open ${size.width}x${size.height} 1.125`]);
  assert.deepEqual([r.grabs, r.stepped, r.phases(), r.reads.length], [1, 3, 'reading -', 1]);
  // 之后的帧不再调用取图
  r.tick(5);
  assert.equal(r.stepped, 3);
  await settle();
});

test('取图失败：取景矩形超出图像(view)、未取得图像(image)、未连接(image)，各记录一行日志，隐藏角标和译文', () => {
  for (const [step, phase, log] of [
    [{ kind: 'failed', fault: 'view', detail: 'frame is outside the 200x200 eye image' }, 'failed view', 'warn: capture failed (view): frame is outside the 200x200 eye image'],
    [{ kind: 'failed', fault: 'image', detail: 'no eye image after 10 tries' }, 'failed image', 'error: capture failed (image): no eye image after 10 tries'],
  ] as const) {
    const r = rig();
    r.steps = [step];
    r.shot.capture(RECT);
    r.tick(SETTLE_TICKS + 1);
    assert.deepEqual([r.phases(), r.logs, r.trail.slice(2), r.reads.length], [phase, [log], ['marks.hide', 'sheet.clear'], 0]);
  }
  const off = rig();
  off.connected = false;
  off.shot.capture(RECT);
  off.tick(SETTLE_TICKS + 1);
  assert.deepEqual([off.phases(), off.logs], ['failed image', ['error: capture failed (image): steamvr is not connected']]);
});

test('取图时显卡设备丢失：本次截图视为失败(image)，并抛出该错误', () => {
  const r = rig();
  r.steps = [new Error('device removed')];
  r.shot.capture(RECT);
  r.tick(SETTLE_TICKS);
  assert.throws(() => r.tick(), /device removed/);
  assert.deepEqual([r.phases(), r.logs], ['failed image', ['error: capture failed (image): device removed']]);
  r.tick(3);
  assert.equal(r.stepped, 1);
});

test('识别出错视为失败(ocr)；未识别到文字时直接完成，不生成段落', async () => {
  const r = rig();
  (await r.toReading()).reject(new Error('the standard models are not downloaded'));
  await settle();
  assert.deepEqual([r.phases(), r.logs, r.trail.slice(-2)], ['failed ocr', ['error: capture failed (ocr): the standard models are not downloaded'], ['marks.hide', 'sheet.clear']]);

  const none = rig();
  await none.toTranslating([]);
  assert.deepEqual([none.phases(), none.shot.state.items, none.drawn, none.trail.slice(-2), none.asked.length], ['done -', [], [[]], ['sheet.draw', 'marks.hide'], 0]);
});

test('合并段落使用设置中的条件：预设条件下无法合并的两行，在自定义放宽行距后合并为一段并翻译', async () => {
  // 两行高 10、之间空 20：行距是行高的 2 倍
  const far: Line[] = [10, 40].map((top, i) => ({ text: i ? 'world' : 'hello', score: 1, rtl: false, quad: [10, top, 60, top, 60, top + 10, 10, top + 10] }));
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
  assert.deepEqual([r.drawn.length, r.drawn[0]?.map(b => b.text), r.trail.slice(-2)], [1, [null, null, null], ['sheet.draw', 'marks.hide']]);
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

test('没有可用的翻译服务：需要翻译的段落均标记为失败，仅记录一行日志，不调用翻译；无需翻译的段落不受影响', async () => {
  const r = rig();
  r.unavailable = 'no translator is selected';
  await r.toTranslating([line('Hello', 0), line('2024', 1), line('World', 2)]);
  assert.deepEqual([r.phases(), r.statuses(), r.asked.length], ['done -', ['failed translator', 'skipped', 'failed translator'], 0]);
  assert.deepEqual(r.logs.filter(l => l.startsWith('warn')), ['warn: cannot translate: no translator is selected']);
  assert.deepEqual(r.shot.state.items.map(i => i.detail), ['no translator is selected', null, 'no translator is selected']);
});

test('超过 40 段时只留前 40 段并记一行警告', async () => {
  const r = rig();
  r.unavailable = 'no translator is selected';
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

test('识别途中再截图：前一次的识别被中止，它的结果不用；取图途中再截图：前一次的取图取消', async () => {
  const r = rig();
  const first = await r.toReading();
  r.shot.capture(RECT);
  assert.deepEqual([first.args.aborted, r.logs], [true, ['capture replaced, dropped 0 pending segments']]);
  await settle();
  assert.equal(r.phases(), 'settling -');
  r.steps = [PENDING];
  r.tick(SETTLE_TICKS + 1);
  assert.deepEqual([r.phases(), r.cancelled], ['grabbing -', 0]);
  r.shot.capture(RECT);
  assert.equal(r.cancelled, 1);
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
  off.shot.detached();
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
    { text: 'A longer line', score: 1, rtl: false, quad: [10, 10, 70, 10, 70, 14, 10, 14] },
    { text: 'short', score: 1, rtl: false, quad: [30, 15, 50, 15, 50, 19, 30, 19] },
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
  assert.deepEqual([r.trail, r.logs], [['marks.hide', 'sheet.clear'], ['the player moved, translation hidden']]);
  r.reads.at(-1)?.resolve([line('Hello', 0)]);
  await settle();
  r.asked.at(-1)?.resolve('你好');
  await settle();
  r.shot.flip();
  assert.deepEqual([r.phases(), r.shot.state.items[0]?.translated, r.shot.state.original, r.drawn], ['done -', '你好', false, []]);
  assert.ok(!r.trail.some(s => s.startsWith('sheet.open') || s === 'marks.busy'));
  await r.toTranslating([line('Hello', 0)]);
  assert.equal(r.drawn.length, 1);
});

test('移动：取图期间推动摇杆同样收起；当前显示原文时状态恢复为译文', async () => {
  const r = rig();
  r.steps = [PENDING, DONE];
  r.shot.capture(RECT);
  r.tick(SETTLE_TICKS + 1);
  assert.equal(r.phases(), 'grabbing -');
  r.shot.leave();
  r.tick();
  assert.deepEqual([r.phases(), r.trail.some(s => s.startsWith('sheet.open'))], ['reading -', false]);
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
  r.shot.detached();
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
  assert.deepEqual([r.shot.state, r.trail.slice(-2)], [IDLE_SHOT, ['marks.hide', 'sheet.clear']]);
  const published = r.published;
  r.asked[0]?.resolve('你好');
  await settle();
  r.tick(5);
  assert.deepEqual([r.shot.state, r.published, r.grabs], [IDLE_SHOT, published, 1]);
});

test('取景时隐藏译文，取消取景时恢复显示', () => {
  const r = rig();
  r.shot.framing(true);
  r.shot.framing(false);
  assert.deepEqual(r.trail, ['sheet.show false', 'sheet.show true']);
});

test('取景框显示期间角标由取景框使用：上一次识别结束、失败或清空均不隐藏角标，取图完成也不变色；取消取景时若仍在识别，恢复识别中的样式', async () => {
  const r = rig();
  const reading = await r.toReading();
  r.shot.framing(true);
  const marks = (): string[] => r.trail.filter(t => t.startsWith('marks'));
  assert.deepEqual(marks(), ['marks.busy']);
  reading.resolve([line('Hello', 0)]);
  await settle();
  assert.deepEqual([r.phases(), marks()], ['translating -', ['marks.busy']]);
  r.shot.clear();
  assert.deepEqual(marks(), ['marks.busy']);

  const failing = rig();
  const failed = await failing.toReading();
  failing.shot.framing(true);
  failed.reject(new Error('the standard models are not downloaded'));
  await settle();
  assert.deepEqual([failing.phases(), failing.trail.filter(t => t.startsWith('marks'))], ['failed ocr', ['marks.busy']]);

  // 取图过程中显示取景框：取图完成时角标不变；取消取景后仍在识别时，角标切换为识别中的样式；再次截图后恢复正常
  const grabbing = rig();
  grabbing.steps = [PENDING, DONE];
  grabbing.shot.capture(RECT);
  grabbing.tick(SETTLE_TICKS + 1);
  grabbing.shot.framing(true);
  grabbing.tick();
  assert.deepEqual([grabbing.phases(), grabbing.trail.filter(t => t.startsWith('marks'))], ['reading -', []]);
  grabbing.shot.framing(false);
  assert.deepEqual(grabbing.trail.slice(-2), ['sheet.show true', 'marks.busy']);
  grabbing.shot.framing(true);
  grabbing.shot.capture(RECT);
  grabbing.tick(SETTLE_TICKS + 2);
  assert.deepEqual(grabbing.trail.filter(t => t.startsWith('marks')), ['marks.busy', 'marks.busy']);
  await settle();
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
  r.shot.detached();
  assert.deepEqual([r.phases(), reading.args.aborted, r.logs], ['reading -', false, []]);
  reading.resolve([line('Hello', 0), line('World', 1)]);
  await settle();
  r.shot.detached();
  r.asked[0]?.resolve('你好');
  await settle();
  r.asked[1]?.resolve('世界');
  await settle();
  assert.deepEqual([r.phases(), r.shot.state.items.map(i => i.translated)], ['done -', ['你好', '世界']]);

  const stopped = rig();
  stopped.steps = [PENDING];
  stopped.shot.capture(RECT);
  stopped.tick(SETTLE_TICKS + 1);
  const published = stopped.published;
  stopped.shot.stop();
  stopped.shot.detached();
  assert.deepEqual([stopped.cancelled, stopped.logs, stopped.published], [1, [], published]);
});

test('断开：取消进行中的取图并视为失败(image)；已有的结果保留；停用后进行中的结果不发布', async () => {
  const r = rig();
  r.steps = [PENDING];
  r.shot.capture(RECT);
  r.tick(SETTLE_TICKS + 1);
  r.shot.detached();
  assert.deepEqual([r.phases(), r.cancelled, r.logs], ['failed image', 1, ['warn: capture failed (image): steamvr disconnected']]);

  const done = rig();
  await done.toTranslating([line('Hello', 0)]);
  done.asked[0]?.resolve('你好');
  await settle();
  done.shot.detached();
  assert.deepEqual([done.phases(), done.statuses()], ['done -', ['done']]);

  const stopped = rig();
  await stopped.toTranslating([line('Hello', 0)]);
  const published = stopped.published;
  stopped.shot.stop();
  stopped.asked[0]?.resolve('你好');
  await settle();
  assert.equal(stopped.published, published);
});
