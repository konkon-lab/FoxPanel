import test from 'node:test';
import assert from 'node:assert/strict';
import { Graphics } from '../src/main/graphics.ts';
import { readApp } from '../src/main/settings.ts';
import type { GraphicsAdapter, GraphicsCatalog } from '../src/shared/types.ts';

const discrete: GraphicsAdapter = { id: `gpu:${'a'.repeat(64)}`, name: 'Discrete GPU', luid: '0,120' };
const integrated: GraphicsAdapter = { id: `gpu:${'b'.repeat(64)}`, name: 'Integrated GPU', luid: '-1,4294967295' };

function rig(selected: string, initial: GraphicsAdapter[] | GraphicsCatalog | Error = [discrete, integrated]) {
  const source: { value: GraphicsAdapter[] | GraphicsCatalog | Error } = { value: initial };
  const switches = new Map<string, string>([
    ['force_high_performance_gpu', ''], ['force_low_power_gpu', ''], ['use-adapter-luid', '0,999'],
  ]);
  const logs: string[] = [];
  const graphics = new Graphics(selected, {
    list: () => {
      if (source.value instanceof Error) throw source.value;
      return Array.isArray(source.value)
        ? { adapters: source.value, preferred: source.value[0]?.id ?? '', error: '' }
        : source.value;
    },
    commandLine: {
      appendSwitch: (name, value = '') => { switches.set(name, value); },
      removeSwitch: name => { switches.delete(name); },
    },
    log: (text, level = 'info') => { logs.push(`${level}: ${text}`); },
  });
  return { source, switches, logs, graphics };
}

test('显卡选择：默认高性能、系统默认与具体设备互斥，具体设备使用 D3D11 和当前 LUID', () => {
  const automatic = rig('high-performance');
  assert.deepEqual([...automatic.switches], [['force_high_performance_gpu', '']]);
  assert.equal(automatic.graphics.read().preferred, discrete.id);
  assert.deepEqual([...rig('system').switches], []);
  const exact = rig(integrated.id);
  assert.deepEqual([...exact.switches], [['use-angle', 'd3d11'], ['use-adapter-luid', integrated.luid]]);
  assert.deepEqual(exact.graphics.read(), {
    adapters: [discrete, integrated].map(({ id, name }) => ({ id, name })),
    selected: integrated.id, applied: integrated.id, preferred: discrete.id, error: '',
  });
});

test('显卡选择：重启后按持久标识找设备，不沿用 LUID 或列表序号', () => {
  const next = { ...integrated, luid: '2,42' };
  const r = rig(integrated.id, [next, discrete]);
  assert.equal(r.switches.get('use-adapter-luid'), '2,42');
  assert.equal(r.graphics.read().applied, integrated.id);
});

test('显卡选择：设备缺失或标识重复时回退高性能，保留原选择并记录原因', () => {
  for (const list of [[discrete], [integrated, integrated]]) {
    const r = rig(integrated.id, list);
    const state = r.graphics.read();
    assert.equal(state.selected, integrated.id);
    assert.equal(state.applied, 'high-performance');
    assert.deepEqual([...r.switches], [['force_high_performance_gpu', '']]);
    assert.ok(r.logs.some(line => line.startsWith('warn:') && line.includes('unavailable')));
  }
});

test('显卡选择：枚举失败不中断启动，重试能更新列表但不切换运行中的 GPU', () => {
  const r = rig(integrated.id, new Error('DXGI unavailable'));
  assert.equal(r.graphics.read().error, 'DXGI unavailable');
  assert.equal(r.logs.filter(line => line.includes('enumeration failed')).length, 1);
  r.source.value = [discrete, integrated];
  const state = r.graphics.read();
  assert.equal(state.error, '');
  assert.equal(state.adapters.length, 2);
  assert.equal(state.selected, integrated.id);
  assert.equal(state.applied, 'high-performance');
  assert.deepEqual([...r.switches], [['force_high_performance_gpu', '']]);
});

test('显卡选择：运行期间设备消失只更新可选列表，不改启动参数', () => {
  const r = rig(integrated.id);
  r.source.value = [];
  assert.equal(r.graphics.read().adapters.length, 0);
  assert.equal(r.graphics.read().applied, integrated.id);
  assert.equal(r.switches.get('use-adapter-luid'), integrated.luid);
});

test('显卡选择：一块设备读取失败时其余显卡仍可选，首选设备未知时不冒用下一块', () => {
  const catalog = { adapters: [integrated], preferred: '', error: 'discrete GPU unavailable' };
  const exact = rig(integrated.id, catalog);
  assert.equal(exact.graphics.read().applied, integrated.id);
  assert.equal(exact.graphics.read().adapters.length, 1);
  assert.equal(exact.graphics.read().preferred, '');
  assert.equal(exact.switches.get('use-adapter-luid'), integrated.luid);
  const automatic = rig('high-performance', catalog);
  assert.deepEqual([...automatic.switches], [['force_high_performance_gpu', '']]);
  assert.equal(automatic.graphics.read().preferred, '');
});

test('显卡设置：只保留模式或持久设备标识，拒绝参数、临时编号和错误类型', () => {
  for (const gpu of ['system', 'high-performance', discrete.id]) assert.equal(readApp({ gpu }).gpu, gpu);
  for (const gpu of [undefined, null, 1, {}, [], '0,120', '--use-angle=gl', 'gpu:abc', `gpu:${'A'.repeat(64)}`, `gpu:${'a'.repeat(65)}`]) {
    assert.equal(readApp({ gpu }).gpu, 'high-performance');
  }
});
