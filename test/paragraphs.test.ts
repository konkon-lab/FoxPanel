// 行并成段(components/screen-translate/src/paragraphs.ts)：不并、预设的三档、自定的一档，同一行和隔行的相邻、文字怎么接、段的次序、竖排。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Line } from '../components/screen-translate/src/ocr-protocol.ts';
import { customThresholds, MERGES, paragraphsOf, PRESETS, SHAPE, type Custom, type Thresholds } from '../components/screen-translate/src/paragraphs.ts';

// 不带旋转的一行：左上角 (x, y)，宽 w、高 h
const line = (text: string, x: number, y: number, w: number, h: number): Line => ({ text, rtl: false, quad: [x, y, x + w, y, x + w, y + h, x, y + h] });
// 绕原点转 degrees 度
function tilt(l: Line, degrees: number): Line {
  const a = degrees * Math.PI / 180;
  const q = l.quad;
  const at = (i: number): [number, number] => {
    const x = q[i * 2] ?? 0;
    const y = q[i * 2 + 1] ?? 0;
    return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  };
  const [p0, p1, p2, p3] = [at(0), at(1), at(2), at(3)];
  return { ...l, quad: [p0[0], p0[1], p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]] };
}
// 从右往左写的一行
const rtl = (l: Line): Line => ({ ...l, rtl: true });
// 不并和预设的三档
const RULES = { none: null, ...PRESETS };
const texts = (lines: readonly Line[], rule: keyof typeof RULES | Thresholds): string[] => paragraphsOf(lines, typeof rule === 'string' ? RULES[rule] : rule).map(p => p.text);
// 标准一档并出的各段：每段各行里几个框的文字
const rows = (lines: readonly Line[]): string[][][] => paragraphsOf(lines, PRESETS.standard).map(p => p.rows.map(row => row.map(l => l.text)));

test('能选的五档，预设三档的条件；不并时每行一段，段的框是那一行的外接矩形', () => {
  assert.deepEqual([...MERGES], ['none', 'narrow', 'standard', 'wide', 'custom']);
  const shape = { sameRow: 0.5, verticalRatio: 1.5, tilt: Math.sin(Math.PI / 12) };
  assert.deepEqual(PRESETS, {
    narrow: { ...shape, lineGap: 0.3, overlap: 0.5, wordGap: 0.5, ratio: 0.7 },
    standard: { ...shape, lineGap: 0.7, overlap: 0.3, wordGap: 1, ratio: 0.6 },
    wide: { ...shape, lineGap: 1.5, overlap: 0.1, wordGap: 2, ratio: 0.5 },
  });
  const [one, two] = [line('one', 10, 10, 100, 20), line('two', 10, 31, 100, 20)];
  assert.deepEqual(paragraphsOf([one, two], null), [
    { quad: [10, 10, 110, 10, 110, 30, 10, 30], text: 'one', vertical: false, rtl: false, lineHeight: 20, rows: [[one]] },
    { quad: [10, 31, 110, 31, 110, 51, 10, 51], text: 'two', vertical: false, rtl: false, lineHeight: 20, rows: [[two]] },
  ]);
  assert.deepEqual(paragraphsOf([], PRESETS.standard), []);
});

test('隔行相邻：行距在这一档的范围里才并，范围越宽并得越多', () => {
  // 行高 20，三行之间的空分别是 4(0.2 行高)、12(0.6 行高)、28(1.4 行高)
  const lines = [line('a', 10, 0, 200, 20), line('b', 10, 24, 200, 20), line('c', 10, 56, 200, 20), line('d', 10, 104, 200, 20)];
  assert.deepEqual(texts(lines, 'none'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(texts(lines, 'narrow'), ['a b', 'c', 'd']);
  assert.deepEqual(texts(lines, 'standard'), ['a b c', 'd']);
  assert.deepEqual(texts(lines, 'wide'), ['a b c d']);
  const counts = Object.values(RULES).map(rule => paragraphsOf(lines, rule).length);
  assert.deepEqual(counts, [...counts].sort((x, y) => y - x));
  // 段的框是各行的外接矩形
  assert.deepEqual(paragraphsOf(lines, PRESETS.standard)[0]?.quad, [10, 0, 210, 0, 210, 76, 10, 76]);
  assert.deepEqual(rows(lines), [[['a'], ['b'], ['c']], [['d']]]);
});

test('一段的排向、书写方向和行高：行高取各行的中位数，竖排时为列宽', () => {
  const facts = (...lines: Line[]): unknown[] => paragraphsOf(lines, PRESETS.standard).map(p => [p.vertical, p.rtl, p.lineHeight]);
  // 头一行高 30，其余两行高 20
  assert.deepEqual(facts(line('标题', 0, 0, 200, 30), line('第一行', 0, 34, 200, 20), line('第二行', 0, 58, 200, 20)), [[false, false, 20]]);
  assert.deepEqual(facts(line('二列', 0, 0, 20, 200), line('一列', 24, 0, 24, 200)), [[true, false, 22]]);
  assert.deepEqual(facts(rtl(line('يمين', 0, 0, 80, 20))), [[false, true, 20]]);
  // 只有一个字的行按所在段的排向计算
  assert.deepEqual(facts(line('!', 5, 5, 6, 20)), [[false, false, 20]]);
  assert.deepEqual(facts(line('一二三', 62, 10, 20, 60), line('四', 62, 74, 20, 26)), [[true, false, 20]]);
});

test('隔行相邻：水平方向重叠得不够的不并', () => {
  // 上一行宽 100，下一行宽 100、和它重叠 20(20%)
  const lines = [line('left', 0, 0, 100, 20), line('right', 80, 24, 100, 20)];
  assert.deepEqual(texts(lines, 'narrow'), ['left', 'right']);
  assert.deepEqual(texts(lines, 'standard'), ['left', 'right']);
  assert.deepEqual(texts(lines, 'wide'), ['left right']);
});

test('行高相差太多的不并', () => {
  const lines = [line('Title', 10, 0, 300, 40), line('body', 10, 44, 300, 20)];
  assert.deepEqual(texts(lines, 'standard'), ['Title', 'body']);
  assert.deepEqual(texts(lines, 'narrow'), ['Title', 'body']);
  // 行高之比 0.5 正好在最宽一档的范围里
  assert.deepEqual(texts(lines, 'wide'), ['Title body']);
  assert.deepEqual(texts([line('Title', 10, 0, 300, 40), line('body', 10, 44, 300, 19)], 'wide'), ['Title', 'body']);
});

test('同一行里左右两个框：间隔在范围里才并，按从左到右接', () => {
  // 行高 20，间隔 16(0.8 行高)
  const lines = [line('world', 126, 0, 100, 20), line('hello', 10, 1, 100, 20)];
  assert.deepEqual(texts(lines, 'narrow'), ['hello', 'world']);
  assert.deepEqual(texts(lines, 'standard'), ['hello world']);
  assert.deepEqual(rows(lines), [[['hello', 'world']]]);
  // 间隔 50(2.5 行高)哪一档都不并
  assert.deepEqual(texts([line('a', 0, 0, 100, 20), line('b', 150, 0, 100, 20)], 'wide'), ['a', 'b']);
});

test('文字怎么接：两边都是汉字、假名、全角标点时直接接，否则加一个空格', () => {
  const two = (a: string, b: string): string => texts([line(a, 0, 0, 200, 20), line(b, 0, 24, 200, 20)], 'standard')[0] ?? '';
  assert.equal(two('欢迎来到虚拟', '现实的世界'), '欢迎来到虚拟现实的世界');
  assert.equal(two('今日はいい天気', 'ですね。'), '今日はいい天気ですね。');
  assert.equal(two('カタカナ、', '漢字'), 'カタカナ、漢字');
  assert.equal(two('Press the grip', 'button'), 'Press the grip button');
  assert.equal(two('版本', 'beta'), '版本 beta');
  assert.equal(two('안녕하세요', '반갑습니다'), '안녕하세요 반갑습니다');
  assert.equal(two('𠮷野家', '𠮷'), '𠮷野家𠮷');
});

test('段的次序：自上而下，上边差不多齐的自左而右', () => {
  const lines = [
    line('bottom', 10, 300, 100, 20),
    line('right', 400, 12, 100, 20),
    line('left', 10, 10, 100, 20),
    line('left2', 10, 34, 100, 20),
  ];
  assert.deepEqual(texts(lines, 'standard'), ['left left2', 'right', 'bottom']);
  assert.deepEqual(texts(lines, 'none'), ['left', 'right', 'left2', 'bottom']);
});

test('竖排：几列自右而左接，列里自上而下；竖排和横排的行不并', () => {
  // 三列，每列宽 20、高 200，列之间空 6；最右一列分成上下两个框
  const lines = [
    line('三', 10, 10, 20, 200),
    line('二', 36, 10, 20, 200),
    line('一下', 62, 114, 20, 96),
    line('一上', 62, 10, 20, 100),
  ];
  assert.deepEqual(texts(lines, 'standard'), ['一上一下二三']);
  assert.deepEqual(rows(lines), [[['一上', '一下'], ['二'], ['三']]]);
  assert.deepEqual(texts([line('竖', 10, 10, 20, 200), line('横排的一行', 34, 10, 200, 20)], 'wide'), ['竖', '横排的一行']);
});

test('单字行夹在横排行与竖排列之间：按距离较近一方的排列方向处理，横排与竖排不合并为一段', () => {
  // 横排的一行高 24，右边空 10 是一个 24 见方的字，它下面空 4 是宽 24 的一列
  const lines = [line('横書きの文', 0, 0, 200, 24), line('縦', 210, 0, 24, 24), line('書きの列', 210, 28, 24, 120)];
  const out = paragraphsOf(lines, PRESETS.standard);
  assert.deepEqual(out.map(p => [p.text, p.vertical]), [['横書きの文', false], ['縦書きの列', true]]);
  assert.deepEqual(rows(lines), [[['横書きの文']], [['縦', '書きの列']]]);
  assert.deepEqual(out[1]?.quad, [210, 0, 234, 0, 234, 148, 210, 148]);
  // 该字距横排一行更近(间距 2)时并入横排
  const closer = [line('横書きの文', 0, 0, 200, 24), line('縦', 202, 0, 24, 24), line('書きの列', 202, 34, 24, 120)];
  assert.deepEqual(texts(closer, 'standard'), ['横書きの文縦', '書きの列']);
  // 距离相等时按排在前面的一行处理
  const even = [line('書きの列', 210, 28, 24, 120), line('縦', 210, 0, 24, 24), line('横書きの文', 0, 0, 206, 24)];
  assert.deepEqual(texts(even, 'standard'), ['横書きの文', '縦書きの列']);
  // 两个单字行相邻居中：各自按相邻一侧的排列方向确定，内侧的逐轮确定
  const chain = [line('横排的字', 0, 0, 96, 24), line('甲', 100, 0, 24, 24), line('乙', 128, 0, 24, 24), line('竖排的列', 128, 26, 24, 96)];
  assert.deepEqual(texts(chain, 'standard'), ['横排的字甲', '乙竖排的列']);
});

test('从右往左写的文字：同一行里的几个框自右而左接，并排的几段自右而左排；换行还是自上而下', () => {
  const row = [rtl(line('يسار', 10, 0, 80, 20)), rtl(line('يمين', 100, 0, 80, 20)), rtl(line('تحت', 10, 26, 170, 20))];
  assert.deepEqual(texts(row, 'standard'), ['يمين يسار تحت']);
  assert.deepEqual(rows(row), [[['يمين', 'يسار'], ['تحت']]]);
  // 隔得远的两段并排：右边的在前
  const apart = [rtl(line('يسار', 10, 0, 80, 20)), rtl(line('يمين', 300, 0, 80, 20))];
  assert.deepEqual(texts(apart, 'standard'), ['يمين', 'يسار']);
  assert.deepEqual(texts(apart.map(l => ({ ...l, rtl: false })), 'standard'), ['يسار', 'يمين']);
});

test('单字行按相邻行的排列方向处理：横排中窄而高的单字、竖排中方形的单字均可并入', () => {
  // 行高 20；中间的「1」宽 8、高 20，和两边各空 6
  const row = [line('Level', 10, 0, 100, 20), line('1', 116, 0, 8, 20), line('done', 130, 0, 80, 20)];
  assert.deepEqual(texts(row, 'standard'), ['Level 1 done']);
  assert.deepEqual(rows(row), [[['Level', '1', 'done']]]);
  assert.deepEqual(texts(row, 'none'), ['Level', '1', 'done']);
  // 一列宽 20：上面三个字高 60，下面一个字高 20，中间空 4
  const column = [line('四', 62, 74, 20, 20), line('一二三', 62, 10, 20, 60)];
  assert.deepEqual(texts(column, 'standard'), ['一二三四']);
  assert.deepEqual(rows(column), [[['一二三', '四']]]);
  // 两个都只有一个字的按横排
  assert.deepEqual(texts([line('B', 30, 0, 8, 20), line('A', 16, 0, 8, 20)], 'standard'), ['A B']);
  // 单独的一个字自己一段
  assert.deepEqual(texts([line('!', 5, 5, 6, 20)], 'wide'), ['!']);
});

test('整体旋转一定角度的多行仍予合并；方向相差较大的两行不合并', () => {
  const flat = [line('a', 10, 0, 200, 20), line('b', 10, 24, 200, 20), line('c', 10, 48, 200, 20)];
  assert.deepEqual(texts(flat.map(l => tilt(l, 12)), 'standard'), ['a b c']);
  assert.deepEqual(rows(flat.map(l => tilt(l, 12))), [[['a'], ['b'], ['c']]]);
  const [first, second] = flat;
  assert.ok(first && second);
  assert.deepEqual(texts([first, tilt(second, 30)], 'wide').length, 2);
});

// 自定的一档：没给的几项是 standard 的
const custom = (patch: Partial<Custom> = {}): Thresholds => customThresholds({ lineGap: 0.7, sameRow: SHAPE.sameRow, tiltDegrees: 15, verticalRatio: SHAPE.verticalRatio, ...patch });

test('自定的一档：四项用给的，其余的是 standard 的；角度换成正弦', () => {
  assert.deepEqual(custom({ lineGap: 2, sameRow: 0.8, tiltDegrees: 30, verticalRatio: 2.5 }), {
    ...PRESETS.standard, lineGap: 2, sameRow: 0.8, verticalRatio: 2.5, tilt: Math.sin(Math.PI / 6),
  });
});

test('自定的一档：行距、夹角、同一行的重叠、竖排的比例各自起作用', () => {
  // 行高 20，中间空 28(1.4 行高)
  const far = [line('a', 10, 0, 200, 20), line('b', 10, 48, 200, 20)];
  assert.deepEqual(texts(far, custom()), ['a', 'b']);
  assert.deepEqual(texts(far, custom({ lineGap: 1.5 })), ['a b']);

  const [first, second] = [line('a', 10, 0, 200, 20), line('b', 10, 24, 200, 20)];
  const turned = [first, tilt(second, 8)];
  assert.deepEqual(texts(turned, custom({ lineGap: 3 })).length, 1);
  assert.deepEqual(texts(turned, custom({ lineGap: 3, tiltDegrees: 5 })).length, 2);

  // 左右两个框上下错开 8，跨方向上重叠 12(0.6 行高)：要的重叠不超过它时在同一行里，按左右接；超过时不在同一行，沿方向又不重叠，不并
  const shifted = [line('right', 110, 0, 100, 20), line('left', 0, 8, 100, 20)];
  for (const sameRow of [0.1, 0.3, 0.5, 0.6]) assert.deepEqual(texts(shifted, custom({ sameRow })), ['left right'], `${sameRow}`);
  assert.deepEqual(texts(shifted, custom({ sameRow: 0.7 })), ['right', 'left']);

  // 高是宽的 2 倍的两列：按竖排时自右而左接，按横排时自左而右
  const columns = [line('一二', 0, 0, 20, 40), line('三四', 24, 0, 20, 40)];
  assert.deepEqual(texts(columns, custom()), ['三四一二']);
  assert.deepEqual(texts(columns, custom({ verticalRatio: 2.5 })), ['一二三四']);
});

test('自定义档：同行重叠阈值较小时，错开的左右两框仍按左右连接；阈值较大时，间距较小的上下两行仍按上下连接', () => {
  // 上下错开 6，重叠 14(0.7 行高)
  const row = [line('left', 0, 6, 50, 20), line('right', 60, 0, 50, 20)];
  for (const sameRow of [0.1, 0.2, 0.5, 0.7]) assert.deepEqual(texts(row, custom({ sameRow })), ['left right'], `${sameRow}`);
  // 两行的上边隔 17，重叠 3(0.15 行高)
  const stacked = [line('first long line of text', 0, 0, 230, 20), line('second line', 0, 17, 110, 20)];
  for (const sameRow of [0.2, 0.5, 0.9, 1]) assert.deepEqual(texts(stacked, custom({ sameRow })), ['first long line of text second line'], `${sameRow}`);
  // 行高不同、上边对齐的两个框：矮的整个在高的里面，重叠是它的整个行高
  const uneven = [line('tall', 0, 0, 100, 30), line('short', 110, 0, 100, 20)];
  for (const sameRow of [0.1, 0.5, 1]) assert.deepEqual(texts(uneven, custom({ sameRow })), ['tall short'], `${sameRow}`);
});

test('自定义档：无法合并的两段，同行重叠阈值越大，上边须越对齐才按自左而右排列', () => {
  // 行高 20，隔得远；右边的高出 6(重叠 0.7 行高)
  const apart = [line('left', 0, 6, 50, 20), line('right', 300, 0, 50, 20)];
  for (const sameRow of [0.1, 0.5, 0.65]) assert.deepEqual(texts(apart, custom({ sameRow })), ['left', 'right'], `${sameRow}`);
  for (const sameRow of [0.75, 1]) assert.deepEqual(texts(apart, custom({ sameRow })), ['right', 'left'], `${sameRow}`);
  // 上边等高时，阈值设为 1 仍按自左而右排列
  assert.deepEqual(texts([line('right', 300, 0, 50, 20), line('left', 0, 0, 50, 20)], custom({ sameRow: 1 })), ['left', 'right']);
});
