import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LogBook } from '../src/main/logs.ts';
import { LogFiles, type LogFileOptions } from '../components/window-logs/src/files.ts';
import type { LogEntry, LogLevel } from '../src/shared/public/base.ts';
import { ManualClock } from './manual-clock.ts';

const opts = (dir: string, extra: Partial<LogFileOptions> = {}): LogFileOptions => ({ level: 'info', dir, maxAge: 14, maxSize: 1024 * 1024, ...extra });
let id = 0;
const line = (text: string, level: LogLevel = 'info'): LogEntry => ({ id: ++id, time: Date.now(), level, source: '', text });

test('日志：每一行都记进内存(不分等级)，新行合并后推一次', () => {
  const pushed: LogEntry[][] = [];
  const clock = new ManualClock();
  const book = new LogBook(lines => pushed.push(lines), clock);
  book.add('', 'started', 'info');
  book.add('yanuo.tts', 'synthesize failed', 'warn');
  assert.deepEqual(book.list.map(l => [l.source, l.level, l.text]), [['', 'info', 'started'], ['yanuo.tts', 'warn', 'synthesize failed']]);
  clock.advance(299);
  assert.equal(pushed.length, 0);
  clock.advance(1);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0]?.length, 2);
  book.stop();
});

test('日志文件：删除过期文件；按天写入；低于记录等级的不写入；文件写满后续写到下一个文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-log-'));
  fs.writeFileSync(path.join(dir, '2000-01-01.log'), 'old');
  fs.writeFileSync(path.join(dir, '2000-01-01-2.log'), 'old');
  const files = new LogFiles(opts(dir, { level: 'warn', maxSize: 80 }));
  files.flush();
  assert.deepEqual(fs.readdirSync(dir), []);
  files.write(line('hidden info'));
  files.flush();
  assert.deepEqual(fs.readdirSync(dir), []);
  files.write(line('first warning line', 'warn'));
  files.write(line('second warning line', 'warn'));
  files.write(line('an error line here', 'error'));
  files.flush();
  // 当天的第二个文件按文件名结尾识别：日期本身也可能含「-2」(每月 20–29 日)
  const second = /^\d{4}-\d{2}-\d{2}-2\.log$/;
  const names = fs.readdirSync(dir).sort();
  assert.equal(names.length, 2);
  assert.equal(names.filter(f => second.test(f)).length, 1);
  assert.match(fs.readFileSync(path.join(dir, names.find(f => !second.test(f))!), 'utf8'), /\[W\] host first warning line/);
  fs.rmSync(dir, { recursive: true, force: true });
});
