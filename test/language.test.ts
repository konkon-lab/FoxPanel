import test from 'node:test';
import assert from 'node:assert/strict';
import { englishName, textWeight } from '../components/_shared/language.ts';

test('语言标签的英文名：翻译组件给的十个目标语言各有英文名，简体中文是 Chinese；标签的大小写不论', () => {
  const names = ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'yue', 'fr', 'de', 'es', 'ru'].map(englishName);
  assert.deepEqual(names, ['Japanese', 'English', 'Chinese', 'Traditional Chinese', 'Korean', 'Cantonese', 'French', 'German', 'Spanish', 'Russian']);
  assert.equal(englishName('ZH-hans'), 'Chinese');
});

test('翻译的工作量：汉字、假名、谚文、全角标点计 2，其余计 1', () => {
  assert.deepEqual(['', 'Hello', '你好', 'カタ', '한글', '，。', 'a你'].map(textWeight), [0, 5, 4, 4, 4, 4, 3]);
});

test('语言标签的英文名：写法不合法的标签、无法识别的语言为 null', () => {
  for (const tag of ['', 'ja_JP', 'ja JP', ' ja', 'Japanese', 'xx']) assert.equal(englishName(tag), null, JSON.stringify(tag));
});
