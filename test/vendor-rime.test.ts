// 下载输入法引擎和词库的脚本(scripts/vendor-rime.ts)里不联网的部分：sha256 的核对、每个地址都记着 sha256、
// 仓库里 librime 的头文件与记着的 sha256 一致、从文件里取许可证。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchVerified, requestOf, sha256, verify } from '../scripts/fetch-verified.ts';
import { hanjaLicense, HEADERS, LIBRIME, LICENSES, luaLicense, SOURCES } from '../scripts/vendor-rime.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test('sha256：内容对得上通过；对不上抛出异常，带地址、记下的和下载到的', () => {
  const data = bytes('abc');
  const want = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(sha256(data), want);
  verify('https://example.invalid/a', data, want);
  assert.throws(() => verify('https://example.invalid/a', bytes('abd'), want), (e: unknown) => {
    const text = String(e);
    return text.includes('https://example.invalid/a') && text.includes(want) && text.includes(sha256(bytes('abd')));
  });
});

test('取一个小文件：下载到的核对过才写下；已经在、对得上的不再下载；对不上的不写文件', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-fetch-verified-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'licenses', 'a.txt');
  const want = sha256(bytes('abc'));
  let asked = 0;
  const get = (async () => {
    asked++;
    return new Response('abc');
  }) as typeof fetch;
  assert.equal(await fetchVerified('https://example.invalid/a', file, want, get), true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'abc');
  assert.equal(await fetchVerified('https://example.invalid/a', file, want, get), false);
  assert.equal(asked, 1);
  const other = path.join(dir, 'b.txt');
  await assert.rejects(fetchVerified('https://example.invalid/b', other, sha256(bytes('abd')), get), /sha256 不一致/);
  await assert.rejects(fetchVerified('https://example.invalid/b', other, want, (async () => new Response(null, { status: 404 })) as typeof fetch), { message: '下载失败：https://example.invalid/b(http 404)' });
  assert.equal(fs.existsSync(other), false);
});

test('GitHub 仓库里的文件：有令牌时经接口取并带令牌；没有令牌时原样请求；其他地址不带令牌', () => {
  const raw = 'https://raw.githubusercontent.com/rime/librime/1.17.0/src/rime_api.h';
  assert.deepEqual(requestOf(raw, 'x'), {
    url: 'https://api.github.com/repos/rime/librime/contents/src/rime_api.h?ref=1.17.0',
    headers: { accept: 'application/vnd.github.raw+json', authorization: 'Bearer x' },
  });
  assert.deepEqual(requestOf(raw, ''), { url: raw, headers: {} });
  for (const url of [SOURCES.librime[0], 'https://example.invalid/raw.githubusercontent.com/a/b/c/d', 'https://raw.githubusercontent.com.example.invalid/a/b/c/d']) {
    assert.deepEqual(requestOf(url, 'x'), { url, headers: {} });
  }
});

test('发布包和许可证每个地址都记着 sha256', () => {
  const entries = [...Object.entries(SOURCES), ...Object.entries(LICENSES)];
  assert.ok(entries.length >= 3 + 8);
  for (const [name, [url, hash]] of entries) {
    assert.match(url, /^https:\/\/(github\.com|raw\.githubusercontent\.com)\//, name);
    assert.match(hash, /^[0-9a-f]{64}$/, name);
  }
  // 许可证是 LGPL-3.0 的数据要同时带 GPL 第 3 版全文
  assert.ok('GPL-3.0.txt' in LICENSES);
  // rime.dll 里静态带着的插件和库
  for (const f of ['librime-lua.txt', 'librime-predict.txt', 'glog.txt', 'leveldb.txt', 'marisa-trie.txt', 'yaml-cpp.txt', 'Boost.txt']) assert.ok(f in LICENSES, f);
});

test('librime 的头文件和许可证：地址指向所用版本的标签，仓库里的文件与记着的 sha256 一致', () => {
  const dir = path.resolve(import.meta.dirname, '..', 'vendor', 'librime');
  assert.deepEqual(fs.readdirSync(dir).sort(), Object.keys(HEADERS).sort());
  for (const [name, [url, hash]] of Object.entries(HEADERS)) {
    assert.ok(url.startsWith(`https://raw.githubusercontent.com/rime/librime/${LIBRIME}/`), name);
    assert.equal(path.posix.basename(url), name);
    assert.equal(sha256(fs.readFileSync(path.join(dir, name))), hash, name);
  }
  // rime.dll 取自同一个版本的发布包
  assert.ok(SOURCES.librime[0].includes(`/${LIBRIME}/`));
});

test('hanja.txt 开头的 # 注释取成许可证，不带行首的 # 和一个空格', () => {
  assert.equal(hanjaLicense('# Copyright (c) X\n#\n#  indented\n가:家:\n# later\n'), 'Copyright (c) X\n\n indented\n');
  assert.equal(hanjaLicense('가:家:\n'), '\n');
});

test('lua.h 末尾星号框起来的注释取成 Lua 的许可证；没有时报错', () => {
  const header = [
    '/******************************************************************************',
    '* an earlier block',
    '******************************************************************************/',
    '#define LUA_VERSION "5.4"',
    '/******************************************************************************',
    '* Copyright (C) 1994-2025 Lua.org, PUC-Rio.',
    '*',
    '* Permission is hereby granted',
    '******************************************************************************/',
    '',
    '#endif',
    '',
  ].join('\r\n');
  assert.equal(luaLicense(header), 'Copyright (C) 1994-2025 Lua.org, PUC-Rio.\n\nPermission is hereby granted\n');
  assert.throws(() => luaLicense('#define LUA_VERSION "5.4"\n/* short */\n'), /lua\.h/);
});
