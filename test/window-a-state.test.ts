import test from 'node:test';
import assert from 'node:assert/strict';
import { shallowRef } from 'vue';
import { keptState } from '../components/_shared/window/remote-state.ts';

// 收窄：带 n 的对象
const read = (v: unknown): { n: number } | null => (typeof v === 'object' && v !== null && 'n' in v && typeof v.n === 'number' ? { n: v.n } : null);

test('组件状态的收窄：接上之前和没收到过时为 null；收窄失败、值为 null(主进程部分重载)时保留上一份', () => {
  const value = shallowRef<unknown>(null);
  const kept = keptState(read);
  assert.equal(kept.local.value, null);
  value.value = { n: 1 };
  assert.equal(kept.local.value, null);
  kept.connect({ value });
  assert.deepEqual(kept.local.value, { n: 1 });
  value.value = null;
  assert.deepEqual(kept.local.value, { n: 1 });
  value.value = 'broken';
  assert.deepEqual(kept.local.value, { n: 1 });
  value.value = { n: 2 };
  assert.deepEqual(kept.local.value, { n: 2 });
  // 中间没人读：到来时就记下
  value.value = { n: 5 };
  value.value = null;
  assert.deepEqual(kept.local.value, { n: 5 });
  kept.stop();
  value.value = { n: 6 };
  assert.deepEqual(kept.local.value, { n: 5 });
});

test('组件状态的收窄：给了状态时直接接上；一开始就不合格时为 null', () => {
  const value = shallowRef<unknown>('broken');
  const kept = keptState(read, { value });
  assert.equal(kept.local.value, null);
  value.value = { n: 3 };
  assert.deepEqual(kept.local.value, { n: 3 });
});
