// 联想表：scripts/predict-table.ts 把联想数据整理成表，components/ime/src/predict.ts 在表里查一个词之后常接的词。

import test from 'node:test';
import assert from 'node:assert/strict';
import { PREDICT_FILES, Predictor, PredictTable } from '../components/ime/src/predict.ts';
import { PREDICT_WORDS, predictTable } from '../scripts/predict-table.ts';
import { PREDICT_TABLES } from '../scripts/vendor-rime.ts';

const rows = (...lines: string[]): string => lines.map(l => `${l}\n`).join('');

test('整理：一个词一行，联想词按权重从大到小；行按词的 UTF-8 字节排序；句首的联想不收', () => {
  const table = predictTable(rows('$\t我\t9', '你好\t的\t5', '你好\t吗\t8', '一\t个\t3', '龟\t的\t1', '𠀀\t字\t1'));
  assert.equal(table, rows('一\t个', '你好\t吗\t的', '龟\t的', '𠀀\t字'));
});

test('整理：写法相同的词并成一行，同一个联想词取最大的权重，最多保留 10 个', () => {
  assert.equal(predictTable(rows('干\t什么\t5', '干\t的\t4', '干\t什么\t9', '干\t的\t2', '干\t净\t3')), rows('干\t什么\t的\t净'));
  const many = Array.from({ length: 14 }, (_, i) => `多\t词${String(i)}\t${String(100 - i)}`);
  const kept = predictTable(rows(...many)).trimEnd().split('\t').slice(1);
  assert.equal(kept.length, PREDICT_WORDS);
  assert.deepEqual(kept, Array.from({ length: PREDICT_WORDS }, (_, i) => `词${String(i)}`));
});

test('整理：Windows 换行的文本同样读出，空行忽略；缺列、多列、权重不是数字的行报错', () => {
  assert.equal(predictTable('甲\t乙\t1\r\n\r\n丙\t丁\t2\r\n'), rows('丙\t丁', '甲\t乙'));
  for (const bad of ['甲\t乙', '甲\t乙\t1\t2', '甲\t乙\t多', '\t乙\t1', '甲\t\t1']) assert.throws(() => predictTable(`${bad}\n`), /predict\.txt/, bad);
});

test('查表：表里的每个词均可查到，第一行、最后一行、只有一行的表均可；没有的词、空串为空', () => {
  const source = rows('你好\t吗\t8', '你好\t的\t5', '你\t好\t9', '你好吗\t我\t1', '一\t个\t3', '龟\t的\t1', '𠀀\t字\t1');
  const table = new PredictTable(Buffer.from(predictTable(source)));
  assert.deepEqual(table.after('一'), ['个']);
  assert.deepEqual(table.after('你'), ['好']);
  assert.deepEqual(table.after('你好'), ['吗', '的']);
  assert.deepEqual(table.after('你好吗'), ['我']);
  assert.deepEqual(table.after('龟'), ['的']);
  assert.deepEqual(table.after('𠀀'), ['字']);
  for (const missing of ['', '好', '你好啊', '一个', '\t', '你好\t吗']) assert.deepEqual(table.after(missing), [], missing);
  assert.deepEqual(new PredictTable(Buffer.from('甲\t乙\n')).after('甲'), ['乙']);
  assert.deepEqual(new PredictTable(Buffer.from('甲\t乙')).after('甲'), ['乙']);
  assert.deepEqual(new PredictTable(Buffer.alloc(0)).after('甲'), []);
});

test('查表：几千个词的表里逐个查，结果与整理前一致', () => {
  const words = Array.from({ length: 3000 }, (_, i) => String.fromCodePoint(0x4e00 + i * 7) + String.fromCodePoint(0x5000 + (i * 13) % 900));
  const unique = [...new Set(words)];
  const table = new PredictTable(Buffer.from(predictTable(rows(...unique.map((w, i) => `${w}\t接${String(i)}\t1`)))));
  unique.forEach((w, i) => assert.deepEqual(table.after(w), [`接${String(i)}`], w));
});

test('按文字查：取文字末尾在表里的最长的一段，最多看 9 个字；各段均不在表里时为空', () => {
  const table = new PredictTable(Buffer.from(predictTable(rows('好\t的\t1', '你好\t吗\t1', '三四五六七八九十好\t长\t1', '二三四五六七八九十好\t过长\t1'))));
  assert.deepEqual(table.next('你好'), ['吗']);
  assert.deepEqual(table.next('他说你好'), ['吗']);
  assert.deepEqual(table.next('很好'), ['的']);
  assert.deepEqual(table.next('hello 好'), ['的']);
  assert.deepEqual(table.next('一二三四五六七八九十好'), ['长']);
  assert.deepEqual(table.next('你好，'), []);
  assert.deepEqual(table.next(''), []);
});

test('各联想表：文件名与下载脚本生成的相同；用到时读一次文件；无法读取时记一条警告，此后没有联想词、不再读取', async () => {
  assert.deepEqual(PREDICT_FILES, PREDICT_TABLES);
  const reads: string[] = [];
  const logs: string[] = [];
  const predictor = new Predictor(file => {
    reads.push(file);
    return file === 'hans.txt' ? Promise.resolve(Buffer.from('你好\t吗\n')) : Promise.reject(new Error('ENOENT'));
  }, (text, level) => { logs.push(`${level ?? 'info'} ${text}`); });
  assert.deepEqual(await Promise.all([predictor.next('hans', '你好'), predictor.next('hans', '他')]), [['吗'], []]);
  assert.deepEqual(await predictor.next('hant', '你好'), []);
  assert.deepEqual(await predictor.next('hant', '你好'), []);
  assert.deepEqual(reads, ['hans.txt', 'hant.txt']);
  assert.deepEqual(logs, ['warn ime predictions: cannot read hant.txt: ENOENT']);
});
