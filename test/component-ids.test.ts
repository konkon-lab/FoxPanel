import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSettings } from '../components/_shared/panels/layout.ts';
import { defaultConfig, parseManifest } from '../src/shared/manifest.ts';

// 用仓库里的文件查：组件的源码和清单里只出现自己的 id，核心的源码和几个组件共用的代码里一个组件 id 都没有；
// 例外逐条列在 ALLOWED 里。

const ROOT = path.resolve(import.meta.dirname, '..');
const GROUPS = ['components', 'dev', 'examples'];
const PREINSTALLED = 44;   // 预装组件的个数：扫到的组件比它少就是没扫全

// 允许的例外：文件(相对仓库根，/ 分隔) → 里面出现的、不是自己的 id 的词
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  'components/_shared/keyboard.ts': ['yanuo.ime'],                                              // 输入法组件的总线频道名
  'components/_shared/window/protect.ts': ['yanuo.window-components', 'yanuo.window-shell'],   // 停用后回不到界面的组件
  'components/steamvr/component.json': ['yanuo.shell-classic'],                                 // 1 号快捷位的默认值
  'components/steamvr/src/surface.ts': ['yanuo.foxpanel'],                                      // SteamVR 里的应用键，不是组件 id
  'dev/display-desktop/component.json': ['yanuo.shell-classic'],                                // 1 号快捷位的默认值
};

// 一个文件夹：组件(owner 是它的 id)，或者核心、几个组件共用的代码(owner 为 null)
interface Folder {
  dir: string;
  owner: string | null;
}

// 文件夹下的源码和清单：.ts、.vue、.js 和 component.json；不进 node_modules、dist
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : sources(file);
    return /\.(ts|vue|js)$/.test(e.name) || e.name === 'component.json' ? [file] : [];
  });
}

// 清单里的组件 id；没有清单时为 null
function idOf(dir: string): string | null {
  const file = path.join(dir, 'component.json');
  if (!fs.existsSync(file)) return null;
  const id = (JSON.parse(fs.readFileSync(file, 'utf8')) as { id?: unknown }).id;
  return typeof id === 'string' ? id : null;
}

// 核心的源码，加上 components、dev、examples 下的每个文件夹(没有清单的是共用的代码)
const folders: Folder[] = [
  { dir: path.join(ROOT, 'src'), owner: null },
  ...GROUPS.flatMap(group => fs.readdirSync(path.join(ROOT, group), { withFileTypes: true }).flatMap((e): Folder[] => {
    const dir = path.join(ROOT, group, e.name);
    return e.isDirectory() ? [{ dir, owner: idOf(dir) }] : [];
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
    words(`'yanuo.tts-bailian' yanuo.ime/idle-key fox://yanuo.shell-classic.panel xyanuo.a my-yanuo.b yanuo.<名字> \`yanuo.\${name}\``),
    ['yanuo.ime', 'yanuo.shell-classic', 'yanuo.tts-bailian'],
  );
});

test('组件的源码和清单里只出现自己的 id，核心的源码和共用的代码里没有组件 id；例外只有列出的几处', () => {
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

test('预装的 SteamVR 组件和开发用的显示方的设置默认值：1 号快捷位指向键盘面板，2 号是空位', () => {
  const keyboard = idOf(path.join(ROOT, 'components', 'shell-classic'));
  assert.equal(typeof keyboard, 'string');
  for (const dir of [path.join(ROOT, 'components', 'steamvr'), path.join(ROOT, 'dev', 'display-desktop')]) {
    const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')));
    if (!r.ok) assert.fail(r.errors.join('；'));
    assert.deepEqual(readSettings(defaultConfig(r.manifest.settings)).quick, [keyboard, null], dir);
  }
});
