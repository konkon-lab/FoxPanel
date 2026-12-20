// 测距样本的保存(components/screen-translate/src/sample.ts)：文件的内容能重算出同样的平面、只保留最近的几份。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { Vec3 } from '../components/_shared/mat.ts';
import { textPlane } from '../components/screen-translate/src/depth.ts';
import type { EyeView, Rect } from '../components/screen-translate/src/frame.ts';
import type { EyeShot } from '../components/screen-translate/src/grab.ts';
import type { Line, Quad } from '../components/screen-translate/src/ocr-protocol.ts';
import { sampleName, SAMPLES_KEPT, saveSample, type Sample } from '../components/screen-translate/src/sample.ts';
import { HEAD } from './screen-translate-helpers.ts';
import { board, capture, frameAt, glyphs, linesOn } from './screen-translate-stereo.ts';
import { tempDir } from './tts-local-helpers.ts';

const PAUSE = (): Promise<void> => Promise.resolve();

// 2 米处三行文字的一次双眼截图
function sample(): Sample {
  const center: Vec3 = [0.2, 1.5, -2];
  const text = board(center, 20, 0, glyphs(3, 12, 0.06, 5));
  const rect = frameAt(HEAD, center, 0.25, 0.16);
  const { shot, pair } = capture([text], rect);
  return { main: shot, pair, lines: linesOn(text, 3, 12, 0.06, shot), rect, reason: 'only 3 of 13 windows agree on one plane' };
}

// 镜像纹理的透明度可能为 0：把位图的透明通道清零
function transparent(shot: EyeShot): EyeShot {
  const rgba = Uint8Array.from(shot.bitmap.rgba);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 0;
  return { ...shot, bitmap: { ...shot.bitmap, rgba } };
}

test('样本的名字：本地时间，精确到毫秒，各段补零', () => {
  assert.equal(sampleName(new Date(2026, 0, 2, 3, 4, 5, 6)), '20260102-030405006');
  assert.equal(sampleName(new Date(2026, 11, 20, 22, 10, 59, 123)), '20261220-221059123');
});

test('保存：由两张 PNG 和 shot.json 重算出的平面与原来的相同；透明通道为 0 的图像照常可见，识别出的文字不写入', async t => {
  const s = sample();
  const folder = await saveSample(tempDir(t), '20260102-030405006', { ...s, main: transparent(s.main), pair: transparent(s.pair) });
  assert.deepEqual(fs.readdirSync(folder).sort(), ['main.png', 'other.png', 'shot.json']);
  const json = fs.readFileSync(path.join(folder, 'shot.json'), 'utf8');
  const saved = JSON.parse(json) as { reason: string; rect: Rect; quads: Quad[] } & Record<'main' | 'other', { box: EyeShot['box']; view: EyeView }>;
  const shotOf = (eye: 'main' | 'other'): EyeShot => {
    const { width, height, data } = PNG.sync.read(fs.readFileSync(path.join(folder, `${eye}.png`)));
    return { ...saved[eye], bitmap: { width, height, rgba: new Uint8Array(data) } };
  };
  const [main, other] = [shotOf('main'), shotOf('other')];
  assert.deepEqual([main, other].map(x => x.bitmap.rgba[3]), [255, 255]);
  assert.equal(saved.reason, s.reason);
  assert.equal(json.includes('"text"'), false);
  const lines: Line[] = saved.quads.map(quad => ({ quad, text: '', score: 1, rtl: false }));
  assert.deepEqual(await textPlane(main, other, lines, saved.rect, PAUSE), await textPlane(s.main, s.pair, s.lines, s.rect, PAUSE));
});

test('份数：只保留最近的几份，文件夹里的其他内容不动', async t => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'notes'));
  const s = sample();
  const names = Array.from({ length: SAMPLES_KEPT + 2 }, (_, i) => `20260102-03040500${i}`);
  for (const name of names) await saveSample(dir, name, s);
  assert.deepEqual(fs.readdirSync(dir).sort(), [...names.slice(-SAMPLES_KEPT), 'notes']);
});
