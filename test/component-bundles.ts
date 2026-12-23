// 测试的辅助模块：仓库里的组件各有哪些入口，在内存里打包一个入口，得到它实际带的代码；从代码里取远程服务的调用处。

import { build, transformSync, type Metafile, type Plugin } from 'esbuild';
import ts from 'typescript';
import { compileScript, parse } from 'vue/compiler-sfc';
import fs from 'node:fs';
import path from 'node:path';
import { componentSources } from '../scripts/pack-component.ts';
import { readManifest } from '../src/main/components/package.ts';
import { ENTRY_NAMES, entryFile, LISTED_ENTRIES, type EntryName } from '../src/shared/entries.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

// 一个组件：源文件夹、清单、各入口的源文件
export interface ComponentCode {
  dir: string;
  manifest: Manifest;
  entries: Map<EntryName, string>;
}

// 预装组件、开发用的组件和示例，组合包里的各组件也算。入口的源文件是 src/<名字>.ts；没有 src/ 的(示例)是清单指向的文件
export function componentCodes(groups: readonly string[] = ['components', 'dev', 'examples']): ComponentCode[] {
  return groups.flatMap(group => [...componentSources(path.join(ROOT, group)).values()]).map(({ dir }) => {
    const r = readManifest(dir);
    if (!r.ok) throw new Error(`${dir}：${r.errors.join('；')}`);
    const files: [EntryName, string | undefined][] = fs.existsSync(path.join(dir, 'src'))
      ? ENTRY_NAMES.map(name => [name, `src/${name}.ts`])
      : LISTED_ENTRIES.map(name => [name, entryFile(r.manifest, name)]);
    const entries = files.flatMap(([name, file]): [EntryName, string][] => (file !== undefined && fs.existsSync(path.join(dir, file)) ? [[name, path.join(dir, file)]] : []));
    return { dir, manifest: r.manifest, entries: new Map(entries) };
  });
}

// .vue 编译为模块：脚本与模板合并为一个组件，忽略样式
const vueFiles: Plugin = {
  name: 'vue-files',
  setup(b) {
    b.onLoad({ filter: /\.vue$/ }, ({ path: filename }) => {
      const { descriptor } = parse(fs.readFileSync(filename, 'utf8'), { filename });
      const { content } = compileScript(descriptor, { id: filename, inlineTemplate: true });
      return { contents: transformSync(content, { loader: 'ts' }).code, loader: 'js' };
    });
  },
};

// 打包一个入口，不写文件。external 是留在外面的模块，不给时全部 npm 包(含宿主提供的 @konkon-lab/ 模块)都留在外面
export async function bundleEntry(file: string, external?: readonly string[]): Promise<{ text: string; meta: Metafile }> {
  const result = await build({
    entryPoints: [file],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'node',
    target: 'es2023',
    charset: 'utf8',
    logLevel: 'silent',
    tsconfigRaw: {},   // 不按 tsconfig 的 paths 解析
    loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty' },
    plugins: [vueFiles],
    ...(external ? { external: [...external] } : { packages: 'external' }),
  });
  return { text: result.outputFiles[0]?.text ?? '', meta: result.metafile };
}

const RELAY_METHODS = ['use', 'every', 'serve'] as const;

// 代码里一处取远程服务把手的调用
export interface RelayCall {
  how: typeof RELAY_METHODS[number];
  name: string;
}

// node 是 relay 这个词：它属于 <表达式>.relay.use / every / serve('名字', …) 时给出这处调用
function relayCallOf(node: ts.Node): RelayCall | undefined {
  const relay = node.parent;
  const method = relay.parent;
  if (!ts.isPropertyAccessExpression(relay) || relay.name !== node || !ts.isPropertyAccessExpression(method) || method.expression !== relay) return undefined;
  const how = RELAY_METHODS.find(m => m === method.name.text);
  const call = method.parent;
  if (!how || !ts.isCallExpression(call) || call.expression !== method) return undefined;
  const [name] = call.arguments;
  return name && ts.isStringLiteralLike(name) ? { how, name: name.text } : undefined;
}

// 打包后的代码里取远程服务把手的调用。名字不是字面量、relay 另存到变量、解构等核对不了的写法记进 odd，各附一小段代码
export function relayCalls(text: string): { calls: RelayCall[]; odd: string[] } {
  const calls: RelayCall[] = [];
  const odd: string[] = [];
  const visit = (node: ts.Node): void => {
    const named = ts.isIdentifier(node) && node.text === 'relay';
    const quoted = ts.isStringLiteralLike(node) && node.text === 'relay' && ts.isElementAccessExpression(node.parent);
    if (named || quoted) {
      const call = relayCallOf(node);
      if (call) calls.push(call);
      else odd.push(text.slice(Math.max(0, node.getStart() - 30), node.getEnd() + 30));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('entry.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  return { calls, odd };
}
