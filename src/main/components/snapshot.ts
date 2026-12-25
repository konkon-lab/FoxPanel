// 另存与恢复：一个文件夹里的几项(文件或文件夹)在被其他程序改动之前整份另存，需要时逐个文件对照，恢复为另存时的内容。
// 另存的一份在 copy/ 里，各项的相对位置不变；全部另存完成后才写下标记 complete，没有标记的一份不用于恢复。

import fs from 'node:fs';
import path from 'node:path';
import { errorText, isObject } from '../../shared/util.ts';
import type { Log } from '../logs.ts';

const COPY = 'copy';       // 另存的各项所在的文件夹
const DONE = 'complete';   // 标记文件：另存的一份完整

const missing = (e: unknown): boolean => isObject(e) && e['code'] === 'ENOENT';

export class Snapshot {
  private readonly dir: string;                  // 被另存的各项所在的文件夹
  private readonly store: string;                // 放另存的一份和标记的文件夹
  private readonly copy: string;
  private readonly done: string;
  private readonly entries: readonly string[];   // 另存的各项，相对于 dir；可以在 dir 的子文件夹里，该子文件夹须一直存在
  private readonly skip: ReadonlySet<string>;    // 其中不另存、恢复时保持不变的位置，相对于 dir
  private readonly log: Log;

  constructor(dir: string, store: string, entries: readonly string[], skip: readonly string[], log: Log) {
    this.dir = dir;
    this.store = store;
    this.copy = path.join(store, COPY);
    this.done = path.join(store, DONE);
    this.entries = entries;
    this.skip = new Set(skip);
    this.log = log;
  }

  // 有一份完整的另存
  get complete(): boolean {
    return fs.existsSync(this.done);
  }

  // 清除已有的一份，把各项另存一份(Windows 复制文件时保留修改时间)，全部完成后写下标记；失败时抛出异常，没有标记
  async take(): Promise<void> {
    fs.rmSync(this.done, { force: true });
    await fs.promises.rm(this.store, { recursive: true, force: true });
    await fs.promises.mkdir(this.copy, { recursive: true });
    for (const entry of this.entries) {
      await fs.promises.mkdir(path.dirname(path.join(this.copy, entry)), { recursive: true });
      await this.save(entry);
    }
    await fs.promises.writeFile(this.done, '');
  }

  // 把各项恢复为另存时的内容：缺少的和不同的(大小或修改时间)文件写回，多出的删除，相同的保持不变。
  // 一处无法恢复时继续处理其余各处；返回无法恢复的各处(位置和原因)
  restore(): string[] {
    const faults: string[] = [];
    for (const entry of this.entries) this.mend(entry, faults);
    return faults;
  }

  // 作废另存的一份：标记最先删除，无法删除时抛出异常；其余内容无法删除时只记警告，下次另存之前清除
  drop(): void {
    fs.rmSync(this.done, { force: true });
    try {
      fs.rmSync(this.store, { recursive: true, force: true });
    } catch (e) {
      this.log(`cannot remove ${this.store}: ${errorText(e)}`, 'warn');
    }
  }

  // 另存相对位置 rel 上的文件或文件夹；不存在的不另存
  private async save(rel: string): Promise<void> {
    if (this.skip.has(rel)) return;
    const from = path.join(this.dir, rel);
    const to = path.join(this.copy, rel);
    const stat = await fs.promises.stat(from).catch((e: unknown) => {
      if (missing(e)) return null;
      throw e;
    });
    if (!stat) return;
    if (!stat.isDirectory()) {
      await fs.promises.copyFile(from, to);
      return;
    }
    await fs.promises.mkdir(to, { recursive: true });
    for (const name of await fs.promises.readdir(from)) await this.save(path.join(rel, name));
  }

  // 把相对位置 rel 恢复为另存时的内容，无法恢复的记进 faults
  private mend(rel: string, faults: string[]): void {
    if (this.skip.has(rel)) return;
    const kept = path.join(this.copy, rel);
    const live = path.join(this.dir, rel);
    try {
      const want = fs.lstatSync(kept, { throwIfNoEntry: false });
      const have = fs.lstatSync(live, { throwIfNoEntry: false });
      // 多出的，和种类不同的(文件夹的位置上是文件，或相反)
      const stale = have !== undefined && (!want || (want.isDirectory() ? !have.isDirectory() : !have.isFile()));
      if (stale) fs.rmSync(live, { recursive: true, force: true });
      if (!want) return;
      if (!want.isDirectory()) {
        if (stale || !have || have.size !== want.size || have.mtimeMs !== want.mtimeMs) fs.copyFileSync(kept, live);
        return;
      }
      fs.mkdirSync(live, { recursive: true });
      for (const name of new Set([...fs.readdirSync(kept), ...fs.readdirSync(live)])) this.mend(path.join(rel, name), faults);
    } catch (e) {
      faults.push(`${live}：${errorText(e)}`);
    }
  }
}
