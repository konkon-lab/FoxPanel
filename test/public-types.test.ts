// 组件看得到的类型的位置(src/shared/public/)：只以该文件夹为根的程序能通过类型检查，且不含文件夹外的源文件，
// 此时四张服务表只有宿主给的各项；文件夹里的值只有定义取值的 as const 数组
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC = path.join(ROOT, 'src', 'shared', 'public');
const FILES = fs.readdirSync(PUBLIC).map(name => path.join(PUBLIC, name));
const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(ROOT, 'sdk', 'build.tsconfig.json'), f => ts.sys.readFile(f)).config, ts.sys, path.join(ROOT, 'sdk'));

const rel = (file: string): string => path.relative(ROOT, file).split(path.sep).join('/');

const program = ts.createProgram(FILES, { ...options, noEmit: true, declaration: false, emitDeclarationOnly: false });

test('只含公开类型的程序没有类型错误，源文件均在 src/shared/public/', () => {
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
  const sources = program.getSourceFiles().filter(f => !f.isDeclarationFile).map(f => rel(f.fileName)).sort();
  assert.deepEqual(sources, FILES.map(rel).sort());
});

// 四张服务表：所在的文件，和由 sdk/ 里各约定并入的名字(RemoteMap 的全部由约定并入)
const TABLES: Record<string, [file: string, merged: string[] | 'all']> = {
  RemoteMap: ['services.ts', 'all'],
  PageServices: ['page.ts', ['kb', 'keys']],
  MainServices: ['main.ts', ['osc', 'usage']],
  WindowServices: ['window.ts', ['components', 'dashboard', 'market', 'settings', 'usage']],
};

test('只含公开类型时四张服务表只有宿主给的各项：等于 SDK 的名单减去各约定并入的', () => {
  const listed = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'sdk-exports.json'), 'utf8')) as Record<string, string[]>;
  const checker = program.getTypeChecker();
  for (const [table, [file, merged]] of Object.entries(TABLES)) {
    const module = checker.getSymbolAtLocation(program.getSourceFile(path.join(PUBLIC, file)) ?? assert.fail(file)) ?? assert.fail(file);
    const symbol = checker.getExportsOfModule(module).find(s => s.name === table) ?? assert.fail(table);
    const all = listed[table] ?? assert.fail(table);
    if (merged !== 'all') for (const name of merged) assert.ok(all.includes(name), `${table} 的名单里没有 ${name}`);
    assert.deepEqual(checker.getDeclaredTypeOfSymbol(symbol).getProperties().map(s => s.name).sort(), all.filter(name => merged !== 'all' && !merged.includes(name)), table);
  }
});

// 一条顶层语句是否允许：类型的导入、interface、type、以 as const 数组定义取值的常量
function allowed(s: ts.Statement): boolean {
  if (ts.isImportDeclaration(s)) return s.importClause?.isTypeOnly === true;
  if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) return true;
  return ts.isVariableStatement(s) && s.declarationList.declarations.every(d => d.initializer !== undefined && ts.isAsExpression(d.initializer)
    && d.initializer.type.getText() === 'const' && ts.isArrayLiteralExpression(d.initializer.expression));
}

test('公开类型的文件里只有类型和 as const 数组', () => {
  const other = FILES.flatMap(file => {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    return source.statements.filter(s => !allowed(s)).map(s => `${rel(file)}: ${s.getText().slice(0, 80)}`);
  });
  assert.deepEqual(other, []);
});
