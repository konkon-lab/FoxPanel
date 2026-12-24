// 仪表盘的标语：句子文件 tips.jsonl 和随组件的来源说明 NOTICE.txt。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isObject } from '../src/shared/util.ts';

const DIR = path.join(import.meta.dirname, '..', 'components', 'window-dashboard');
const LEVELS = ['normal', 'rare', 'epic', 'legendary'];
const MAX_WIDTH = 80;   // 一句的显示宽度上限，全角字符算 2

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;
const widthOf = (text: string): number => [...text].reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0);

const lines = fs.readFileSync(path.join(DIR, 'tips.jsonl'), 'utf8').trimEnd().split('\n');
const tips = lines.map((line, i) => {
  const v: unknown = JSON.parse(line);
  assert.ok(isObject(v) && typeof v['level'] === 'string' && typeof v['text'] === 'string', `第 ${i + 1} 行`);
  assert.deepEqual(Object.keys(v), ['level', 'text'], `第 ${i + 1} 行`);
  return { level: v['level'], text: v['text'] };
});

test('标语的句子：档位均为四档之一，各档均有句子；没有重复', () => {
  assert.deepEqual([...new Set(tips.map(x => x.level))].sort(), [...LEVELS].sort());
  assert.equal(new Set(tips.map(x => x.text)).size, tips.length);
});

test('标语的句子：一行显示得下，没有首尾空白、控制字符和不可见字符', () => {
  for (const { text } of tips) {
    assert.ok(text && widthOf(text) <= MAX_WIDTH, text);
    assert.equal(text, text.trim());
    assert.doesNotMatch(text, /[\u0000-\u001f\u007f\u00ad\u200b-\u200f\u2028-\u202e\u2060\ufeff\ufffd]/, text);
  }
});

test('标语的句子：句尾不带书名和作者；破折号后面只有歇后语的后半句和谚语的译文', () => {
  for (const { text } of tips) {
    assert.doesNotMatch(text, /——(?:《[^》]+》|佚名|孔子|孟子|老子|庄子|荀子|李白|杜甫|王维|白居易|苏轼|辛弃疾|吕坤|王阳明)$/, text);
    // 译文是完整的一句，以标点结尾；人名不是
    if (/ — [^—]+$/.test(text)) assert.match(text, /[.!?…。]["'”’)]*$/, text);
  }
});

test('标语的句子：各档混排，稀有以上的不集中在一处', () => {
  assert.doesNotMatch(tips.map(x => (x.level === 'normal' ? 'n' : 'r')).join(''), /r{4}/);
});

test('标语的来源说明：Tatoeba 的句子逐句列出编号、作者和内容，内容与句子文件一致', () => {
  const notice = fs.readFileSync(path.join(DIR, 'NOTICE.txt'), 'utf8');
  const listed = notice.split('六、Tatoeba 的句子')[1] ?? assert.fail('没有 Tatoeba 一节');
  const texts = new Set(tips.map(x => x.text));
  const rows = listed.trim().split('\n').map(line => /^(\d+) {2}(\S+) {2}(.+)$/.exec(line) ?? assert.fail(line));
  assert.ok(rows.length > 0);
  for (const row of rows) assert.ok(texts.has(row[3] ?? ''), row[0]);
  for (const credit of ['Facts by Factcovery (https://www.factcovery.com)', 'https://creativecommons.org/licenses/by/4.0/', 'https://creativecommons.org/licenses/by/2.0/fr/']) assert.ok(notice.includes(credit), credit);
});
