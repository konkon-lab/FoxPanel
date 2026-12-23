// 不开窗口地装、卸驱动(src/main/virtual-mic/driver-setup.ts)：命令行开关、各种结果对到的退出码
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InstallOutcome, MicBackend } from '../src/main/virtual-mic/backend.ts';
import { EXIT, runDriverSetup, setupAction } from '../src/main/virtual-mic/driver-setup.ts';
import { noBackend } from '../src/main/virtual-mic/none.ts';
import { VIRTUAL_MIC_SETUP_STEPS, type VirtualMicSetupStep } from '../src/shared/public/fox.ts';

const DONE: InstallOutcome = { kind: 'done', reboot: false };
const failedAt = (step: VirtualMicSetupStep): InstallOutcome => ({ kind: 'failed', step, error: 'x', code: 0 });

// 假的后端：装、卸都给出 outcome，记下调了哪个
function rig(outcome: InstallOutcome, included = true): Pick<MicBackend, 'driver' | 'install' | 'uninstall'> & { calls: string[] } {
  const calls: string[] = [];
  const run = (name: string): Promise<InstallOutcome> => {
    calls.push(name);
    return Promise.resolve(outcome);
  };
  return {
    calls,
    driver: { name: 'Test Driver', vendor: 'Test Vendor', site: 'https://driver.example', terms: 'donationware', included },
    install: action => run(`install ${action}`),
    uninstall: () => run('uninstall'),
  };
}

test('命令行开关：install、uninstall 两个值，别的值和没带时为 null', () => {
  assert.equal(setupAction(['FoxPanel.exe', '--virtual-mic-driver=install']), 'install');
  assert.equal(setupAction(['FoxPanel.exe', '--updated', '--virtual-mic-driver=uninstall']), 'uninstall');
  assert.equal(setupAction(['FoxPanel.exe', '--virtual-mic-driver=reinstall']), null);
  assert.equal(setupAction(['FoxPanel.exe', '--virtual-mic-driver']), null);
  assert.equal(setupAction(['FoxPanel.exe']), null);
  assert.deepEqual(EXIT, { done: 0, cancelled: 1, failed: 2, skipped: 3 });
});

test('装和卸各调后端自己的那一个；做完了、没选「是」、不用做(check 这一步)、出错各对到一个退出码', async () => {
  const cases: [InstallOutcome, number][] = [
    [DONE, EXIT.done],
    [{ kind: 'cancelled' }, EXIT.cancelled],
    ...VIRTUAL_MIC_SETUP_STEPS.map((step): [InstallOutcome, number] => [failedAt(step), step === 'check' ? EXIT.skipped : EXIT.failed]),
  ];
  for (const [action, call] of [['install', 'install install'], ['uninstall', 'uninstall']] as const) {
    for (const [outcome, code] of cases) {
      const fake = rig(outcome);
      assert.equal(await runDriverSetup(action, fake), code, `${action} ${JSON.stringify(outcome)}`);
      assert.deepEqual(fake.calls, [call]);
    }
  }
});

test('程序没带驱动包、没有驱动可用时装、卸都不做', async () => {
  for (const action of ['install', 'uninstall'] as const) {
    const bare = rig(DONE, false);
    assert.equal(await runDriverSetup(action, bare), EXIT.skipped);
    assert.deepEqual(bare.calls, []);
    assert.equal(await runDriverSetup(action, noBackend()), EXIT.skipped);
  }
});
