// 构建本地合成服务的引擎的脚本(scripts/vendor-tts.ts)里不联网、不编译的部分：来源均为固定值、补丁的版本记号、是用什么构建的、产物里带没带本机路径、依赖的 DLL。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dependentsOf, leaksOf, LICENSES, OPTIONS, PATCHES, SOURCES, stampOf, swap, TOOLS } from '../scripts/vendor-tts.ts';

const SHA = /^[0-9a-f]{64}$/;

test('来源：源码按完整的提交号取，工具和许可证都记着 sha256，地址都是 https', () => {
  for (const [url, commit] of Object.values(SOURCES)) {
    assert.match(url, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.git$/);
    assert.match(commit, /^[0-9a-f]{40}$/);
  }
  for (const t of Object.values(TOOLS)) {
    assert.match(t.url, /^https:\/\//);
    assert.match(t.sha256, SHA);
    assert.ok(Number.isInteger(t.bytes) && t.bytes > 0);
  }
  for (const [url, hash] of Object.values(LICENSES)) {
    assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/(vulkan-sdk-[\d.]+|[0-9a-f]{40})\//);
    assert.match(hash, SHA);
  }
  for (const option of ['-DGGML_VULKAN=ON', '-DGGML_NATIVE=OFF', '-DBUILD_SHARED_LIBS=OFF', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded']) assert.ok(OPTIONS.includes(option), option);
});

test('补丁：引擎版本号中的标记与组件识别的标记一致；换行是 LF', () => {
  const texts = Object.values(PATCHES).map(file => fs.readFileSync(file, 'utf8'));
  for (const text of texts) assert.ok(text.startsWith('diff --git ') && !text.includes('\r'));
  const wanted = /^const PATCH = '( patch \d+)';/m.exec(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'tts-local', 'src', 'qwen.ts'), 'utf8'))?.[1];
  assert.ok(wanted && fs.readFileSync(PATCHES.engine, 'utf8').includes(`(\${GIT_DATE})${wanted}\\"`), String(wanted));
});

test('用什么构建的：补丁的内容变了就不一样，内容相同时一样', () => {
  const a = stampOf({ engine: 'a', ggml: 'b' });
  assert.equal(a, stampOf({ engine: 'a', ggml: 'b' }));
  assert.notEqual(a, stampOf({ engine: 'a2', ggml: 'b' }));
  assert.notEqual(a, stampOf({ engine: 'a', ggml: 'b2' }));
  for (const [, commit] of Object.values(SOURCES)) assert.ok(a.includes(commit));
});

test('产物里带着的本机路径：不分大小写和斜杠，带中文的也认得出', () => {
  const data = Buffer.from('xx D:\\Work\\Fox/engine\\a.cpp yy C:/Users/小狐/x');
  assert.deepEqual(leaksOf(data, ['d:/work/fox', 'C:\\Users\\小狐', 'C:\\Users\\other']), ['d:/work/fox', 'C:\\Users\\小狐']);
  assert.deepEqual(leaksOf(Buffer.from('src\\a.cpp'), ['D:\\work']), []);
});

test('替换文件夹：现有文件夹整体移开后移入准备好的文件夹；无现有文件夹时直接移入；移入失败时恢复原文件夹', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-vendor-tts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fresh = path.join(dir, 'out');
  const dest = path.join(dir, 'vendor', 'tts');
  const aside = path.join(dir, 'old');
  const put = (folder: string, file: string): void => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, file), file);
  };
  put(fresh, 'new.dll');
  swap(fresh, dest, aside);
  assert.deepEqual([fs.readdirSync(dest), fs.existsSync(fresh), fs.existsSync(aside)], [['new.dll'], false, false]);
  put(fresh, 'newer.dll');
  put(aside, 'stale.txt');
  swap(fresh, dest, aside);
  assert.deepEqual([fs.readdirSync(dest), fs.existsSync(fresh), fs.existsSync(aside)], [['newer.dll'], false, false]);
  assert.throws(() => swap(fresh, dest, aside));
  assert.deepEqual(fs.readdirSync(dest), ['newer.dll']);
});

test('依赖的 DLL：从 dumpbin 的输出里取出来，写成小写', () => {
  const text = 'Dump of file qwen.dll\r\n\r\nFile Type: DLL\r\n\r\n  Image has the following dependencies:\r\n\r\n    vulkan-1.dll\r\n    KERNEL32.dll\r\n\r\n  Summary\r\n\r\n        1000 .data\r\n';
  assert.deepEqual(dependentsOf(text), ['vulkan-1.dll', 'kernel32.dll']);
});
