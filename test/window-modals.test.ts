import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const DIRS = ['components', 'src/renderer', 'dev', 'examples'];

// 各目录下的 .vue 文件(不进 node_modules)
function vueFiles(): string[] {
  return DIRS.flatMap(dir => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter(f => f.endsWith('.vue') && !f.split(/[\\/]/).includes('node_modules'))
    .map(f => join(ROOT, dir, f)));
}

// 一个文件里每个 <n-modal> 内第一个元素的标签名(跳过注释)
function modalChildren(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/<(?:n-modal|NModal)\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    const rest = source.slice((m.index ?? 0) + m[0].length).replace(/^(\s|<!--[\s\S]*?-->)*/, '');
    out.push(/^<([\w-]+)/.exec(rest)?.[1] ?? '');
  }
  return out;
}

// naive-ui 弹窗的焦点锁只把哨兵后面的第一个 div 当成弹窗内容，别的标签做根时里面的输入框得不到焦点
test('弹窗：<n-modal> 里的第一个元素是 div', () => {
  const files = vueFiles();
  const bad = files.flatMap(f => modalChildren(readFileSync(f, 'utf8')).filter(tag => tag !== 'div').map(tag => `${relative(ROOT, f)}：<${tag}>`));
  assert.deepEqual(bad, []);
  assert.ok(files.some(f => modalChildren(readFileSync(f, 'utf8')).length > 0), '一个弹窗都没找到');
});
