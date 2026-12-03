import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// 用仓库里的文件查用词：用麦克风说话输入文字的功能只叫「语音输入」。

const ROOT = path.resolve(import.meta.dirname, '..');

// 查的文件夹、文件类型，和不进去的文件夹(依赖、构建产物、下载的引擎和词库、覆盖率报告)
const DIRS = ['src', 'components', 'sdk', 'scripts', 'test', 'dev', 'examples', 'docs', 'changelog', '.github'];
const TEXT = /\.(?:ts|vue|json|md|yml|html|css)$/;
const SKIP = new Set(['node_modules', 'dist', 'release', 'vendor', 'coverage']);

// 这个功能不用的那个叫法，简体和繁体；用码点拼出来，这个文件里不出现它的字面
const SIMPLIFIED = String.fromCodePoint(0x542c, 0x5199);
const TRADITIONAL = String.fromCodePoint(0x807d, 0x5beb);
const BANNED = new RegExp(`${SIMPLIFIED}|${TRADITIONAL}`);

// 目录下要查的全部文本文件
function texts(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : texts(file);
    return TEXT.test(e.name) ? [file] : [];
  });
}

// 文件里出现那个叫法的各行，写成「路径:行号」
function hits(file: string): string[] {
  const rel = path.relative(ROOT, file).replaceAll('\\', '/');
  return fs.readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (BANNED.test(line) ? [`${rel}:${i + 1}`] : []));
}

test('用词：查得出简体和繁体两种写法，「语音输入」不算', () => {
  assert.match(SIMPLIFIED, BANNED);
  assert.match(TRADITIONAL, BANNED);
  assert.match(`// 开始${SIMPLIFIED}`, BANNED);
  assert.match(`開始${TRADITIONAL}`, BANNED);
  for (const fine of ['语音输入', '語音輸入', '识别结果', 'dictation']) assert.doesNotMatch(fine, BANNED);
});

test('用词：仓库的文本文件里这个功能只叫「语音输入」，没有另一个叫法的简体和繁体写法', () => {
  const files = DIRS.map(d => path.join(ROOT, d)).filter(d => fs.existsSync(d)).flatMap(texts);
  assert.ok(files.length > 400);
  assert.ok(files.includes(path.join(ROOT, 'test', 'wording.test.ts')));
  assert.deepEqual(files.flatMap(hits), []);
});
