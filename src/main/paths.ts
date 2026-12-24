// 路径：把一段相对路径限制在给定的文件夹里；Windows 自带的程序的完整路径。

import path from 'node:path';

// 目录内的文件 root/rel；是 root 本身或越出 root 时为 null
export function insideDir(root: string, rel: string): string | null {
  const file = path.resolve(root, rel);
  return file.startsWith(root + path.sep) ? file : null;
}

// Windows 自带的程序：%SystemRoot%\System32 下的 name(可带子文件夹)。环境变量 SystemRoot 缺失或不是带盘符的完整路径时抛出
export function systemProgram(name: string): string {
  const root = process.env['SystemRoot'];
  if (root === undefined || !/^[A-Za-z]:\\/.test(root)) throw new Error(`环境变量 SystemRoot 不可用：${root ?? '没有设置'}`);
  return path.join(root, 'System32', name);
}
