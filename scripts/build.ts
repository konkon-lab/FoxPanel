// 构建到 dist/：
// 主进程、组件进程、VR 运行时的工作线程(ESM)、yarn-host 和两个 preload(CJS，沙箱仅支持 CJS；preload.cjs 给主窗口，preload-page.cjs 给面板页面、媒体页面和画布页面)用 esbuild；主窗口(Vue)用 Vite；
// 面板宿主页、媒体页面和画布宿主页(src/panel) → dist/host，主窗口 → dist/host/window；共享库(src/shared/libs.ts)不打进去，由 import map 指向 dist/host/lib；
// 预装组件 components/<名字> → dist/components/<id>/：src/page.ts 打成 page.js、src/media.ts 打成 media.js、src/panel.ts 打成 panel.js、src/canvas.ts 打成 canvas.js、
// src/window.ts 打成 window.js(Vite 库模式，样式由脚本注入)，
// src/main.ts 打成 main.js、src/worker.ts 打成 worker.js(esbuild，Node ESM)，其余文件原样复制，package.json 替换为 npm 包所用的版本(scripts/pack-component.ts 的 packageOf)；
// 预装的组合包 components/<包文件夹>(根目录有 pack.json) → dist/packs/<包文件夹>/：pack.json 所列的每个子文件夹按上述方式构建至同名子文件夹，
// 根目录的文件原样复制，其他文件夹(各组件共用的源码，已打包进各入口)不包含在产物中，package.json 为组合包所用的版本(packPackageOf)；
// 开发用的组件 dev/<名字> → dist/dev/<名字>/，构建方式与预装组件相同(不列入预装列表，不包含在安装包中)；
// 程序图标由 resources/icon.png 缩到 dist/icons(scripts/icons.ts，icon-gen)；
// 打进产物的 npm 包的许可证全文收成 dist/THIRD_PARTY_LICENSES.txt(scripts/licenses.ts)。
// 各部分写的目录互不相交，同时进行；import map 和许可证等全部打完后写。

import { build, type BuildOptions, type Metafile } from 'esbuild';
import { build as viteBuild, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HOST_LIBS, LIB_DIR, PANEL_LIBS, WINDOW_LIBS, type LibName } from '../src/shared/libs.ts';
import { WINDOW_API_GLOBAL, WINDOW_API_NAMES } from '../src/shared/window-api.ts';
import { buildIcons } from './icons.ts';
import { bundledPackageDirs, licensesText, readPackage, type BundleMeta } from './licenses.ts';
import { componentSources, ownPackage, packageOf, packCode, packFiles, packPackageOf, readPack, SKIP } from './pack-component.ts';
import { parseManifest, type Manifest } from '../src/shared/manifest.ts';
import { hasCode, missingFiles } from '../src/main/components/store.ts';
import { readPreinstalled } from '../src/main/components/settings.ts';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const lib = path.join(dist, LIB_DIR);
const common: BuildOptions = { bundle: true, sourcemap: true, target: 'es2023', logLevel: 'warning' };
const nodeCode: BuildOptions = { ...common, platform: 'node' };
const componentCode: BuildOptions = { ...nodeCode, sourcemap: false, format: 'esm' };   // 组件的主进程代码(Node ESM)
const PANEL_SHARED = Object.keys(PANEL_LIBS);   // 面板页面、媒体页面里留给 import map 的共享库
const WINDOW_SHARED = Object.keys(WINDOW_LIBS);
const HOST_SHARED: string[] = [...HOST_LIBS];   // 组件进程里用宿主那份的模块(地址由 src/main/main.ts 给)，不打进组件的 main.js 和 worker.js
const COMPONENT_JOBS = 4;                   // 同时打包的预装组件数
const LICENSES_FILE = 'THIRD_PARTY_LICENSES.txt';   // 打进产物的 npm 包的许可证全文，在 dist/ 下
const COPIED_PACKAGES = ['node_modules/vue'];        // 文件原样复制进 dist/ 的包(不经打包，metafile 里没有)
// 程序版本：预装组件的包要的宿主版本按它写
const APP_VERSION = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;

// 进安装包的各个产物的 metafile(Vite 打包的页面代码换成同样的形状)：收集许可证时据此找出打包进产物的 npm 包
const metas: BundleMeta[] = [];

// esbuild 打包一份代码，返回它的 metafile；进安装包的(shipped)记下 metafile
async function bundleCode(options: BuildOptions, shipped = true): Promise<Metafile> {
  const result = await build({ ...options, metafile: true });
  if (shipped) metas.push(result.metafile);
  return result.metafile;
}

fs.rmSync(dist, { recursive: true, force: true });

// 库模式产出的 css 由入口脚本插入 <style>
function inlineCss(): Plugin {
  return {
    name: 'inline-css',
    apply: 'build',
    enforce: 'post',
    generateBundle(_opts, bundle) {
      const css = Object.values(bundle).filter(f => f.type === 'asset' && f.fileName.endsWith('.css'));
      const text = css.map(f => (f.type === 'asset' ? String(f.source) : '')).join('\n');
      for (const f of css) delete bundle[f.fileName];
      if (!text) return;
      for (const f of Object.values(bundle)) {
        if (f.type === 'chunk' && f.isEntry) f.code = `{const s=document.createElement('style');s.textContent=${JSON.stringify(text)};document.head.append(s);}\n${f.code}`;
      }
    },
  };
}

// 对 items 逐个调 run，同时最多 limit 个
async function eachLimit<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await run(items[next++]!);
  };
  await Promise.all(Array.from({ length: limit }, worker));
}

// Vite 打包的结果里每个块由哪些模块组成，写成 metafile 的形状(模块路径相对仓库根目录)，收集许可证用
function viteMeta(result: Awaited<ReturnType<typeof viteBuild>>): BundleMeta {
  const outputs = Array.isArray(result) ? result : 'output' in result ? [result] : [];
  const meta: BundleMeta = { outputs: {} };
  for (const chunk of outputs.flatMap(o => o.output)) {
    if (chunk.type !== 'chunk') continue;
    const inputs = Object.entries(chunk.modules).map(([id, m]) => [path.relative(root, id.replace(/^\0/, '').replace(/\?.*$/, '')), { bytesInOutput: m.renderedLength }] as const);
    meta.outputs[chunk.fileName] = { inputs: Object.fromEntries(inputs) };
  }
  return meta;
}

// 组件的页面代码：打成 dest/<name>.js，shared 里的共享库留给 import map；进安装包的(shipped)记下打进去的模块
async function buildPageCode(entry: string, dest: string, name: string, shared: string[], shipped: boolean): Promise<void> {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'warn',
    plugins: [vue(), inlineCss()],
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: dest,
      emptyOutDir: false,
      target: 'es2023',
      minify: true,
      lib: { entry, formats: ['es'], fileName: () => `${name}.js` },
      rollupOptions: { external: shared },
    },
  });
  if (shipped) metas.push(viteMeta(result));
}

// 组件的工作线程。宿主提供的模块地址仅能在组件进程的主线程中解析，工作线程中按名称 import 无法找到：
// 这些模块不打进去，产物里留着按名字的 import、require(含它们的子路径)时报错(工作线程按主线程传来的地址加载，类型用 import type)
async function buildWorker(entry: string, outfile: string, shipped: boolean): Promise<void> {
  const meta = await bundleCode({ ...componentCode, entryPoints: [entry], outfile, external: HOST_SHARED }, shipped);
  const left = Object.values(meta.outputs).flatMap(o => o.imports).filter(i => i.external === true).map(i => i.path);
  const bare = [...new Set(left.filter(p => HOST_SHARED.some(name => p === name || p.startsWith(`${name}/`))))];
  if (bare.length) throw new Error(`${entry}：工作线程里不能按名字 import ${bare.join('、')}，要按主线程传来的地址加载`);
}

// 一个组件：src/ 里的各入口各打一个文件，其余文件原样复制(布局、皮肤、语言这些数据组件没有 src/)，产物和清单对照(checkEntries)；shipped = 包含在安装包中(打包进产物的 npm 包需收集许可证)
async function buildComponent(dir: string, dest: string, shipped: boolean): Promise<void> {
  const bundle = shipped ? bundleCode : build;
  const entry = (name: string): string => path.join(dir, 'src', `${name}.ts`);
  const has = (name: string): boolean => fs.existsSync(entry(name));
  // 打包进 main.js 的 CommonJS 依赖需要 require：在 ESM 中定义 require
  const banner = { js: "import { createRequire as __foxRequire } from 'node:module'; const require = __foxRequire(import.meta.url);" };
  await Promise.all([
    // 面板页面中的代码
    has('page') && buildPageCode(entry('page'), dest, 'page', PANEL_SHARED, shipped),
    // 媒体页面中的代码
    has('media') && buildPageCode(entry('media'), dest, 'media', PANEL_SHARED, shipped),
    // 面板的根组件
    has('panel') && buildPageCode(entry('panel'), dest, 'panel', PANEL_SHARED, shipped),
    // 画布页面中的代码(主进程代码用 ctx.canvas.open('canvas.js', …) 打开)
    has('canvas') && buildPageCode(entry('canvas'), dest, 'canvas', PANEL_SHARED, shipped),
    has('window') && buildPageCode(entry('window'), dest, 'window', WINDOW_SHARED, shipped),
    has('main') && bundle({ ...componentCode, entryPoints: [entry('main')], outfile: path.join(dest, 'main.js'), external: HOST_SHARED, banner }),
    // 主进程代码用的工作线程
    has('worker') && buildWorker(entry('worker'), path.join(dest, 'worker.js'), shipped),
  ]);
  fs.cpSync(dir, dest, { recursive: true, filter: f => path.relative(dir, f).split(path.sep)[0] !== 'src' });
  checkEntries(dir, dest, ENTRY_NAMES.filter(has));
}

// 按文件名打成入口、要在清单里写着的源文件(src/<名字>.ts → <名字>.js)，和清单里写它的字段；canvas、worker 由组件的代码自己加载，清单里不写
const ENTRY_FIELDS = {
  page: (m: Manifest) => m.page, media: (m: Manifest) => m.media, panel: (m: Manifest) => m.panel?.page, window: (m: Manifest) => m.window, main: (m: Manifest) => m.main,
};
type EntryName = keyof typeof ENTRY_FIELDS;
const ENTRY_NAMES: readonly EntryName[] = ['page', 'media', 'panel', 'window', 'main'];

// 构建产物和清单对照：清单指向的文件都在产物里，打成入口的源文件(built)清单里都写着；有不符的抛出异常
function checkEntries(dir: string, dest: string, built: readonly EntryName[]): void {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dest, 'component.json'), 'utf8')));
  if (!r.ok) throw new Error(`${dir}：${r.errors.join('；')}`);
  const unlisted = built.filter(name => ENTRY_FIELDS[name](r.manifest) !== `${name}.js`).map(name => `src/${name}.ts 打成了入口 ${name}.js，清单里没有写它`);
  const problems = [...missingFiles(r.manifest, dest), ...unlisted];
  if (problems.length) throw new Error(`${dir}：${problems.join('；')}`);
}

// 一个预装的组合包：pack.json 列的每个组件打到 dest 下同名的子文件夹，根目录的文件原样复制，再写包的 package.json。
// pack.json 或任一个组件不合格(含组件的版本和包的不一样)时抛出异常
async function buildPack(dir: string, dest: string): Promise<void> {
  const { pack } = readPack(dir);
  for (const folder of pack.components) {
    await buildComponent(path.join(dir, folder), path.join(dest, folder), true);
    fs.rmSync(path.join(dest, folder, 'package.json'), { force: true });
  }
  for (const file of packFiles(dir, pack)) {
    if (!pack.components.includes(file)) fs.copyFileSync(path.join(dir, file), path.join(dest, file));
  }
  const built = readPack(dest);
  const pkg = packPackageOf(ownPackage(dir), path.basename(dir), built, packFiles(dest, built.pack), packCode(dest, built.members), APP_VERSION);
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
}

// 预装组件的构建产物里放 npm 包的 package.json：包名取自组件文件夹中 package.json 的名称，其余按清单生成
function writePackage(dir: string, dest: string): void {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dest, 'component.json'), 'utf8')));
  if (!r.ok) throw new Error(`${dir}：${r.errors.join('；')}`);
  const files = fs.readdirSync(dest).filter(f => !SKIP.has(f)).sort();
  const pkg = packageOf(ownPackage(dir), r.manifest, files, hasCode(r.manifest, dest, files), APP_VERSION);
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
}

// 预装组件：components/preinstalled.json 里列的每个都打包；属于组合包的按包打到 dist/packs/<包文件夹>/，包里的组件要全部在列表里
async function buildComponents(): Promise<void> {
  const src = path.join(root, 'components');
  const out = path.join(dist, 'components');
  const { ids } = readPreinstalled(src);
  const sources = componentSources(src);
  const packs = new Set<string>();
  const jobs: (() => Promise<void>)[] = [];
  for (const id of ids) {
    const source = sources.get(id);
    if (!source) throw new Error(`预装列表里的 ${id} 在 components/ 下没有`);
    const { dir, pack } = source;
    if (pack === undefined) {
      jobs.push(async () => {
        await buildComponent(dir, path.join(out, id), true);
        writePackage(dir, path.join(out, id));
      });
    } else if (!packs.has(pack)) {
      packs.add(pack);
      jobs.push(() => buildPack(pack, path.join(dist, 'packs', path.basename(pack))));
    }
  }
  for (const [id, source] of sources) {
    if (source.pack !== undefined && packs.has(source.pack) && !ids.includes(id)) throw new Error(`${source.pack} 里的 ${id} 不在预装列表里`);
  }
  await eachLimit(jobs, COMPONENT_JOBS, job => job());
  fs.copyFileSync(path.join(src, 'preinstalled.json'), path.join(out, 'preinstalled.json'));
}

// 开发用的组件：dev/ 下每个带清单的文件夹都打包
async function buildDevComponents(): Promise<void> {
  const src = path.join(root, 'dev');
  const names = fs.readdirSync(src).filter(name => fs.existsSync(path.join(src, name, 'component.json')));
  await Promise.all(names.map(name => buildComponent(path.join(src, name), path.join(dist, 'dev', name), false)));
}

// 共享库文件：Vue 运行时(浏览器 ESM)原样复制；Cordis、Naive UI、Lucide 图标各自连同依赖打成一个文件；
// @konkon-lab/foxpanel-window 是转接模块，把宿主挂在 globalThis 上的对象转成模块导出
async function buildSharedLibs(): Promise<void> {
  const bundle = (name: string, outfile: string): Promise<Metafile> => bundleCode({
    ...common, sourcemap: false, platform: 'browser', format: 'esm', minify: true, external: ['vue'], define: { 'process.env.NODE_ENV': '"production"' },
    entryPoints: [name], outfile,
  });
  const shim = [`const w = globalThis.${WINDOW_API_GLOBAL};`, ...WINDOW_API_NAMES.map(n => `export const ${n} = w.${n};`)];
  const make: Record<LibName, (outfile: string) => unknown> = {
    vue: outfile => fs.copyFileSync(path.join(root, 'node_modules', 'vue', 'dist', 'vue.runtime.esm-browser.prod.js'), outfile),
    'naive-ui': outfile => bundle('naive-ui', outfile),
    '@lucide/vue': outfile => bundle('@lucide/vue', outfile),
    cordis: outfile => bundle('cordis', outfile),
    '@konkon-lab/foxpanel-window': outfile => fs.writeFileSync(outfile, `${shim.join('\n')}\n`),
  };
  fs.mkdirSync(lib, { recursive: true });
  await Promise.all((Object.keys(make) as LibName[]).map(name => make[name](path.join(lib, WINDOW_LIBS[name]))));
}

// 打进产物的 npm 包(metafile 里实际带着代码的，加上原样复制的)的许可证全文写成 dist/ 下的一份文本
function writeLicenses(): void {
  const dirs = [...new Set([...bundledPackageDirs(metas), ...COPIED_PACKAGES])];
  fs.writeFileSync(path.join(dist, LICENSES_FILE), licensesText(dirs.map(dir => readPackage(path.join(root, dir)))));
}

// 把页面的 import map 写成 libs 这张表(整体替换 HTML 中 importmap 脚本的内容，缩进与 HTML 层级一致)；
// import map 是内联脚本，它的 sha256 要加进 CSP 的 script-src
function writeImportMap(html: string, libs: Readonly<Record<string, string>>): void {
  const toLib = path.relative(path.dirname(html), lib).split(path.sep).join('/');
  const base = toLib.startsWith('.') ? toLib : `./${toLib}`;
  const imports = Object.entries(libs).map(([name, file]) => `${JSON.stringify(name)}: ${JSON.stringify(`${base}/${file}`)}`);
  const map = `\n    { "imports": { ${imports.join(', ')} } }\n  `;
  const hash = crypto.createHash('sha256').update(map).digest('base64');
  const text = fs.readFileSync(html, 'utf8');
  const tag = /(<script type="importmap">)[\s\S]*?(<\/script>)/;
  const csp = /script-src ([^;"]*);/;
  if (!tag.test(text) || !csp.test(text)) throw new Error(`${html} 里没有 import map 或 CSP 的 script-src`);
  fs.writeFileSync(html, text.replace(tag, (_all, open: string, close: string) => `${open}${map}${close}`).replace(csp, `script-src $1 'sha256-${hash}';`));
}

await Promise.all([
  bundleCode({ ...nodeCode, entryPoints: [path.join(root, 'src/main/main.ts')], outfile: path.join(dist, 'main.js'), format: 'esm', packages: 'external' }),
  bundleCode({ ...nodeCode, entryPoints: [path.join(root, 'src/component-host/main.ts')], outfile: path.join(dist, 'component-host.js'), format: 'esm', packages: 'external' }),
  // VR 运行时的工作线程(在主进程里)：npm 包(koffi、flatbuffers)不打进去，从 node_modules 加载
  bundleCode({ ...nodeCode, entryPoints: [path.join(root, 'src/xr/worker.ts')], outfile: path.join(dist, 'xr-worker.js'), format: 'esm', packages: 'external' }),
  // 在 utilityProcess 中运行 yarn.cjs 的入口(CJS，要 require yarn.cjs)
  bundleCode({ ...nodeCode, entryPoints: [path.join(root, 'src/yarn-host/main.ts')], outfile: path.join(dist, 'yarn-host.cjs'), format: 'cjs' }),
  bundleCode({ ...nodeCode, entryPoints: [path.join(root, 'src/preload/preload.ts')], outfile: path.join(dist, 'preload.cjs'), format: 'cjs', external: ['electron'] }),
  bundleCode({ ...nodeCode, entryPoints: [path.join(root, 'src/preload/page.ts')], outfile: path.join(dist, 'preload-page.cjs'), format: 'cjs', external: ['electron'] }),
  viteBuild({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' }),
  viteBuild({
    configFile: false,
    root: path.join(root, 'src/panel'),
    base: './',
    logLevel: 'warn',
    plugins: [vue()],
    build: {
      outDir: path.join(dist, 'host'),
      emptyOutDir: false,
      target: 'es2023',
      sourcemap: true,
      modulePreload: false,
      rollupOptions: {
        input: { panel: path.join(root, 'src/panel/panel.html'), media: path.join(root, 'src/panel/media.html'), canvas: path.join(root, 'src/panel/canvas.html') },
        external: PANEL_SHARED,
      },
    },
  }),
  buildIcons(root, dist),
  buildSharedLibs(),
  buildComponents(),
  buildDevComponents(),
]);
writeImportMap(path.join(dist, 'host', 'panel.html'), PANEL_LIBS);
writeImportMap(path.join(dist, 'host', 'media.html'), PANEL_LIBS);
writeImportMap(path.join(dist, 'host', 'canvas.html'), PANEL_LIBS);
writeImportMap(path.join(dist, 'host', 'window', 'index.html'), WINDOW_LIBS);
writeLicenses();
