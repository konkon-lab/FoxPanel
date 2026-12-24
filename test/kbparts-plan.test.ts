import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_VERSION, componentSources } from '../scripts/pack-component.ts';
import { ComponentProject } from '../src/main/components/project.ts';
import { ComponentStore } from '../src/main/components/store.ts';
import { openDependencies, readPreinstalled } from '../src/main/components/settings.ts';
import { isProviderOf, needsOf, parseManifest, providesOf, wantsOf } from '../src/shared/manifest.ts';
import { LOCALES } from '../src/shared/public/base.ts';
import type { ComponentSettings } from '../src/shared/public/components.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import { isObject } from '../src/shared/util.ts';
import { EMPTY, panelInfos, panelPlans, rowsOf, viewOf } from './store-views.ts';

// 用仓库里预装组件和示例组件的清单查：键盘面板里用 kb 的组件，清单里都写了要远程服务 keyboard(kb 由输入法组件的页面部分提供)；
// 键盘面板的计划：根是经典外壳，五个插槽里是各部件，服务里有输入法和按键渲染的页面部分；关掉输入法后这些部件不进面板。

const ROOT = path.resolve(import.meta.dirname, '..');
const PRE = path.join(ROOT, 'components');
const IME = 'yanuo.ime';

// 组件源码里用了页面的 kb 服务：读 ctx.kb，或在 inject 里写了 'kb'
const USES_KB = /\bctx\.kb\b|'kb'/;

// 文件夹里的源码文件(.ts / .vue / .js)，含子文件夹
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return sources(file);
    return /\.(ts|vue|js)$/.test(e.name) ? [file] : [];
  });
}

const usesKb = (dir: string): boolean => sources(dir).some(f => USES_KB.test(fs.readFileSync(f, 'utf8')));

function manifestIn(dir: string): Manifest {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')));
  if (!r.ok) assert.fail(`${dir}：${r.errors.join('；')}`);
  return r.manifest;
}

// 预装组件：id → 源码文件夹
const SOURCES = componentSources(PRE, APP_VERSION);
const preinstalled = new Map(readPreinstalled(PRE).ids.map(id => [id, SOURCES.get(id)?.dir ?? assert.fail(`components/ 下没有 ${id}`)] as const));
// 安装后默认停用的预装组件(清单写了 enabled: false)
const offAtInstall = [...preinstalled].flatMap(([id, dir]) => {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8'));
  return isObject(raw) && raw['enabled'] === false ? [id] : [];
});

// 把预装组件的清单(和清单 data 写的数据文件)各放进临时组件目录的一个文件夹，扫描出来；组合包里的组件也单独放，清单补上 sdk
function install(t: { after(fn: () => void): void }): ComponentStore {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-parts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [id, src] of preinstalled) {
    const dest = path.join(root, 'installed', id);
    fs.mkdirSync(dest, { recursive: true });
    const raw = JSON.parse(fs.readFileSync(path.join(src, 'component.json'), 'utf8')) as object;
    fs.writeFileSync(path.join(dest, 'component.json'), JSON.stringify({ sdk: APP_VERSION, ...raw }));
    const data = manifestIn(src).data;
    if (data) fs.copyFileSync(path.join(src, data), path.join(dest, data));
  }
  const project = new ComponentProject(path.join(root, 'installed'), () => undefined);
  const store = new ComponentStore({ version: APP_VERSION, project, preinstalled: PRE, log: () => undefined });
  store.scan([]);
  assert.deepEqual(store.unusable, []);
  return store;
}

const KEYBOARD_PANEL = 'yanuo.shell-classic';

test('键盘面板里的组件：源码里用 kb 的，清单都写了 requires keyboard；日夜切换不用 kb；输入法提供 keyboard', () => {
  assert.ok(preinstalled.size > 0);
  const using: string[] = [];
  for (const [id, dir] of preinstalled) {
    const m = manifestIn(dir);
    // 面板页面加载的是各部件和服务组件的页面代码；输入法自己是提供 kb 的
    if ((!m.page && !m.panel) || id === IME) continue;
    if (!usesKb(path.join(dir, 'src'))) continue;
    using.push(id);
    assert.ok(needsOf(m).includes('keyboard'), `${id} 用了 kb，清单里没有 requires keyboard`);
  }
  assert.deepEqual(using.sort(), [
    'yanuo.button-paste', 'yanuo.candidates', 'yanuo.keys', 'yanuo.layout-t9', 'yanuo.pad-input', 'yanuo.side-numpad', 'yanuo.side-phrases', 'yanuo.side-quick', 'yanuo.side-symbols',
    'yanuo.textfield',
  ]);
  const theme = manifestIn(preinstalled.get('yanuo.button-theme') ?? assert.fail('预装列表里没有日夜切换'));
  assert.equal(theme.requires, undefined);

  // 输入法的页面部分由面板的服务带进来；清单里只有可选的服务，由别的组件实现
  const ime = manifestIn(preinstalled.get(IME) ?? assert.fail('预装列表里没有输入法组件'));
  assert.deepEqual([providesOf(ime), needsOf(ime), wantsOf(ime), ime.page], [['keyboard'], [], ['output', 'dictation', 'translation', 'keyboard-engine', 'components'], 'page.js']);
  assert.ok(fs.existsSync(path.join(preinstalled.get(IME) ?? '', 'src', 'page.ts')));

  // 示例组件
  for (const name of fs.readdirSync(path.join(ROOT, 'examples'))) {
    const dir = path.join(ROOT, 'examples', name);
    if (!fs.existsSync(path.join(dir, 'component.json')) || !usesKb(dir)) continue;
    assert.ok(needsOf(manifestIn(dir)).includes('keyboard'), `示例 ${name} 用了 kb，清单里没有 requires keyboard`);
  }
});

test('键盘面板里的组件：没有页面代码的布局把数据交给按键渲染画(renderer 是 keys)，清单依赖 keys，keys 依赖 keyboard', () => {
  const layouts = [...preinstalled.values(), ...fs.readdirSync(path.join(ROOT, 'examples')).map(n => path.join(ROOT, 'examples', n))]
    .filter(dir => fs.existsSync(path.join(dir, 'component.json')))
    .map(manifestIn)
    .filter(m => m.slot === 'layout' && !m.page);
  assert.ok(layouts.length > 0);
  for (const m of layouts) assert.deepEqual([m.data, m.renderer, needsOf(m).includes('keys')], ['layout.json', 'keys', true], m.id);
  const keys = [...preinstalled.values()].map(manifestIn).filter(m => isProviderOf(m, 'keys'));
  assert.deepEqual(keys.map(m => m.requires), [{ keyboard: {} }]);
});

test('预装组件的面板：只有键盘一块，根是经典外壳，五个插槽里是各部件，服务里有输入法和按键渲染的页面部分，可访问 keyboard 和输入法清单中声明的远程服务', t => {
  const store = install(t);
  const on: ComponentSettings = { ...EMPTY, order: [...preinstalled.keys()], off: offAtInstall };
  const infos = panelInfos(store, on);
  assert.deepEqual(infos.map(p => p.id), [KEYBOARD_PANEL]);
  const info = infos[0];
  assert.deepEqual(
    [info?.width, info?.height, info?.scale, info?.fps, info?.meters, info?.minMeters, info?.maxMeters, info?.anchor, info?.spawn, info?.keep],
    [1400, 490, 1, 60, 0.8, 0.4, 1.6, 'world', 'low', true],
  );

  const plans = panelPlans(store, on);
  assert.equal(plans.length, 1);
  const plan = plans[0] ?? assert.fail('没有键盘面板的计划');
  assert.deepEqual([plan.kind, plan.id, plan.sound, plan.focusable, plan.skin], ['panel', KEYBOARD_PANEL, true, false, null]);
  assert.equal(plan.root.id, KEYBOARD_PANEL);
  assert.match(plan.root.url, /^fox:\/\/component\/yanuo\.shell-classic\/panel\.js\?t=\d+$/);
  assert.deepEqual(Object.fromEntries(Object.entries(plan.parts).map(([slot, list]) => [slot, list.map(c => c.id)])), {
    candidates: ['yanuo.candidates'],
    textfield: ['yanuo.textfield'],
    layout: ['yanuo.layout-d68', 'yanuo.layout-t9'],
    sidepage: ['yanuo.side-quick', 'yanuo.side-numpad', 'yanuo.side-symbols', 'yanuo.side-phrases'],
    sidebutton: ['yanuo.button-paste', 'yanuo.button-theme'],
  });
  // 预装的 D68 没有页面代码，带着数据、由 keys 画，别的部件(九宫格键盘自己画键)都有入口
  for (const list of Object.values(plan.parts)) {
    for (const c of list) {
      assert.equal('data' in c, c.id === 'yanuo.layout-d68', c.id);
      assert.equal('url' in c, c.id !== 'yanuo.layout-d68', c.id);
      if ('data' in c) assert.equal(c.renderer, 'keys');
    }
  }
  assert.deepEqual(plan.services.map(c => c.id), [IME, 'yanuo.keys']);
  for (const c of plan.services) assert.match(c.url, /\/page\.js\?t=\d+$/, c.id);
  // 可访问的远程服务以该页面组件清单的声明为准，供输入法主进程使用的服务由提供方检查调用者；components、keys 不是远程服务，没有提供方
  assert.deepEqual([...plan.remotes].sort(), ['components', 'dictation', 'keyboard', 'keyboard-engine', 'keys', 'output', 'translation']);
  // 组件列表里：各部件带着经典外壳给插槽起的名字，语言带着输入法给这种数据起的名字，五种语言都有
  const rows = rowsOf(store, on, () => false);
  const named = rows.filter(r => r.form === 'part' || r.form === 'data');
  assert.deepEqual([...new Set(named.map(r => `${r.form} ${r.of ?? ''}`))].sort(), ['data keyboard', 'part candidates', 'part layout', 'part sidebutton', 'part sidepage', 'part textfield']);
  for (const r of named) assert.deepEqual(Object.keys(isObject(r.label) ? r.label : {}).sort(), [...LOCALES].sort(), r.id);
  assert.deepEqual(rows.filter(r => r.single !== undefined).map(r => [r.id, r.single]), [['yanuo.candidates', 'slot:candidates'], ['yanuo.textfield', 'slot:textfield']]);
});

test('预装组件的面板：启用手柄输入后多一块它的面板，页面里的服务只有输入法；停用九宫格键盘后它不算在用，打开它时连带打开九宫格键盘，语言的开关不变', t => {
  const PAD = 'yanuo.pad-input';
  const KEYS = 'yanuo.layout-t9';
  const LANG = 'yanuo.lang-t9';
  const store = install(t);
  const on: ComponentSettings = { ...EMPTY, order: [...preinstalled.keys()], off: offAtInstall.filter(id => id !== PAD) };
  const plan = panelPlans(store, on).find(p => p.id === PAD) ?? assert.fail('没有手柄输入面板的计划');
  // 九宫格键盘是键盘面板的部件：不加载进手柄输入的页面，它要的按键渲染同样不加载
  assert.deepEqual([plan.parts, plan.services.map(c => c.id)], [{}, [IME]]);
  const off: ComponentSettings = { ...on, off: [...on.off, KEYS, LANG] };
  assert.ok(!viewOf(store, off).has(PAD));
  const need = rowsOf(store, off, () => false).find(r => r.id === PAD)?.requires?.find(r => r.name === 't9-keys');
  assert.deepEqual([need?.id, need?.on], [KEYS, false]);
  const opened = openDependencies(off, PAD, store.loaded);
  assert.deepEqual(opened.off, off.off.filter(id => id !== KEYS));
});

test('预装组件的面板：停用输入法后键盘面板仍存在，插槽中仅保留不使用 kb 的部件，不含服务，无法访问 keyboard', t => {
  const store = install(t);
  const on: ComponentSettings = { ...EMPTY, order: [...preinstalled.keys()], off: offAtInstall };
  const off: ComponentSettings = { ...on, off: [...offAtInstall, IME] };
  const plan = panelPlans(store, off)[0] ?? assert.fail('没有键盘面板的计划');
  assert.equal(plan.id, KEYBOARD_PANEL);
  assert.deepEqual(Object.fromEntries(Object.entries(plan.parts).map(([slot, list]) => [slot, list.map(c => c.id)])), {
    candidates: [], textfield: [], layout: [], sidepage: [], sidebutton: ['yanuo.button-theme'],
  });
  assert.deepEqual([plan.services, plan.remotes], [[], []]);
  // 留下的组件源码里不用 kb
  for (const id of [KEYBOARD_PANEL, 'yanuo.button-theme']) assert.ok(!usesKb(path.join(preinstalled.get(id) ?? '', 'src')), id);
  // 面板目录不变；主窗口的组件、输出和服务不受影响
  assert.deepEqual(panelInfos(store, off).map(p => p.id), [KEYBOARD_PANEL]);
  const active = viewOf(store, off);
  for (const id of ['yanuo.window-shell', 'yanuo.window-components', 'yanuo.osc', 'yanuo.chatbox']) assert.ok(active.has(id), id);
  // 布局随按键渲染一并停用，依赖该布局的语言也不视为启用
  for (const id of ['yanuo.candidates', 'yanuo.textfield', 'yanuo.keys', 'yanuo.layout-d68', 'yanuo.lang-zh', 'yanuo.side-quick', 'yanuo.button-paste']) assert.ok(!active.has(id), id);

  // 输入法启用而依赖它的部件均停用时：面板中无组件依赖 keyboard，输入法的页面部分不加载到面板
  const parts = panelPlans(store, on).flatMap(p => [...Object.values(p.parts).flat(), ...p.services]).map(c => c.id);
  const alone: ComponentSettings = { ...on, off: [...offAtInstall, ...parts.filter(id => id !== IME && id !== 'yanuo.button-theme')] };
  const few = panelPlans(store, alone)[0] ?? assert.fail('没有键盘面板的计划');
  assert.deepEqual([Object.values(few.parts).flat().map(c => c.id), few.services, few.remotes], [['yanuo.button-theme'], [], []]);
  // 关掉经典外壳：没有面板了
  assert.deepEqual(panelPlans(store, { ...on, off: [...offAtInstall, KEYBOARD_PANEL] }), []);
});
