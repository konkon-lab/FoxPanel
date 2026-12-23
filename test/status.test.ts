import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStatusItem, StatusItems } from '../src/main/status.ts';

const OK = { led: 'ok', label: 'ok' } as const;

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

test('上报的状态栏项：各组件保留最新的一项，null 和格式不对的按移除处理；不在该进程里的组件上报的不记录', () => {
  const status = new StatusItems();
  const host = { runs: (id: string) => id !== 'a.away' };
  const report = (component: string, item: unknown): void => status.message({ t: 'status', component, item }, host);
  report('a.x', { led: 'wait', label: 'x' });
  report('a.x', OK);
  report('a.y', OK);
  report('a.away', OK);
  assert.deepEqual([...status.items], [['a.x', OK], ['a.y', OK]]);
  report('a.x', null);
  report('a.y', { led: 'red' });
  assert.deepEqual([...status.items], []);
});

test('上报的状态栏项：组件不再运行时移除，重新加载期间保留', () => {
  const status = new StatusItems();
  for (const component of ['a.x', 'a.y']) status.message({ t: 'status', component, item: OK }, { runs: () => true });
  status.componentLeft('a.x', 'reloading');
  assert.deepEqual([...status.items.keys()], ['a.x', 'a.y']);
  status.componentLeft('a.x', 'removed');
  assert.deepEqual([...status.items.keys()], ['a.y']);
});
