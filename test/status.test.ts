import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStatusItem } from '../src/shared/status.ts';

test('状态栏项：指示灯和名称为必填；多余及格式错误的字段予以丢弃；卡片中的行仅保留文字', () => {
  assert.equal(parseStatusItem(null), null);
  assert.equal(parseStatusItem({ led: 'red', label: 'OSC' }), null);
  assert.equal(parseStatusItem({ led: 'ok' }), null);
  assert.deepEqual(parseStatusItem({ led: 'ok', label: 'OSC', value: 3, extra: 1 }), { led: 'ok', label: 'OSC' });
  assert.deepEqual(
    parseStatusItem({ led: 'wait', label: 'OSC', value: '↑ 1/H', state: { 'zh-Hans': '等待' }, rows: [{ label: '发送', value: '127.0.0.1:9000' }, { label: 1 }] }),
    { led: 'wait', label: 'OSC', value: '↑ 1/H', state: { 'zh-Hans': '等待' }, rows: [{ label: '发送', value: '127.0.0.1:9000' }] },
  );
});
