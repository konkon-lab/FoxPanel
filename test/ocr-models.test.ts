// 识别文字用的模型表(components/screen-translate/src/ocr-models.ts)：各组的文件、下载地址的形式、设置的收窄。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bytesOf } from '../components/_shared/model-library.ts';
import { MODELS_FOLDER, packOf, PACKS, packsOf, READERS, threadsOf } from '../components/screen-translate/src/ocr-models.ts';
import { parseManifest } from '../src/shared/manifest.ts';

test('八组，每组一个检测模型、一个识别模型、一个字典；standard 之外的小模型组共用一个检测模型', () => {
  assert.deepEqual([...PACKS], ['standard', 'accurate', 'korean', 'eslav', 'cyrillic', 'arabic', 'greek', 'thai']);
  assert.deepEqual(Object.keys(READERS), [...PACKS]);
  assert.deepEqual(Object.keys(packsOf()), [...PACKS]);
  for (const pack of PACKS) {
    const { det, rec, dict } = READERS[pack];
    assert.deepEqual(packsOf()[pack], [det, rec]);
    assert.match(det.name, /_det\.onnx$/, pack);
    assert.match(rec.name, /_rec\.onnx$/, pack);
    assert.match(dict, /^ppocrv\d\w*_dict\.txt$/, pack);
  }
  for (const pack of PACKS.filter(p => p !== 'accurate')) assert.equal(READERS[pack].det, READERS.standard.det);
  assert.notEqual(READERS.accurate.det, READERS.standard.det);
  assert.deepEqual([READERS.standard.dict, READERS.accurate.dict], ['ppocrv6_dict.txt', 'ppocrv6_dict.txt']);
});

test('每个文件：三个 https 地址(ModelScope、Hugging Face 和它的镜像)，均按 40 位提交号获取 inference.onnx；记录字节数和 sha256', () => {
  const files = [...new Set(Object.values(packsOf()).flat())];
  assert.equal(files.length, 10);
  assert.equal(new Set(files.map(f => f.name.toLowerCase())).size, files.length);
  assert.equal(new Set(files.map(f => f.sha256)).size, files.length);
  for (const f of files) {
    assert.equal(path.basename(f.name), f.name);
    assert.match(f.sha256, /^[0-9a-f]{64}$/, f.name);
    assert.ok(Number.isInteger(f.bytes) && f.bytes > 0, f.name);
    const repo = `${f.name.replace(/\.onnx$/, '')}_onnx`;
    assert.deepEqual(f.urls.map(u => new URL(u).host), ['modelscope.cn', 'huggingface.co', 'hf-mirror.com'], f.name);
    const [modelscope = '', huggingface = '', mirror = ''] = f.urls;
    assert.match(modelscope, new RegExp(`^https://modelscope\\.cn/models/PaddlePaddle/${repo}/resolve/[0-9a-f]{40}/inference\\.onnx$`));
    assert.match(huggingface, new RegExp(`^https://huggingface\\.co/PaddlePaddle/${repo}/resolve/[0-9a-f]{40}/inference\\.onnx$`));
    assert.equal(mirror, huggingface.replace('huggingface.co', 'hf-mirror.com'));
  }
});

test('各组的字节数', () => {
  const total = Object.fromEntries(PACKS.map(pack => [pack, bytesOf(packsOf()[pack])]));
  assert.deepEqual(total, {
    standard: 31_039_890, accurate: 138_587_816, korean: 23_299_299, eslav: 17_768_139,
    cyrillic: 17_929_311, arabic: 17_879_459, greek: 17_689_247, thai: 17_771_527,
  });
});

test('设置的收窄：reader 不认识的值按 standard；线程数是 1–8 的整数，别的值按 4', () => {
  for (const pack of PACKS) assert.equal(packOf(pack), pack);
  for (const bad of ['latin', '', 3, null, undefined]) assert.equal(packOf(bad), 'standard');
  assert.deepEqual([threadsOf(1), threadsOf(8), threadsOf(undefined)], [1, 8, 4]);
  for (const bad of [0, 9, 2.5, '4', null]) assert.equal(threadsOf(bad), 4);
  assert.deepEqual(MODELS_FOLDER, ['screen-translate', 'models']);
});

test('清单中 reader 的可选值即为这八组，默认为 standard；线程数的范围与收窄逻辑一致', () => {
  const file = path.resolve(import.meta.dirname, '..', 'components', 'screen-translate', 'component.json');
  const r = parseManifest(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!r.ok) assert.fail(r.errors.join('；'));
  const reader = r.manifest.settings.find(d => d.key === 'reader');
  assert.ok(reader?.type === 'select');
  assert.deepEqual([reader.options.map(o => o.value), reader.default], [[...PACKS], 'standard']);
  const threads = r.manifest.settings.find(d => d.key === 'threads');
  assert.ok(threads?.type === 'number' && threads.min !== undefined && threads.max !== undefined);
  const { default: normal, min, max } = threads;
  assert.deepEqual([threadsOf(min), threadsOf(max), threadsOf(undefined)], [min, max, normal]);
  for (const bad of [min - 1, max + 1]) assert.equal(threadsOf(bad), normal);
});
