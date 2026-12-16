// 双眼匹配(components/screen-translate/src/match.ts)：合成的双眼画面上各窗口的距离倒数。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Vec3 } from '../components/_shared/openvr/mat.ts';
import { Matcher } from '../components/screen-translate/src/match.ts';
import { HEAD } from './screen-translate-helpers.ts';
import { board, capture, frameAt, glyphs, linesOn } from './screen-translate-stereo.ts';

// 正对头显、距离 2 米的文字平面；period 为图案重复的周期(字)
function scene(rows: number, columns: number, period?: number) {
  const center: Vec3 = [0.2, 1.5, -2];
  const text = board(center, 0, 0, glyphs(rows, columns, 0.06, 5, period));
  const rect = frameAt(HEAD, center, 0.3, 0.2);
  const { shot, pair } = capture([text], rect);
  return { shot, pair, matcher: new Matcher(shot, pair), lines: linesOn(text, rows, columns, 0.06, shot) };
}

test('窗口：沿每行文字均匀分布，每行至多 6 个，总数至多 32 个；没有纹理的位置不产生窗口', () => {
  const { matcher, lines, shot } = scene(2, 14);
  const windows = matcher.windows(lines);
  assert.equal(windows.length, 10);
  const row = windows.slice(0, 5).map(w => w.x);
  const gaps = row.slice(1).map((x, i) => x - (row[i] ?? NaN));
  assert.ok(gaps.every(g => g > 0 && Math.abs(g - (gaps[0] ?? NaN)) < 2e-3), gaps.join('、'));
  const many = Array.from({ length: 20 }, () => lines).flat();
  assert.equal(matcher.windows(many).length, 32);
  const { width } = shot.bitmap;
  assert.deepEqual(matcher.windows([{ text: 'x', score: 1, rtl: false, quad: [2, 2, width - 2, 2, width - 2, 14, 2, 14] }]), []);
});

test('首次匹配得到距离倒数，细化后更接近实际值', () => {
  const { matcher, lines } = scene(2, 14);
  for (const window of matcher.windows(lines)) {
    const coarse = matcher.coarse(window) ?? assert.fail('没有匹配');
    assert.ok(Math.abs(coarse.w - 0.5) < window.step, `${coarse.w}`);
    const fine = matcher.fine(window, [0, 0, coarse.w]) ?? assert.fail('没有匹配');
    assert.ok(Math.abs(fine.w - 0.5) < window.step / 4 && fine.score > 0.95, `${fine.w}`);
  }
});

test('图案重复的窗口在首次匹配时舍弃', () => {
  const { matcher, lines } = scene(1, 16, 2);
  const [, ...inner] = matcher.windows(lines).slice(0, -1);
  assert.ok(inner.length > 0);
  for (const window of inner) assert.equal(matcher.coarse(window), null);
});
