// electron-builder 的 afterPack 钩子：在打包出的主程序的清单中声明进程代码页为 UTF-8。
// 程序加载的原生库(librime 等)按进程代码页转换路径，路径含该代码页无法表示的字符时转换失败；声明后进程代码页与系统的设置无关。
// Windows 10 1903 之前的系统忽略此项声明。

import fs from 'node:fs';
import path from 'node:path';
import type { AfterPackContext } from 'electron-builder';
import { NtExecutable, NtExecutableResource } from 'resedit';

// 资源类型 RT_MANIFEST 和主程序清单的资源编号
const RT_MANIFEST = 24;
const MANIFEST_ID = 1;

const APPLICATION_END = '</asmv3:application>';
const CODE_PAGE = '<asmv3:windowsSettings><activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage></asmv3:windowsSettings>';

// 在清单的 application 元素末尾加入代码页声明；清单已有声明或没有恰好一个 application 元素时抛出
export function withUtf8CodePage(manifest: string): string {
  if (manifest.includes('activeCodePage')) throw new Error('清单已声明代码页');
  const parts = manifest.split(APPLICATION_END);
  if (parts.length !== 2) throw new Error(`清单中 ${APPLICATION_END} 应恰好出现一次`);
  return parts.join(CODE_PAGE + APPLICATION_END);
}

// 可执行文件的清单；没有时抛出
export function manifestOf(exe: Buffer): string {
  return Buffer.from(manifestEntry(NtExecutableResource.from(NtExecutable.from(exe))).bin).toString('utf8');
}

// 清单带代码页声明的可执行文件；已签名的文件由 resedit 拒绝
export function declareUtf8(exe: Buffer): Buffer {
  const executable = NtExecutable.from(exe);
  const resource = NtExecutableResource.from(executable);
  const entry = manifestEntry(resource);
  const text = Buffer.from(withUtf8CodePage(Buffer.from(entry.bin).toString('utf8')), 'utf8');
  entry.bin = text.buffer.slice(text.byteOffset, text.byteOffset + text.byteLength);
  resource.outputResource(executable);
  return Buffer.from(executable.generate());
}

function manifestEntry(resource: NtExecutableResource): NtExecutableResource['entries'][number] {
  const entry = resource.entries.find(e => e.type === RT_MANIFEST && e.id === MANIFEST_ID);
  if (!entry) throw new Error('可执行文件没有清单');
  return entry;
}

export default function afterPack(context: AfterPackContext): void {
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  fs.writeFileSync(exe, declareUtf8(fs.readFileSync(exe)));
}
