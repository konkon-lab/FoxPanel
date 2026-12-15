// 本地的合成服务(components/tts-local)：送去合成的文字。
import test from 'node:test';
import assert from 'node:assert/strict';
import { clean, framesFor, languageOf, languageSetting, pieces, readable } from '../components/tts-local/src/text.ts';

test('送去合成的文字：去掉表情和引擎的控制记号，中文里五位以上、后面没有单位的整数逐位读', () => {
  assert.equal(clean('好耶😆一起玩<|im_end|>', 'zh'), '好耶 一起玩');
  assert.equal(clean('  1️⃣ 👨‍👩‍👧 🇯🇵 ok  ', 'en'), '1 ok');
  assert.equal(clean('房间号是10086', 'zh'), '房间号是一零零八六');
  assert.equal(clean('一共12345元，1234 个，3.14159', 'zh'), '一共12345元，1234 个，3.14159');
  assert.equal(clean('room 10086', 'en'), 'room 10086');
  assert.deepEqual(['嗯', 'a', '1', '？！', '😆', ' ', '…'].map(readable), [true, true, true, false, false, false, false]);
});

test('语言：有假名是日语，有谚文是韩语，有汉字是汉语，有西里尔字母是俄语，其余按英语；设置里不认识的值算自动', () => {
  assert.deepEqual(['好的', '今日は', 'ありがとう', '안녕', 'Привет', 'hello', 'OK没问题', '123'].map(languageOf), ['zh', 'ja', 'ja', 'ko', 'ru', 'en', 'zh', 'en']);
  assert.deepEqual(['fr', 'auto', 'french', undefined, 3].map(languageSetting), ['fr', null, null, null, null]);
});

test('分段：不太长的不分；太长的在句末断开，还太长的在逗号断开，无标点时按字数分段；每段最多 80 字，且不丢失文字', () => {
  assert.deepEqual(pieces('今天天气真好。我们出去玩吧！'), ['今天天气真好。我们出去玩吧！']);
  const sentence = '这一句话不长也不短正好二十个字左右吧。';
  const many = pieces(sentence.repeat(9));
  assert.ok(many.length > 1);
  assert.equal(many.join(''), sentence.repeat(9));
  for (const p of many) assert.ok([...p].length <= 80 && p.endsWith('。'), p);
  const commas = '前半句话说到这里停一下，'.repeat(12);
  for (const p of pieces(commas)) assert.ok([...p].length <= 80 && p.endsWith('，'), p);
  const bare = '字'.repeat(200);
  assert.deepEqual(pieces(bare).map(p => [...p].length), [80, 80, 40]);
  // 拼音文字的句子并在一起时中间留空格
  const english = pieces('I will be right back in a minute. '.repeat(6).trim());
  assert.equal(english.join(' '), 'I will be right back in a minute. '.repeat(6).trim());
});

test('一段最多出多少帧：短文本至少 40 帧，随字数增加，最多 600 帧', () => {
  assert.deepEqual([framesFor('嗯'), framesFor('字'.repeat(20)), framesFor('字'.repeat(80)), framesFor('字'.repeat(500))], [40, 125, 425, 600]);
});
