// 仪表盘的标语：读取和抽取，句子文件 tips.jsonl 和随组件的来源说明 NOTICE.txt。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadTips, pickTip, readTips, tips, type Tips } from '../components/window-dashboard/src/tips.ts';

const DIR = path.join(import.meta.dirname, '..', 'components', 'window-dashboard');
const MAX_WIDTH = 80;   // 一句的显示宽度上限，全角字符算 2

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;
const widthOf = (text: string): number => [...text].reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0);

const content = fs.readFileSync(path.join(DIR, 'tips.jsonl'), 'utf8');
const shipped = readTips(content);
const texts = Object.values(shipped).flat();

const SOME: Tips = { normal: ['甲', '乙'], rare: ['丙', '丁'], epic: ['戊'], legendary: ['己'] };
// 依次给出这些随机数
const rolls = (...values: number[]) => (): number => values.shift() ?? assert.fail('随机数取多了');
const line = (v: unknown): string => JSON.stringify(v);
const fileOf = (text: string): string => `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`;

test('标语的读取：一行一条，按档位归类；有不合格的行时抛出异常，指明是哪一行', () => {
  assert.deepEqual(readTips(`${line({ level: 'normal', text: '甲' })}\n${line({ level: 'epic', text: '乙' })}\n`), { normal: ['甲'], rare: [], epic: ['乙'], legendary: [] });
  const good = line({ level: 'normal', text: '甲' });
  for (const bad of [null, [], '甲', {}, { level: 'normal' }, { level: 'normal', text: '' }, { level: 'normal', text: 1 }, { level: 'common', text: '乙' }, { level: 'toString', text: '乙' }]) {
    assert.throws(() => readTips(`${good}\n${line(bad)}\n`), /^Error: invalid tip on line 2$/, line(bad));
  }
  assert.throws(() => readTips(`${good}\n{`), SyntaxError);
});

test('标语的读取：读完文件后才有句子；读取失败时没有句子，抛出异常', async () => {
  assert.equal(tips.value, null);
  await assert.rejects(loadTips(fileOf('{}')), /invalid tip on line 1/);
  assert.equal(tips.value, null);
  await loadTips(fileOf(content));
  assert.deepEqual(tips.value, shipped);
});

test('标语的抽取：按各档的机会取档位，档内均匀抽取', () => {
  for (const [at, text] of [[0, '己'], [0.00029, '己'], [0.00031, '戊'], [0.00149, '戊'], [0.00151, '丙'], [0.01999, '丙'], [0.02001, '甲'], [0.99999, '甲']] as const) {
    assert.equal(pickTip(SOME, '', rolls(at, 0)), text, String(at));
  }
  assert.equal(pickTip(SOME, '', rolls(0.5, 0.49)), '甲');
  assert.equal(pickTip(SOME, '', rolls(0.5, 0.5)), '乙');
  assert.equal(pickTip(SOME, '', rolls(0.01, 0.99)), '丁');
});

test('标语的抽取：不取正在显示的一句；该档没有别的句子时取普通档，普通档也没有时保持不变', () => {
  assert.equal(pickTip(SOME, '甲', rolls(0.5, 0)), '乙');
  assert.equal(pickTip(SOME, '己', rolls(0, 0)), '甲');
  assert.equal(pickTip({ ...SOME, epic: [] }, '', rolls(0.001, 0)), '甲');
  assert.equal(pickTip({ normal: ['甲'], rare: [], epic: [], legendary: [] }, '甲', rolls(0.5, 0)), '甲');
});

test('标语的句子：各档均有句子，没有重复', () => {
  for (const [level, list] of Object.entries(shipped)) assert.ok(list.length > 0, level);
  assert.equal(new Set(texts).size, texts.length);
});

test('标语的句子：一行显示得下，没有首尾空白、控制字符和不可见字符', () => {
  for (const text of texts) {
    assert.ok(widthOf(text) <= MAX_WIDTH, text);
    assert.equal(text, text.trim());
    assert.doesNotMatch(text, /[\u0000-\u001f\u007f\u00ad\u200b-\u200f\u2028-\u202e\u2060\ufeff\ufffd]/, text);
  }
});

test('标语的句子：句尾不带书名和作者；破折号后面只有歇后语的后半句和谚语的译文', () => {
  for (const text of texts) {
    assert.doesNotMatch(text, /——(?:《[^》]+》|佚名|孔子|孟子|老子|庄子|荀子|李白|杜甫|王维|白居易|苏轼|辛弃疾|吕坤|王阳明)$/, text);
    // 译文是完整的一句，以标点结尾；人名不是
    if (/ — [^—]+$/.test(text)) assert.match(text, /[.!?…。]["'”’)]*$/, text);
  }
});

test('标语的句子：各档混排，稀有以上的不集中在一处', () => {
  const levels = content.trimEnd().split('\n').map(row => (row.startsWith('{"level":"normal"') ? 'n' : 'r')).join('');
  assert.doesNotMatch(levels, /r{4}/);
});

test('标语的来源说明：Tatoeba 的句子逐句列出编号、作者和内容，内容与句子文件一致', () => {
  const notice = fs.readFileSync(path.join(DIR, 'NOTICE.txt'), 'utf8');
  const listed = notice.split('六、Tatoeba 的句子')[1] ?? assert.fail('没有 Tatoeba 一节');
  const normal = new Set(shipped.normal);
  const rows = listed.trim().split('\n').map(row => /^(\d+) {2}(\S+) {2}(.+)$/.exec(row) ?? assert.fail(row));
  assert.ok(rows.length > 0);
  for (const row of rows) assert.ok(normal.has(row[3] ?? ''), row[0]);
  for (const credit of ['Facts by Factcovery (https://www.factcovery.com)', 'https://creativecommons.org/licenses/by/4.0/', 'https://creativecommons.org/licenses/by/2.0/fr/']) assert.ok(notice.includes(credit), credit);
});
