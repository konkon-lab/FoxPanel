import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSettings } from '../components/_shared/panels/layout.ts';
import { defaultConfig, parseManifest } from '../src/shared/manifest.ts';

// 用仓库里的文件查：组件的源码和清单里只出现自己的 id，核心的源码、SDK 和几个组件共用的代码里一个组件 id 都没有；
// 例外逐条列在 ALLOWED 里。

const ROOT = path.resolve(import.meta.dirname, '..');
const GROUPS = ['components', 'dev', 'examples'];
const PREINSTALLED = 50;  // 预装组件的个数：扫描到的组件少于该数即表示扫描不完整

// 允许的例外：文件(相对仓库根，/ 分隔) → 里面出现的、不是自己的 id 的词
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  'components/_shared/window/protect.ts': ['yanuo.window-components', 'yanuo.window-shell'],   // 停用后回不到界面的组件
  'components/steamvr/component.json': ['yanuo.pad-input', 'yanuo.shell-classic'],              // 手柄输入面板、1 号快捷位的默认值
  'dev/display-desktop/component.json': ['yanuo.shell-classic'],                                // 1 号快捷位的默认值
  'src/main/xr-thread.ts': ['yanuo.foxpanel'],                                                  // SteamVR 里的应用键，不是组件 id
};

// 一个文件夹：组件(owner 是它的 id)，或者核心、SDK、几个组件共用的代码(owner 为 null)
interface Folder {
  dir: string;
  owner: string | null;
}

// 文件夹下(或就是这个文件)的源码和清单：.ts、.vue、.js、component.json 和 pack.json；不进 node_modules、dist
function sources(file: string): string[] {
  const name = path.basename(file);
  if (fs.statSync(file).isDirectory()) return name === 'node_modules' || name === 'dist' ? [] : fs.readdirSync(file).flatMap(n => sources(path.join(file, n)));
  return /\.(ts|vue|js)$/.test(name) || name === 'component.json' || name === 'pack.json' ? [file] : [];
}

// 清单里的组件 id；没有清单时为 null
function idOf(dir: string): string | null {
  const file = path.join(dir, 'component.json');
  if (!fs.existsSync(file)) return null;
  const id = (JSON.parse(fs.readFileSync(file, 'utf8')) as { id?: unknown }).id;
  return typeof id === 'string' ? id : null;
}

// 核心的源码和 SDK，加上 components、dev、examples 下的每个文件夹(没有清单的是共用的代码)；
// 组合包(根目录有 pack.json)里每个带清单的子文件夹各是一个组件，pack.json 和别的子文件夹是共用的代码
const folders: Folder[] = [
  { dir: path.join(ROOT, 'src'), owner: null },
  { dir: path.join(ROOT, 'sdk'), owner: null },
  ...GROUPS.flatMap(group => fs.readdirSync(path.join(ROOT, group), { withFileTypes: true }).flatMap((e): Folder[] => {
    const dir = path.join(ROOT, group, e.name);
    if (!e.isDirectory()) return [];
    if (!fs.existsSync(path.join(dir, 'pack.json'))) return [{ dir, owner: idOf(dir) }];
    return fs.readdirSync(dir).map(name => path.join(dir, name)).map(inner => ({ dir: inner, owner: idOf(inner) }));
  })),
];
const ids = folders.flatMap(f => (f.owner === null ? [] : [f.owner]));
const authors = [...new Set(ids.flatMap(id => id.split('.')[0] ?? []))];

// 文字里写成组件 id 的词：「作者.名字」，作者是装着的某个组件的作者；后面跟 / 或 . 的取到 id 为止
function words(text: string): string[] {
  return [...new Set(text.match(new RegExp(`(?<![a-z0-9-])(?:${authors.join('|')})\\.[a-z0-9-]+`, 'g')) ?? [])].sort();
}

test('组件 id 的写法：整个词才算，频道名和面板页面的主机名里的也算', () => {
  assert.deepEqual(authors, ['yanuo']);
  assert.deepEqual(
    words(`'yanuo.tts-bailian' yanuo.asr/pcm fox://yanuo.shell-classic.panel xyanuo.a my-yanuo.b yanuo.<名字> \`yanuo.\${name}\``),
    ['yanuo.asr', 'yanuo.shell-classic', 'yanuo.tts-bailian'],
  );
});

test('组件的源码和清单里只出现自己的 id，核心的源码、SDK 和共用的代码里没有组件 id；例外只有列出的几处', () => {
  assert.ok(ids.length >= PREINSTALLED, '扫到的组件太少');
  assert.equal(new Set(ids).size, ids.length, '组件 id 重复');
  const found: Record<string, string[]> = {};
  for (const { dir, owner } of folders) {
    for (const file of sources(dir)) {
      const others = words(fs.readFileSync(file, 'utf8')).filter(word => word !== owner);
      if (others.length) found[path.relative(ROOT, file).split(path.sep).join('/')] = others;
    }
  }
  assert.deepEqual(found, ALLOWED);
});

// 组件、示例和共用的代码能导入的核心源码：src/shared 里的这几个纯模块(打包时内联进组件，运行时没有往来)
const INLINED = ['src/shared/groups.ts', 'src/shared/names.ts', 'src/shared/xr-mat.ts'];

test('组件、示例和共用的代码导入核心源码只限登记的几个纯模块', () => {
  const found: Record<string, string[]> = {};
  for (const { dir } of folders.filter(f => !['src', 'sdk'].includes(path.relative(ROOT, f.dir)))) {
    for (const file of sources(dir)) {
      const specs = [...fs.readFileSync(file, 'utf8').matchAll(/\b(?:from\s*|import\s*\(?\s*|require\s*\(\s*)['"`](\.[^'"`]*)['"`]/g)].flatMap(m => m[1] ?? []);
      const targets = specs.map(spec => path.relative(ROOT, path.resolve(path.dirname(file), spec)).split(path.sep).join('/')).filter(target => target.startsWith('src/'));
      for (const target of targets) found[target] = [...found[target] ?? [], path.relative(ROOT, file).split(path.sep).join('/')];
    }
  }
  assert.deepEqual(Object.keys(found).sort(), INLINED, JSON.stringify(found));
});

test('预装的 SteamVR 组件和开发用的显示方的设置默认值：1 号快捷位指向键盘面板，2 号是空位', () => {
  const keyboard = idOf(path.join(ROOT, 'components', 'shell-classic'));
  assert.equal(typeof keyboard, 'string');
  for (const dir of [path.join(ROOT, 'components', 'steamvr'), path.join(ROOT, 'dev', 'display-desktop')]) {
    const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')));
    if (!r.ok) assert.fail(r.errors.join('；'));
    assert.deepEqual(readSettings(defaultConfig(r.manifest.settings)).quick, [keyboard, null], dir);
  }
});
