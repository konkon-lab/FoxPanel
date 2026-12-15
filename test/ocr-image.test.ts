// 识别文字前的图像处理(components/screen-translate/src/ocr-image.ts)：裁剪、缩放、取出一行、两个模型的输入。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import {
  crop, DET_MAX_SIDE, DET_MIN_SIDE, DET_STRIDE, detSize, detTensor, REC_BATCH, REC_HEIGHT, REC_MAX_WIDTH, REC_MIN_WIDTH, recTensor, recWidth, resize, warp,
} from '../components/screen-translate/src/ocr-image.ts';

// 每个像素的红是 x、绿是 y、蓝是 x + y、透明度 255
function gradient(width: number, height: number): Bitmap {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set([x, y, x + y, 255], (y * width + x) * 4);
  }
  return { width, height, rgba };
}
// 一种颜色的位图
function plain(width: number, height: number, color: readonly [number, number, number]): Bitmap {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([...color, 255], i * 4);
  return { width, height, rgba };
}
const pixel = (b: Bitmap, x: number, y: number): number[] => [...b.rgba.subarray((y * b.width + x) * 4, (y * b.width + x) * 4 + 4)];
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-5, `${a} ≠ ${b}`);

test('裁剪：提取矩形内的像素，超出图像的部分裁去，裁剪后无面积时为 0 × 0', () => {
  const source = gradient(10, 8);
  const part = crop(source, { x: 2, y: 3, width: 4, height: 2 });
  assert.deepEqual([part.width, part.height, part.rgba.length], [4, 2, 32]);
  assert.deepEqual([pixel(part, 0, 0), pixel(part, 3, 1)], [[2, 3, 5, 255], [5, 4, 9, 255]]);
  const edge = crop(source, { x: 8, y: -2, width: 10, height: 4 });
  assert.deepEqual([edge.width, edge.height, pixel(edge, 1, 1)], [2, 2, [9, 1, 10, 255]]);
  for (const rect of [{ x: 20, y: 0, width: 5, height: 5 }, { x: 0, y: 0, width: 0, height: 5 }, { x: 0, y: 9, width: 5, height: 5 }]) {
    assert.deepEqual(crop(source, rect), { width: 0, height: 0, rgba: new Uint8Array(0) });
  }
  // 不修改传入的位图
  assert.deepEqual(source, gradient(10, 8));
});

test('缩放：双线性，取样点是 (i + 0.5) × 比例 − 0.5，图外取边上的像素；同样大小时是复制的一份', () => {
  const source: Bitmap = { width: 2, height: 2, rgba: Uint8Array.from([0, 0, 0, 255, 100, 0, 0, 255, 0, 200, 0, 255, 100, 200, 0, 255]) };
  const big = resize(source, 4, 4);
  assert.deepEqual([big.width, big.height], [4, 4]);
  assert.deepEqual([0, 1, 2, 3].map(x => pixel(big, x, 0)[0]), [0, 25, 75, 100]);
  assert.deepEqual([0, 1, 2, 3].map(y => pixel(big, 0, y)[1]), [0, 50, 150, 200]);
  assert.deepEqual(pixel(big, 3, 3), [100, 200, 0, 255]);
  const copy = resize(source, 2, 2);
  assert.deepEqual(copy, source);
  assert.notEqual(copy.rgba, source.rgba);
  assert.deepEqual(resize(gradient(4, 4), 2, 2).width, 2);
  assert.deepEqual(resize(source, 0, 4), { width: 0, height: 0, rgba: new Uint8Array(0) });
});

test('检测模型的输入尺寸：两边都是步长的倍数，不短于下限、不长于上限', () => {
  assert.deepEqual(detSize(1280, 720), { width: 1280, height: 736 });
  assert.deepEqual(detSize(100, 40), { width: 160, height: 64 });
  assert.deepEqual(detSize(2268, 2520), { width: 1728, height: 1920 });
  assert.deepEqual(detSize(5000, 300), { width: 1920, height: 128 });
  for (const [w, h] of [[100, 40], [2268, 2520], [5000, 300], [5000, 100], [7, 3], [640, 640], [1920, 1080]] as const) {
    const size = detSize(w, h);
    for (const side of [size.width, size.height]) {
      assert.equal(side % DET_STRIDE, 0, `${w} × ${h}`);
      assert.ok(side >= DET_MIN_SIDE && side <= DET_MAX_SIDE, `${w} × ${h} → ${side}`);
    }
  }
});

test('检测模型的输入：[1, 3, 高, 宽]，通道按蓝、绿、红，各自减均值除标准差', () => {
  const white = detTensor(plain(3, 2, [255, 255, 255]));
  assert.deepEqual(white.dims, [1, 3, 2, 3]);
  assert.equal(white.data.length, 18);
  near(white.data[0] ?? 0, (1 - 0.485) / 0.229);
  near(white.data[6] ?? 0, (1 - 0.456) / 0.224);
  near(white.data[12] ?? 0, (1 - 0.406) / 0.225);
  // 只有蓝是满的：第 0 个通道是亮的，后两个是暗的
  const blue = detTensor(plain(1, 1, [0, 0, 255]));
  near(blue.data[0] ?? 0, (1 - 0.485) / 0.229);
  near(blue.data[1] ?? 0, (0 - 0.456) / 0.224);
  near(blue.data[2] ?? 0, (0 - 0.406) / 0.225);
  // 按行排：第 0 个通道(蓝 = x + y)的第二行第一个
  const g = detTensor(gradient(3, 2));
  near(g.data[3] ?? 0, (1 / 255 - 0.485) / 0.229);
});

test('取出一行：不带旋转的框和裁剪一样；竖长的逆时针转 90°；斜的框取出来是正的；没有大小的框是 null', () => {
  const source = gradient(40, 30);
  const flat = warp(source, [5, 4, 25, 4, 25, 12, 5, 12]);
  assert.deepEqual(flat, crop(source, { x: 5, y: 4, width: 20, height: 8 }));
  // 竖长的框：宽 4 高 12，转完宽 12 高 4；框的右上角的像素在左上角，框的左上角的在左下角
  const tall = warp(source, [10, 5, 14, 5, 14, 17, 10, 17]) ?? assert.fail('tall');
  assert.deepEqual([tall.width, tall.height], [12, 4]);
  assert.deepEqual([pixel(tall, 0, 0), pixel(tall, 0, 3), pixel(tall, 11, 0)], [[13, 5, 18, 255], [10, 5, 15, 255], [13, 16, 29, 255]]);
  // 高为宽的 1.5 倍时旋转，略低于该比例时不旋转
  assert.deepEqual([warp(source, [0, 0, 8, 0, 8, 12, 0, 12])?.width, warp(source, [0, 0, 8, 0, 8, 11, 0, 11])?.width], [12, 8]);
  // 转了 90° 的横条(上边在图里朝右)：取出来的左上角是四边形的第一个角
  const turned = warp(source, [20, 5, 20, 25, 16, 25, 16, 5]) ?? assert.fail('turned');
  assert.deepEqual([turned.width, turned.height, pixel(turned, 0, 0), pixel(turned, 19, 0)], [20, 4, [20, 5, 25, 255], [20, 24, 44, 255]]);
  assert.equal(warp(source, [5, 5, 5, 5, 5, 9, 5, 9]), null);
  assert.equal(warp(source, [5, 5, 9, 5, 9, 5, 5, 5]), null);
});

test('识别模型的输入：高固定，宽不小于下限、不大于上限，每行靠左、右边补 0，值在 −1 到 1 之间', () => {
  const short = plain(96, 24, [255, 255, 255]);    // 缩放后宽 192
  const long = plain(960, 24, [0, 0, 255]);        // 缩放后宽 1920
  assert.deepEqual([recWidth(short), recWidth(long), recWidth(plain(10000, 10, [0, 0, 0])), recWidth(plain(10, 31, [0, 0, 0]))], [192, 1920, REC_MAX_WIDTH, 16]);
  const one = recTensor([short]);
  assert.deepEqual(one.dims, [1, 3, REC_HEIGHT, REC_MIN_WIDTH]);
  const at = (t: { data: Float32Array; dims: readonly number[] }, n: number, c: number, y: number, x: number): number => {
    const width = t.dims[3] ?? 0;
    return t.data[((n * 3 + c) * REC_HEIGHT + y) * width + x] ?? NaN;
  };
  assert.deepEqual([at(one, 0, 0, 0, 0), at(one, 0, 2, 47, 191), at(one, 0, 0, 0, 192), at(one, 0, 1, 47, 319)], [1, 1, 0, 0]);
  const two = recTensor([short, long]);
  assert.deepEqual(two.dims, [2, 3, REC_HEIGHT, 1920]);
  // 第二行只有蓝是满的：第 0 个通道是 1，后两个是 −1
  assert.deepEqual([at(two, 1, 0, 10, 1919), at(two, 1, 1, 10, 1919), at(two, 1, 2, 10, 0)], [1, -1, -1]);
  assert.deepEqual([at(two, 0, 0, 10, 191), at(two, 0, 0, 10, 192)], [1, 0]);
  assert.ok(two.data.every(v => v >= -1 && v <= 1));
  assert.deepEqual(recTensor([plain(10000, 10, [0, 0, 0])]).dims, [1, 3, REC_HEIGHT, REC_MAX_WIDTH]);
  assert.ok(REC_BATCH > 0);
});
