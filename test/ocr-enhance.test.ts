// 识别之前对位图做的处理(components/screen-translate/src/ocr-enhance.ts)：降噪、提高对比度、锐化，用合成的小位图查。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import { BAND_ROWS, enhancing, MIN_SPAN, stretch } from '../components/screen-translate/src/ocr-enhance.ts';
import type { Enhance } from '../components/screen-translate/src/settings.ts';

type Pixel = readonly [number, number, number];
// 按设置分段处理完毕：返回结果位图和中途暂停的次数
function walk(source: Bitmap, options: Enhance): { bitmap: Bitmap; steps: number } {
  const work = enhancing(source, options);
  for (let steps = 0; ; steps++) {
    const step = work.next();
    if (step.done) return { bitmap: step.value, steps };
  }
}
const OFF: Enhance = { contrast: false, sharpen: false, denoise: false };
// 只启用降噪、只启用锐化的结果
const denoised = (source: Bitmap): Bitmap => walk(source, { ...OFF, denoise: true }).bitmap;
const sharpened = (source: Bitmap): Bitmap => walk(source, { ...OFF, sharpen: true }).bitmap;

// 照定义逐个像素计算的期望值：of 由 3 × 3 邻域里同一通道的九个值(自上而下、自左而右，图外的按最近的边上的算)得出该通道的新值
function byDefinition({ width, height, rgba }: Bitmap, of: (around: readonly number[]) => number): Bitmap {
  const out = new Uint8ClampedArray(rgba);
  const at = (x: number, y: number, k: number): number => rgba[(Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4 + k] ?? NaN;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (const k of [0, 1, 2]) out[(y * width + x) * 4 + k] = of([-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => at(x + dx, y + dy, k))));
    }
  }
  return { width, height, rgba: new Uint8Array(out.buffer) };
}
// 九个值排序后居中的
const median = (around: readonly number[]): number => [...around].sort((a, b) => a - b)[4] ?? NaN;
// 中间的值加上它和 3 × 3 高斯加权平均之差
const GAUSS = [1, 2, 1, 2, 4, 2, 1, 2, 1];
const apart = (around: readonly number[]): number => (around[4] ?? NaN) * 2 - around.reduce((sum, v, i) => sum + v * (GAUSS[i] ?? NaN), 0) / 16;
// 一张位图，各像素的颜色由 at 给；透明度是像素的序号(0–255 循环)，用于检查其是否被修改
function picture(width: number, height: number, at: (x: number, y: number) => Pixel | number): Bitmap {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = at(i % width, Math.floor(i / width));
    rgba.set([...(typeof v === 'number' ? [v, v, v] : v), i % 256], i * 4);
  }
  return { width, height, rgba };
}
const pixel = (b: Bitmap, x: number, y: number): number[] => [...b.rgba.subarray((y * b.width + x) * 4, (y * b.width + x) * 4 + 3)];
const red = (b: Bitmap, x: number, y: number): number => pixel(b, x, y)[0] ?? NaN;
const alphas = (b: Bitmap): number[] => [...b.rgba].filter((_, i) => i % 4 === 3);

// 左边暗、右边亮，中间一条竖的边
const edge = (low: number, high: number): Bitmap => picture(12, 8, x => (x < 6 ? low : high));

test('三种处理：宽高和透明度不变，不修改传入的位图；单像素和零尺寸的图像也可处理', () => {
  for (const run of [denoised, stretch, sharpened]) {
    const source = picture(9, 7, (x, y) => [x * 25, y * 30, (x * y * 5) % 256]);
    const before = source.rgba.slice();
    const out = run(source);
    assert.deepEqual([out.width, out.height, out.rgba.length], [9, 7, source.rgba.length], run.name);
    assert.deepEqual(alphas(out), alphas(source), run.name);
    assert.deepEqual(source.rgba, before, run.name);
    assert.notEqual(out.rgba, source.rgba, run.name);
    assert.deepEqual(pixel(run(picture(1, 1, () => [10, 120, 230])), 0, 0), [10, 120, 230], run.name);
    assert.deepEqual(run({ width: 0, height: 0, rgba: new Uint8Array(0) }), { width: 0, height: 0, rgba: new Uint8Array(0) }, run.name);
  }
});

test('降噪：移除孤立噪点(含角落和边缘)，笔画的直边保持不变', () => {
  const specks = new Set(['0,0', '5,0', '3,4', '8,7']);
  const out = denoised(picture(9, 8, (x, y) => (specks.has(`${x},${y}`) ? 255 : 40)));
  for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) assert.deepEqual(pixel(out, x, y), [40, 40, 40], `${x},${y}`);
  assert.deepEqual(denoised(edge(30, 200)).rgba, edge(30, 200).rgba);
});

test('降噪：每个像素是 3 × 3 邻域里各通道各自的中位数，图外的按最近的边上的算', () => {
  // 伪随机数
  let seed = 7;
  const next = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256;
  const source = picture(23, 17, () => [next(), next(), next()]);
  assert.deepEqual(denoised(source), byDefinition(source, median));
});

test('提高对比度：亮度的范围拉开到 0–255，中间的按比例；三个通道用同一个变换', () => {
  const out = stretch(edge(100, 150));
  assert.deepEqual([pixel(out, 0, 0), pixel(out, 11, 7)], [[0, 0, 0], [255, 255, 255]]);
  const three = stretch(picture(9, 3, x => (x < 3 ? 100 : x < 6 ? 125 : 150)));
  assert.ok(Math.abs(red(three, 4, 1) - 127.5) <= 0.5);
  // 范围是 100–200：(110, 150, 190) 各自按它换算
  const tinted = stretch(picture(9, 3, x => (x < 3 ? 100 : x < 6 ? [110, 150, 190] : 200)));
  assert.deepEqual(pixel(tinted, 4, 1), [26, 128, 230]);
});

test('提高对比度：孤立噪点不影响范围，超出范围的值截断；相邻的两个像素(横、竖、斜)计入范围', () => {
  // 上半 100、下半 150，几个不挨着的黑点和白点
  const specks = new Map([['0,0', 0], ['5,3', 255], ['20,12', 0], ['39,24', 255]]);
  const ground = (y: number): number => (y < 12 ? 100 : 150);
  const out = stretch(picture(40, 25, (x, y) => specks.get(`${x},${y}`) ?? ground(y)));
  assert.deepEqual([red(out, 0, 0), red(out, 5, 3), red(out, 20, 5), red(out, 20, 20), red(out, 39, 24)], [0, 255, 0, 255, 255]);
  // 两个挨着的黑点：范围从 0 开始，100 不再是最暗的
  for (const other of ['11,10', '9,11', '10,11', '11,11']) {
    const dark = stretch(picture(40, 25, (x, y) => (['10,10', other].includes(`${x},${y}`) ? 0 : ground(y))));
    assert.deepEqual([red(dark, 10, 10), red(dark, 20, 5), red(dark, 20, 20)], [0, 170, 255], other);
  }
});

test('提高对比度：大图里只占千分之几的文字也在范围里，和挨着它的背景的差别不变小', () => {
  // 背景从左到右亮度由 10 增至 60，靠近亮侧有一块亮度为 230 的文字区域，占全部像素的 0.3%
  const source = picture(400, 400, (x, y) => (x >= 360 && x < 384 && y >= 200 && y < 220 ? 230 : 10 + Math.floor(x / 8)));
  const out = stretch(source);
  const gap = (b: Bitmap): number => red(b, 370, 210) - red(b, 390, 210);
  assert.equal(red(out, 370, 210), 255);
  assert.ok(gap(out) >= gap(source), `${gap(out)} < ${gap(source)}`);
  // 暗的文字在亮的背景上一样
  const invert = (b: Bitmap): Bitmap => ({ ...b, rgba: b.rgba.map((v, i) => (i % 4 === 3 ? v : 255 - v)) });
  const dark = stretch(invert(source));
  assert.ok(-gap(dark) >= gap(source));
});

test('提高对比度：纯色或亮度范围过窄的图像保持不变，不放大噪声', () => {
  for (const source of [edge(90, 90), edge(90, 90 + MIN_SPAN - 1)]) assert.deepEqual(stretch(source).rgba, source.rgba);
  assert.notDeepEqual(stretch(edge(90, 90 + MIN_SPAN)).rgba, edge(90, 90 + MIN_SPAN).rgba);
});

test('锐化：增大边缘两侧的差异，远离边缘处和平坦区域保持不变，超出 0–255 的值截断', () => {
  const out = sharpened(edge(100, 160));
  // 紧挨着边的像素：3 × 3 的模糊值里另一侧占 4 / 16，差是 15
  assert.deepEqual([0, 4, 5, 6, 7, 11].map(x => red(out, x, 3)), [100, 100, 85, 175, 160, 160]);
  // 上下两条边上的行和里面的一样
  assert.deepEqual([red(out, 5, 0), red(out, 6, 7)], [85, 175]);
  assert.deepEqual(sharpened(edge(77, 77)).rgba, edge(77, 77).rgba);
  const clamped = sharpened(edge(5, 250));
  assert.deepEqual([red(clamped, 5, 3), red(clamped, 6, 3)], [0, 255]);
});

test('按设置处理：均未启用时返回传入的位图；已启用的处理按降噪、提高对比度、锐化的顺序执行', () => {
  const source = picture(16, 12, (x, y) => (x === 3 && y === 3 ? 255 : x < 8 ? 90 : 140));
  const off = walk(source, OFF);
  assert.deepEqual([off.bitmap === source, off.steps], [true, 0]);
  assert.deepEqual(denoised(source), byDefinition(source, median));
  assert.deepEqual(walk(source, { ...OFF, contrast: true }).bitmap, stretch(source));
  assert.deepEqual(sharpened(source), byDefinition(source, apart));
  const all = walk(source, { contrast: true, sharpen: true, denoise: true }).bitmap;
  assert.deepEqual(all, byDefinition(stretch(byDefinition(source, median)), apart));
  assert.notDeepEqual(all, byDefinition(stretch(byDefinition(source, apart)), median));
});

test('按设置处理：降噪和锐化每 256 行暂停一次，提高对比度完成后暂停一次；各段的结果衔接一致', () => {
  const source = picture(5, BAND_ROWS * 2 + 1, (x, y) => (x * 50 + y * 7) % 256);
  assert.deepEqual([BAND_ROWS, walk(source, { ...OFF, denoise: true }).steps, walk(source, { ...OFF, sharpen: true }).steps, walk(source, { ...OFF, contrast: true }).steps], [256, 3, 3, 1]);
  assert.equal(walk(picture(5, BAND_ROWS, () => 0), { ...OFF, denoise: true }).steps, 1);
  assert.deepEqual(walk(source, { contrast: true, sharpen: true, denoise: true }), {
    bitmap: byDefinition(stretch(byDefinition(source, median)), apart), steps: 7,
  });
});

test('锐化：每个像素加上它和 3 × 3 高斯加权平均之差，图外的按最近的边上的算', () => {
  const source = picture(7, 6, (x, y) => [(x * 37 + y * 91) % 256, (x * y * 13) % 256, (x * x * 9 + y * 40) % 256]);
  assert.deepEqual(sharpened(source), byDefinition(source, apart));
});
