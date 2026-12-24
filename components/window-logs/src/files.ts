// 日志文件：每天一个文件(日期.log)，达到大小上限后写入当天的下一个文件(日期-2.log …)；删除超过保存天数的文件。
// write 仅将行缓存在内存中，flush 时追加写入文件：同一个文件的行一次写入。

import fs from 'node:fs';
import path from 'node:path';
import type { LogEntry, LogLevel } from '@konkon-lab/foxpanel-sdk';
import { dayOf } from '../../_shared/util.ts';
import { atLeast } from './rank.ts';

const FILE = /^(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.log$/;   // 文件名：日期，可选的当天第几个
const DAY_MS = 86400_000;                                // 一天的毫秒数
const KEEP = 2000;                                       // 无法写入时最多保留的行数，和宿主内存里保留的行数相同

export interface LogFileOptions {
  level: LogLevel;     // 记录这一级和更严重的
  dir: string;         // 存放目录(绝对路径)
  maxAge: number;      // 文件保存天数
  maxSize: number;     // 单个文件最大字节数
}

export class LogFiles {
  private readonly opts: LogFileOptions;
  private opened = false;  // 目录已建立、过期文件已清理
  private file = '';       // 正在写的文件名，空 = 尚未选择
  private size = 0;        // 正在写的文件大小(字节)
  private pending: { day: string; text: string }[] = [];   // 尚未写入文件的行和它的日期

  constructor(opts: LogFileOptions) {
    this.opts = opts;
  }

  // 接收一行并等待 flush 落盘；低于记录等级的行不接收
  write(e: LogEntry): void {
    if (!atLeast(e.level, this.opts.level)) return;
    const at = new Date(e.time);
    const stamp = at.toLocaleTimeString('zh-CN', { hour12: false });
    this.pending.push({ day: dayOf(at), text: `${stamp} [${e.level[0]!.toUpperCase()}] ${e.source || 'host'} ${e.text}\n` });
  }

  // 将缓存的行写入各自的文件；首次调用时建立目录、清理过期文件，没有缓存的行时同样执行。
  // 目录或文件无法写入时抛出，尚未写入的行保留(最近 KEEP 行)，下次调用时重新建立目录、选择文件并写入
  flush(): void {
    try {
      if (!this.opened) this.open();
      while (this.pending.length) this.append(this.pending[0]!.day);
    } catch (e) {
      this.opened = false;
      this.file = '';
      this.pending = this.pending.slice(-KEEP);
      throw e;
    }
  }

  // 写入排在最前、属于 day 这一天且正在写的文件能容纳的各行；一行都容纳不下时换到下一个文件。空文件至少容纳一行
  private append(day: string): void {
    if (!this.file.startsWith(day)) this.pick(day, 1);
    let count = 0;
    let text = '';
    let size = this.size;
    for (const line of this.pending) {
      const bytes = Buffer.byteLength(line.text);
      if (line.day !== day || (size > 0 && size + bytes > this.opts.maxSize)) break;
      count++;
      text += line.text;
      size += bytes;
    }
    if (count === 0) {
      this.pick(day, this.part(this.file) + 1);
      return;
    }
    fs.appendFileSync(path.join(this.opts.dir, this.file), text);
    this.size = size;
    this.pending.splice(0, count);
  }

  private open(): void {
    fs.mkdirSync(this.opts.dir, { recursive: true });
    this.prune();
    this.opened = true;
  }

  // 选择当天要写入的文件：从 from 号起，取第一个未达上限的文件
  private pick(day: string, from: number): void {
    for (let n = from; ; n++) {
      const name = n === 1 ? `${day}.log` : `${day}-${n}.log`;
      const full = path.join(this.opts.dir, name);
      const size = fs.existsSync(full) ? fs.statSync(full).size : 0;
      if (size < this.opts.maxSize) {
        this.file = name;
        this.size = size;
        return;
      }
    }
  }

  // 文件名里的「当天第几个」
  private part(name: string): number {
    return Number(FILE.exec(name)?.[2] ?? 1);
  }

  // 删除超过保存天数的日志文件；被占用、无法删除的留到下次加载时删除，不影响写入
  private prune(): void {
    const cutoff = dayOf(new Date(Date.now() - this.opts.maxAge * DAY_MS));
    for (const f of fs.readdirSync(this.opts.dir)) {
      const m = FILE.exec(f);
      if (!m || m[1]! >= cutoff) continue;
      try {
        fs.rmSync(path.join(this.opts.dir, f), { force: true });
      } catch { /* 留到下次加载 */ }
    }
  }
}
