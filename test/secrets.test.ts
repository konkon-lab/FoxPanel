import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { maskSecret, SecretStore, type Cipher } from '../src/main/components/secrets.ts';

// 测试用的可逆"加密"
const cipher: Cipher = {
  encrypt: t => Promise.resolve(Buffer.from([...t].reverse().join('')).toString('base64')),
  decrypt: s => Promise.resolve([...Buffer.from(s, 'base64').toString()].reverse().join('')),
};

const open = (file: string): SecretStore => new SecretStore(file, cipher, text => assert.fail(text));

// 加密并保存一个值
const put = async (store: SecretStore, id: string, key: string, value: string): Promise<void> => store.set(id, key, await store.seal(value));

test('secret：只存加密后的值，能解回来；清除、卸载组件时删掉，重新读文件后还在', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-secret-'));
  const file = path.join(dir, 'secrets.json');
  const store = open(file);
  await put(store, 'a.tts', 'apiKey', 'sk-123');
  await put(store, 'a.tts', 'other', 'x');
  await put(store, 'b.asr', 'apiKey', 'sk-456');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-123'));
  assert.equal(await store.get('a.tts', 'apiKey'), 'sk-123');
  assert.ok(open(file).has('b.asr', 'apiKey'));
  await put(store, 'a.tts', 'other', '');
  assert.ok(!store.has('a.tts', 'other'));
  store.removeAll('a.tts');
  assert.ok(!store.has('a.tts', 'apiKey'));
  assert.equal(await store.get('a.tts', 'apiKey'), '');
  assert.ok(store.has('b.asr', 'apiKey'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('secret 预览：显示前 4 位和后 2 位，过短时全部遮盖；仅保存在内存中，重新加载后需解密一次才可用', async () => {
  assert.equal(maskSecret('sk-3f8a1c0e9b7d4a26b5e1'), 'sk-3••••••e1');
  assert.equal(maskSecret('abc123'), '••••••');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-secret-'));
  const file = path.join(dir, 'secrets.json');
  const store = open(file);
  await put(store, 'a.tts', 'apiKey', 'sk-abcdefgh12');
  assert.equal(store.hint('a.tts', 'apiKey'), 'sk-a••••••12');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-a'));
  const again = open(file);
  assert.equal(again.hint('a.tts', 'apiKey'), '');
  await again.warm();
  assert.equal(again.hint('a.tts', 'apiKey'), 'sk-a••••••12');
  await put(again, 'a.tts', 'apiKey', '');
  assert.equal(again.hint('a.tts', 'apiKey'), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('secret 预览：启动解密期间保存了新值的显示新值的预览，已清除、已卸载的没有预览，未改动的仍算出', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'secrets.json');
  const saved = open(file);
  const ids = ['a.changed', 'a.cleared', 'a.removed', 'a.same'];
  for (const id of ids) await put(saved, id, 'apiKey', `sk-old-${id}-12`);
  // 每次解密都停在 gate，期间改动其中三个
  let release = (): void => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const store = new SecretStore(file, { ...cipher, decrypt: s => gate.then(() => cipher.decrypt(s)) }, text => assert.fail(text));
  const warmed = store.warm();
  await put(store, 'a.changed', 'apiKey', 'new-value-99');
  await put(store, 'a.cleared', 'apiKey', '');
  store.removeAll('a.removed');
  release();
  await warmed;
  assert.deepEqual(ids.map(id => store.hint(id, 'apiKey')), ['new-••••••99', '', '', 'sk-o••••••12']);
});

test('secret 写入文件失败：保存、清除、卸载均抛出异常，已有的值和预览不变', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'secrets.json');
  const store = open(file);
  await put(store, 'a.tts', 'apiKey', 'sk-abcdefgh12');
  const saved = fs.readFileSync(file, 'utf8');

  const write = t.mock.method(fs, 'writeFileSync', () => { throw new Error('ENOSPC'); });
  await assert.rejects(put(store, 'a.tts', 'apiKey', 'sk-new-value-99'), /ENOSPC/);
  await assert.rejects(put(store, 'a.tts', 'other', 'sk-new-value-99'), /ENOSPC/);
  await assert.rejects(put(store, 'a.tts', 'apiKey', ''), /ENOSPC/);
  assert.throws(() => store.removeAll('a.tts'), /ENOSPC/);
  assert.equal(await store.get('a.tts', 'apiKey'), 'sk-abcdefgh12');
  assert.deepEqual([store.hint('a.tts', 'apiKey'), store.has('a.tts', 'other'), store.hint('a.tts', 'other')], ['sk-a••••••12', false, '']);
  write.mock.restore();
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
});
