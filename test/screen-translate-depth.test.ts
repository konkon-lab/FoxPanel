// 文字所在平面的计算(components/screen-translate/src/depth.ts)：合成的双眼画面，平面的距离和倾斜已知。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cross, dot, position, sub, type Vec3 } from '../components/_shared/openvr/mat.ts';
import { FARTHEST, textPlane } from '../components/screen-translate/src/depth.ts';
import type { Rect } from '../components/screen-translate/src/frame.ts';
import type { Line } from '../components/screen-translate/src/ocr-protocol.ts';
import { HEAD, random } from './screen-translate-helpers.ts';
import { board, capture, frameAt, glyphs, linesOn, onBoard, type Board, type EyesOptions } from './screen-translate-stereo.ts';

const PAUSE = (): Promise<void> => Promise.resolve();

interface Scene extends EyesOptions {
  away: number;      // 平面中心的距离(米)
  yaw?: number;
  pitch?: number;
  rows?: number;
  columns?: number;
  period?: number;
  behind?: Board[];  // 画面中的其他平面
  main?: 'left' | 'right';
}

// 一块文字平面的一次双眼截图；extra 返回额外识别出的行
function scene(s: Scene, extra: (shot: Parameters<typeof linesOn>[4]) => Line[] = () => []) {
  const { away, yaw = 0, pitch = 0, rows = 3, columns = 12 } = s;
  const size = away * 0.03;
  const center: Vec3 = [0.1 * away, 1.6 - 0.05 * away, -away];
  const text = board(center, yaw, pitch, glyphs(rows, columns, size, 5, s.period));
  const rect = frameAt(HEAD, center, Math.atan(columns * 0.03 * 0.55) + 0.02, Math.atan(rows * 0.03 * 1.1) + 0.04);
  const { shot, pair } = capture([text, ...s.behind ?? []], rect, s, s.main);
  return { text, rect, shot, pair, lines: [...linesOn(text, rows, columns, size, shot), ...extra(shot)] };
}

const measured = (s: ReturnType<typeof scene>): ReturnType<typeof textPlane> => textPlane(s.shot, s.pair, s.lines, s.rect, PAUSE);

// 结果与真实平面的差：中心离开平面的距离(米)、法线的夹角(度)
function off(text: Board, rect: Rect): [number, number] {
  const normal = cross(text.right, text.up);
  return [Math.abs(onBoard(text, rect.center)[2]), Math.acos(Math.min(1, dot(normal, rect.normal))) * 180 / Math.PI];
}

test('正对的文字：0.5–8 米的距离误差不超过 1%', async () => {
  for (const away of [0.5, 1.5, 4, 8]) {
    const s = scene({ away });
    const [gap, angle] = off(s.text, (await measured(s)).rect);
    assert.ok(gap < away * 0.01 && angle < 3, `${away} 米处相差 ${gap} 米、${angle}°`);
  }
});

test('倾斜的文字：水平、竖直方向各倾斜时法线的误差不超过 3°；亮度不同、有噪声、两眼外斜、主眼为右眼时同样', async () => {
  const cases: Partial<Scene>[] = [
    { yaw: 40 }, { yaw: -40 }, { pitch: 30 }, { pitch: -40 }, { yaw: 35, pitch: -25 },
    { yaw: 30, gain: 0.7, noise: 20 }, { yaw: 30, cant: 5 }, { yaw: 30, main: 'right' },
  ];
  for (const c of cases) {
    const s = scene({ away: 2.5, ...c });
    const [gap, angle] = off(s.text, (await measured(s)).rect);
    assert.ok(gap < 0.05 && angle < 3, `${JSON.stringify(c)} 相差 ${gap} 米、${angle}°`);
  }
});

test('仅有一行文字：垂直于行的方向无法测得倾斜时，该方向与取景矩形一致', async () => {
  const s = scene({ away: 3, rows: 1, pitch: 40, columns: 20 });
  const { rect, meters, tilt } = await measured(s);
  assert.ok(Math.abs(meters - 3.02) < 0.06 && tilt < 12, `${meters} 米、${tilt}°`);
  assert.ok(Math.abs(onBoard(s.text, rect.center)[2]) < 0.05);
});

test('远近两层文字：采用窗口较多的一层，不得出同时经过两层的倾斜平面', async () => {
  const front = board([0.2, 1.05, -1.2], 0, 0, glyphs(1, 10, 0.025, 7));
  const s = scene({ away: 2, behind: [front] });
  const rect = frameAt(HEAD, [0.2, 1.5, -2], 0.3, 0.45);
  const { shot, pair } = capture([s.text, front], rect);
  const lines = [...linesOn(s.text, 3, 12, 0.06, shot), ...linesOn(front, 1, 10, 0.025, shot)];
  const found = await textPlane(shot, pair, lines, rect, PAUSE);
  const [gap, angle] = off(s.text, found.rect);
  assert.ok(gap < 0.02 && angle < 3 && found.used < found.windows, `${gap} 米、${angle}°`);
});

test('无法计算时抛出写明原因的异常：没有纹理、另一只眼的图像中没有对应的内容', async () => {
  const s = scene({ away: 2 });
  const flat = { ...s.shot, bitmap: { ...s.shot.bitmap, rgba: s.shot.bitmap.rgba.map(() => 128) } };
  await assert.rejects(textPlane(flat, s.pair, s.lines, s.rect, PAUSE), /no usable texture/);
  await assert.rejects(textPlane(s.shot, s.pair, [], s.rect, PAUSE), /no usable texture/);
  const next = random(3);
  const noise = { ...s.pair, bitmap: { ...s.pair.bitmap, rgba: s.pair.bitmap.rgba.map(() => Math.floor(next() * 256)) } };
  await assert.rejects(textPlane(s.shot, noise, s.lines, s.rect, PAUSE), /windows/);
});

test('距离超过 20 米的文字放置在 20 米处', async () => {
  const { meters, tilt, rect } = await measured(scene({ away: 60 }));
  assert.ok(Math.abs(meters - FARTHEST) < 1 && tilt === 0, `${meters} 米`);
  assert.ok(Math.abs(Math.hypot(...sub(rect.center, position(HEAD))) - FARTHEST) < 1.5);
});

test('重复的文字：匹配位置无法确定时拒绝计算，不返回错误的距离', async () => {
  let refused = 0;
  for (const period of [1, 2, 4]) {
    for (const away of [1.36, 2, 2.7, 4, 5.5]) {
      const s = scene({ away, rows: 2, columns: 16, period });
      const found = await measured(s).catch(() => null);
      if (found) assert.ok(Math.abs(found.meters / away - 1) < 0.05, `周期 ${period}、${away} 米处得到 ${found.meters} 米`);
      else refused++;
    }
  }
  assert.ok(refused > 0);
});

test('大幅倾斜、取景框远大于文字：矩形按文字的范围确定，不随取景框延伸', async () => {
  const s = scene({ away: 2, yaw: 55, rows: 4 });
  const rect = frameAt(HEAD, [0.2, 1.5, -2], 0.5, 0.3, 0.5);
  const { shot, pair } = capture([s.text], rect);
  const found = await textPlane(shot, pair, linesOn(s.text, 4, 12, 0.06, shot), rect, PAUSE);
  assert.ok(found.tilt > 40 && found.rect.width < 1.2 && found.rect.height < 1, `${found.tilt}°，${found.rect.width} × ${found.rect.height}`);
});
