// 识别模型输出的解码(components/screen-translate/src/ocr-ctc.ts)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, dictOf, REC_MIN_SCORE, rightToLeft } from '../components/screen-translate/src/ocr-ctc.ts';

const DICT = ['你', '好', 'a', '𠮷'];
const CLASSES = DICT.length + 2;   // 空白符、字典各项、空格
const SPACE = CLASSES - 1;

// 每一步给出概率最大的类别和它的概率，别的类别平分剩下的
function steps(...picks: readonly (readonly [number, number])[]): Float32Array {
  const probs = new Float32Array(picks.length * CLASSES);
  for (const [t, [best, p]] of picks.entries()) {
    for (let c = 0; c < CLASSES; c++) probs[t * CLASSES + c] = c === best ? p : (1 - p) / (CLASSES - 1);
  }
  return probs;
}
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);

test('相邻重复的类别合并为一个，移除空白符；由空白符分隔的重复项各计为一个', () => {
  const picks = [[1, 0.9], [1, 0.7], [0, 0.99], [2, 0.8], [0, 0.9], [2, 0.6], [3, 0.5]] as const;
  const out = decode(steps(...picks), picks.length, CLASSES, DICT, false);
  assert.equal(out.text, '你好好a');
  near(out.score, (0.9 + 0.8 + 0.6 + 0.5) / 4);
});

test('最后一个类别是空格；一项是辅助平面的字时整个取出', () => {
  const picks = [[4, 0.9], [SPACE, 0.8], [3, 0.7]] as const;
  assert.equal(decode(steps(...picks), picks.length, CLASSES, DICT, false).text, '𠮷 a');
});

test('全是空白符时文字为空、置信度 0；一步都没有时也是', () => {
  assert.deepEqual(decode(steps([0, 0.9], [0, 0.8]), 2, CLASSES, DICT, false), { text: '', score: 0 });
  assert.deepEqual(decode(new Float32Array(0), 0, CLASSES, DICT, false), { text: '', score: 0 });
});

test('类别数不是字典项数加 2、数据的长度不对时抛出', () => {
  assert.throws(() => decode(new Float32Array(CLASSES + 1), 1, CLASSES + 1, DICT, false), /has 7 classes, the dictionary needs 6/);
  assert.throws(() => decode(new Float32Array(CLASSES), 2, CLASSES, DICT, false), /are not 2 steps/);
});

test('字典文件：一行一项，末尾的换行不算一项，保留项内的空格', () => {
  assert.deepEqual(dictOf('a\n𠮷\n b\n'), ['a', '𠮷', ' b']);
  assert.deepEqual(dictOf('a\nb'), ['a', 'b']);
  assert.deepEqual(dictOf(''), []);
  assert.ok(REC_MIN_SCORE > 0 && REC_MIN_SCORE < 1);
});

test('从右往左书写的一行：各项逆序排列，连续的拉丁字母、数字及其间的空格和标点视为整体，不逆序', () => {
  assert.deepEqual(rightToLeft(['م', 'ل', 'ا', 'س']), ['س', 'ا', 'ل', 'م']);
  assert.deepEqual(rightToLeft(['ب', 'ا', ' ', '1', '2', '.', '5', ' ', 'k', 'm', 'د', 'ج']), ['ج', 'د', ' ', '1', '2', '.', '5', ' ', 'k', 'm', 'ا', 'ب']);
  assert.deepEqual(rightToLeft(['a', 'b', '!', 'c']), ['c', '!', 'a', 'b']);
  assert.deepEqual(rightToLeft([]), []);
  // 解码时仅在 rtl 为真时逆序；置信度不变
  const picks = [[1, 0.9], [2, 0.8], [SPACE, 0.7], [3, 0.6], [3, 0.6], [0, 0.9], [3, 0.5]] as const;
  const plain = decode(steps(...picks), picks.length, CLASSES, DICT, false);
  const turned = decode(steps(...picks), picks.length, CLASSES, DICT, true);
  assert.deepEqual([plain.text, turned.text], ['你好 aa', ' aa好你']);
  near(turned.score, plain.score);
});
