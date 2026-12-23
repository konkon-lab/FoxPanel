// 安装、卸载 VB-CABLE：以管理员身份静默运行程序附带的 VB-Audio 安装程序(VBCABLE_Setup_x64.exe，不显示其窗口)并等待其结束。
// 以不提权、不显示窗口的方式启动 Windows PowerShell(启动脚本经 -EncodedCommand 传入)，脚本依次：
// 检查系统中是否存在该驱动的设备(安装时已存在、卸载时不存在则不运行)；核对安装程序的数字签名；
// 经 ShellExecute 的 runas 启动安装程序(系统显示确认窗口，窗口的所有者是主窗口)，等待其退出，并等待驱动的设备出现或消失。
// 脚本将结果以一行 JSON 写到标准输出。启动进程、查询端点、等待由调用方提供，测试中替换为假实现。不导入 electron。

import { spawn } from 'node:child_process';
import path from 'node:path';
import type { VirtualMicSetupStep } from '../../shared/public/fox.ts';
import { errorText, isObject } from '../../shared/util.ts';
import type { InstallOutcome } from './backend.ts';
import { CABLE_INTERFACE } from './cable.ts';

export const SETUP_FILE = 'VBCABLE_Setup_x64.exe';                      // 驱动包中用于 64 位系统的安装程序
export const SIGNER = 'CN=BUREL VINCENT Entrepreneur individuel,';      // 安装程序签名证书的主题以此开头
const ERROR_CANCELLED = 1223;       // 确认窗口中未选择「是」时 Process.Start 抛出的 Win32Exception 所带的错误码
export const OUTPUT_MAX = 8192;     // 启动进程时标准输出、标准错误各自最多保留的字数
const SETTLE_MS = 8000;             // 安装程序退出后等待端点出现的最长时间(毫秒)
const POLL_MS = 500;                // 等待端点时的检查间隔(毫秒)
const DEVICE_POLLS = 20;            // 安装程序退出后脚本检查驱动的设备是否出现(卸载时为消失)的最多次数，间隔 POLL_MS
const DEFAULT_SYSTEM_ROOT = 'C:\\Windows';   // 环境变量 SystemRoot 不可用时的取值
// 启动 PowerShell 的公共参数：不读取配置文件、不询问、不受执行策略限制
const POWERSHELL_ARGS: readonly string[] = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

// 对驱动执行的操作
export type CableAction = 'install' | 'uninstall';

// 安装程序的命令行：-i 安装、-u 卸载，-h 不显示窗口
export const SETUP_SWITCHES: Readonly<Record<CableAction, string>> = { install: '-i -h', uninstall: '-u -h' };

// 本文件给出的失败步骤，含义见 VirtualMicSetupStep
export type CableStep = Extract<VirtualMicSetupStep, 'check' | 'signature' | 'elevate' | 'setup'>;

// 启动一个进程的结果：退出码(不存在时为 null)、标准输出和标准错误的开头部分；无法启动时为原因
export type Spawned = { code: number | null; stdout: string; stderr: string } | { error: string };

// 一次安装或卸载所需的各项
export interface CableInstallRun {
  systemRoot: string;   // %SystemRoot%：使用其下 System32 中的 Windows PowerShell
  exe: string;          // 安装程序的完整路径
  hwnd: bigint;         // 确认窗口的所有者：主窗口的句柄(无符号 64 位)；不存在时为 0
}

export interface CableInstallIo {
  spawn(file: string, args: readonly string[]): Promise<Spawned>;   // 不提权、不显示窗口
  present(): boolean;                 // 系统中是否存在该线的端点
  wait(ms: number): Promise<void>;
}

// 环境变量 SystemRoot 的收窄：仅采用以盘符加 \ 开头的值，否则为 C:\Windows
export const systemRootOf = (value: string | undefined): string => (value !== undefined && /^[A-Za-z]:\\/.test(value) ? value : DEFAULT_SYSTEM_ROOT);

// %SystemRoot% 下 System32 中的 Windows PowerShell
export const powershellOf = (systemRoot: string): string => path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// PowerShell 的单引号字符串：引号写两遍(PowerShell 将 ‘ ’ ‚ ‛ 也视为单引号)
const quoted = (text: string): string => `'${text.replace(/['\u2018-\u201b]/g, q => q + q)}'`;

// 启动脚本。结果为标准输出上的一行 JSON：{ result: 'present' } 安装时驱动已安装；{ result: 'absent' } 卸载时驱动未安装；
// { result: 'unsigned', message } 签名不符；{ result: 'cancelled' } 确认窗口中未选择「是」；{ result: 'failed', message } 无法启动；
// { result: 'ran', installed } 安装程序已运行并退出，installed 为此后系统中是否存在该驱动的设备(等待其出现或消失最多 DEVICE_POLLS 次)。
// ErrorDialog 为真时 .NET 才将 ErrorDialogParentHandle 传给 ShellExecuteEx：确认窗口属于主窗口，不在任务栏中闪烁
export function launcherScript(run: CableInstallRun, action: CableAction): string {
  const installing = action === 'install';
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    "$ErrorActionPreference = 'Stop'",
    'function Report($value) { [Console]::Out.Write(($value | ConvertTo-Json -Compress)) }',
    // -PresentOnly：卸载后系统保留的、不在系统中的设备不计入
    `function Installed { [bool](Get-PnpDevice -Class MEDIA -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -eq ${quoted(CABLE_INTERFACE)} }) }`,
    'try {',
    `    $exe = ${quoted(run.exe)}`,
    installing
      ? "    if (Installed) { Report @{ result = 'present' }; exit 0 }"
      : "    if (-not (Installed)) { Report @{ result = 'absent' }; exit 0 }",
    '    $signature = Get-AuthenticodeSignature -LiteralPath $exe',
    '    $subject = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { \'\' }',
    `    if ($signature.Status -ne 'Valid' -or -not $subject.StartsWith(${quoted(SIGNER)})) {`,
    "        Report @{ result = 'unsigned'; message = \"$($signature.Status) $subject\" }; exit 0",
    '    }',
    '    $start = New-Object System.Diagnostics.ProcessStartInfo',
    '    $start.FileName = $exe',
    `    $start.Arguments = ${quoted(SETUP_SWITCHES[action])}`,
    '    $start.WorkingDirectory = Split-Path -Parent $exe',
    "    $start.Verb = 'runas'",
    '    $start.UseShellExecute = $true',
    '    $start.ErrorDialog = $true',
    // 句柄按有符号 64 位写入：与按无符号读出的 8 个字节相同
    `    $start.ErrorDialogParentHandle = [IntPtr][long]${BigInt.asIntN(64, run.hwnd)}`,
    '    $process = [System.Diagnostics.Process]::Start($start)',
    "    if ($null -eq $process) { throw 'no process was started' }",
    '    $process.WaitForExit()',
    `    $wanted = $${installing ? 'true' : 'false'}`,
    '    $after = Installed',
    `    for ($i = 1; $i -lt ${DEVICE_POLLS} -and $after -ne $wanted; $i++) { Start-Sleep -Milliseconds ${POLL_MS}; $after = Installed }`,
    "    Report @{ result = 'ran'; installed = $after }",
    '} catch {',
    '    $failure = $_.Exception.GetBaseException()',
    `    if ($failure -is [System.ComponentModel.Win32Exception] -and $failure.NativeErrorCode -eq ${ERROR_CANCELLED}) { Report @{ result = 'cancelled' } }`,
    "    else { Report @{ result = 'failed'; message = $failure.Message } }",
    '}',
    'exit 0',
  ].join('\r\n');
}

// PowerShell 的 -EncodedCommand：脚本按 UTF-16LE 编码后的 base64
export const encodeCommand = (script: string): string => Buffer.from(script, 'utf16le').toString('base64');

// 启动脚本的结果
type Launched = { result: 'present' | 'absent' | 'cancelled' } | { result: 'ran'; installed: boolean } | { result: 'unsigned' | 'failed'; message: string };

// 启动脚本所写的一行 JSON 的收窄(忽略开头的 BOM)；格式不符时为 null
export function readLaunched(text: string): Launched | null {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, '').trim());
  } catch {
    return null;
  }
  if (!isObject(v)) return null;
  const { result, message, installed } = v;
  if (result === 'present' || result === 'absent' || result === 'cancelled') return { result };
  if (result === 'ran' && typeof installed === 'boolean') return { result, installed };
  if ((result === 'unsigned' || result === 'failed') && typeof message === 'string') return { result, message };
  return null;
}

const failed = (step: CableStep, error: string): InstallOutcome => ({ kind: 'failed', step, error, code: 0 });

// 运行启动脚本：脚本报告安装程序已运行并退出时，返回此后驱动的设备是否存在；其他情况返回对应的结果
async function launch(run: CableInstallRun, action: CableAction, io: Pick<CableInstallIo, 'spawn'>): Promise<InstallOutcome | { installed: boolean }> {
  if (run.exe.includes('"')) return failed('elevate', `the path contains a double quote: ${run.exe}`);
  let launched: Spawned;
  try {
    launched = await io.spawn(powershellOf(run.systemRoot), [...POWERSHELL_ARGS, '-EncodedCommand', encodeCommand(launcherScript(run, action))]);
  } catch (e) {
    return failed('elevate', errorText(e));
  }
  if ('error' in launched) return failed('elevate', launched.error);
  const told = readLaunched(launched.stdout);
  if (!told) return failed('elevate', launched.stderr.trim() || `PowerShell exited ${launched.code === null ? 'without an exit code' : `with code ${launched.code}`}`);
  switch (told.result) {
    case 'present': return failed('check', 'the driver is already installed');
    case 'absent': return failed('check', 'the driver is not installed');
    case 'unsigned': return failed('signature', `the setup program is not signed by VB-Audio: ${told.message.trim()}`);
    case 'cancelled': return { kind: 'cancelled' };
    case 'failed': return failed('elevate', told.message);
    case 'ran': return { installed: told.installed };
  }
}

// 安装：安装程序退出后系统中不存在该驱动的设备视为未安装成功；存在时等待端点出现：
// 端点出现即为安装完成，SETTLE_MS 内未出现视为已安装、重启计算机后生效
export async function installCable(run: CableInstallRun, io: CableInstallIo): Promise<InstallOutcome> {
  const ran = await launch(run, 'install', io);
  if ('kind' in ran) return ran;
  if (!ran.installed) return failed('setup', 'the setup program exited without installing the driver');
  for (let waited = 0; waited < SETTLE_MS; waited += POLL_MS) {
    if (io.present()) return { kind: 'done', reboot: false };
    await io.wait(POLL_MS);
  }
  return { kind: 'done', reboot: !io.present() };
}

// 卸载：安装程序退出后系统中不再存在该驱动的设备即为卸载完成
export async function uninstallCable(run: CableInstallRun, io: Pick<CableInstallIo, 'spawn'>): Promise<InstallOutcome> {
  const ran = await launch(run, 'uninstall', io);
  if ('kind' in ran) return ran;
  return ran.installed ? failed('setup', 'the setup program exited without removing the driver') : { kind: 'done', reboot: false };
}

// 以不提权、不显示窗口的方式启动一个进程并等待其结束(close)：返回退出码、标准输出和标准错误的开头部分(各最多 OUTPUT_MAX 字)；无法启动(error)时返回原因
export function spawnHidden(file: string, args: readonly string[]): Promise<Spawned> {
  return new Promise(resolve => {
    try {
      const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const kept = { stdout: '', stderr: '' };
      for (const name of ['stdout', 'stderr'] as const) {
        child[name].setEncoding('utf8');
        child[name].on('data', (chunk: string) => {
          if (kept[name].length < OUTPUT_MAX) kept[name] = (kept[name] + chunk).slice(0, OUTPUT_MAX);
        });
      }
      child.once('error', e => resolve({ error: errorText(e) }));
      child.once('close', code => resolve({ code, ...kept }));
    } catch (e) {
      resolve({ error: errorText(e) });
    }
  });
}
