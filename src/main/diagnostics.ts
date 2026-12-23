import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { LeaveReason, PartHost } from './components/part.ts';
import type { Received } from '../shared/host-protocol.ts';
import { isComponentId } from '../shared/manifest.ts';
import type { Diagnostic } from '../shared/public/main.ts';
import { isObject } from '../shared/util.ts';

const KEEP = 128;
const ERROR_BURST = 20;   // 每个 BURST_MS 内最多记录的回调和页面异常数
const BURST_MS = 60_000;  // 限制普通错误条数的时间段(毫秒)
const TTL = 7 * 24 * 60 * 60 * 1000;   // 记录保留七天(毫秒)
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const FRAME = /^(?:main|component-host|window|page|panel|canvas|media|worker|preload|index)\.[cm]?js:\d{1,7}(?::\d{1,6})?$/;
const EXCEPTION = /^(?:Error|TypeError|RangeError|SyntaxError|ReferenceError|URIError|AggregateError|AbortError|EvalError)(?=:|$)/;
const REASONS = ['crashed', 'oom', 'launch-failed', 'integrity-failure', 'abnormal-exit', 'killed', 'unexpected-exit', 'unclean-exit', 'exception'];

type Issue = Pick<Diagnostic, 'process' | 'type' | 'reason' | 'component' | 'componentVersion' | 'exitCode' | 'frames'>;
// seq = 记录的序号，只增不减；订阅进度按它记，与系统时间无关
type Entry = { seq: number; event: Diagnostic };
type Reader = { token: number; deliver(event: Diagnostic): void; pending?: Entry };
type Run = { run: string; version: string };

const uuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const version = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && /^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(v);
const validRun = (v: unknown): v is Run => isObject(v) && uuid(v['run']) && version(v['version']);

// 只提取内置异常类别和已知入口的坐标，丢弃消息、函数名、路径和地址参数(组件入口的地址带 ?t=<修改时间>)。
// 页面的控制台消息没有调用栈，source 为其出错的脚本地址和行号
export function exceptionSummary(stack: unknown, source?: { url: string; line: number }): Pick<Issue, 'reason' | 'frames'> {
  const text = typeof stack === 'string' ? stack.slice(0, 8192) : '';
  const frames: string[] = [];
  const keep = (file: string | undefined, at: string | undefined): void => {
    const frame = `${file}:${at}`;
    if (FRAME.test(frame)) frames.push(frame);
  };
  for (const line of text.split('\n').slice(1)) {
    const [, file, at] = /^\s+at .*[\\/]([\w-]+\.[cm]?js)(?:\?[^\s:)]*)?:(\d+:\d+)\)?\s*$/.exec(line) ?? [];
    keep(file, at);
    if (frames.length === 8) break;
  }
  if (source && !frames.length) keep(/[\\/]([\w-]+\.[cm]?js)(?:\?.*)?$/.exec(source.url)?.[1], String(source.line));
  return { reason: EXCEPTION.exec(text)?.[0] ?? 'exception', frames };
}

// 重建允许的字段，磁盘中的附加内容不能进入订阅者。
function readIssue(v: unknown): Issue | null {
  if (!isObject(v)) return null;
  const { type, process, component, componentVersion, reason, exitCode, frames } = v;
  if (type !== 'error' && type !== 'load-failed' && type !== 'crash' && type !== 'interrupted' && type !== 'app_exit') return null;
  if (process !== 'main' && process !== 'renderer' && process !== 'component' && process !== 'gpu') return null;
  if (typeof reason !== 'string' || !(reason === 'clean-exit' || REASONS.includes(reason) || EXCEPTION.exec(reason)?.[0] === reason)) return null;
  const issue: Issue = { type, process, reason };
  if (isComponentId(component) && component.length <= 100) {
    issue.component = component;
    if (version(componentVersion)) issue.componentVersion = componentVersion;
  }
  if (typeof exitCode === 'number' && Number.isSafeInteger(exitCode)) issue.exitCode = exitCode;
  if (Array.isArray(frames)) issue.frames = frames.slice(0, 8).filter((f: unknown): f is string => typeof f === 'string' && FRAME.test(f));
  return issue;
}

function readRecord(v: unknown): Diagnostic | null {
  if (!isObject(v)) return null;
  const { id, time } = v;
  if (!validRun(v)) return null;
  const { run, version } = v;
  const issue = readIssue(v);
  if (!issue || !uuid(id) || typeof time !== 'number' || !Number.isSafeInteger(time)) return null;
  return { id, run, time, version, ...issue };
}

const isSeq = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function readEntry(v: unknown): Entry | null {
  const event = readRecord(v);
  return event && isObject(v) && isSeq(v['seq']) ? { seq: v['seq'], event } : null;
}

// 每个订阅者只交付一条未确认记录。取消监听保留进度，停用组件删除进度。
export class Diagnostics {
  readonly run = randomUUID();
  private readonly file: string;
  private readonly current: Run;
  private readonly readers = new Map<string, Reader>();
  private readonly cursors = new Map<string, number>();   // 组件 id → 已确认的最后一条的序号
  private entries: Entry[] = [];
  private seq = 0;                                         // 最近一条记录的序号
  private closed = false;
  private readonly warn: () => void;
  private readonly now: () => number;
  private warned = false;
  private errors = 0;
  private windowEnd = 0;

  // warn 在第一次无法写入记录时调用，now 是当前时间(毫秒)
  constructor(file: string, appVersion: string, warn: () => void, now: () => number) {
    this.file = file;
    this.current = { run: this.run, version: appVersion };
    this.warn = warn;
    this.now = now;
    let previous: unknown;
    try {
      const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (isObject(data)) {
        previous = data['running'];
        if (Array.isArray(data['events'])) {
          this.entries = data['events'].slice(-KEEP).map(readEntry).filter((e): e is Entry => e !== null);
        }
        this.seq = Math.max(isSeq(data['seq']) ? data['seq'] : 0, ...this.entries.map(e => e.seq));
        if (isObject(data['cursors'])) {
          for (const [id, last] of Object.entries(data['cursors'])) {
            if (isComponentId(id) && isSeq(last) && last <= this.seq) this.cursors.set(id, last);
          }
        }
      }
    } catch { /* 首次运行或记录损坏 */ }
    this.prune();
    // 异常中断也可能由断电或强制结束引起，时间为发现时间。
    if (validRun(previous)) this.add({ process: 'main', type: 'interrupted', reason: 'unclean-exit' }, previous);
    else this.save();
  }

  // 删除超过保留期和条数上限的记录；时间晚于当前(系统时间回拨)的同样按保留期计算
  private prune(): void {
    const now = this.now();
    this.entries = this.entries.filter(e => Math.abs(now - e.event.time) < TTL).slice(-KEEP);
  }

  private save(): void {
    const tmp = this.file + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify({
        running: this.closed ? null : this.current, seq: this.seq, events: this.entries.map(e => ({ seq: e.seq, ...e.event })), cursors: Object.fromEntries(this.cursors),
      }));
      fs.renameSync(tmp, this.file);
    } catch {
      if (!this.warned) this.warn();
      this.warned = true;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readers.clear();
    this.prune();
    this.save();
  }

  gone(process: 'gpu' | 'renderer', reason: string, exitCode: number): void {
    if (reason === 'clean-exit' || reason === 'killed') return;
    const type = reason === 'crashed' || reason === 'oom' ? 'crash' : 'error';
    this.add({ process, type, reason, exitCode });
  }

  add(input: Issue, source: Run = this.current): void {
    const issue = readIssue(input);
    if (this.closed || !issue) return;
    const time = this.now();
    // 每帧抛错时限制同步写盘，进程退出和组件加载失败单独记录。
    if (issue.type === 'error') {
      // 系统时间回拨时同样重新计数
      if (time >= this.windowEnd || time < this.windowEnd - BURST_MS) {
        this.windowEnd = time + BURST_MS;
        this.errors = 0;
      }
      if (this.errors >= ERROR_BURST) return;
      this.errors++;
    }
    this.entries.push({ seq: ++this.seq, event: { ...source, id: randomUUID(), time, ...issue } });
    this.prune();
    this.save();
    for (const id of this.readers.keys()) this.next(id);
  }

  private next(id: string): void {
    const reader = this.readers.get(id);
    if (!reader || reader.pending) return;
    const cursor = this.cursors.get(id) ?? this.seq;
    const next = this.entries.find(e => e.seq > cursor);
    if (!next) return;
    reader.pending = next;
    reader.deliver(next.event);
  }

  watch(id: string, token: number, deliver: Reader['deliver']): void {
    this.prune();
    if (!this.cursors.has(id)) {
      this.cursors.set(id, this.seq);
      this.save();
    }
    this.readers.set(id, { token, deliver });
    this.next(id);
  }

  ack(id: string, token: number, event: string): void {
    const reader = this.readers.get(id);
    if (!reader || reader.token !== token || !reader.pending || event !== reader.pending.event.id) return;
    this.cursors.set(id, reader.pending.seq);
    delete reader.pending;
    this.prune();
    this.save();
    this.next(id);
  }

  stop(id: string, token?: number): void {
    if (token === undefined || this.readers.get(id)?.token === token) this.readers.delete(id);
  }

  reset(id: string): void {
    this.stop(id);
    if (this.cursors.delete(id)) this.save();
  }

  // 组件对诊断订阅的一次操作(组件进程宿主端转来)：仅接受该进程正在运行的组件的，记录交付给该进程
  message(m: Received<'diagnostics'>, host: Pick<PartHost, 'post' | 'runs'>): void {
    const { component, token, action, event } = m;
    if (!host.runs(component) || typeof token !== 'number' || !Number.isSafeInteger(token)) return;
    if (action === 'watch') this.watch(component, token, entry => host.post({ t: 'diagnostic', component, token, event: entry }));
    if (action === 'ack' && typeof event === 'string') this.ack(component, token, event);
    if (action === 'stop') this.stop(component, token);
    if (action === 'reset') this.reset(component);
  }

  // 组件不再运行时停止其订阅，保留进度；重新加载时由组件进程在卸载时停止
  componentLeft(id: string, why: LeaveReason): void {
    if (why === 'removed') this.stop(id);
  }

  // 清除不再启用的组件的订阅和进度
  planned(active: ReadonlySet<string>): void {
    for (const id of this.cursors.keys()) if (!active.has(id)) this.reset(id);
  }
}
