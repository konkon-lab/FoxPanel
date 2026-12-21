// 安装 VB-CABLE：以管理员身份运行程序带的 VB-Audio 安装程序(VBCABLE_Setup_x64.exe)，等它结束。
// 不提权、不出窗口地起一个 Windows PowerShell(启动脚本经 -EncodedCommand 交给它)，脚本依次：
// 系统里已经有这个驱动的设备时不运行(安装程序在驱动已装时做的是卸载)；核对安装程序的数字签名；
// 经 ShellExecute 的 runas 起安装程序(系统显示确认窗口，窗口的所有者是主窗口)，用户在安装程序的窗口里点安装，脚本等它退出。
// 脚本把结果写成一行 JSON 到标准输出。起进程、查端点、等待由调用方给，测试换成假的。不导入 electron。

import { spawn } from 'node:child_process';
import path from 'node:path';
import { errorText, isObject } from '../../shared/util.ts';
import type { InstallOutcome } from './backend.ts';
import { CABLE_INTERFACE } from './cable.ts';

export const SETUP_FILE = 'VBCABLE_Setup_x64.exe';                      // 驱动包里 64 位系统用的安装程序
export const SIGNER = 'CN=BUREL VINCENT Entrepreneur individuel,';      // 安装程序签名证书的主题以它开头
const ERROR_CANCELLED = 1223;       // 确认窗口里没选「是」时 Process.Start 抛出的 Win32Exception 带的错误码
export const OUTPUT_MAX = 8192;     // 起进程时标准输出、标准错误各最多留多少字
const SETTLE_MS = 8000;             // 安装程序退出后最多等这么久看端点出现没有(毫秒)
const POLL_MS = 500;                // 等端点时隔多久看一次(毫秒)
const DEFAULT_SYSTEM_ROOT = 'C:\\Windows';   // 环境变量 SystemRoot 不能用时
// 起 PowerShell 的公共参数：不读配置文件、不询问、不受执行策略限制
const POWERSHELL_ARGS: readonly string[] = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

// 失败记在哪一步：check 驱动已经装着；signature 安装程序的签名不对；elevate 起不来
export type CableStep = 'check' | 'signature' | 'elevate';

// 起一个进程的结果：退出码(没有时为 null)、标准输出和标准错误的开头；起不来时是原因
export type Spawned = { code: number | null; stdout: string; stderr: string } | { error: string };

// 一次安装要的东西
export interface CableInstallRun {
  systemRoot: string;   // %SystemRoot%：用它下面 System32 里的 Windows PowerShell
  exe: string;          // 安装程序的完整路径
  hwnd: bigint;         // 确认窗口的所有者：主窗口的句柄(无符号 64 位)；没有时为 0
}

export interface CableInstallIo {
  spawn(file: string, args: readonly string[]): Promise<Spawned>;   // 不提权、不出窗口
  present(): boolean;                 // 系统里有没有这条线的端点
  wait(ms: number): Promise<void>;
}

// 环境变量 SystemRoot 收窄：盘符加 \ 开头的才用，否则是 C:\Windows
export const systemRootOf = (value: string | undefined): string => (value !== undefined && /^[A-Za-z]:\\/.test(value) ? value : DEFAULT_SYSTEM_ROOT);

// %SystemRoot% 下 System32 里的 Windows PowerShell
export const powershellOf = (systemRoot: string): string => path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// PowerShell 的单引号字符串：引号写两遍(PowerShell 把 ‘ ’ ‚ ‛ 也当单引号)
const quoted = (text: string): string => `'${text.replace(/['\u2018-\u201b]/g, q => q + q)}'`;

// 启动脚本。结果是标准输出上的一行 JSON：{ result: 'present' } 驱动已经装着；{ result: 'unsigned', message } 签名不对；
// { result: 'cancelled' } 确认窗口里没选「是」；{ result: 'failed', message } 起不来；
// { result: 'ran', installed } 安装程序运行并退出了，installed 是这时系统里有没有这个驱动的设备。
// ErrorDialog 为真时 .NET 才把 ErrorDialogParentHandle 交给 ShellExecuteEx：确认窗口属于主窗口，不在任务栏里闪
export function launcherScript(run: CableInstallRun): string {
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    "$ErrorActionPreference = 'Stop'",
    'function Report($value) { [Console]::Out.Write(($value | ConvertTo-Json -Compress)) }',
    'try {',
    `    $exe = ${quoted(run.exe)}`,
    // -PresentOnly：卸载后系统留着的、不在系统里的设备不算
    `    $installed = Get-PnpDevice -Class MEDIA -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -eq ${quoted(CABLE_INTERFACE)} }`,
    "    if ($installed) { Report @{ result = 'present' }; exit 0 }",
    '    $signature = Get-AuthenticodeSignature -LiteralPath $exe',
    '    $subject = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { \'\' }',
    `    if ($signature.Status -ne 'Valid' -or -not $subject.StartsWith(${quoted(SIGNER)})) {`,
    "        Report @{ result = 'unsigned'; message = \"$($signature.Status) $subject\" }; exit 0",
    '    }',
    '    $start = New-Object System.Diagnostics.ProcessStartInfo',
    '    $start.FileName = $exe',
    '    $start.WorkingDirectory = Split-Path -Parent $exe',
    "    $start.Verb = 'runas'",
    '    $start.UseShellExecute = $true',
    '    $start.ErrorDialog = $true',
    // 句柄按有符号 64 位写：和无符号读出的是同样的 8 个字节
    `    $start.ErrorDialogParentHandle = [IntPtr][long]${BigInt.asIntN(64, run.hwnd)}`,
    '    $process = [System.Diagnostics.Process]::Start($start)',
    "    if ($null -eq $process) { throw 'no process was started' }",
    '    $process.WaitForExit()',
    `    $after = Get-PnpDevice -Class MEDIA -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -eq ${quoted(CABLE_INTERFACE)} }`,
    "    Report @{ result = 'ran'; installed = [bool]$after }",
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
type Launched = { result: 'present' | 'cancelled' } | { result: 'ran'; installed: boolean } | { result: 'unsigned' | 'failed'; message: string };

// 启动脚本写的那一行 JSON 收窄(开头的 BOM 不算)；不是这个格式时为 null
export function readLaunched(text: string): Launched | null {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, '').trim());
  } catch {
    return null;
  }
  if (!isObject(v)) return null;
  const { result, message, installed } = v;
  if (result === 'present' || result === 'cancelled') return { result };
  if (result === 'ran' && typeof installed === 'boolean') return { result, installed };
  if ((result === 'unsigned' || result === 'failed') && typeof message === 'string') return { result, message };
  return null;
}

const failed = (step: CableStep, error: string): InstallOutcome => ({ kind: 'failed', step, error, code: 0 });

// 安装：运行启动脚本。安装程序退出后系统里没有这个驱动的设备，算没装(用户关掉了安装程序)；有的话等端点出现：
// 端点出现了是装好了，SETTLE_MS 里没出现算装好了、重启计算机后才生效
export async function installCable(run: CableInstallRun, io: CableInstallIo): Promise<InstallOutcome> {
  if (run.exe.includes('"')) return failed('elevate', `the path contains a double quote: ${run.exe}`);
  let launched: Spawned;
  try {
    launched = await io.spawn(powershellOf(run.systemRoot), [...POWERSHELL_ARGS, '-EncodedCommand', encodeCommand(launcherScript(run))]);
  } catch (e) {
    return failed('elevate', errorText(e));
  }
  if ('error' in launched) return failed('elevate', launched.error);
  const told = readLaunched(launched.stdout);
  if (!told) return failed('elevate', launched.stderr.trim() || `PowerShell exited ${launched.code === null ? 'without an exit code' : `with code ${launched.code}`}`);
  switch (told.result) {
    case 'present': return failed('check', 'the driver is already installed');
    case 'unsigned': return failed('signature', `the setup program is not signed by VB-Audio: ${told.message.trim()}`);
    case 'cancelled': return { kind: 'cancelled' };
    case 'failed': return failed('elevate', told.message);
    case 'ran': break;
  }
  if (!told.installed) return { kind: 'cancelled' };
  for (let waited = 0; waited < SETTLE_MS; waited += POLL_MS) {
    if (io.present()) return { kind: 'done', reboot: false };
    await io.wait(POLL_MS);
  }
  return { kind: 'done', reboot: !io.present() };
}

// 不提权、不出窗口地起一个进程，等它结束(close)：退出码、标准输出和标准错误的开头(各最多 OUTPUT_MAX 字)；起不来(error)时给原因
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
