// 默认播放设备和默认录音设备：哪几项要改回去、安装前后的保持
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InstallOutcome } from '../src/main/virtual-mic/backend.ts';
import { type DefaultEndpoint, keepDefaults, type KeepDefaultsIo, POLICY_IDS, POLICY_METHODS, restorable, ROLES } from '../src/main/virtual-mic/defaults.ts';

const CABLE = 'VB-Audio Virtual Cable';
const taken = (name: string | null): boolean => name === CABLE;
const item = (flow: 'render' | 'capture', role: number, id: string, interfaceName: string | null = 'Speakers'): DefaultEndpoint => ({ flow, role, id, interfaceName });

// 假的系统：reads 依次是每次读到的默认端点(抛出的写成 Error)，记下设了哪些、等了多久、日志
function rig(reads: (DefaultEndpoint[] | Error)[], broken = false): { io: KeepDefaultsIo; sets: string[]; waits: number[]; logs: string[] } {
  const sets: string[] = [];
  const waits: number[] = [];
  const logs: string[] = [];
  const io: KeepDefaultsIo = {
    read() {
      const next = reads.shift();
      if (!next) throw new Error('unexpected read');
      if (next instanceof Error) throw next;
      return next;
    },
    set(id, role) {
      if (broken) throw new Error('denied');
      sets.push(`${id}@${role}`);
    },
    taken,
    wait: ms => {
      waits.push(ms);
      return Promise.resolve();
    },
    log: (text, level = 'info') => void logs.push(`${level} ${text}`),
  };
  return { io, sets, waits, logs };
}

const done = (reboot = false) => (): Promise<InstallOutcome> => Promise.resolve({ kind: 'done', reboot });

test('IPolicyConfig：SetDefaultEndpoint 在虚表第 13 项，用途是 0、1、2', () => {
  assert.equal((POLICY_METHODS as readonly string[]).indexOf('SetDefaultEndpoint'), 13);
  assert.deepEqual([...ROLES], [0, 1, 2]);
  assert.match(POLICY_IDS.IPolicyConfig, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.match(POLICY_IDS.PolicyConfigClient, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
});

test('restorable：只给被新驱动占去的那几项，方向和用途分开看', () => {
  const before = [item('render', 0, 'a'), item('render', 2, 'b'), item('capture', 0, 'm', 'Mic')];
  const after = [item('render', 0, 'x', CABLE), item('render', 2, 'b'), item('capture', 0, 'y', CABLE), item('capture', 1, 'y', CABLE)];
  assert.deepEqual(restorable(before, after, taken), [item('render', 0, 'a'), item('capture', 0, 'm', 'Mic')]);
});

test('restorable：安装前就是这个驱动的端点、换成了别的设备、安装后没有默认设备的不动', () => {
  assert.deepEqual(restorable([item('render', 0, 'x', CABLE)], [item('render', 0, 'x2', CABLE)], taken), []);
  assert.deepEqual(restorable([item('render', 0, 'a')], [item('render', 0, 'c', 'Headset')], taken), []);
  assert.deepEqual(restorable([item('render', 0, 'a')], [], taken), []);
  assert.deepEqual(restorable([], [item('render', 0, 'x', CABLE)], taken), []);
});

test('keepDefaults：装好后等一会儿，把被占去的默认设备改回去并记一行日志', async () => {
  const r = rig([[item('render', 0, 'a'), item('capture', 0, 'm', 'Mic')], [item('render', 0, 'x', CABLE), item('capture', 0, 'y', CABLE)]]);
  assert.deepEqual(await keepDefaults(done(), r.io), { kind: 'done', reboot: false });
  assert.deepEqual(r.sets, ['a@0', 'm@0']);
  assert.deepEqual(r.waits, [1000]);
  assert.deepEqual(r.logs, ['info default audio devices restored after the driver install: 2']);
});

test('keepDefaults：默认设备没变时不设、不记日志', async () => {
  const same = [item('render', 0, 'a')];
  const r = rig([same, same]);
  await keepDefaults(done(), r.io);
  assert.deepEqual(r.sets, []);
  assert.deepEqual(r.logs, []);
});

test('keepDefaults：取消、失败、要重启时只读安装前的那一遍', async () => {
  for (const outcome of [{ kind: 'cancelled' }, { kind: 'failed', step: 'check', error: 'x', code: 0 }, { kind: 'done', reboot: true }] satisfies InstallOutcome[]) {
    const r = rig([[item('render', 0, 'a')]]);
    assert.deepEqual(await keepDefaults(() => Promise.resolve(outcome), r.io), outcome);
    assert.deepEqual(r.sets, []);
    assert.deepEqual(r.waits, []);
  }
});

test('keepDefaults：安装前读不了时照常安装、之后不读；读不了、设不了只记警告', async () => {
  const first = rig([new Error('no audio service')]);
  assert.deepEqual(await keepDefaults(done(), first.io), { kind: 'done', reboot: false });
  assert.deepEqual(first.logs, ['warn cannot read the default audio devices: no audio service']);
  assert.deepEqual(first.waits, []);

  const second = rig([[item('render', 0, 'a')], new Error('gone')]);
  assert.deepEqual(await keepDefaults(done(), second.io), { kind: 'done', reboot: false });
  assert.deepEqual(second.logs, ['warn cannot restore the default audio devices: gone']);

  const third = rig([[item('render', 0, 'a')], [item('render', 0, 'x', CABLE)]], true);
  assert.deepEqual(await keepDefaults(done(), third.io), { kind: 'done', reboot: false });
  assert.deepEqual(third.logs, ['warn cannot restore the default audio devices: denied']);
});
