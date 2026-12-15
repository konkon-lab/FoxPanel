// 本地合成服务的测试共用的：临时文件夹、持续合成直至被停止的模拟引擎。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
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
