// 不开窗口地装、卸驱动(src/main/virtual-mic/driver-setup.ts)：命令行开关、标记文件、各种结果对到的退出码和标记
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { InstallOutcome } from '../src/main/virtual-mic/backend.ts';
import { type DriverSetupDeps, EXIT, isMarked, markerFile, runDriverSetup, setMarked, setupAction } from '../src/main/virtual-mic/driver-setup.ts';

const DONE: InstallOutcome = { kind: 'done', reboot: false };
const failedAt = (step: string): InstallOutcome => ({ kind: 'failed', step, error: 'x', code: 0 });

// 假的依赖：记下调了哪个、标记变成了什么
function rig(outcome: InstallOutcome, over: Partial<Pick<DriverSetupDeps, 'included'>> & { marked?: boolean } = {}): DriverSetupDeps & { calls: string[]; mark_: boolean } {
  const state = {
    calls: [] as string[],
    mark_: over.marked ?? false,
    included: over.included ?? true,
    marked: (): boolean => state.mark_,
    mark(on: boolean): void {
      state.calls.push(`mark ${on}`);
      state.mark_ = on;
    },
    install(): Promise<InstallOutcome> {
      state.calls.push('install');
      return Promise.resolve(outcome);
    },
    uninstall(): Promise<InstallOutcome> {
      state.calls.push('uninstall');
      return Promise.resolve(outcome);
    },
  };
  return state;
}

test('命令行开关：install、uninstall 两个值，别的值和没带时为 null', () => {
  assert.equal(setupAction(['FoxPanel.exe', '--virtual-mic-driver=install']), 'install');
  assert.equal(setupAction(['FoxPanel.exe', '--updated', '--virtual-mic-driver=uninstall']), 'uninstall');
  assert.equal(setupAction(['FoxPanel.exe', '--virtual-mic-driver=reinstall']), null);
  assert.equal(setupAction(['FoxPanel.exe', '--virtual-mic-driver']), null);
  assert.equal(setupAction(['FoxPanel.exe']), null);
  assert.deepEqual(EXIT, { done: 0, cancelled: 1, failed: 2, skipped: 3 });
});

test('标记文件：在数据文件夹里，记下后在、抹掉后不在，文件夹不存在时建出来，抹两次不出错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-marker-'));
  try {
    const file = markerFile(path.join(dir, 'data'));
    assert.equal(file, path.join(dir, 'data', 'virtual-mic-driver.json'));
    assert.equal(isMarked(file), false);
    setMarked(file, true);
    assert.equal(isMarked(file), true);
    setMarked(file, false);
    setMarked(file, false);
    assert.equal(isMarked(file), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('安装：装好了记下标记；驱动本来就装着时不装也不记；没选「是」、出错时不记', async () => {
  const done = rig(DONE);
  assert.equal(await runDriverSetup('install', done), EXIT.done);
  assert.deepEqual(done.calls, ['install', 'mark true']);

  const present = rig(failedAt('check'));
  assert.equal(await runDriverSetup('install', present), EXIT.skipped);
  assert.deepEqual(present.calls, ['install']);

  const cancelled = rig({ kind: 'cancelled' });
  assert.equal(await runDriverSetup('install', cancelled), EXIT.cancelled);
  assert.deepEqual(cancelled.calls, ['install']);

  const broken = rig(failedAt('setup'));
  assert.equal(await runDriverSetup('install', broken), EXIT.failed);
  assert.deepEqual(broken.calls, ['install']);
});

test('卸载：只卸本程序装的；卸掉了或驱动已经不在时抹掉标记；没选「是」、出错时标记留着', async () => {
  const foreign = rig(DONE);
  assert.equal(await runDriverSetup('uninstall', foreign), EXIT.skipped);
  assert.deepEqual(foreign.calls, []);

  const done = rig(DONE, { marked: true });
  assert.equal(await runDriverSetup('uninstall', done), EXIT.done);
  assert.deepEqual(done.calls, ['uninstall', 'mark false']);

  const gone = rig(failedAt('check'), { marked: true });
  assert.equal(await runDriverSetup('uninstall', gone), EXIT.skipped);
  assert.deepEqual(gone.calls, ['uninstall', 'mark false']);

  const cancelled = rig({ kind: 'cancelled' }, { marked: true });
  assert.equal(await runDriverSetup('uninstall', cancelled), EXIT.cancelled);
  assert.equal(cancelled.mark_, true);

  const broken = rig(failedAt('setup'), { marked: true });
  assert.equal(await runDriverSetup('uninstall', broken), EXIT.failed);
  assert.equal(broken.mark_, true);
});

test('程序没带驱动包时装、卸都不做', async () => {
  for (const action of ['install', 'uninstall'] as const) {
    const bare = rig(DONE, { included: false, marked: true });
    assert.equal(await runDriverSetup(action, bare), EXIT.skipped);
    assert.deepEqual(bare.calls, []);
  }
});
