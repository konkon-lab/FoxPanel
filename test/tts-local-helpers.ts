// 本地合成服务和模型文件下载的测试共用的：临时文件夹、占位模型文件、持续合成直至被停止的模拟引擎。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock, type TestContext } from 'node:test';
import type { Line } from '../components/tts-local/src/engine.ts';

// 模拟引擎合成一句：持续输出直至 onAudio 要求停止，停止时返回失败，与真实引擎一致
export const sayUntilStopped = (line: Line): Promise<Float32Array> => new Promise((_resolve, reject) => {
  const timer = setInterval(() => {
    if (line.onAudio()) return;
    clearInterval(timer);
    reject(new Error('stopped'));
  }, 1);
});

// 一个临时文件夹，测试结束时删掉
export function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-tts-local-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

// 占位模型文件：仅记录其代表的字节数，查询大小时返回该值，不实际占用数 GB 空间
const MARK = 'placeholder ';
export function placeholder(dir: string, name: string, bytes: number): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), `${MARK}${bytes}`);
}

const statSync = fs.statSync;
mock.method(fs, 'statSync', ((file: string) => {
  const stats = statSync(file);
  if (stats.isFile() && stats.size < 100) {
    const text = fs.readFileSync(file, 'latin1');
    if (text.startsWith(MARK)) stats.size = Number(text.slice(MARK.length));
  }
  return stats;
}) as typeof fs.statSync);
