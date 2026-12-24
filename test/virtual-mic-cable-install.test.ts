// 安装、卸载 VB-CABLE 的流程(src/main/virtual-mic/cable-install.ts)：启动脚本的内容，脚本结果的收窄，各种结果对到的安装、卸载结果，
// 安装程序退出后等端点出现。起进程、查端点、等待都用假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  type CableInstallIo, encodeCommand, installCable, launcherScript, readLaunched, SETUP_SWITCHES, SIGNER, type Spawned, uninstallCable,
} from '../src/main/virtual-mic/cable-install.ts';
import { withSystemRoot } from './system-root.ts';

const RUN = { exe: 'C:\\app\\vendor\\vbcable\\VBCABLE_Setup_x64.exe', hwnd: 0x1234n };

// 假的依赖：spawned 是起进程的结果；presentAfter 次查询之后端点才出现(Infinity = 一直没有)
function io(spawned: Spawned | Error, presentAfter = 0): CableInstallIo & { calls: [string, readonly string[]][]; waited: number; asked: number } {
  const state = {
    calls: [] as [string, readonly string[]][], waited: 0, asked: 0,
    spawn(file: string, args: readonly string[]): Promise<Spawned> {
      state.calls.push([file, args]);
      return spawned instanceof Error ? Promise.reject(spawned) : Promise.resolve(spawned);
    },
    present: (): boolean => ++state.asked > presentAfter,
    wait(ms: number): Promise<void> {
      state.waited += ms;
      return Promise.resolve();
    },
  };
  return state;
}

const out = (value: unknown): Spawned => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });

test('启动脚本：先查驱动装着没有，再核对签名，最后以管理员身份静默起安装程序并等它退出；路径里的单引号写两遍，句柄按有符号 64 位写', () => {
  const script = launcherScript({ ...RUN, exe: "C:\\it's\\VBCABLE_Setup_x64.exe", hwnd: 0xffff_ffff_ffff_fff0n }, 'install');
  const at = (text: string): number => script.indexOf(text);
  assert.ok(at("$exe = 'C:\\it''s\\VBCABLE_Setup_x64.exe'") > 0);
  assert.ok(at("$_.FriendlyName -eq 'VB-Audio Virtual Cable'") > 0);
  assert.ok(at('Get-PnpDevice -Class MEDIA -PresentOnly') > 0);
  assert.ok(at("if (Installed) { Report @{ result = 'present' }; exit 0 }") < at('Get-AuthenticodeSignature'));
  assert.ok(at("$start.Arguments = '-i -h'") > 0);
  assert.ok(at('$wanted = $true') > at('$process.WaitForExit()'));
  assert.ok(at('Get-AuthenticodeSignature') < at("$start.Verb = 'runas'"));
  assert.ok(at(`$subject.StartsWith('${SIGNER}')`) > 0);
  assert.ok(at('[IntPtr][long]-16') > 0);
  assert.ok(at('$process.WaitForExit()') > at('[System.Diagnostics.Process]::Start($start)'));
  assert.ok(at("Report @{ result = 'ran'; installed = $after }") > at('$process.WaitForExit()'));
  assert.ok(at('NativeErrorCode -eq 1223') > 0);
});

test('启动脚本：卸载时驱动没装着就不运行，安装程序带卸载的开关，等的是设备消失', () => {
  const script = launcherScript(RUN, 'uninstall');
  assert.deepEqual(SETUP_SWITCHES, { install: '-i -h', uninstall: '-u -h' });
  assert.ok(script.includes("if (-not (Installed)) { Report @{ result = 'absent' }; exit 0 }"));
  assert.ok(script.includes("$start.Arguments = '-u -h'"));
  assert.ok(script.includes('$wanted = $false'));
  assert.ok(!script.includes("result = 'present'"));
});

test('脚本结果的收窄：六种结果，unsigned、failed 要带说明；BOM 和首尾空白不算；别的为 null', () => {
  assert.deepEqual(readLaunched('{"result":"present"}'), { result: 'present' });
  assert.deepEqual(readLaunched('{"result":"absent"}'), { result: 'absent' });
  assert.deepEqual(readLaunched('\uFEFF {"result":"ran","installed":true}\r\n'), { result: 'ran', installed: true });
  assert.deepEqual(readLaunched('{"installed":false,"result":"ran"}'), { result: 'ran', installed: false });
  assert.deepEqual(readLaunched('{"result":"cancelled","message":"x"}'), { result: 'cancelled' });
  assert.deepEqual(readLaunched('{"result":"unsigned","message":"NotSigned "}'), { result: 'unsigned', message: 'NotSigned ' });
  assert.deepEqual(readLaunched('{"message":"denied","result":"failed"}'), { result: 'failed', message: 'denied' });
  for (const bad of ['', 'ran', '[]', 'null', '{"result":"done"}', '{"result":"ran"}', '{"result":"ran","installed":1}', '{"result":"failed"}', '{"result":"unsigned","message":1}']) {
    assert.equal(readLaunched(bad), null, bad);
  }
});

test('安装：不提权地起系统自带的 PowerShell，脚本经 -EncodedCommand 交给它', async t => {
  withSystemRoot(t, 'D:\\Win');
  const fake = io(out({ result: 'ran', installed: true }));
  await installCable(RUN, fake);
  const [file, args] = fake.calls[0] ?? ['', []];
  assert.equal(file, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
  assert.equal(args[5], encodeCommand(launcherScript(RUN, 'install')));
  assert.equal(fake.calls.length, 1);
});

test('安装：安装程序退出后端点已经有了是装好了；过一会儿才出现也是；一直没有算装好了、要重启', async () => {
  assert.deepEqual(await installCable(RUN, io(out({ result: 'ran', installed: true }))), { kind: 'done', reboot: false });
  const slow = io(out({ result: 'ran', installed: true }), 3);
  assert.deepEqual(await installCable(RUN, slow), { kind: 'done', reboot: false });
  assert.equal(slow.waited, 1500);
  const never = io(out({ result: 'ran', installed: true }), Infinity);
  assert.deepEqual(await installCable(RUN, never), { kind: 'done', reboot: true });
  assert.equal(never.waited, 8000);
});

test('安装：安装程序退出后系统里没有这个驱动的设备，算 setup 这一步失败，不等端点', async () => {
  const fake = io(out({ result: 'ran', installed: false }));
  assert.deepEqual(await installCable(RUN, fake), { kind: 'failed', step: 'setup', error: 'the setup program exited without installing the driver', code: 0 });
  assert.deepEqual([fake.asked, fake.waited], [0, 0]);
});

test('安装：驱动已经装着、签名不对、确认窗口里没选「是」、起不来，各对到一种结果，都不等端点', async () => {
  const cases: [unknown, unknown][] = [
    [{ result: 'present' }, { kind: 'failed', step: 'check', error: 'the driver is already installed', code: 0 }],
    [{ result: 'unsigned', message: 'NotSigned ' }, { kind: 'failed', step: 'signature', error: 'the setup program is not signed by VB-Audio: NotSigned', code: 0 }],
    [{ result: 'cancelled' }, { kind: 'cancelled' }],
    [{ result: 'failed', message: 'The system cannot find the file specified' }, { kind: 'failed', step: 'elevate', error: 'The system cannot find the file specified', code: 0 }],
  ];
  for (const [told, want] of cases) {
    const fake = io(out(told));
    assert.deepEqual(await installCable(RUN, fake), want);
    assert.deepEqual([fake.asked, fake.waited], [0, 0]);
  }
});

test('安装：PowerShell 起不来、抛出、没给出结果时算 elevate 这一步失败；路径带双引号时不起进程', async () => {
  assert.deepEqual(await installCable(RUN, io({ error: 'spawn ENOENT' })), { kind: 'failed', step: 'elevate', error: 'spawn ENOENT', code: 0 });
  assert.deepEqual(await installCable(RUN, io(new Error('spawn EPERM'))), { kind: 'failed', step: 'elevate', error: 'spawn EPERM', code: 0 });
  assert.deepEqual(await installCable(RUN, io({ code: 1, stdout: '', stderr: ' policy blocked \n' })), { kind: 'failed', step: 'elevate', error: 'policy blocked', code: 0 });
  assert.deepEqual(await installCable(RUN, io({ code: null, stdout: 'garbage', stderr: '' })), { kind: 'failed', step: 'elevate', error: 'PowerShell exited without an exit code', code: 0 });
  const quoted = io(out({ result: 'ran', installed: true }));
  assert.equal((await installCable({ ...RUN, exe: 'C:\\a"b.exe' }, quoted)).kind, 'failed');
  assert.equal(quoted.calls.length, 0);
});

test('安装、卸载：环境变量 SystemRoot 不可用时按 elevate 这一步失败，写明变量名，不启动进程', async t => {
  withSystemRoot(t, undefined);
  for (const run of [installCable, uninstallCable]) {
    const fake = io(out({ result: 'ran', installed: true }));
    const outcome = await run(RUN, fake);
    assert.ok(outcome.kind === 'failed' && outcome.step === 'elevate');
    assert.match(outcome.error, /SystemRoot/);
    assert.deepEqual(fake.calls, []);
  }
});

test('卸载：脚本是卸载的那一份；设备没了是卸掉了，还在算 setup 这一步失败；没装着、没选「是」、签名不对各对到一种结果', async () => {
  const gone = io(out({ result: 'ran', installed: false }));
  assert.deepEqual(await uninstallCable(RUN, gone), { kind: 'done', reboot: false });
  assert.equal((gone.calls[0] ?? ['', []])[1][5], encodeCommand(launcherScript(RUN, 'uninstall')));
  assert.deepEqual([gone.asked, gone.waited], [0, 0]);
  assert.deepEqual(await uninstallCable(RUN, io(out({ result: 'ran', installed: true }))),
    { kind: 'failed', step: 'setup', error: 'the setup program exited without removing the driver', code: 0 });
  assert.deepEqual(await uninstallCable(RUN, io(out({ result: 'absent' }))), { kind: 'failed', step: 'check', error: 'the driver is not installed', code: 0 });
  assert.deepEqual(await uninstallCable(RUN, io(out({ result: 'cancelled' }))), { kind: 'cancelled' });
  assert.equal((await uninstallCable(RUN, io(out({ result: 'unsigned', message: 'x' })))).kind, 'failed');
});
