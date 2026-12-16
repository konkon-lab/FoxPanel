import test from 'node:test';
import assert from 'node:assert/strict';
import { exposedText } from '../components/_shared/exposed.ts';

// 组件上下文里的 exposed：aliyun 交出几项，bare 这个服务名下是空的一份
const ctx = {
  exposed: {
    aliyun: { apiKey: 'sk-1', domain: 'dashscope.aliyuncs.com', blank: '', retry: 2, on: true, none: null, list: ['a'], inner: { v: 'x' } },
    bare: {},
  },
};

test('服务交出的设置：文字原样返回，空串也原样返回', () => {
  assert.equal(exposedText(ctx, 'aliyun', 'apiKey'), 'sk-1');
  assert.equal(exposedText(ctx, 'aliyun', 'domain'), 'dashscope.aliyuncs.com');
  assert.equal(exposedText(ctx, 'aliyun', 'blank'), '');
});

test('服务交出的设置：服务名不在 exposed 里时抛出，报错写服务名', () => {
  assert.throws(() => exposedText(ctx, 'deepseek', 'apiKey'), { name: 'Error', message: 'service "deepseek" exposes no settings' });
  assert.throws(() => exposedText({ exposed: {} }, 'aliyun', 'apiKey'), { name: 'Error', message: 'service "aliyun" exposes no settings' });
  // 服务名写成 undefined 的一栏按没有算
  assert.throws(() => exposedText({ exposed: { aliyun: undefined } }, 'aliyun', 'apiKey'), { name: 'Error', message: 'service "aliyun" exposes no settings' });
  // 对象原型上的名字不算服务名
  assert.throws(() => exposedText({ exposed: {} }, 'constructor', 'name'), { name: 'Error', message: 'service "constructor" exposes no settings' });
});

test('服务交出的设置：该项不存在或不是文字时抛出异常，报错写服务名和键', () => {
  assert.throws(() => exposedText(ctx, 'aliyun', 'model'), { name: 'Error', message: 'service "aliyun" does not expose "model"' });
  assert.throws(() => exposedText(ctx, 'bare', 'apiKey'), { name: 'Error', message: 'service "bare" does not expose "apiKey"' });
  for (const key of ['retry', 'on', 'none', 'list', 'inner']) {
    assert.throws(() => exposedText(ctx, 'aliyun', key), { name: 'Error', message: `service "aliyun" does not expose "${key}"` }, key);
  }
});
