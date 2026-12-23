// 组件的入口：源文件和清单对照(scripts/component-entries.ts)，画布页面和工作线程由主进程代码引用，工作线程不按名字导入宿主的模块
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { entryProblems, hostImports } from '../scripts/component-entries.ts';
import { ENTRY_NAMES, LISTED_ENTRIES, TOP_ENTRIES } from '../src/shared/entries.ts';
import { HOST_LIBS } from '../src/shared/libs.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import { bundleEntry, componentCodes } from './component-bundles.ts';

const codes = componentCodes();

function manifest(fields: Record<string, unknown>): Manifest {
  const r = parseManifest({ id: 'a.part', name: 'a', version: '1.0.0', author: 'a', license: 'MIT', ...fields });
  return r.ok ? r.manifest : assert.fail(r.errors.join('；'));
}

test('入口种类：清单里写着的不含画布页面和工作线程，清单最外层字段另不含面板', () => {
  assert.deepEqual(ENTRY_NAMES, ['page', 'media', 'panel', 'canvas', 'window', 'main', 'worker']);
  assert.deepEqual(LISTED_ENTRIES, ['page', 'media', 'panel', 'window', 'main']);
  assert.deepEqual(TOP_ENTRIES, ['page', 'media', 'window', 'main']);
});

test('入口和清单对照：源文件存在而清单没写、清单指向的文件不在产物里的各报一句，src/ 里的文件不进产物', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-entries-'));
  fs.mkdirSync(path.join(dir, 'src'));
  for (const file of ['src/main.ts', 'src/window.ts', 'src/worker.ts', 'src/icon.svg', 'icon.svg']) fs.writeFileSync(path.join(dir, file), '');
  assert.deepEqual(entryProblems(manifest({ main: 'main.js', window: 'window.js', icon: 'icon.svg' }), dir), []);
  // 工作线程不写进清单；window 的源文件在，清单没写
  assert.deepEqual(entryProblems(manifest({ main: 'main.js' }), dir), ['src/window.ts 打成入口 window.js，清单里没有写它']);
  // 清单写了别的文件名：产物里没有它，源文件打成的也没写着
  assert.deepEqual(entryProblems(manifest({ main: 'index.js', window: 'window.js' }), dir), ['main 指向的 index.js 不在包里', 'src/main.ts 打成入口 main.js，清单里没有写它']);
  assert.deepEqual(entryProblems(manifest({ main: 'main.js', window: 'window.js', icon: 'src/icon.svg' }), dir), ['icon 指向的 src/icon.svg 不在包里']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('仓库里的组件：各入口都和清单相符', () => {
  assert.ok(codes.length >= 55, '扫到的组件太少');
  assert.ok(codes.reduce((n, c) => n + c.entries.size, 0) >= 60, '扫到的入口太少');
  assert.deepEqual(codes.flatMap(c => entryProblems(c.manifest, c.dir).map(p => `${c.manifest.id}：${p}`)), []);
});

test('画布页面和工作线程：同组件有主进程入口，它的代码里写着 canvas.js、worker.js', async () => {
  const using = codes.flatMap(c => (['canvas', 'worker'] as const).filter(name => c.entries.has(name)).map(name => ({ code: c, name })));
  assert.ok(using.length >= 3, '扫到的画布页面和工作线程太少');
  for (const { code, name } of using) {
    const main = code.entries.get('main') ?? assert.fail(`${code.manifest.id} 有 src/${name}.ts，没有主进程入口`);
    const { text } = await bundleEntry(main);
    assert.match(text, new RegExp(`["'\`](?:\\./)?${name}\\.js["'\`]`), `${code.manifest.id} 的主进程代码里没有 ${name}.js`);
  }
});

test('工作线程：产物里不留宿主模块的导入', async () => {
  const meta = (imports: { path: string; external: boolean }[]) => ({ inputs: {}, outputs: { 'worker.js': { bytes: 0, inputs: {}, exports: [], imports: imports.map(i => ({ ...i, kind: 'import-statement' as const })) } } });
  assert.deepEqual(hostImports(meta([{ path: 'koffi', external: true }, { path: 'cordis/sub', external: true }, { path: 'koffi', external: true }, { path: 'node:fs', external: true }, { path: 'koffi-x', external: true }])), ['koffi', 'cordis/sub']);
  const workers = codes.flatMap(c => c.entries.get('worker') ?? []);
  assert.ok(workers.length > 0);
  for (const file of workers) assert.deepEqual(hostImports((await bundleEntry(file, HOST_LIBS)).meta), [], file);
});
