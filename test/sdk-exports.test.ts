// 组件 SDK 的公开面：sdk/index.ts 导出的名字和各张服务表的成员与 test/sdk-exports.json 的名单一致；
// 增减公开的名字时名单随之改动，差异在提交里可见。组件按包名做声明合并，能登记自己的远程服务
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(import.meta.dirname, '..');
const INDEX = path.join(ROOT, 'sdk', 'index.ts');
const TABLES = ['RemoteMap', 'PageServices', 'MainServices', 'WindowServices'] as const;

type Listed = Record<'exports' | typeof TABLES[number], string[]>;
const listed = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'sdk-exports.json'), 'utf8')) as Listed;

const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(ROOT, 'sdk', 'build.tsconfig.json'), f => ts.sys.readFile(f)).config, ts.sys, path.join(ROOT, 'sdk'));

// 以 file 为入口的类型程序；text 给出时 file 只在内存里
function program(file: string, text?: string): ts.Program {
  const host = ts.createCompilerHost(options);
  if (text !== undefined) {
    const { fileExists, getSourceFile } = host;
    host.fileExists = name => path.resolve(name) === file || fileExists.call(host, name);
    host.getSourceFile = (name, target, ...rest) => (path.resolve(name) === file ? ts.createSourceFile(name, text, target) : getSourceFile.call(host, name, target, ...rest));
  }
  return ts.createProgram([file], { ...options, paths: { '@konkon-lab/foxpanel-sdk': [INDEX] }, noEmit: true, declaration: false, emitDeclarationOnly: false }, host);
}

test('SDK 导出的名字和四张服务表的成员与名单一致，导出的都是类型', () => {
  const p = program(INDEX);
  const checker = p.getTypeChecker();
  const module = checker.getSymbolAtLocation(p.getSourceFile(INDEX) ?? assert.fail(INDEX)) ?? assert.fail('sdk/index.ts 不是模块');
  const symbols = new Map(checker.getExportsOfModule(module).map(s => [s.name, s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s] as const));
  assert.deepEqual([...symbols.keys()].sort(), listed.exports);
  assert.deepEqual([...symbols].filter(([, s]) => (s.flags & ts.SymbolFlags.Value) !== 0).map(([name]) => name), [], '导出了值');
  for (const table of TABLES) {
    const members = checker.getDeclaredTypeOfSymbol(symbols.get(table) ?? assert.fail(table)).getProperties().map(s => s.name);
    assert.deepEqual(members.sort(), listed[table], table);
  }
});

test('SDK 的入口只有 export type { … } from，sdk/ 里的其他文件均由它再导出', () => {
  const source = ts.createSourceFile(INDEX, fs.readFileSync(INDEX, 'utf8'), ts.ScriptTarget.Latest, true);
  const from = source.statements.map(s => {
    const named = ts.isExportDeclaration(s) && s.isTypeOnly && s.exportClause !== undefined && ts.isNamedExports(s.exportClause);
    return named && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : assert.fail(s.getText().slice(0, 80));
  });
  const files = fs.readdirSync(path.join(ROOT, 'sdk')).filter(name => name.endsWith('.ts') && name !== 'index.ts').map(name => `./${name}`);
  assert.deepEqual(from.filter(f => f.startsWith('./')).sort(), files.sort());
});

test('组件按包名做声明合并登记自己的远程服务：relay.use 认得新加的名字，不认识的名字报错', () => {
  const file = path.join(ROOT, 'test', 'sdk-consumer.ts');
  const p = program(file, `
import type { RelayService } from '@konkon-lab/foxpanel-sdk';
declare module '@konkon-lab/foxpanel-sdk' {
  interface RemoteMap { notes: { state: { count: number }; calls: { add(text: string): Promise<number> } } }
}
declare const relay: RelayService;
export const count: number | undefined = relay.use('notes').state?.count;
export const known = relay.use('panels').state;
export const unknown = relay.use('nothing');
`);
  const source = p.getSourceFile(file) ?? assert.fail(file);
  const found = [...p.getSyntacticDiagnostics(source), ...p.getSemanticDiagnostics(source)].map(d => source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1);
  assert.deepEqual(found, [9]);
});
