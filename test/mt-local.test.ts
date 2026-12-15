// 本地的翻译服务(components/mt-local)：提示词、模型文件的下载地址。
import test from 'node:test';
import assert from 'node:assert/strict';
import { languageName } from '../components/_shared/language.ts';
import { MODEL, SOURCES } from '../components/mt-local/src/models.ts';
import { promptFor } from '../components/mt-local/src/prompt.ts';

test('模型文件：每个下载源的地址均固定指定提交', () => {
  assert.match(MODEL.sha256, /^[0-9a-f]{64}$/);
  assert.ok(SOURCES.length > 0);
  for (const source of SOURCES) assert.match(source, /^https:\/\/.+\/resolve\/[0-9a-f]{40}$/);
  assert.deepEqual(MODEL.urls, SOURCES.map(source => `${source}/${MODEL.name}`));
  assert.equal(MODEL.name, 'Hy-MT3-1.8B-IQ4_XS.gguf');
});

test('提示词：目标语言使用中文名，翻译组件的十种目标语言均可识别', () => {
  const names = ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'yue', 'fr', 'de', 'es', 'ru'].map(tag => languageName(tag, 'zh-Hans'));
  assert.deepEqual(names, ['日语', '英语', '简体中文', '繁体中文', '韩语', '粤语', '法语', '德语', '西班牙语', '俄语']);
  assert.equal(promptFor('你好', 'ja'), '将以下文本翻译为日语，注意只需要输出翻译后的结果，不要额外解释：\n\n你好');
  assert.equal(promptFor('你好', 'not a tag'), null);
});

test('提示词：原文含用语表中的词时附加其译法，目标语言无对应译法时不附加；标签不区分大小写和地区', () => {
  assert.match(promptFor('我的头显快没电了', 'ja') ?? '', /^参考下面的翻译：\n头显 翻译成 ヘッドセット\n将以下文本翻译为日语/);
  assert.match(promptFor('头显和手柄都没电了', 'en') ?? '', /头显 翻译成 headset\n手柄 翻译成 controller\n/);
  assert.match(promptFor('我的头显快没电了', 'fr') ?? '', /^将以下文本翻译为法语/);
  assert.match(promptFor('我的头显快没电了', 'JA') ?? '', /头显 翻译成 ヘッドセット\n将以下文本翻译为日语/);
  assert.match(promptFor('我的头显快没电了', 'en-us') ?? '', /头显 翻译成 headset\n/);
});
