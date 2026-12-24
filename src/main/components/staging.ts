// 暂存文件夹：备好一个组件或包的内容后整个换到目标位置，目标位置始终是完整的旧文件夹、完整的新文件夹，或不存在。
// new/ 放备好的内容，old/ 放换下来的或另存的旧文件夹，target 记录 old/ 原来的位置；须和目标位置在同一个盘上(靠改名替换)。
// 替换期间程序退出、目标位置不存在时，下次使用或清除暂存文件夹之前把 old/ 放回该位置。

import fs from 'node:fs';
import path from 'node:path';
import { replaceFile } from '../../shared/data-file.ts';
import { errorText } from '../../shared/util.ts';
import type { Log } from '../logs.ts';

export const STAGING = '.staging';   // 暂存文件夹的名字；. 开头的文件夹不作为组件读取

// 把文件夹 from 换到 dest，原有的挪到 aside；原有的被占用时改名失败，保持不变，from 换不上时把原有的改回。失败时抛出异常
function replace(dest: string, from: string, aside: string): void {
  const had = fs.existsSync(dest);
  if (had) fs.renameSync(dest, aside);
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(from, dest);
  } catch (e) {
    if (had) fs.renameSync(aside, dest);
    throw e;
  }
}

export class Staging {
  readonly fresh: string;            // 放备好的内容的文件夹
  private readonly old: string;
  private readonly target: string;   // 文件，内容是 old/ 应放回的位置，相对于 parent
  private readonly parent: string;
  private readonly root: string;
  private readonly log: Log;

  // parent 是暂存文件夹所在的目录
  constructor(parent: string, log: Log) {
    this.parent = parent;
    this.root = path.join(parent, STAGING);
    this.fresh = path.join(this.root, 'new');
    this.old = path.join(this.root, 'old');
    this.target = path.join(this.root, 'target');
    this.log = log;
  }

  // 删除暂存文件夹，准备放新的内容；上次替换中断、目标位置不存在时把旧文件夹放回。无法放回或无法删除时抛出异常
  clear(): void {
    const dest = this.kept();
    if (dest !== null && !fs.existsSync(dest)) {
      this.putBack();
      this.log(`restored ${dest} after an interrupted replacement`, 'warn');
    }
    // 记录最先删除：old/ 仅删除一部分时中断的，不再放回
    fs.rmSync(this.target, { force: true });
    fs.rmSync(this.root, { recursive: true, force: true });
  }

  // 用完后删除暂存文件夹；无法删除时只记警告，下次使用前会再删除
  dispose(): void {
    try {
      this.clear();
    } catch (e) {
      this.log(`cannot remove ${this.root}: ${errorText(e)}`, 'warn');
    }
  }

  // 把备好的文件夹 from 换到 dest，原有的挪进 old/(由 clear 或 dispose 删除)；失败时原有的保持不变，抛出异常
  swapIn(dest: string, from = this.fresh): void {
    if (fs.existsSync(dest)) this.mark(dest);
    replace(dest, from, this.old);
  }

  // 把 dest 另存一份到 old/，保留修改时间；dest 随后由其他程序改动，需要时以 putBack 换回
  keep(dest: string): void {
    fs.cpSync(dest, this.old, { recursive: true, preserveTimestamps: true });
    this.mark(dest);
  }

  // 用 old/ 换回它原来位置上的文件夹，返回该位置；没有旧文件夹时为 null。失败时抛出异常
  putBack(): string | null {
    const dest = this.kept();
    if (dest !== null) replace(dest, this.old, this.fresh);
    return dest;
  }

  // 记录 old/ 应放回的位置
  private mark(dest: string): void {
    fs.mkdirSync(this.root, { recursive: true });
    replaceFile(this.target, path.relative(this.parent, dest));
  }

  // old/ 应放回的位置；没有旧文件夹或没有记录时为 null
  private kept(): string | null {
    if (!fs.existsSync(this.old) || !fs.existsSync(this.target)) return null;
    const at = fs.readFileSync(this.target, 'utf8');
    return at ? path.join(this.parent, at) : null;
  }
}
