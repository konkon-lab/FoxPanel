// 暂存文件夹：备好一个组件或包的内容后整个换到目标位置，目标位置始终是完整的旧文件夹、完整的新文件夹，或不存在。
// new/ 放备好的内容，old/ 放换下来的旧文件夹；须和目标位置在同一个盘上(靠改名替换)。

import fs from 'node:fs';
import path from 'node:path';
import { errorText } from '../../shared/util.ts';
import type { Log } from '../logs.ts';

export const STAGING = '.staging';   // 暂存文件夹的名字；. 开头的文件夹不作为组件读取

export class Staging {
  readonly fresh: string;        // 放备好的内容的文件夹
  private readonly old: string;
  private readonly root: string;
  private readonly log: Log;

  // parent 是暂存文件夹所在的目录
  constructor(parent: string, log: Log) {
    this.root = path.join(parent, STAGING);
    this.fresh = path.join(this.root, 'new');
    this.old = path.join(this.root, 'old');
    this.log = log;
  }

  // 删除暂存文件夹，准备放新的内容；无法删除时抛出异常
  clear(): void {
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

  // 把备好的文件夹 from 换到 dest，原有的挪进 old/(由 clear 或 dispose 删除)。
  // 原有的文件夹被占用时改名失败，保持不变；备好的换不上时把原有的改回。失败时抛出异常
  swapIn(dest: string, from = this.fresh): void {
    const had = fs.existsSync(dest);
    if (had) fs.renameSync(dest, this.old);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(from, dest);
    } catch (e) {
      if (had) fs.renameSync(this.old, dest);
      throw e;
    }
  }
}
