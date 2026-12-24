// package.json 里和打包、发布有关的配置：本项目的许可证、语言包、第三方许可证文件进安装包、不上传、Node 版本、运行时依赖。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { HOST_LIBS } from '../src/shared/libs.ts';
import { LOCALES } from '../src/shared/public/base.ts';
import { matchLocale } from '../src/shared/util.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');

interface Pkg {
  license: string;
  scripts: Record<string, string>;
  engines: Record<string, string>;
  dependencies: Record<string, string>;
  build: { files: string[]; electronLanguages: string[]; publish: unknown };
}
const pkg = JSON.parse(read('package.json')) as Pkg;

test('安装包附带的 Chromium 语言包：每种界面语言各有一个，可按系统语言匹配到对应的界面语言', () => {
  const languages = pkg.build.electronLanguages;
  assert.equal(languages.length, LOCALES.length);
  assert.deepEqual([...new Set(languages.map(matchLocale))].sort(), [...LOCALES].sort());
});

test('许可证：package.json 写 MIT，根目录的 LICENSE 是带版权行的 MIT 全文、进安装包，README 指到它', () => {
  assert.equal(pkg.license, 'MIT');
  const text = read('LICENSE');
  assert.match(text, /^MIT License\n\nCopyright \(c\) \d{4} \S/);
  assert.match(text, /Permission is hereby granted, free of charge/);
  assert.match(text, /THE SOFTWARE IS PROVIDED "AS IS"/);
  assert.ok(pkg.build.files.includes('LICENSE'));
  assert.match(read('.github/README.md'), /\[LICENSE\]\(\.\.\/LICENSE\)/);
});

test('npm run pack 只打包不上传，更新源是 GitHub 仓库 konkon-lab/FoxPanel；package.json 和 package-lock.json 写的 Node 版本一样', () => {
  assert.match(pkg.scripts['pack'] ?? '', /electron-builder --win --x64 --publish never$/);
  assert.deepEqual(pkg.build.publish, { provider: 'github', owner: 'konkon-lab', repo: 'FoxPanel' });
  assert.ok(!('release' in pkg.scripts));
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { engines?: Record<string, string> }> };
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.deepEqual(lock.packages['']?.engines, pkg.engines);
});

test('安装包带着 dist/(打进产物的 npm 包的许可证全文在其中)和 OPEN_SOURCE_LICENSES.md', () => {
  assert.ok(pkg.build.files.includes('dist/**/*'));
  assert.ok(pkg.build.files.includes('OPEN_SOURCE_LICENSES.md'));
});

test('dependencies 恰好是程序运行时从 node_modules 加载的包：主进程、组件进程、VR 运行时的代码导入的，和宿主交给组件的', async () => {
  const { metafile } = await build({
    absWorkingDir: ROOT, entryPoints: ['src/main/main.ts', 'src/component-host/main.ts', 'src/xr/worker.ts'], outdir: 'dist',
    bundle: true, write: false, metafile: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
  });
  const imported = Object.values(metafile.outputs).flatMap(o => o.imports.filter(i => i.external).map(i => i.path))
    .filter(name => !isBuiltin(name) && name !== 'electron')
    .map(name => name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), [...new Set([...imported, ...HOST_LIBS])].sort());
});
