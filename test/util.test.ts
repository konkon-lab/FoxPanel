import test from 'node:test';
import assert from 'node:assert/strict';
import { isComponentId } from '../src/shared/manifest.ts';
import { LOCALES } from '../src/shared/public/base.ts';
import { isProxy, reactive } from 'vue';
import { errorText, isLocale, isObject, matchLocale, plainApi, plainData } from '../src/shared/util.ts';

test('收窄：对象不含数组和 null；界面语言只认名单里的，组件 id 要是「作者.名字」', () => {
  assert.ok(isObject({}));
  assert.ok(!isObject([]));
  assert.ok(!isObject(null));
  assert.ok(LOCALES.every(isLocale));
  assert.ok(!isLocale('system'));
  assert.ok(!isLocale(1));
  assert.ok(isComponentId('yanuo.window-logs'));
  assert.ok(!isComponentId('yanuo'));
  assert.ok(!isComponentId('Yanuo.x'));
  assert.ok(!isComponentId(null));
});

test('错误转文字：Error 取 message，别的转字符串', () => {
  assert.equal(errorText(new Error('读不了')), '读不了');
  assert.equal(errorText('x'), 'x');
  assert.equal(errorText(undefined), 'undefined');
});

test('系统语言 → 界面语言：繁体地区用繁体，其他中文用简体，不支持的用英语', () => {
  assert.equal(matchLocale('zh-CN'), 'zh-Hans');
  assert.equal(matchLocale('zh'), 'zh-Hans');
  assert.equal(matchLocale('zh-TW'), 'zh-Hant');
  assert.equal(matchLocale('zh-Hant-HK'), 'zh-Hant');
  assert.equal(matchLocale('ja-JP'), 'ja');
  assert.equal(matchLocale('ko'), 'ko');
  assert.equal(matchLocale('en-US'), 'en');
  assert.equal(matchLocale('fr'), 'en');
});

test('转成普通数据：响应式的数组和对象逐层重建，能结构化克隆；二进制和函数原样交出', () => {
  const draft = reactive<Record<string, unknown>>({ phrases: [{ text: 'a' }] });
  // 表格「添加一行」：新数组里装着从草稿读出的代理
  draft['phrases'] = [...draft['phrases'] as object[], { text: 'b' }];
  const phrases = draft['phrases'];
  assert.ok(isProxy(phrases));
  assert.throws(() => structuredClone(phrases));
  const plain = plainData({ values: { phrases } });
  assert.deepEqual(structuredClone(plain), { values: { phrases: [{ text: 'a' }, { text: 'b' }] } });

  const audio = new Uint8Array([1, 2, 3]);
  const fn = (): void => {};
  const shared = { n: 1 };
  const out = plainData(reactive({ audio, fn, a: shared, b: shared, when: null })) as Record<string, unknown>;
  assert.equal(out['audio'], audio);
  assert.equal(out['fn'], fn);
  assert.equal(out['a'], out['b']);
  assert.ok(!isProxy(out['a']));
  assert.equal(out['when'], null);
  assert.equal(plainData('x'), 'x');
});

test('页面里的宿主接口：每个方法收到的参数都是普通数据，返回值原样交回', () => {
  const got: unknown[][] = [];
  const api = plainApi({ send: (...args: unknown[]): string => { got.push(args); return 'ok'; }, tag: 'fox' });
  const rows = reactive([{ text: 'a' }]);
  assert.equal(api.send('ch', rows, 3), 'ok');
  assert.equal(api.tag, 'fox');
  assert.deepEqual(got, [['ch', [{ text: 'a' }], 3]]);
  assert.ok(!isProxy(got[0]?.[1]));
  assert.doesNotThrow(() => structuredClone(got));
});
