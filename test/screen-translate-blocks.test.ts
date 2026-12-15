// 截图翻译的纯函数：不翻译的段、取色。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import { hexOf, rgbOf, withOpacity } from '../components/screen-translate/src/color.ts';
import { contrast, palette as paletteOf, type Chosen } from '../components/screen-translate/src/palette.ts';
import { skipOf } from '../components/screen-translate/src/skip.ts';

// ---------- 不翻译的段 ----------

test('不翻译：只有数字、符号、单个字母的算数字和符号；单个汉字、假名、谚文照常翻译', () => {
  for (const text of ['123', '12:30', '★★★', '+5%', 'A', 'x 3', '']) assert.equal(skipOf(text, 'en'), 'symbols', text);
  for (const text of ['火', 'あ', '불', 'OK', 'Hp']) assert.equal(skipOf(text, 'en'), null, text);
});

test('不翻译：目标是日语时带假名的、目标是韩语时谚文占一半以上的、目标是中文和粤语时全是汉字的算已经是目标语言', () => {
  assert.equal(skipOf('これは東京です', 'ja'), 'same');
  assert.equal(skipOf('東京', 'ja'), null);
  assert.equal(skipOf('안녕하세요 VR', 'ko'), 'same');
  assert.equal(skipOf('VRChat에서', 'ko'), null);
  for (const target of ['zh-Hans', 'zh-Hant', 'yue', 'ZH-hant']) {
    assert.equal(skipOf('你好，世界 123', target), 'same', target);
    assert.equal(skipOf('你好 world', target), null, target);
    assert.equal(skipOf('東京へ行く', target), null, target);
  }
});

test('不翻译：拉丁字母、西里尔字母的原文不论目标语言都照常翻译；别的文字译成别的语言也照常', () => {
  for (const target of ['en', 'fr', 'de', 'es']) assert.equal(skipOf('Bonjour le monde', target), null, target);
  assert.equal(skipOf('Привет, мир', 'ru'), null);
  assert.equal(skipOf('こんにちは', 'zh-Hans'), null);
  assert.equal(skipOf('你好', 'ja'), null);
  assert.equal(skipOf('안녕하세요', 'en'), null);
});

// ---------- 取色 ----------

// width × height 的位图，各像素的颜色由 at 给
function bitmapOf(width: number, height: number, at: (x: number, y: number) => readonly [number, number, number]): Bitmap {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set([...at(x, y), 255], (y * width + x) * 4);
  return { width, height, rgba };
}

// 两个颜色都取自截图
const AUTO: Chosen = { text: null, background: null };
const palette = (bitmap: Bitmap, box: Parameters<typeof paletteOf>[1], chosen = AUTO): ReturnType<typeof paletteOf> => paletteOf(bitmap, box, chosen);

test('取色：已指定的颜色直接采用；仅指定底色时，取自截图的字色在该底色上对比不足则改用黑色或白色；仅指定字色时底色取自截图', () => {
  const all = { left: 0, top: 0, right: 40, bottom: 20 };
  // 深底浅字
  const bitmap = bitmapOf(40, 20, (x, y) => (y >= 8 && y < 12 && x % 4 === 0 ? [250, 240, 230] : [20, 30, 40]));
  assert.deepEqual(palette(bitmap, all, { text: [1, 2, 3], background: [4, 5, 6] }), { bg: '#040506', fg: '#010203' });
  assert.deepEqual(palette(bitmap, all, { text: null, background: [0, 0, 80] }), { bg: '#000050', fg: '#faf0e6' });
  assert.deepEqual(palette(bitmap, all, { text: null, background: [255, 255, 255] }), { bg: '#ffffff', fg: '#000000' });
  assert.deepEqual(palette(bitmap, all, { text: [30, 40, 50], background: null }), { bg: '#141e28', fg: '#1e2832' });
  // 区域里没有像素
  const none = { left: 90, top: 0, right: 99, bottom: 9 };
  assert.deepEqual(palette(bitmap, none, { text: null, background: [255, 255, 255] }), { bg: '#ffffff', fg: '#000000' });
  assert.deepEqual(palette(bitmap, none, { text: [9, 9, 9], background: null }), { bg: '#000000', fg: '#090909' });
});

test('取色：底色是最多的颜色，字色是和它亮度差得多的像素的平均', () => {
  const bitmap = bitmapOf(40, 20, (x, y) => (y >= 8 && y < 12 && x % 4 === 0 ? [250, 240, 230] : [20, 30, 40]));
  assert.deepEqual(palette(bitmap, { left: 0, top: 0, right: 40, bottom: 20 }), { bg: '#141e28', fg: '#faf0e6' });
});

test('取色：整块一个颜色时字色按底色的亮度用黑或白；字色在底色上看不清时也用黑或白', () => {
  const all = { left: 0, top: 0, right: 16, bottom: 16 };
  assert.deepEqual(palette(bitmapOf(16, 16, () => [240, 240, 240]), all), { bg: '#f0f0f0', fg: '#000000' });
  assert.deepEqual(palette(bitmapOf(16, 16, () => [10, 20, 60]), all), { bg: '#0a143c', fg: '#ffffff' });
  // 灰底上稍亮的字：亮度差够，对比度不到 4.5
  const dim = palette(bitmapOf(16, 16, (x, y) => (x === y ? [200, 200, 200] : [110, 110, 110])), all);
  assert.deepEqual(dim, { bg: '#6e6e6e', fg: '#ffffff' });
  assert.ok(contrast([110, 110, 110], [200, 200, 200]) < 4.5);
});

test('取色：只看给的那块区域，超出位图的部分不看；区域里没有像素时是黑底白字', () => {
  const bitmap = bitmapOf(20, 10, x => (x < 10 ? [200, 0, 0] : [0, 0, 200]));
  assert.equal(palette(bitmap, { left: 0, top: 0, right: 10, bottom: 10 }).bg, '#c80000');
  assert.equal(palette(bitmap, { left: 10, top: -5, right: 99, bottom: 99 }).bg, '#0000c8');
  assert.deepEqual(palette(bitmap, { left: 30, top: 0, right: 40, bottom: 10 }), { bg: '#000000', fg: '#ffffff' });
});

// ---------- 译文页上的块 ----------

test('底色的不透明度写成颜色的最后两位', () => {
  assert.deepEqual([withOpacity('#102030', 1), withOpacity('#102030', 0), withOpacity('#102030', 0.5)], ['#102030ff', '#10203000', '#10203080']);
});

// ---------- 设置和提示词 ----------

test('颜色：#rrggbb 不区分大小写，忽略前后空白；其他写法为 null', () => {
  assert.deepEqual([rgbOf('#1a2B3c'), rgbOf(' #ffffff ')], [[26, 43, 60], [255, 255, 255]]);
  for (const bad of ['', '#fff', '1a2b3c', '#1a2b3g', '#1a2b3c4d', 'red', 0x1a2b3c, null, undefined]) assert.equal(rgbOf(bad), null, String(bad));
  assert.equal(hexOf([26, 43, 60]), '#1a2b3c');
});
