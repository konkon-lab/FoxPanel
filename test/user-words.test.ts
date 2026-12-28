// 个人词库里的词(components/ime/src/user-words.ts)：导出文本的解析、导入文本的生成、词和拼音的核对、按字给出拼音、筛选和分页。

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCode, PAGE_SIZE, parseWords, Readings, WORD_MAX, wordFault, wordLines, wordsPage, type UserWord } from '../components/ime/src/user-words.ts';

const DICT = ['# 说明', '---', 'name: x', '...', '', '行\txing\t90', '行\thang\t10', '银\tyin\t5', '你\tni\t9', '好\thao\t9', '率\tlv\t8', '率\tshuai\t3', '词组\tci zu\t7', '大\tDa\t1', ''].join('\n');

test('导出的文本：每行为词、拼音、次数，Windows 换行；说明、缺列、次数不是整数的行忽略', () => {
  const exported = '# Rime user dictionary export\r\n#@/db_name\tclover\r\n今天\tjin tian\t0\r\n你好\tni hao \t2\r\n缺列\tque lie\r\n\t空\t1\r\n小数\txiao shu\t1.5\r\n';
  assert.deepEqual(parseWords(exported), [{ text: '今天', code: 'jin tian', count: 0 }, { text: '你好', code: 'ni hao', count: 2 }]);
  assert.deepEqual(parseWords(''), []);
});

test('导入的文本：一条一行，次数为负的一条用于删除；与导出的文本互相读得出', () => {
  const words: UserWord[] = [{ text: '你好', code: 'ni hao', count: 2 }, { text: '删除的', code: 'shan chu de', count: -1 }];
  assert.equal(wordLines(words), '你好\tni hao\t2\n删除的\tshan chu de\t-1\n');
  assert.deepEqual(parseWords(wordLines(words)), words);
  assert.equal(wordLines([]), '');
});

test('拼音的整理：小写，音节之间一个空格，隔音符号当作分隔，ü 写成 v', () => {
  assert.equal(normalizeCode('  Ni   HAO '), 'ni hao');
  assert.equal(normalizeCode("xi'an"), 'xi an');
  assert.equal(normalizeCode('lü\tse'), 'lv se');
  assert.equal(normalizeCode(''), '');
});

test('添加前的核对：词不能为空、过长、含空白、控制字符或 emoji、以 # 开头；拼音的音节数与字数相同且均为认识的音节', () => {
  const { syllables } = new Readings(DICT);
  assert.equal(wordFault('你好', 'ni hao', syllables), null);
  assert.equal(wordFault('𠮷好', 'ni hao', syllables), null);
  for (const bad of ['', '你 好', '你\t好', '你\n好', '你好😀', '#好', '好'.repeat(WORD_MAX + 1)]) assert.equal(wordFault(bad, 'ni hao', syllables), 'text', bad);
  // 控制字符：U+001A 使 rime 不再读取其后的内容
  for (const control of ['\u001a', '\u0000', '\u0001', '\u001f', '\u007f', '\u0085']) assert.equal(wordFault(`你${control}`, 'ni hao', syllables), 'text', control.codePointAt(0)?.toString(16));
  // # 只在开头时是说明行的标记
  assert.equal(wordFault('你#', 'ni hao', syllables), null);
  assert.equal(wordFault('好'.repeat(WORD_MAX), Array(WORD_MAX).fill('hao').join(' '), syllables), null);
  for (const bad of ['', 'ni', 'ni hao hao', 'nihao', 'ni haoo', 'ni  hao', 'Ni hao']) assert.equal(wordFault('你好', bad, syllables), 'code', bad);
});

test('按字给出拼音：一个字取权重最大的读音，有表里没有的字时为空串；音节只收单字的小写读音', () => {
  const readings = new Readings(DICT);
  assert.equal(readings.of('银行'), 'yin xing');
  assert.equal(readings.of('你好'), 'ni hao');
  assert.equal(readings.of('率'), 'lv');
  assert.equal(readings.of('你们'), '');
  assert.equal(readings.of(''), '');
  assert.deepEqual([...readings.syllables].sort(), ['hang', 'hao', 'lv', 'ni', 'shuai', 'xing', 'yin']);
});

test('列表：只列次数大于 0 的，按次数从多到少、次数相同按拼音；按词里的字或拼音的开头筛选；页码超出时为最后一页', () => {
  const words: UserWord[] = [
    { text: '今天', code: 'jin tian', count: 0 }, { text: '你好', code: 'ni hao', count: 2 }, { text: '泥', code: 'ni', count: 5 },
    { text: '你们', code: 'ni men', count: 2 }, { text: '好的', code: 'hao de', count: 1 },
  ];
  assert.deepEqual(wordsPage(words, '', 0), { matched: 4, page: 0, items: [words[2], words[1], words[3], words[4]] });
  assert.deepEqual(wordsPage(words, '好', 0).items, [words[1], words[4]]);
  assert.deepEqual(wordsPage(words, 'ni', 0).items, [words[2], words[1], words[3]]);
  assert.deepEqual(wordsPage(words, 'NI h', 0).items, [words[1]]);
  assert.deepEqual(wordsPage(words, 'nih', 0).items, [words[1]]);
  assert.deepEqual(wordsPage(words, 'ao', 0).items, []);
  assert.deepEqual(wordsPage(words, '今天', 0), { matched: 0, page: 0, items: [] });
  assert.deepEqual(wordsPage([], '', 3), { matched: 0, page: 0, items: [] });

  const many = Array.from({ length: PAGE_SIZE * 2 + 3 }, (_, i): UserWord => ({ text: `词${String(i)}`, code: 'ci', count: 1000 - i }));
  assert.deepEqual(wordsPage(many, '', 1).items.map(w => w.text), many.slice(PAGE_SIZE, PAGE_SIZE * 2).map(w => w.text));
  assert.deepEqual([wordsPage(many, '', 2).items.length, wordsPage(many, '', 9).page, wordsPage(many, '', -1).page, wordsPage(many, '', 1.7).page], [3, 2, 0, 1]);
});
