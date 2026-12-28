// 下载输入法引擎和词库的脚本(scripts/vendor-rime.ts)里不联网的部分：发布包、方案、词库记着字节数和 sha256，许可证记着 sha256，
// 仓库里 librime 的头文件与记着的 sha256 一致、从文件里取许可证。下载和核对在 fetch-verified.test.ts 里测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../scripts/fetch-verified.ts';
import { FILES, hanjaLicense, HEADERS, LIBRIME, LICENSES, luaLicense, PREDICT, PREDICT_TABLES, SOURCES } from '../scripts/vendor-rime.ts';

const SHA256 = /^[0-9a-f]{64}$/;

test('发布包、方案和词库：记着字节数和 sha256；单个文件按 40 位提交号取，保存的文件名与来源相同', () => {
  for (const [name, source] of [...Object.entries(SOURCES), ...Object.entries(FILES)]) {
    assert.ok(Number.isInteger(source.bytes) && source.bytes > 0, name);
    assert.match(source.sha256, SHA256, name);
  }
  for (const [name, { url }] of Object.entries(SOURCES)) assert.match(url, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\//, name);
  for (const [name, { url }] of Object.entries(FILES)) {
    assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[0-9a-f]{40}\//, name);
    assert.equal(path.posix.basename(url), path.posix.basename(name));
  }
  assert.equal(new Set(Object.values(FILES).map(f => f.sha256)).size, 15);
});

test('联想数据：取自发布页，登记了字节数和 sha256；两份语料的许可证均在名单里；两份联想表的文件名不同', () => {
  assert.match(PREDICT.url, /^https:\/\/github\.com\/rime\/librime-predict\/releases\/download\/[\w.-]+\/predict\.txt$/);
  assert.ok(Number.isInteger(PREDICT.bytes) && PREDICT.bytes > 0);
  assert.match(PREDICT.sha256, SHA256);
  for (const f of ['rime-essay.txt', 'rime-octagram-data.txt']) assert.ok(f in LICENSES, f);
  assert.notEqual(PREDICT_TABLES.hant, PREDICT_TABLES.hans);
});

test('许可证每个地址都记着 sha256', () => {
  for (const [name, [url, hash]] of Object.entries(LICENSES)) {
    assert.match(url, /^https:\/\/raw\.githubusercontent\.com\//, name);
    assert.match(hash, SHA256, name);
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
  assert.ok(SOURCES.librime.url.includes(`/${LIBRIME}/`));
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
