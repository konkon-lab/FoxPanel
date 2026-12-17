// 识别文字前的图像处理(components/screen-translate/src/ocr-image.ts)：缩放、取出一行、两个模型的输入。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import {
  DET_MAX_SIDE, DET_MIN_SIDE, DET_STRIDE, detSize, detTensor, REC_BATCH, REC_HEIGHT, REC_MAX_WIDTH, REC_MIN_WIDTH, recTensor, recWidth, warp,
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

// 伪随机的位图(各字节 0–255)
function noise(width: number, height: number, seed = 1): Bitmap {
  const rgba = new Uint8Array(width * height * 4);
  let s = seed;
  for (let i = 0; i < rgba.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    rgba[i] = s >>> 24;
  }
  return { width, height, rgba };
}

// 对照：先双线性缩放成取整的中间位图，再逐像素换算成模型输入的值(byte 是位图里的第几个字节)
function twoPass(bitmap: Bitmap, width: number, height: number): (x: number, y: number, byte: number) => number {
  const rgba = new Uint8Array(width * height * 4);
  const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), max);
  const get = (x: number, y: number, k: number): number => bitmap.rgba[(y * bitmap.width + x) * 4 + k] ?? 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const fx = clamp((x + 0.5) * bitmap.width / width - 0.5, 0, bitmap.width - 1);
      const fy = clamp((y + 0.5) * bitmap.height / height - 0.5, 0, bitmap.height - 1);
      const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
      const [x1, y1] = [Math.min(x0 + 1, bitmap.width - 1), Math.min(y0 + 1, bitmap.height - 1)];
      const [tx, ty] = [fx - x0, fy - y0];
      for (let k = 0; k < 4; k++) {
        const top = get(x0, y0, k) * (1 - tx) + get(x1, y0, k) * tx;
        const bottom = get(x0, y1, k) * (1 - tx) + get(x1, y1, k) * tx;
        rgba[(y * width + x) * 4 + k] = Math.round(top * (1 - ty) + bottom * ty);
      }
    }
  }
  return (x, y, byte) => rgba[(y * width + x) * 4 + byte] ?? NaN;
}

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];
const BGR = [2, 1, 0];

test('检测模型的输入是缩放后的位图：双线性，取样点是 (i + 0.5) × 比例 − 0.5，图外取边上的像素；同样大小时就是原图', () => {
  const source: Bitmap = { width: 2, height: 2, rgba: Uint8Array.from([0, 0, 0, 255, 100, 0, 0, 255, 0, 200, 0, 255, 100, 200, 0, 255]) };
  const big = detTensor(source, 4, 4);
  assert.deepEqual(big.dims, [1, 3, 4, 4]);
  // 第 2 个通道是红、第 1 个是绿，各自换回像素值
  const red = (x: number, y: number): number => (big.data[2 * 16 + y * 4 + x] ?? NaN) * 0.225 * 255 + 0.406 * 255;
  const green = (x: number, y: number): number => (big.data[16 + y * 4 + x] ?? NaN) * 0.224 * 255 + 0.456 * 255;
  [0, 25, 75, 100].forEach((v, x) => near(red(x, 0) / 1000, v / 1000));
  [0, 50, 150, 200].forEach((v, y) => near(green(0, y) / 1000, v / 1000));
  near(red(3, 3) / 1000, 0.1);
  const same = noise(5, 3);
  const exact = detTensor(same, 5, 3);
  const at = twoPass(same, 5, 3);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < 15; i++) near(exact.data[c * 15 + i] ?? NaN, ((at(i % 5, Math.floor(i / 5), BGR[c] ?? 0)) / 255 - (DET_MEAN[c] ?? 0)) / (DET_STD[c] ?? 1));
  }
});

test('检测模型的输入：缩小、放大、比例接近 1 时，和先缩放成取整的位图再换算的结果相差不超过取整误差', () => {
  // 中间位图取整最多差半个灰度，换算后是 0.5 / (255 × 标准差)
  const cases = [[[37, 23], [64, 32]], [[100, 61], [64, 64]], [[1400, 90], [1408, 96]], [[300, 200], [96, 64]]] as const;
  for (const [[sw, sh], [w, h]] of cases) {
    const source = noise(sw, sh, sw);
    const out = detTensor(source, w, h);
    const at = twoPass(source, w, h);
    let worst = 0;
    for (let c = 0; c < 3; c++) {
      const std = DET_STD[c] ?? 1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const old = ((at(x, y, BGR[c] ?? 0)) / 255 - (DET_MEAN[c] ?? 0)) / std;
          worst = Math.max(worst, Math.abs((out.data[(c * h + y) * w + x] ?? NaN) - old) * 255 * std);
        }
      }
    }
    assert.ok(worst <= 0.5 + 1e-4, `${sw}×${sh} → ${w}×${h}：差 ${worst} 个灰度`);
  }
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
  const white = detTensor(plain(3, 2, [255, 255, 255]), 3, 2);
  assert.deepEqual(white.dims, [1, 3, 2, 3]);
  assert.equal(white.data.length, 18);
  near(white.data[0] ?? 0, (1 - 0.485) / 0.229);
  near(white.data[6] ?? 0, (1 - 0.456) / 0.224);
  near(white.data[12] ?? 0, (1 - 0.406) / 0.225);
  // 只有蓝是满的：第 0 个通道是亮的，后两个是暗的
  const blue = detTensor(plain(1, 1, [0, 0, 255]), 1, 1);
  near(blue.data[0] ?? 0, (1 - 0.485) / 0.229);
  near(blue.data[1] ?? 0, (0 - 0.456) / 0.224);
  near(blue.data[2] ?? 0, (0 - 0.406) / 0.225);
  // 按行排：第 0 个通道(蓝 = x + y)的第二行第一个
  const g = detTensor(gradient(3, 2), 3, 2);
  near(g.data[3] ?? 0, (1 / 255 - 0.485) / 0.229);
});

test('取出一行：不带旋转的框和裁剪一样；竖长的逆时针转 90°；斜的框取出来是正的；没有大小的框是 null', () => {
  const source = gradient(40, 30);
  const flat = warp(source, [5, 4, 25, 4, 25, 12, 5, 12]);
  assert.deepEqual([flat?.width, flat?.height], [20, 8]);
  for (const [x, y] of [[0, 0], [19, 0], [7, 3], [0, 7], [19, 7]] as const) assert.deepEqual(flat && pixel(flat, x, y), pixel(source, 5 + x, 4 + y));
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

test('识别模型的输入：各行和先缩放成取整的位图再换算的结果相差不超过取整误差，各行右边补的是 0', () => {
  // 放大、缩小、高度正好是 REC_HEIGHT 的行；取整最多差半个灰度，换算后是 0.5 / 127.5
  const lines = [noise(37, 11, 3), noise(500, 90, 4), noise(200, REC_HEIGHT, 5)];
  const out = recTensor(lines);
  const width = out.dims[3] ?? 0;
  let worst = 0;
  for (const [n, line] of lines.entries()) {
    const own = recWidth(line);
    const at = twoPass(line, own, REC_HEIGHT);
    for (let c = 0; c < 3; c++) {
      for (let y = 0; y < REC_HEIGHT; y++) {
        const row = ((n * 3 + c) * REC_HEIGHT + y) * width;
        for (let x = 0; x < own; x++) worst = Math.max(worst, Math.abs((out.data[row + x] ?? NaN) - ((at(x, y, BGR[c] ?? 0)) / 255 - 0.5) / 0.5) * 127.5);
        assert.ok(out.data.subarray(row + own, row + width).every(v => v === 0));
      }
    }
  }
  assert.ok(worst <= 0.5 + 1e-4, `差 ${worst} 个灰度`);
});
