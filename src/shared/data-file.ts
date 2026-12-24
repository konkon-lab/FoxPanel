// 数据文件夹里整份读写的文件：读取 JSON 时区分文件不存在和无法读取，写入经临时文件替换。
// 主进程和组件进程用(组件经 components/_shared/data-file.ts，构建时内联)；用到 node:fs，页面代码不能导入。

import fs from 'node:fs';
import { errorText, isObject } from './util.ts';

export interface DataFile {
  data: Record<string, unknown>;   // 文件里的对象；文件不存在、无法读取时为空对象
  bad: boolean;                    // 文件存在而无法读取
}

// 无法读取的文件的副本
export const badCopy = (file: string): string => `${file}.bad`;

// 读一个内容是对象的 JSON 文件。只有文件不存在才算没有内容；
// 无法读取、不是 JSON、内容不是对象时另存一份 <file>.bad 并记警告，文件本身保持不变
export function readDataFile(file: string, log: (text: string, level: 'warn') => void): DataFile {
  let problem = 'not an object';
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isObject(raw)) return { data: raw, bad: false };
  } catch (e) {
    if (isObject(e) && e['code'] === 'ENOENT') return { data: {}, bad: false };
    // 解析错误的文字里带有文件内容的片段，不写进日志
    problem = e instanceof SyntaxError ? 'invalid JSON' : errorText(e);
  }
  let kept: string;
  try {
    fs.copyFileSync(file, badCopy(file));
    kept = `a copy is kept as ${badCopy(file)}`;
  } catch (e) {
    kept = `no copy could be kept: ${errorText(e)}`;
  }
  log(`cannot read ${file} (${problem}); ${kept}`, 'warn');
  return { data: {}, bad: true };
}

// 整份写入：经临时文件替换原文件，写到一半退出时原文件不受影响；
// 无法替换时(Windows 上原文件正被别的程序开着)直接写原文件。不留临时文件
export function replaceFile(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    try {
      fs.renameSync(tmp, file);
    } catch {
      fs.writeFileSync(file, text);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
