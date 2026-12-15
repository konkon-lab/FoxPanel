// 本地的识别服务(components/asr-local)：模型表和设置的收窄、最近音频的保留。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { History } from '../components/asr-local/src/history.ts';
import { allFiles, filesOf, LARGE, LARGE_TOKENIZER, missingFiles, STREAMING, threadsOf, tierOf, VAD, vendorPath, WHOLE } from '../components/asr-local/src/models.ts';

test('模型表：即时档只要流式模型，高精度档再加整句模型和断句模型，最高精度档加的是大的整句模型和断句模型；路径互不相同，sha256 和字节数都写着', () => {
  assert.deepEqual(filesOf('instant'), Object.values(STREAMING));
  assert.deepEqual(filesOf('accurate'), [...Object.values(STREAMING), ...Object.values(WHOLE), ...Object.values(VAD)]);
  assert.deepEqual(filesOf('best'), [...Object.values(STREAMING), ...Object.values(LARGE), ...Object.values(VAD)]);
  const all = allFiles();
  assert.equal(all.length, Object.keys(STREAMING).length + Object.keys(WHOLE).length + Object.keys(LARGE).length + Object.keys(VAD).length);
  assert.equal(new Set(all.map(f => f.path)).size, all.length);
  // 分词器的三个文件都在交给原生库的那个文件夹里
  for (const f of [LARGE.merges, LARGE.tokenizer, LARGE.vocab]) assert.equal(path.posix.dirname(f.path), LARGE_TOKENIZER);
  for (const f of all) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/, f.path);
    assert.match(f.revision, /^[0-9a-f]{40}$/, f.path);
    assert.ok(Number.isInteger(f.bytes) && f.bytes > 0, f.path);
    assert.ok(!f.path.includes('..') && !path.isAbsolute(f.path), f.path);
  }
});

test('缺失的模型文件：不存在或字节数不符的均视为缺失', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-asr-local-'));
  assert.deepEqual(missingFiles(dir, 'instant'), filesOf('instant'));
  const tokens = STREAMING.tokens;
  fs.mkdirSync(path.dirname(vendorPath(dir, tokens)), { recursive: true });
  fs.writeFileSync(vendorPath(dir, tokens), Buffer.alloc(tokens.bytes - 1));
  assert.ok(missingFiles(dir, 'instant').includes(tokens));
  fs.writeFileSync(vendorPath(dir, tokens), Buffer.alloc(tokens.bytes));
  assert.deepEqual(missingFiles(dir, 'instant'), filesOf('instant').filter(f => f !== tokens));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('设置的收窄：档位不认识的按即时，线程数不是 1–4 的整数时按 2', () => {
  assert.deepEqual([tierOf('accurate'), tierOf('best'), tierOf('instant'), tierOf('x'), tierOf(undefined)], ['accurate', 'best', 'instant', 'instant', 'instant']);
  assert.deepEqual([1, 4, 0, 5, 2.5, '3', undefined].map(threadsOf), [1, 4, 2, 2, 2, 2, 2]);
});

test('最近的音频：按自开始起的位置取一段；仅保留最近的数据，整段均在保留范围内时才能取得，否则为 null；重置后重新计数', () => {
  const h = new History(5);
  h.push(Float32Array.of(1, 2, 3));
  assert.deepEqual([...(h.slice(1, 3) ?? [])], [2, 3]);
  assert.deepEqual([...(h.slice(0, 2) ?? [])], [1, 2]);
  assert.equal(h.slice(-4, 2), null);
  assert.equal(h.slice(1, 4), null);
  assert.equal(h.slice(2, 2), null);
  h.push(Float32Array.of(4, 5, 6, 7));
  // 留着的是第 2 个到第 6 个
  assert.deepEqual([...(h.slice(2, 7) ?? [])], [3, 4, 5, 6, 7]);
  assert.deepEqual([...(h.slice(4, 6) ?? [])], [5, 6]);
  assert.equal(h.slice(1, 7), null);
  assert.equal(h.slice(0, 2), null);
  // 比容量长的一段只留末尾
  h.push(Float32Array.of(10, 11, 12, 13, 14, 15, 16));
  assert.deepEqual([...(h.slice(9, 14) ?? [])], [12, 13, 14, 15, 16]);
  h.reset();
  assert.equal(h.slice(0, 1), null);
  h.push(Float32Array.of(8));
  assert.deepEqual([...(h.slice(0, 1) ?? [])], [8]);
});
