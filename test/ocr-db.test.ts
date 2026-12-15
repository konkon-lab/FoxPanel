// 检测模型输出的后处理(components/screen-translate/src/ocr-db.ts)：概率图 → 各行的四边形。
import test from 'node:test';
import assert from 'node:assert/strict';
import { warp } from '../components/screen-translate/src/ocr-image.ts';
import { boxesOf, cornersOf, DB_BOX_THRESH, DB_MAX_BOXES, DB_MIN_SIDE, DB_THRESH, DB_UNCLIP, hullOf, minRect } from '../components/screen-translate/src/ocr-db.ts';

const W = 200;
const H = 120;

// 在空白概率图上绘制图形
function canvas(width = W, height = H) {
  const map = new Float32Array(width * height);
  return {
    map,
    // 不带旋转的矩形，含两端
    rect(x0: number, y0: number, x1: number, y1: number, p = 0.9) {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) map[y * width + x] = p;
    },
    // 中心 (cx, cy)、长 w 高 h、转了 degrees 度的矩形
    tilted(cx: number, cy: number, w: number, h: number, degrees: number, p = 0.9) {
      const a = degrees * Math.PI / 180;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const u = (x - cx) * Math.cos(a) + (y - cy) * Math.sin(a);
          const v = (y - cy) * Math.cos(a) - (x - cx) * Math.sin(a);
          if (Math.abs(u) <= w / 2 && Math.abs(v) <= h / 2) map[y * width + x] = p;
        }
      }
    },
  };
}
const SAME = { width: W, height: H };

// 外扩的距离：面积 × DB_UNCLIP ÷ 周长
const grow = (w: number, h: number): number => w * h * DB_UNCLIP / (2 * (w + h));

test('两个分开的矩形出两个框：各自向外扩 面积 × 1.5 ÷ 周长，四角从左上起顺时针', () => {
  const c = canvas();
  c.rect(20, 20, 99, 39);     // 像素中心之间宽 79、高 19
  c.rect(30, 70, 149, 89);    // 宽 119、高 19
  const boxes = boxesOf(c.map, W, H, SAME);
  assert.equal(boxes.length, 2);
  const [a, b] = boxes;
  const da = grow(79, 19);
  assert.deepEqual(a?.quad, [Math.round(20 - da), Math.round(20 - da), Math.round(99 + da), Math.round(20 - da), Math.round(99 + da), Math.round(39 + da), Math.round(20 - da), Math.round(39 + da)]);
  const db = grow(119, 19);
  assert.deepEqual(b?.quad, [Math.round(30 - db), Math.round(70 - db), Math.round(149 + db), Math.round(70 - db), Math.round(149 + db), Math.round(89 + db), Math.round(30 - db), Math.round(89 + db)]);
  assert.ok(Math.abs((a?.score ?? 0) - 0.9) < 1e-6);
});

test('坐标按比例换回原图，夹在图内', () => {
  const c = canvas();
  c.rect(20, 20, 99, 39);
  c.rect(0, 100, 60, 119);    // 贴着左下角
  const [a, b] = boxesOf(c.map, W, H, { width: W * 2, height: H * 3 });
  const d = grow(79, 19);
  assert.deepEqual(a?.quad.slice(0, 4), [Math.round((20 - d) * 2), Math.round((20 - d) * 3), Math.round((99 + d) * 2), Math.round((20 - d) * 3)]);
  const [x0, , , , , y2, x3, y3] = b?.quad ?? [];
  assert.deepEqual([x0, x3, y2, y3], [0, 0, H * 3, H * 3]);
});

test('斜 20° 的矩形出斜的四边形：四条边的长度是外扩后的长和高，上边的方向是 20°', () => {
  const c = canvas();
  c.tilted(100, 60, 100, 20, 20);
  const [box] = boxesOf(c.map, W, H, SAME);
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0] = box?.quad ?? [];
  const top = Math.hypot(x1 - x0, y1 - y0);
  const side = Math.hypot(x3 - x0, y3 - y0);
  const d = grow(100, 20);
  assert.ok(Math.abs(top - (100 + 2 * d)) < 4, String(top));
  assert.ok(Math.abs(side - (20 + 2 * d)) < 4, String(side));
  assert.ok(Math.abs(Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI - 20) < 2);
  // 顺时针：上边叉乘右边是正的(y 朝下)
  assert.ok((x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1) > 0);
  assert.ok(Math.abs((x0 + x2) / 2 - 100) < 2 && Math.abs((y0 + y2) / 2 - 60) < 2);
});

test('平均概率不到阈值的、短边太短的、概率不超过二值化阈值的不出框；全空的图出空数组', () => {
  assert.deepEqual(boxesOf(new Float32Array(W * H), W, H, SAME), []);
  const low = canvas();
  low.rect(20, 10, 99, 29, DB_BOX_THRESH - 0.05);
  assert.deepEqual(boxesOf(low.map, W, H, SAME), []);
  const edge = canvas();
  edge.rect(20, 10, 99, 29, DB_BOX_THRESH);
  assert.equal(boxesOf(edge.map, W, H, SAME).length, 1);
  const thin = canvas();
  thin.rect(20, 10, 99, 10 + DB_MIN_SIDE - 1);    // 像素中心之间高 DB_MIN_SIDE − 1
  thin.rect(20, 50, 99, 50);
  thin.rect(150, 50, 150, 50);
  assert.deepEqual(boxesOf(thin.map, W, H, SAME), []);
  const enough = canvas();
  enough.rect(20, 10, 99, 10 + DB_MIN_SIDE);
  assert.equal(boxesOf(enough.map, W, H, SAME).length, 1);
  const faint = canvas();
  faint.rect(20, 10, 99, 29, DB_THRESH);
  assert.deepEqual(boxesOf(faint.map, W, H, SAME), []);
});

test('斜向相邻的像素视为同一区域；带孔的区域仅输出外轮廓的一个框；框的数量有上限', () => {
  const c = canvas();
  c.rect(20, 20, 99, 39);
  c.rect(100, 40, 101, 41);    // 只有角挨着的一小块
  const joined = boxesOf(c.map, W, H, SAME);
  assert.equal(joined.length, 1);
  assert.ok((joined[0]?.quad[2] ?? 0) > 101 + grow(79, 19));
  const ring = canvas();
  ring.rect(20, 10, 119, 49);
  ring.rect(40, 20, 99, 39, 0);
  assert.equal(boxesOf(ring.map, W, H, SAME).length, 1);
  // 每 8 × 8 一个 5 × 5 的小块
  const many = canvas(400, 400);
  for (let y = 0; y + 5 < 400; y += 8) for (let x = 0; x + 5 < 400; x += 8) many.rect(x, y, x + 4, y + 4);
  assert.equal(boxesOf(many.map, 400, 400, { width: 400, height: 400 }).length, DB_MAX_BOXES);
  assert.throws(() => boxesOf(new Float32Array(10), 4, 4, SAME), /are not a 4 × 4 map/);
});

test('凸包和最小外接矩形', () => {
  const square = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }, { x: 2, y: 2 }, { x: 2, y: 0 }, { x: 4, y: 4 }];
  assert.equal(hullOf(square).length, 4);
  assert.deepEqual(hullOf([{ x: 1, y: 1 }, { x: 1, y: 1 }]), [{ x: 1, y: 1 }]);
  // 斜 45° 的正方形：外接矩形跟着它斜，面积是 8 而不是 16
  const diamond = minRect([{ x: 2, y: 0 }, { x: 4, y: 2 }, { x: 2, y: 4 }, { x: 0, y: 2 }]);
  assert.ok(Math.abs(diamond.w * diamond.h - 8) < 1e-9);
  assert.deepEqual([Math.round(diamond.cx), Math.round(diamond.cy)], [2, 2]);
  const dot = minRect([{ x: 3, y: 5 }]);
  assert.deepEqual([dot.cx, dot.cy, dot.w, dot.h], [3, 5, 0, 0]);
  const line = minRect([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 6, y: 8 }]);
  assert.deepEqual([Math.round(Math.max(line.w, line.h)), Math.min(line.w, line.h) < 1e-9], [10, true]);
  // 四角的次序：左上、右上、右下、左下
  assert.deepEqual(cornersOf({ cx: 5, cy: 3, ux: 1, uy: 0, w: 6, h: 2 }), [{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 4 }, { x: 2, y: 4 }]);
  assert.deepEqual(cornersOf({ cx: 5, cy: 3, ux: -1, uy: 0, w: 6, h: 2 }), [{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 4 }, { x: 2, y: 4 }]);
});

test('高而窄的区域无论向哪侧倾斜，四边形的上边均为其靠上的短边；提取的行均从其上端开始读取', () => {
  const SIDE = 200;
  // 每个像素的绿色值为 y：提取的行中绿色值较小的一端对应原图中靠上的一端
  const rgba = new Uint8Array(SIDE * SIDE * 4);
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) rgba[(y * SIDE + x) * 4 + 1] = y;
  const source = { width: SIDE, height: SIDE, rgba };
  for (const degrees of [-20, -10, 0, 10, 20]) {
    const c = canvas(SIDE, SIDE);
    c.tilted(100, 100, 12, 120, degrees);
    const box = boxesOf(c.map, SIDE, SIDE, source)[0] ?? assert.fail(`${degrees}°: 没有框`);
    const [x0, y0, x1, y1, x2, y2, x3, y3] = box.quad;
    const top = Math.hypot(x1 - x0, y1 - y0);
    const side = Math.hypot(x3 - x0, y3 - y0);
    assert.ok(side > 3 * top, `${degrees}°: 上边 ${top}，侧边 ${side}`);
    // 上边朝右，与水平方向的夹角等于倾斜角度，位于下边之上；四角按顺时针排列
    assert.ok(x1 > x0 && Math.abs(Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI - degrees) < 3, `${degrees}°: ${box.quad.join(',')}`);
    assert.ok(y0 + y1 < y2 + y3 && (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1) > 0);
    // 竖长的一行逆时针旋转 90° 后提取：左端对应原图中靠上的一端
    const strip = warp(source, box.quad) ?? assert.fail('warp');
    assert.ok(strip.width > 3 * strip.height);
    const green = (x: number): number => strip.rgba[(Math.floor(strip.height / 2) * strip.width + x) * 4 + 1] ?? 0;
    assert.ok(green(2) < 60 && green(strip.width - 3) > 140, `${degrees}°: ${green(2)} → ${green(strip.width - 3)}`);
  }
});

test('横向区域倾斜不超过 45° 时，上边均为其长边', () => {
  for (const degrees of [-40, -20, 20, 40]) {
    const c = canvas(200, 200);
    c.tilted(100, 100, 120, 12, degrees);
    const [box] = boxesOf(c.map, 200, 200, { width: 200, height: 200 });
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0, , , x3 = 0, y3 = 0] = box?.quad ?? assert.fail('没有框');
    assert.ok(Math.hypot(x1 - x0, y1 - y0) > 3 * Math.hypot(x3 - x0, y3 - y0));
    assert.ok(Math.abs(Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI - degrees) < 3);
  }
});
