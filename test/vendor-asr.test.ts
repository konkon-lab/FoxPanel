// 下载本地识别服务模型的脚本(scripts/vendor-asr.ts)里不联网的部分：文件地址、已有文件的判断、许可证都记着 sha256。
// 下载本身用的是 components/_shared/download.ts，在 download.test.ts 里测。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STREAMING, vendorPath, type VendorFile } from '../components/asr-local/src/models.ts';
import { sha256 } from '../scripts/fetch-verified.ts';
import { strays } from '../scripts/fetch-verified.ts';
import { isPresent, LICENSES, SOURCES, urlOf, wanted } from '../scripts/vendor-asr.ts';

const temp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-vendor-asr-'));

// 一个小的假模型文件
function smallFile(name: string, text: string): { file: VendorFile } {
  const bytes = new TextEncoder().encode(text);
  return { file: { path: `x/${name}`, repo: 'me/repo', revision: 'abc', file: name, bytes: bytes.byteLength, sha256: sha256(bytes) } };
}

test('下载源和许可证：地址都是 https，许可证每个都记着 sha256，按提交或版本号取', () => {
  assert.deepEqual(SOURCES, ['https://huggingface.co', 'https://hf-mirror.com']);
  assert.deepEqual(Object.keys(LICENSES), ['sherpa-onnx.txt', 'onnxruntime.txt', 'nlohmann-json.txt', 'SenseVoiceSmall.txt', 'silero-vad.txt']);
  for (const [url, hash] of Object.values(LICENSES)) {
    assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/(v\d+\.\d+\.\d+|[0-9a-f]{40})\//);
    assert.match(hash, /^[0-9a-f]{64}$/);
  }
});

test('已有的文件：字节数和 sha256 都对得上才算有；地址是「下载源/仓库/resolve/提交/文件名」', async () => {
  const dir = temp();
  const a = smallFile('a.bin', 'aaaa');
  assert.equal(urlOf('https://one.test', a.file), 'https://one.test/me/repo/resolve/abc/a.bin');
  assert.equal(await isPresent(dir, a.file), false);
  fs.mkdirSync(path.join(dir, 'x'));
  fs.writeFileSync(vendorPath(dir, a.file), 'aaa');
  assert.equal(await isPresent(dir, a.file), false);
  fs.writeFileSync(vendorPath(dir, a.file), 'aaab');
  assert.equal(await isPresent(dir, a.file), false);
  fs.writeFileSync(vendorPath(dir, a.file), 'aaaa');
  assert.equal(await isPresent(dir, a.file), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('不该有的文件：模型表里的、许可证和来源说明以外的都算，没下完的也算', () => {
  const dir = temp();
  const put = (file: string): void => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), 'x');
  };
  // 只差大小写的是同一个文件，不算不该有的
  const license = `licenses/${(Object.keys(LICENSES)[0] ?? '').toUpperCase()}`;
  for (const file of [STREAMING.tokens.path, `${STREAMING.tokens.path}.part`, 'old/model.onnx', license,'licenses/gone.txt', 'notice.txt']) put(file);
  assert.deepEqual(strays(dir, wanted()).sort(), ['licenses/gone.txt', 'old/model.onnx', `${STREAMING.tokens.path}.part`].sort());
  fs.rmSync(dir, { recursive: true, force: true });
});
