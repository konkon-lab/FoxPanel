// 截图翻译的纯函数：不翻译的段、取色、字号、译文页上的块、设置和提示词的收窄、频道和状态的收窄。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import type { XrEye } from '@konkon-lab/foxpanel-sdk';
import { readSheet, sideOf, spotOf, type Block } from '../components/screen-translate/src/blocks.ts';
import { readDrawn, readOp, readPromptPatch } from '../components/screen-translate/src/channels.ts';
import { hexOf, rgbOf, withOpacity } from '../components/screen-translate/src/color.ts';
import { fitSize, FONT_MIN } from '../components/screen-translate/src/fit.ts';
import { cropBox, sheetSize } from '../components/screen-translate/src/frame.ts';
import { HOLD_MS } from '../components/screen-translate/src/gesture.ts';
import type { Line, Quad } from '../components/screen-translate/src/ocr-protocol.ts';
import { contrast, otsu, palette as paletteOf, type Chosen } from '../components/screen-translate/src/palette.ts';
import { customThresholds, paragraphsOf, PRESETS } from '../components/screen-translate/src/paragraphs.ts';
import { cleanPrompt, DEFAULT_PROMPT, PROMPT_CHARS, readPrompt } from '../components/screen-translate/src/prompt.ts';
import { ALIGNS, PINS, TARGETS, type Settings } from '../components/screen-translate/src/settings.ts';
import { skipOf } from '../components/screen-translate/src/skip.ts';
import { IDLE_SHOT, readState, type Shared } from '../components/screen-translate/src/state.ts';
import { defaultRect, readSettings, VIEW } from './screen-translate-helpers.ts';

const EYE_LEFT: XrEye = 0;
const EYE_RIGHT: XrEye = 1;

// ---------- 不翻译的段 ----------

test('不翻译：只有数字、符号、单个字母的算数字和符号；单个汉字、假名、谚文照常翻译', () => {
  for (const text of ['123', '12:30', '★★★', '+5%', 'A', 'x 3', '']) assert.equal(skipOf(text, 'en'), true, text);
  for (const text of ['火', 'あ', '불', 'OK', 'Hp']) assert.equal(skipOf(text, 'en'), false, text);
});

test('不翻译：目标是日语时带假名的、目标是韩语时谚文占一半以上的、目标是中文和粤语时全是汉字的算已经是目标语言', () => {
  assert.equal(skipOf('これは東京です', 'ja'), true);
  assert.equal(skipOf('東京', 'ja'), false);
  assert.equal(skipOf('안녕하세요 VR', 'ko'), true);
  assert.equal(skipOf('VRChat에서', 'ko'), false);
  for (const target of ['zh-Hans', 'zh-Hant', 'yue', 'ZH-hant']) {
    assert.equal(skipOf('你好，世界 123', target), true, target);
    assert.equal(skipOf('你好 world', target), false, target);
    assert.equal(skipOf('東京へ行く', target), false, target);
  }
});

test('不翻译：拉丁字母、西里尔字母的原文不论目标语言都照常翻译；别的文字译成别的语言也照常', () => {
  for (const target of ['en', 'fr', 'de', 'es']) assert.equal(skipOf('Bonjour le monde', target), false, target);
  assert.equal(skipOf('Привет, мир', 'ru'), false);
  assert.equal(skipOf('こんにちは', 'zh-Hans'), false);
  assert.equal(skipOf('你好', 'ja'), false);
  assert.equal(skipOf('안녕하세요', 'en'), false);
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

test('取色：大津法的分界落在两团亮度之间，各像素同一亮度时没有分界', () => {
  const split = otsu([...Array<number>(90).fill(30), ...Array<number>(10).fill(200)]);
  assert.ok(split !== null && split >= 30 && split < 200, String(split));
  assert.equal(otsu(Array<number>(50).fill(128)), null);
  assert.equal(otsu([]), null);
});

test('取色：笔画和底色的分界随区域里的亮度而定', () => {
  // 浅灰底上的中灰字：亮度差不大，字色仍取自笔画
  const bitmap = bitmapOf(40, 20, (x, y) => (y >= 8 && y < 12 && x % 4 === 0 ? [20, 20, 20] : [190, 190, 190]));
  assert.deepEqual(palette(bitmap, { left: 0, top: 0, right: 40, bottom: 20 }), { bg: '#bebebe', fg: '#141414' });
  // 底色有明暗渐变、字比渐变亮得多：字色只取笔画
  const ramp = bitmapOf(40, 20, (x, y) => (y >= 8 && y < 12 && x % 4 === 0 ? [255, 255, 255] : x < 30 ? [20, 20, 20] : [60, 60, 60]));
  assert.deepEqual(palette(ramp, { left: 0, top: 0, right: 40, bottom: 20 }), { bg: '#141414', fg: '#ffffff' });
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

// ---------- 字号 ----------

test('字号：取放得下的最大整数，问的次数是对数级的；都放不下、上限比下限小时给下限', () => {
  let asked = 0;
  const upTo = (limit: number) => (px: number): boolean => {
    asked++;
    return px <= limit;
  };
  assert.equal(fitSize(upTo(37), 10, 200), 37);
  assert.ok(asked <= 10, `问了 ${asked} 次`);
  assert.deepEqual([fitSize(upTo(500), 10, 200), fitSize(upTo(10), 10, 200), fitSize(upTo(3), 10, 200), fitSize(upTo(50), 10, 4)], [200, 10, 10, 10]);
  assert.equal(FONT_MIN, 10);
});

// ---------- 译文页上的块 ----------

const quadOf = (left: number, top: number, right: number, bottom: number): Quad => [left, top, right, top, right, bottom, left, bottom];
const lineOf = (text: string, left: number, top: number, right: number, bottom: number): Line => ({ text, rtl: false, quad: quadOf(left, top, right, bottom) });

test('块的位置：位图里的框经眼睛的图像换到取景矩形上，落在译文页对应的位置；行高按同样的比例', () => {
  const rect = defaultRect();
  const box = cropBox(VIEW, rect);
  assert.ok(box);
  const page = sheetSize(rect);
  assert.deepEqual(page, { width: 1280, height: 853 });
  // 取景矩形在图像里是 x 62.5–137.5、y 75–125：裁出的位图比它四周各多 8 个像素(取整后)
  const inside = { left: 62.5 - box.left, top: 75 - box.top, width: 75, height: 50 };
  const lines = [lineOf('上半行', inside.left, inside.top, inside.left + inside.width, inside.top + 10), lineOf('第二行', inside.left, inside.top + 10, inside.left + inside.width / 2, inside.top + 20)];
  const [whole] = paragraphsOf([lineOf('整块', inside.left, inside.top, inside.left + inside.width, inside.top + inside.height)], null);
  assert.ok(whole);
  const spot = spotOf(whole, box, VIEW, rect);
  assert.ok(spot);
  for (const [got, want] of [[spot.x, 0], [spot.y, 0], [spot.width, page.width], [spot.height, 853.33], [spot.line, 853.33]] as const) assert.ok(Math.abs(got - want) < 0.5, `${got} ≠ ${want}`);
  const [, second] = paragraphsOf(lines, null);
  assert.ok(second);
  const part = spotOf(second, box, VIEW, rect);
  assert.ok(part);
  // 位图的一个像素在页面上是 1280 / 75 个像素
  const k = 1280 / 75;
  for (const [got, want] of [[part.x, 0], [part.y, 10 * k], [part.width, 37.5 * k], [part.height, 10 * k], [part.line, 10 * k]] as const) assert.ok(Math.abs(got - want) < 0.5, `${got} ≠ ${want}`);
});

test('块的位置：伸出取景矩形的夹进页面，整个在页面外的没有位置', () => {
  const rect = defaultRect();
  const box = cropBox(VIEW, rect);
  assert.ok(box);
  const spotFor = (line: Line) => {
    const [p] = paragraphsOf([line], null);
    assert.ok(p);
    return spotOf(p, box, VIEW, rect);
  };
  const edge = spotFor(lineOf('边上', 0, 20, 30, 30));
  assert.ok(edge);
  assert.equal(edge.x, 0);
  assert.ok(edge.width > 0 && edge.width < 30 * 1280 / 75);
  assert.equal(spotFor(lineOf('外面', 0, 0, 5, 5)), null);
});

// 这些行并成的一段靠哪边排
function sideOfLines(lines: readonly Line[], rule = PRESETS.standard): string {
  const [p, ...rest] = paragraphsOf(lines, rule);
  assert.ok(p && rest.length === 0);
  return sideOf(p);
}

test('对齐：判断各行左侧、中线、右侧何者对齐，优先判断左侧；仅一行或均不对齐时左对齐', () => {
  // 各排的左右两边(像素)，一排高 10
  const side = (...rows: [number, number][]): string => sideOfLines(rows.map(([left, right], i) => lineOf(`第${i}排文字`, left, i * 12, right, i * 12 + 10)));
  assert.equal(side([0, 100]), 'left');
  assert.equal(side([0, 100], [3, 60], [0, 80]), 'left');
  assert.equal(side([0, 100], [20, 80], [10, 91]), 'center');
  assert.equal(side([0, 100], [40, 100], [20, 98]), 'right');
  // 左右都齐的按靠左；哪边都不齐的也按靠左
  assert.equal(side([0, 100], [0, 100]), 'left');
  assert.equal(side([20, 100], [0, 100], [0, 50]), 'left');
});

test('对齐：同一排里的几个框合起来算一排；从右往左写的先看右边，只有一排时靠右', () => {
  const split = [lineOf('左半', 0, 0, 45, 10), lineOf('右半', 50, 0, 100, 10), lineOf('下一排', 20, 12, 80, 22)];
  assert.equal(sideOfLines(split), 'center');
  const rtl = (...rows: [number, number][]): string => sideOfLines(rows.map(([left, right], i): Line => ({ ...lineOf('مرحبا بك', left, i * 12, right, i * 12 + 10), rtl: true })));
  assert.deepEqual([rtl([0, 100]), rtl([0, 100], [0, 100]), rtl([0, 100], [0, 60])], ['right', 'right', 'left']);
});

test('对齐：竖排靠书写的起始边，不看各列的长短', () => {
  // 三列宽 20、间隔 24，长度依次为各值
  const columns = (...heights: number[]): string => sideOfLines(heights.map((height, i) => lineOf(`第${i}列`, i * 24, 0, i * 24 + 20, height)));
  assert.deepEqual([columns(200, 40, 200), columns(200, 200, 200), columns(200, 200, 40), columns(200, 200)], ['left', 'left', 'left', 'left']);
});

test('对齐：几个框是否在同一排里和并成段落时的判断相同', () => {
  // 上面两个框上下错开 14，重叠 6(0.3 行高)；下面一排和它们合起来的中线对齐
  const lines = [lineOf('左半', 0, 0, 50, 20), lineOf('右半', 60, 14, 110, 34), lineOf('下一排文字', 20, 40, 90, 60)];
  const rule = (sameRow: number) => customThresholds({ lineGap: 0.7, sameRow, tiltDegrees: 15, verticalRatio: 1.5 });
  assert.equal(sideOfLines(lines, rule(0.2)), 'center');
});

test('底色的不透明度写成颜色的最后两位', () => {
  assert.deepEqual([withOpacity('#102030', 1), withOpacity('#102030', 0), withOpacity('#102030', 0.5)], ['#102030ff', '#10203000', '#10203080']);
});

test('译文页收到的内容：合格的原样使用；缺项、非有限数、颜色或文字格式不合格时整份不予采用', () => {
  const block: Block = { x: 1, y: 2, width: 30, height: 40, line: 12, text: '你好', align: 'center', bg: '#102030', fg: '#ffffff' };
  const sheet = { rev: 3, width: 1280, height: 720, backdrop: 0.4, blocks: [block, { ...block, text: null }] };
  assert.deepEqual(readSheet(sheet), sheet);
  assert.deepEqual(readSheet({ ...sheet, blocks: [] }), { ...sheet, blocks: [] });
  for (const bad of [null, 'x', { ...sheet, rev: '3' }, { ...sheet, width: Infinity }, { rev: 3, width: 1, height: 1 }, { ...sheet, blocks: [{ ...block, x: NaN }] },
    { ...sheet, backdrop: undefined }, { ...sheet, backdrop: 1.1 }, { ...sheet, backdrop: NaN }, { ...sheet, blocks: [{ ...block, align: 'auto' }] },
    { ...sheet, blocks: [{ ...block, text: 5 }] }, { ...sheet, blocks: [{ ...block, bg: 'red' }] }, { ...sheet, blocks: [{ ...block, fg: '#FFF' }] }, { ...sheet, blocks: [block, null] }]) {
    assert.equal(readSheet(bad), null, JSON.stringify(bad));
  }
});

// ---------- 设置和提示词 ----------

// 清单里的默认值收窄出来的
const DEFAULTS: Settings = {
  target: 'en', eye: EYE_LEFT, merge: PRESETS.standard, reader: 'standard', blockInput: true, threads: 4, gpu: false, keepFailures: false,
  display: { pin: 'world', backdrop: 1, align: 'auto', text: null, background: null, hideOnMove: true, triggerToggle: false },
  framing: { markColor: [255, 255, 255], markOpacity: 1, gripForce: 0.5, holdMs: HOLD_MS },
  enhance: { contrast: false, sharpen: false, denoise: false },
};

test('颜色：#rrggbb 不区分大小写，忽略前后空白；其他写法为 null', () => {
  assert.deepEqual([rgbOf('#1a2B3c'), rgbOf(' #ffffff ')], [[26, 43, 60], [255, 255, 255]]);
  for (const bad of ['', '#fff', '1a2b3c', '#1a2b3g', '#1a2b3c4d', 'red', 0x1a2b3c, null, undefined]) assert.equal(rgbOf(bad), null, String(bad));
  assert.equal(hexOf([26, 43, 60]), '#1a2b3c');
});

test('设置：auto 和不认识的目标语言用界面语言；模型和线程数不合格时抛出，别的项不合格时按清单里的默认值', () => {
  assert.deepEqual(readSettings({}, 'ja'), { ...DEFAULTS, target: 'ja' });
  assert.deepEqual(readSettings({ target: 'auto' }, 'zh-Hant').target, 'zh-Hant');
  assert.deepEqual(readSettings({ target: 'tlh' }, 'ko').target, 'ko');
  for (const target of TARGETS) assert.equal(readSettings({ target }, 'en').target, target);
  assert.deepEqual(
    readSettings({ target: 'fr', eye: 'right', merge: 'wide', reader: 'korean', blockInput: false, threads: 8 }, 'en'),
    { ...DEFAULTS, target: 'fr', eye: EYE_RIGHT, merge: PRESETS.wide, reader: 'korean', blockInput: false, threads: 8 },
  );
  assert.deepEqual(readSettings({ eye: 'both', merge: 'huge', blockInput: 'no' }, 'en'), DEFAULTS);
  assert.throws(() => readSettings({ reader: 'latin' }, 'en'), /setting "reader" is not one of standard, .*: "latin"/);
  assert.throws(() => readSettings({ threads: 2.5 }, 'en'), /setting "threads" is not an integer: 2\.5/);
});

test('设置：译文显示、取景、识别前的处理、显卡各项', () => {
  for (const pin of PINS) assert.equal(readSettings({ pin }, 'en').display.pin, pin);
  for (const align of ALIGNS) assert.equal(readSettings({ align }, 'en').display.align, align);
  const s = readSettings({
    backdrop: 0.4, textColor: 'custom', textColorValue: '#102030', backColor: 'custom', backColorValue: '#FFEEDD', triggerToggle: true,
    markColor: '#00ff00', markOpacity: 0.3, gripForce: 0.8, holdMs: 400, contrast: true, sharpen: true, denoise: true, gpu: true, keepFailures: true,
  }, 'en');
  assert.deepEqual(s.display, { pin: 'world', backdrop: 0.4, align: 'auto', text: [16, 32, 48], background: [255, 238, 221], hideOnMove: true, triggerToggle: true });
  assert.deepEqual(s.framing, { markColor: [0, 255, 0], markOpacity: 0.3, gripForce: 0.8, holdMs: 400 });
  assert.deepEqual([s.enhance, s.gpu, s.keepFailures], [{ contrast: true, sharpen: true, denoise: true }, true, true]);
  // 颜色为自动时忽略填写的颜色；格式不正确的颜色使用默认值
  assert.equal(readSettings({ textColor: 'auto', textColorValue: '#102030' }, 'en').display.text, null);
  const bad = readSettings({ textColor: 'custom', textColorValue: 'black', backColor: 'custom', backColorValue: '#fff', markColor: '' }, 'en');
  assert.deepEqual([bad.display.text, bad.display.background, bad.framing.markColor], [[0, 0, 0], [255, 255, 255], [255, 255, 255]]);
});

test('设置：数字夹在范围里，不是数字的用默认值；毫秒取整', () => {
  const low = readSettings({ backdrop: -1, markOpacity: 0, gripForce: -0.5, holdMs: -10 }, 'en');
  assert.deepEqual([low.display.backdrop, low.framing], [0, { markColor: [255, 255, 255], markOpacity: 0.1, gripForce: 0.15, holdMs: 0 }]);
  const high = readSettings({ backdrop: 3, markOpacity: 9, gripForce: 2, holdMs: 99_999 }, 'en');
  assert.deepEqual([high.display.backdrop, high.framing], [1, { markColor: [255, 255, 255], markOpacity: 1, gripForce: 1, holdMs: 2000 }]);
  assert.equal(readSettings({ holdMs: 250.4 }, 'en').framing.holdMs, 250);
  assert.deepEqual(readSettings({ backdrop: '0.5', markOpacity: NaN, gripForce: null, holdMs: Infinity, pin: 'hand', align: 'justify', gpu: 'yes', contrast: 1 }, 'en'), DEFAULTS);
});

test('设置：段落合并的预设不看自定的四项；选自定时用这四项，超出范围的夹住', () => {
  const four = { mergeLineGap: 1.2, mergeSameRow: 0.6, mergeTilt: 30, mergeVerticalRatio: 2 };
  assert.equal(readSettings({ merge: 'none', ...four }, 'en').merge, null);
  for (const merge of ['narrow', 'standard', 'wide'] as const) assert.deepEqual(readSettings({ merge, ...four }, 'en').merge, PRESETS[merge]);
  assert.deepEqual(readSettings({ merge: 'custom', ...four }, 'en').merge, customThresholds({ lineGap: 1.2, sameRow: 0.6, tiltDegrees: 30, verticalRatio: 2 }));
  // 四项均为默认值时和 standard 相同
  assert.deepEqual(readSettings({ merge: 'custom' }, 'en').merge, PRESETS.standard);
  assert.deepEqual(
    readSettings({ merge: 'custom', mergeLineGap: 50, mergeSameRow: 0, mergeTilt: 90, mergeVerticalRatio: 0 }, 'en').merge,
    customThresholds({ lineGap: 3, sameRow: 0.1, tiltDegrees: 45, verticalRatio: 1 }),
  );
});

test('提示词：去除首尾空白，超过 1000 字的截断至 1000 字；非文字或为空时使用默认提示词', () => {
  assert.equal(PROMPT_CHARS, 1000);
  assert.equal(cleanPrompt('  be brief \n'), 'be brief');
  assert.equal([...(cleanPrompt('字'.repeat(1500)) ?? '')].length, 1000);
  assert.equal([...(cleanPrompt('😀'.repeat(1200)) ?? '')].length, 1000);
  for (const bad of [undefined, null, 5, '', '   ']) {
    assert.equal(cleanPrompt(bad), null);
    assert.equal(readPrompt(bad), DEFAULT_PROMPT);
  }
  assert.equal(readPrompt(' keep names '), 'keep names');
});

// ---------- 频道和状态 ----------

test('频道：面板操作、提示词改动、译文页回执，格式不合格的予以忽略', () => {
  assert.deepEqual(readOp({ op: 'clear' }), { op: 'clear' });
  for (const bad of [null, {}, { op: 'wipe' }, 'clear']) assert.equal(readOp(bad), null);
  assert.deepEqual([readPromptPatch(null), readPromptPatch({ text: 'x' })], [null, { text: 'x' }]);
  for (const bad of [undefined, {}, { text: 5 }, 'x']) assert.equal(readPromptPatch(bad), undefined);
  assert.deepEqual(readDrawn({ rev: 2, width: 1280, height: 720, more: 1 }), { rev: 2, width: 1280, height: 720 });
  for (const bad of [null, { rev: 2 }, { rev: '2', width: 1, height: 1 }, { rev: 2, width: NaN, height: 1 }]) assert.equal(readDrawn(bad), null);
});

test('状态：合格的原样使用，任一项格式不合格时整份不予采用', () => {
  const state: Shared = {
    connected: true,
    shot: { phase: 'translating', items: [
      { status: 'done', original: 'Hello', translated: '你好' },
      { status: 'skipped', original: '123' },
      { status: 'failed', original: 'World', fault: 'error', detail: 'x did not answer in 12s' },
      { status: 'pending', original: 'Bye' },
    ], original: true },
    reader: 'standard',
    library: { packs: [{ pack: 'standard', total: 10, have: 4, ready: false, removable: true }], downloading: 'standard', downloadFault: { kind: 'disk', free: 1, need: 2 } },
    engineFault: null,
    prompt: 'p',
    translator: { id: 'x.mt', prompt: true },
  };
  assert.deepEqual(readState(state), state);
  const idle: Shared = { ...state, shot: IDLE_SHOT, library: { packs: [], downloading: null, downloadFault: null }, engineFault: 'x', translator: { id: null, prompt: null } };
  assert.deepEqual(readState(idle), idle);
  const broken: Shared = { ...state, shot: { ...state.shot, phase: 'failed', fault: 'show' } };
  assert.deepEqual(readState(broken), broken);
  const [done, , failed] = state.shot.items;
  const items = (...list: unknown[]): unknown => ({ ...state, shot: { ...state.shot, items: list } });
  for (const bad of [null, {}, { ...state, connected: 1 }, { ...state, reader: 'latin' }, { ...state, library: { ...state.library, downloading: 'latin' } }, { ...state, prompt: null },
    { ...state, shot: { ...state.shot, phase: 'paused' } }, { ...state, shot: { ...state.shot, original: 'yes' } },
    // 失败的截图必须有认识的原因；译出的段落必须有译文，失败的段落必须有认识的原因和说明
    { ...state, shot: { ...state.shot, phase: 'failed' } }, { ...state, shot: { ...state.shot, phase: 'failed', fault: 'gpu' } },
    items({ ...done, status: 'ok' }), items({ ...done, original: 5 }), items({ ...done, translated: null }), items(done, null),
    items({ ...failed, fault: null }), items({ ...failed, fault: 'gpu' }), items({ ...failed, detail: null }),
    { ...state, library: null }, { ...state, translator: { id: 5, prompt: null } },
    { ...state, translator: { id: 'x', prompt: 'yes' } }, { ...state, engineFault: 5 }]) {
    assert.equal(readState(bad), null, JSON.stringify(bad));
  }
});
