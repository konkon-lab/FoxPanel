import test from 'node:test';
import assert from 'node:assert/strict';
import { isComponentId } from '../src/shared/manifest.ts';
import { LOCALES } from '../src/shared/public/base.ts';
import { isProxy, reactive } from 'vue';
import { errorText as componentErrorText, isCount as componentIsCount } from '../components/_shared/util.ts';
import { errorText, isCount, isLocale, isObject, matchLocale, ownValue, plainApi, plainData, stringMap } from '../src/shared/util.ts';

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

test('非负整数：0 和安全整数合格，负数、小数、超出安全整数的数、文字均不合格，核心和组件的两份一致', () => {
  for (const check of [isCount, componentIsCount]) {
    for (const v of [0, 1, Number.MAX_SAFE_INTEGER]) assert.ok(check(v), String(v));
    for (const v of [-1, 1.5, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY, '1', null]) assert.ok(!check(v), String(v));
  }
});

test('文字表：值不是字符串的项忽略，不是对象时为空', () => {
  assert.deepEqual(stringMap({ a: '1', b: 2, c: null, d: '' }), { a: '1', d: '' });
  for (const v of [null, undefined, 'x', ['a']]) assert.deepEqual(stringMap(v), {});
});

test('表里的值：只看表自己的键，与内置属性同名的键没有写时为 undefined；没有表时为 undefined', () => {
  assert.equal(ownValue({ a: '1' }, 'a'), '1');
  for (const key of ['b', 'constructor', 'toString']) assert.equal(ownValue<unknown>({ a: '1' }, key), undefined);
  assert.equal(ownValue({ constructor: '2' }, 'constructor'), '2');
  assert.equal(ownValue(undefined, 'a'), undefined);
});

test('错误转文字：Error 取 message，没有时用名字和错误码，别的转字符串；结果始终非空，核心和组件的两份一致', () => {
  const refused = Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' });
  for (const text of [errorText, componentErrorText]) {
    assert.equal(text(new Error('无法读取')), '无法读取');
    assert.equal(text('x'), 'x');
    assert.equal(text(undefined), 'undefined');
    assert.equal(text(new TypeError()), 'TypeError');
    assert.equal(text(refused), 'AggregateError (ECONNREFUSED)');
    assert.equal(text(Object.assign(new Error(''), { name: '', code: 5 })), 'Error');
    assert.equal(text(''), 'unknown error');
  }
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
