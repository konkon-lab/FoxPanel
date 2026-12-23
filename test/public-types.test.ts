// 组件看得到的类型的位置(src/shared/public/)：只以该文件夹为根的程序能通过类型检查，且不含文件夹外的源文件；
// 文件夹里的值只有定义取值的 as const 数组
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

test('只含公开类型的程序没有类型错误，源文件均在 src/shared/public/', () => {
  const program = ts.createProgram(FILES, { ...options, noEmit: true, declaration: false, emitDeclarationOnly: false });
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
  const sources = program.getSourceFiles().filter(f => !f.isDeclarationFile).map(f => rel(f.fileName)).sort();
  assert.deepEqual(sources, FILES.map(rel).sort());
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
