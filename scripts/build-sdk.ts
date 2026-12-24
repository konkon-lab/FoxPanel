// 生成组件 SDK 类型包 release/sdk/(@konkon-lab/foxpanel-sdk)：vue-tsc 出各源文件的声明，dts-bundle-generator 合成两个文件，
// types/index.d.ts 是 SDK 的入口，types/window.d.ts 是主窗口模块 @konkon-lab/foxpanel-window(子路径 ./window)；另写 package.json、说明和许可证。
// 主窗口模块另有一份 declare module，安装 SDK 后即可 import 该模块；它导出的 .vue 组件(SettingControl)带 props 和事件的类型。
// 写完后核对：两个文件导出的名字与源码一致，按包名使用类型的组件源码中，正确的通过检查，写错的报错。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { generateDtsBundle } from 'dts-bundle-generator';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'release', 'sdk');
const types = path.join(out, 'types');
const emitted = path.join(root, 'release', 'sdk-types');   // vue-tsc 的输出(sdk/build.tsconfig.json 的 outDir)，合成后删除
const config = path.join(root, 'sdk', 'build.tsconfig.json');

// 包里的两个类型文件和各自的源文件(相对仓库根，不带扩展名)
const ENTRIES = [
  { file: 'index.d.ts', source: 'sdk/index' },
  { file: 'window.d.ts', source: 'src/renderer/window-api' },
] as const;

// ---------- 生成 ----------

for (const dir of [out, emitted]) fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(types, { recursive: true });
execFileSync(process.execPath, [path.join(root, 'node_modules', 'vue-tsc', 'bin', 'vue-tsc.js'), '-p', config], { stdio: 'inherit' });

// 主窗口模块的声明：运行时由程序的 import map 提供，类型从子路径 ./window 取；SDK 的入口引用该声明，安装后即生效
const WINDOW_MODULE = 'window-module.d.ts';
fs.writeFileSync(path.join(types, WINDOW_MODULE), [
  '// @konkon-lab/foxpanel-window 是 FoxPanel 主窗口提供给组件的模块，类型和 @konkon-lab/foxpanel-sdk/window 相同',
  "declare module '@konkon-lab/foxpanel-window' {",
  "  export * from '@konkon-lab/foxpanel-sdk/window';",
  '}',
  '',
].join('\n'));

// 两个入口分别合成：放在同一次调用里时，一个文件会缺少只在另一个文件里写出的导入
for (const e of ENTRIES) {
  const [text = ''] = generateDtsBundle([{ filePath: path.join(emitted, `${e.source}.d.ts`), output: { noBanner: true, inlineDeclareExternals: true } }], { preferredConfigPath: config });
  const head = e.file === 'index.d.ts' ? `/// <reference path="./${WINDOW_MODULE}" />\n` : '';
  fs.writeFileSync(path.join(types, e.file), head + text);
}
fs.rmSync(emitted, { recursive: true, force: true });

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string; dependencies: Record<string, string>; devDependencies: Record<string, string>; repository: unknown };
// package.json 的 field 里写的依赖版本；没有写时抛出异常
function versionOf(field: 'dependencies' | 'devDependencies', name: string): string {
  const version = pkg[field][name];
  if (!version) throw new Error(`package.json 的 ${field} 里没有 ${name}`);
  return version;
}
fs.writeFileSync(path.join(out, 'package.json'), `${JSON.stringify({
  name: '@konkon-lab/foxpanel-sdk',
  version: pkg.version,
  description: 'FoxPanel 组件的类型',
  keywords: ['foxpanel', 'foxpanel-sdk'],
  type: 'module',
  types: './types/index.d.ts',
  exports: {
    '.': { types: './types/index.d.ts' },
    './window': { types: './types/window.d.ts' },
  },
  files: ['types', 'README.md', 'LICENSE'],
  license: 'MIT',
  repository: pkg.repository,
  publishConfig: { access: 'public' },
  peerDependencies: { cordis: versionOf('dependencies', 'cordis'), vue: `^${versionOf('devDependencies', 'vue')}` },
  // 仅在编写主窗口组件、使用 @konkon-lab/foxpanel-window、读 ctx.state 时需要 vue
  peerDependenciesMeta: { vue: { optional: true } },
}, null, 2)}\n`);
fs.copyFileSync(path.join(root, 'docs', 'sdk.md'), path.join(out, 'README.md'));
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'));

// ---------- 核对 ----------

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2023, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'], types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true, noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true,
};

// 一个模块导出的名字，按字母排
function exportsOf(file: string): string[] {
  const p = ts.createProgram([file], OPTIONS);
  const checker = p.getTypeChecker();
  const source = p.getSourceFile(file);
  const module = source && checker.getSymbolAtLocation(source);
  if (!module) throw new Error(`${file} 不是模块`);
  return checker.getExportsOfModule(module).map(s => s.name).sort();
}

for (const e of ENTRIES) {
  const [made, wanted] = [exportsOf(path.join(types, e.file)), exportsOf(path.join(root, `${e.source}.ts`))];
  const missing = wanted.filter(name => !made.includes(name));
  const extra = made.filter(name => !wanted.includes(name));
  if (missing.length || extra.length) throw new Error(`types/${e.file} 导出的名字与 ${e.source}.ts 不一致：缺少 ${missing.join('、') || '无'}，多出 ${extra.join('、') || '无'}`);
}

// 组件源码：按包名导入类型，登记自己的远程服务和 ctx 上的服务，使用主窗口模块
const RIGHT = `
import type { MainContext, WindowContext } from '@konkon-lab/foxpanel-sdk';
import { fox, SettingControl, store, t } from '@konkon-lab/foxpanel-window';
declare module '@konkon-lab/foxpanel-sdk' {
  interface RemoteMap { notes: { state: { count: number }; calls: { add(text: string): Promise<number> } } }
  interface MainServices { notebook: { count(): number } }
}
export function main(ctx: MainContext): void {
  const count: number | undefined = ctx.relay.use('notes').state?.count ?? ctx.notebook.count();
  ctx.log(String(count ?? ctx.relay.use('keyboard').state), 'warn');
}
export function window(ctx: WindowContext): void {
  ctx.window.add(ctx.dashboard.cards, { component: SettingControl });
  void fox.openExternal('https://example.com');
  ctx.log(t('title') + String(store.settings.app.zoom));
}
`;
// 每个以 wrong 命名的声明各有一处错误：没有登记的远程服务、主窗口模块没有的名字、参数的类型不符
const WRONG = `
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { fox } from '@konkon-lab/foxpanel-window';
export const wrongName = (ctx: MainContext): unknown => ctx.relay.use('notes');
export type wrongExport = import('@konkon-lab/foxpanel-window').missing;
export const wrongArgument = (): unknown => fox.openExternal(1);
`;

// 以 text 为包内一个只在内存里的源文件做类型检查，经包名(package.json 的 exports)取类型；返回报错的行号(从 1 起)，连同类型文件自身的错误
function errorsIn(text: string): { lines: number[]; messages: string[] } {
  const file = path.join(out, 'component.ts');
  const host = ts.createCompilerHost(OPTIONS);
  const { fileExists, getSourceFile } = host;
  host.fileExists = name => path.resolve(name) === file || fileExists.call(host, name);
  host.getSourceFile = (name, target, ...rest) => (path.resolve(name) === file ? ts.createSourceFile(name, text, target) : getSourceFile.call(host, name, target, ...rest));
  const p = ts.createProgram([file], { ...OPTIONS, skipLibCheck: false }, host);
  const own = p.getSourceFiles().filter(s => !path.relative(out, path.resolve(s.fileName)).startsWith('..'));
  const found = own.flatMap(s => [...p.getSyntacticDiagnostics(s), ...p.getSemanticDiagnostics(s)]);
  return {
    lines: found.map(d => (d.file && path.resolve(d.file.fileName) === file ? d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1 : 0)),
    messages: found.map(d => `${d.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`),
  };
}

const right = errorsIn(RIGHT);
if (right.lines.length) throw new Error(`按包名使用类型的组件没有通过类型检查：\n${right.messages.join('\n')}`);
const wrong = errorsIn(WRONG);
const expected = WRONG.split('\n').flatMap((line, i) => (line.includes(' wrong') ? [i + 1] : []));
if (wrong.lines.join() !== expected.join()) throw new Error(`写错的组件应在第 ${expected.join('、')} 行报错：\n${wrong.messages.join('\n') || '没有报错'}`);
console.log(out);
