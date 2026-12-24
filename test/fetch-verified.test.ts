// 构建脚本共用的下载、核对、解压和清理(scripts/fetch-verified.ts)。下载用假的 fetch，文件写在临时目录。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PART } from '../components/_shared/download.ts';
import { extract, fetchResumable, fetchVerified, listed, matches, removeStrays, requestOf, runScript, sha256, strays, verify, type RemoteFile } from '../scripts/fetch-verified.ts';
import { systemProgram } from '../src/main/paths.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function temp(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-fetch-verified-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// 在 dir 下写几个文件，内容是 text
function put(dir: string, files: readonly string[], text = 'x'): void {
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
}

// 总是返回 text 的 fetch，记录每次请求的 range(从头请求时为 null)
function serving(text: string): { get: typeof fetch; ranges: (string | null)[] } {
  const ranges: (string | null)[] = [];
  const get: typeof fetch = (_url, init) => {
    const range = new Headers(init?.headers).get('range');
    ranges.push(range);
    const from = Number(/^bytes=(\d+)-$/.exec(range ?? '')?.[1] ?? 0);
    const headers = { 'content-range': `bytes ${from}-${text.length - 1}/${text.length}` };
    return Promise.resolve(range === null ? new Response(text) : new Response(text.slice(from), { status: 206, headers }));
  };
  return { get, ranges };
}

test('sha256：内容一致时通过；不一致时抛出异常，附带来源、预期的和实际的', () => {
  const data = bytes('abc');
  const want = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(sha256(data), want);
  verify('https://example.invalid/a', data, want);
  assert.throws(() => verify('https://example.invalid/a', bytes('abd'), want), (e: unknown) => {
    const text = String(e);
    return text.includes('https://example.invalid/a') && text.includes(want) && text.includes(sha256(bytes('abd')));
  });
});

test('GitHub 仓库里的文件：有令牌时经接口取并带令牌；没有令牌时原样请求；其他地址不带令牌', () => {
  const raw = 'https://raw.githubusercontent.com/rime/librime/1.17.0/src/rime_api.h';
  assert.deepEqual(requestOf(raw, 'x'), {
    url: 'https://api.github.com/repos/rime/librime/contents/src/rime_api.h?ref=1.17.0',
    headers: { accept: 'application/vnd.github.raw+json', authorization: 'Bearer x' },
  });
  assert.deepEqual(requestOf(raw, ''), { url: raw, headers: {} });
  for (const url of ['https://github.com/rime/librime/releases/download/1.17.0/a.7z', 'https://example.invalid/raw.githubusercontent.com/a/b/c/d', 'https://raw.githubusercontent.com.example.invalid/a/b/c/d']) {
    assert.deepEqual(requestOf(url, 'x'), { url, headers: {} });
  }
});

test('环境变量中有令牌：小文件和大文件从 GitHub 仓库下载时均带上，续传的位置一并发出', async t => {
  const token = process.env['GITHUB_TOKEN'];
  t.after(() => { if (token === undefined) delete process.env['GITHUB_TOKEN']; else process.env['GITHUB_TOKEN'] = token; });
  process.env['GITHUB_TOKEN'] = 'x';
  const dir = temp(t);
  const { get } = serving('abcdef');
  const asked: [string, string | null, string | null][] = [];
  const noted: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    asked.push([String(url), headers.get('authorization'), headers.get('range')]);
    return get(url, init);
  };
  const url = 'https://raw.githubusercontent.com/a/b/c/d.txt';
  const api = 'https://api.github.com/repos/a/b/contents/d.txt?ref=c';
  await fetchVerified(url, path.join(dir, 'small.txt'), sha256('abcdef'), noted);
  fs.writeFileSync(path.join(dir, `large.txt${PART}`), 'abc');
  await fetchResumable({ url, bytes: 6, sha256: sha256('abcdef') }, path.join(dir, 'large.txt'), noted);
  assert.deepEqual(asked, [[api, 'Bearer x', null], [api, 'Bearer x', 'bytes=3-']]);
  assert.equal(fs.readFileSync(path.join(dir, 'large.txt'), 'utf8'), 'abcdef');
});

test('文件与 sha256 是否匹配：文件不存在、内容不同均为否', t => {
  const dir = temp(t);
  const file = path.join(dir, 'a.txt');
  assert.equal(matches(file, sha256('abc')), false);
  fs.writeFileSync(file, 'abd');
  assert.equal(matches(file, sha256('abc')), false);
  fs.writeFileSync(file, 'abc');
  assert.equal(matches(file, sha256('abc')), true);
});

test('下载小文件：核对一致后才写入；已存在且一致的不重复下载；不一致的不写文件', async t => {
  const dir = temp(t);
  const file = path.join(dir, 'licenses', 'a.txt');
  const want = sha256('abc');
  const { get, ranges } = serving('abc');
  assert.equal(await fetchVerified('https://example.invalid/a', file, want, get), true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'abc');
  assert.equal(await fetchVerified('https://example.invalid/a', file, want, get), false);
  assert.equal(ranges.length, 1);
  const other = path.join(dir, 'b.txt');
  await assert.rejects(fetchVerified('https://example.invalid/b', other, sha256('abd'), get), /sha256 不一致/);
  await assert.rejects(fetchVerified('https://example.invalid/b', other, want, (() => Promise.resolve(new Response(null, { status: 404 })))), { message: '下载失败：https://example.invalid/b(http 404)' });
  assert.equal(fs.existsSync(other), false);
});

test('下载大文件：已存在且一致的不重复下载；内容不同的重新下载；未下载完的部分续传；内容不符时抛出异常', async t => {
  t.mock.method(console, 'log', () => {});
  const file = path.join(temp(t), 'cache', 'a.zip');
  const source: RemoteFile = { url: 'https://example.invalid/a.zip', bytes: 6, sha256: sha256('abcdef') };
  const { get, ranges } = serving('abcdef');
  await fetchResumable(source, file, get);
  assert.equal(fs.readFileSync(file, 'utf8'), 'abcdef');
  await fetchResumable(source, file, get);
  assert.deepEqual(ranges, [null]);

  fs.writeFileSync(file, 'abcdeX');
  await fetchResumable(source, file, get);
  assert.equal(fs.readFileSync(file, 'utf8'), 'abcdef');
  assert.deepEqual(ranges, [null, null]);

  fs.rmSync(file);
  fs.writeFileSync(`${file}${PART}`, 'abc');
  await fetchResumable(source, file, get);
  assert.equal(fs.readFileSync(file, 'utf8'), 'abcdef');
  assert.deepEqual(ranges, [null, null, 'bytes=3-']);

  const other = path.join(path.dirname(file), 'b.zip');
  await assert.rejects(fetchResumable({ ...source, sha256: sha256('other') }, other, get), /sha256 校验不一致/);
  assert.equal(fs.existsSync(other), false);
});

test('解压：目标文件夹不存在时建立；给出文件名时只解出这些', t => {
  const dir = temp(t);
  const from = path.join(dir, 'from');
  put(from, ['a.txt', 'sub/b.txt', 'c.txt']);
  const zip = path.join(dir, 'a.zip');
  execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', from, 'a.txt', 'sub', 'c.txt']);
  extract(zip, path.join(dir, 'all'));
  assert.deepEqual(listed(path.join(dir, 'all')), ['a.txt', 'c.txt', 'sub/b.txt']);
  extract(zip, path.join(dir, 'some'), ['sub/b.txt']);
  assert.deepEqual(listed(path.join(dir, 'some')), ['sub/b.txt']);
});

test('名单以外的文件：不在名单里的都算，只差大小写的不算；清理时只删除这些', t => {
  const log = t.mock.method(console, 'log', () => {});
  const dir = temp(t);
  put(dir, ['onnxruntime.dll', 'ONNXRUNTIME.PDB', 'dict/a.txt', 'dict/old.txt', 'notice.txt', 'onnxruntime.dll.part']);
  const names = ['onnxruntime.dll', 'dict/A.txt', 'NOTICE.txt'];
  const extra = ['ONNXRUNTIME.PDB', 'dict/old.txt', 'onnxruntime.dll.part'];
  assert.deepEqual(strays(dir, names), extra);
  removeStrays(dir, names);
  assert.deepEqual(listed(dir), ['dict/a.txt', 'notice.txt', 'onnxruntime.dll']);
  assert.deepEqual(log.mock.calls.map(c => String(c.arguments[0])), extra.map(f => `已删除 ${f}`));
});

test('以脚本方式运行：执行入口，失败时只输出一行原因、退出码为 1；被导入时不执行', async t => {
  const script = path.join(temp(t), 'script.ts');
  const run = (body: string): { status: number | null; out: string; err: string } => {
    fs.writeFileSync(script, `import { runScript } from ${JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, '..', 'scripts', 'fetch-verified.ts')).href)};\nawait runScript(import.meta.filename, async () => { ${body} });\n`);
    const r = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  assert.deepEqual(run("console.log('done');"), { status: 0, out: 'done\n', err: '' });
  assert.deepEqual(run("throw new Error('no network');"), { status: 1, out: '', err: 'no network\n' });
  await runScript(path.join(import.meta.dirname, 'other.ts'), () => Promise.reject(new Error('不应执行')));
});
