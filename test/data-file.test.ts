// 数据文件夹里整份读写的文件(src/shared/data-file.ts)，和用到它的密钥、组件数据：无法读取时保留副本，写入经临时文件替换。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SecretStore, type Cipher } from '../src/main/components/secrets.ts';
import { ComponentStorage } from '../src/main/components/storage.ts';
import { readDataFile, replaceFile } from '../src/shared/data-file.ts';

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-data-file-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// 截断的 JSON：写到一半的文件
const CUT = '{"yanuo.a/apiKey":"c2VjcmV0';

test('读数据文件：文件不存在时为空且不记日志；内容是对象时原样给出，不留副本', t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'a.json');
  const unexpected = (): never => assert.fail('不应记日志');
  assert.deepEqual(readDataFile(file, unexpected), { data: {}, bad: false });
  fs.writeFileSync(file, '{"a":1}');
  assert.deepEqual(readDataFile(file, unexpected), { data: { a: 1 }, bad: false });
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);
});

test('读数据文件：不是 JSON、内容不是对象时另存一份 .bad 并记一行警告，原文件不变；日志里没有文件内容', t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'a.json');
  for (const text of [CUT, '', '\0\0\0\0', 'null', '5', '[1]']) {
    fs.writeFileSync(file, text);
    const logged: [string, string][] = [];
    assert.deepEqual(readDataFile(file, (line, level) => logged.push([line, level])), { data: {}, bad: true });
    assert.deepEqual([fs.readFileSync(file, 'utf8'), fs.readFileSync(`${file}.bad`, 'utf8')], [text, text]);
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.[1], 'warn');
    assert.ok(logged[0]?.[0].includes(`${file}.bad`));
    assert.doesNotMatch(logged[0]?.[0] ?? '', /apiKey|c2Vj/);
  }
});

test('读数据文件：读取本身出错、也无法另存时，记一行写明没有副本的警告', t => {
  const dir = tempDir(t);
  // 同名的文件夹：读取和复制都失败
  const file = path.join(dir, 'a.json');
  fs.mkdirSync(file);
  const logged: string[] = [];
  assert.deepEqual(readDataFile(file, line => logged.push(line)), { data: {}, bad: true });
  assert.equal(logged.length, 1);
  assert.match(logged[0] ?? '', /no copy could be kept/);
});

test('写数据文件：替换已有内容，不留临时文件；所在文件夹不存在时抛出异常；无法写入时原文件不变', t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'a.json');
  replaceFile(file, 'one');
  replaceFile(file, 'two');
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);
  assert.throws(() => replaceFile(path.join(dir, 'none', 'a.json'), 'x'), { code: 'ENOENT' });
  // 临时文件写到一半出错(磁盘已满)：原文件保持完整
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target: string, text: string) => {
    write(target, text.slice(0, 1));
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  assert.throws(() => replaceFile(file, 'three'), { code: 'ENOSPC' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);
});

test('密钥文件无法读取：按没有密钥处理，之后保存新密钥时原文件的副本仍在', async t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'secrets.json');
  const cipher: Cipher = { encrypt: text => Promise.resolve(text), decrypt: stored => Promise.resolve(stored) };
  fs.writeFileSync(file, CUT);
  const logged: unknown[] = [];
  const store = new SecretStore(file, cipher, (_text, level) => logged.push(level));
  assert.deepEqual(logged, ['warn']);
  assert.equal(store.has('yanuo.a', 'apiKey'), false);
  store.set('yanuo.b', 'apiKey', await store.seal('x'));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'yanuo.b/apiKey': 'x' });
  assert.equal(fs.readFileSync(`${file}.bad`, 'utf8'), CUT);
});

test('组件数据无法读取：警告记在该组件名下，之后写入时原文件的副本仍在；卸载时副本一并删除', t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'a.b.json');
  fs.writeFileSync(file, CUT);
  const logged: unknown[] = [];
  const storage = new ComponentStorage(dir, (_text, level, source) => logged.push([level, source]));
  assert.equal(storage.call('a.b', { op: 'get', key: 'k' }), null);
  storage.call('a.b', { op: 'set', key: 'k', value: 1 });
  assert.deepEqual(logged, [['warn', 'a.b']]);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), fs.readFileSync(`${file}.bad`, 'utf8')], ['{"k":1}', CUT]);
  storage.removeAll('a.b');
  assert.deepEqual(fs.readdirSync(dir), []);
});
