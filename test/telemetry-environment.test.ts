import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { cpuOf, environment, headsetModel, memoryBand, windowsVersion } from '../components/telemetry/src/environment.ts';
import { emptyLayout, viewOf } from '../components/_shared/panels/layout.ts';
import { displaySettings } from './display-settings.ts';

test('设备环境不包含显卡标识、主机名和精确内存', () => {
  assert.equal(windowsVersion('10.0.26100'), '11 24H2');
  assert.equal(windowsVersion('10.0.19045'), '10 22H2');
  assert.equal(windowsVersion('invalid'), 'Other');
  assert.deepEqual([7, 8, 15.8, 32, 64].map(x => memoryBand(x * 2 ** 30)), ['<8','8–15','16–31','32–63','64+']);
  const info = environment(0x10de, 'Quest 3');
  assert.equal(info.gpu, 'NVIDIA');
  assert.equal(environment(undefined, '').gpu, 'Unknown');
  assert.deepEqual(Object.keys(info).sort(), ['cpu','gpu','headset','ram','windows']);
});

test('CPU 架构：只归入 x64 和 arm64，不认识的名称记为 Other，不以程序自身的架构代替', () => {
  assert.deepEqual(['x86_64', 'arm64', 'aarch64'].map(cpuOf), ['x64', 'arm64', 'arm64']);
  assert.deepEqual(['i686', 'arm', 'unknown', ''].map(cpuOf), ['Other', 'Other', 'Other', 'Other']);
  for (const [machine, cpu] of [['x86_64', 'x64'], ['arm64', 'arm64'], ['ia64', 'Other']] as const) {
    const mocked = mock.method(os, 'machine', () => machine);
    assert.equal(environment(undefined, '').cpu, cpu);
    mocked.mock.restore();
  }
});

test('头显只使用已知的型号，未连接或自定义设备名不能泄露标识', () => {
  const state = viewOf(emptyLayout(false), [], displaySettings(), { display: 'display', connected: true, hidden: [], controller: null, pad: null, headset: '' });
  assert.equal(headsetModel(null), '');
  assert.equal(headsetModel({ ...state, headset: 'Meta Quest 3S serial 12345' }), 'Quest 3S');
  const models = ['Index', 'Oculus Quest2', 'Oculus Quest3', 'VIVE_Pro MV', 'Vive. MV', 'PICO 4 Ultra', 'my index 42'].map(headset => headsetModel({ ...state, headset }));
  assert.deepEqual(models, ['Valve Index', 'Quest 2', 'Quest 3', 'VIVE Pro', 'VIVE', 'PICO 4 Ultra', 'Other']);
  assert.equal(headsetModel({ ...state, headset: 'private-headset' }), 'Other');
  assert.equal(headsetModel({ ...state, headset: 'PICO 4 Ultra', connected: false }), '');
});
