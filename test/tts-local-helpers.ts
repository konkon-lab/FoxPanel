// 本地合成服务的测试共用的：临时文件夹。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

// 一个临时文件夹，测试结束时删掉
export function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-tts-local-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
