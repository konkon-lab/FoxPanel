// 一个文件夹里的几组模型文件：各组的完成情况与进度、下载(同时仅下载一组，取消后保留已下载部分)和删除。
// 一组是一起下载、一起用的几个文件，同一个文件可以在几组里。

import fs from 'node:fs';
import path from 'node:path';
import { discard, download, partial, type Wanted } from './download.ts';
import { DiskFull } from './download-fault.ts';
import { errorText } from './util.ts';

const REPORT_MS = 500;               // 下载进度的最短上报间隔(毫秒)
const SPACE = 512 * 1024 ** 2;       // 下载完成后磁盘须保留的最小剩余空间(字节)

export interface ModelFile extends Wanted {
  name: string;             // 放在模型文件夹里的文件名
  urls: readonly string[];  // 下载地址，依次试；各处的内容相同
}

// 一个模型文件在磁盘上的位置
export const fileAt = (dir: string, file: ModelFile): string => path.join(dir, file.name);

// 这个位置上有没有一个正好这么多字节的文件
export function hasBytes(file: string, bytes: number): boolean {
  try {
    return fs.statSync(file).size === bytes;
  } catch {
    return false;
  }
}

// 几个文件一共多少字节
export const bytesOf = (files: readonly ModelFile[]): number => files.reduce((sum, f) => sum + f.bytes, 0);

// 文件夹所在磁盘的剩余字节数
export async function freeSpace(dir: string): Promise<number> {
  const s = await fs.promises.statfs(dir);
  return s.bavail * s.bsize;
}

// 一组的进度：total 是全部文件的字节数，have 是已经下到的
export interface PackProgress {
  total: number;
  have: number;
  ready: boolean;
  removable: boolean;   // 磁盘上存在仅属于本组的文件(已完成或未完成的下载)，可删除
}

export interface LibraryDeps<P extends string> {
  dir: string;                                     // 模型文件夹
  packs: Readonly<Record<P, readonly ModelFile[]>>;
  fetch: typeof fetch;
  space(dir: string): Promise<number>;             // 这个文件夹所在的磁盘剩的字节数
  log(text: string, level?: 'info' | 'warn' | 'error'): void;
  changed(): void;                                 // 下面几个成员、各组的进度变了
}

export class Library<P extends string> {
  private readonly deps: LibraryDeps<P>;
  private stop: AbortController | null = null;
  private done = 0;                 // 正在下的那组已经有的字节数
  downloading: P | null = null;
  error: Error | null = null;       // 最近一次下载失败的原因，重新下载或删除时清除

  constructor(deps: LibraryDeps<P>) {
    this.deps = deps;
  }

  // 一组里缺的文件：不存在的、字节数不对的；内容在下载时核对过
  missing(pack: P): ModelFile[] {
    const { dir, packs } = this.deps;
    return packs[pack].filter(f => !hasBytes(fileAt(dir, f), f.bytes));
  }

  ready(pack: P): boolean {
    return this.missing(pack).length === 0;
  }

  progress(pack: P): PackProgress {
    const total = bytesOf(this.deps.packs[pack]);
    const missing = this.missing(pack);
    const have = this.downloading === pack ? this.done : total - bytesOf(missing) + this.half(missing);
    return { total, have, ready: missing.length === 0, removable: this.downloading !== pack && this.own(pack).some(f => this.onDisk(f)) };
  }

  // 一组里只有它自己用的文件：其他组已完成或正在下载时，与其共用的文件(按文件名)不计入
  private own(pack: P): ModelFile[] {
    const { packs } = this.deps;
    const others = (Object.keys(packs) as P[]).filter(p => p !== pack && (p === this.downloading || this.ready(p)));
    const kept = new Set(others.flatMap(p => packs[p].map(f => f.name)));
    return packs[pack].filter(f => !kept.has(f.name));
  }

  // 该文件在磁盘上存在完整或部分下载的内容
  private onDisk(file: ModelFile): boolean {
    const at = fileAt(this.deps.dir, file);
    return fs.existsSync(at) || partial(at) > 0;
  }

  // 几个缺的文件里已经下到一半的字节数
  private half(missing: readonly ModelFile[]): number {
    return missing.reduce((sum, f) => sum + Math.min(f.bytes, partial(fileAt(this.deps.dir, f))), 0);
  }

  // 下载一组里缺的文件；已有下载进行中(任意组)或已全部下载时忽略；返回本次是否下载完成
  download(pack: P): Promise<boolean> {
    const missing = this.missing(pack);
    if (this.downloading || !missing.length) return Promise.resolve(false);
    return this.fetchPack(pack, missing);
  }

  private async fetchPack(pack: P, missing: readonly ModelFile[]): Promise<boolean> {
    const { deps } = this;
    const { dir } = deps;
    const stop = this.stop = new AbortController();
    this.error = null;
    this.done = this.progress(pack).have;
    this.downloading = pack;
    deps.changed();
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      const need = bytesOf(missing) - this.half(missing) + SPACE;
      const free = await deps.space(dir);
      if (free < need) throw new DiskFull(free, need);
      let before = bytesOf(deps.packs[pack]) - bytesOf(missing);
      let reported = 0;
      for (const [i, file] of missing.entries()) {
        const later = this.half(missing.slice(i + 1));   // 后续文件中已部分下载的字节数
        const from = await download(fileAt(dir, file), file.urls, file, {
          fetch: deps.fetch,
          signal: stop.signal,
          onBytes: n => {
            this.done = before + n + later;
            if (Date.now() - reported < REPORT_MS) return;
            reported = Date.now();
            deps.changed();
          },
        });
        before += file.bytes;
        deps.log(`downloaded ${file.name} from ${new URL(from).host}`);
      }
      return true;
    } catch (e) {
      if (!stop.signal.aborted) {
        this.error = e instanceof Error ? e : new Error(errorText(e));
        deps.log(`download failed: ${errorText(e)}`, 'error');
      }
      return false;
    } finally {
      this.stop = null;
      this.downloading = null;
      deps.changed();
    }
  }

  // 停下正在进行的下载；保留已下载的部分，再次下载时续传
  cancel(): void {
    this.stop?.abort();
  }

  // 删除一组的文件及未完成部分；该组正在下载时忽略。其他组已完成或正在下载时保留其所需文件
  async remove(pack: P): Promise<void> {
    const { dir, changed } = this.deps;
    if (this.downloading === pack) return;
    this.error = null;
    for (const file of this.own(pack)) {
      await fs.promises.rm(fileAt(dir, file), { force: true });
      await discard(fileAt(dir, file));
    }
    changed();
  }
}
