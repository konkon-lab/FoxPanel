// 下载识别文字要的运行库和字典的脚本(scripts/vendor-ocr.ts)里不联网的部分：地址的形式、每项都记着 sha256、
// 该有的文件名单、已有文件的判断、名单以外的文件。下载本身用的是 components/_shared/download.ts，在 download.test.ts 里测。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DICTS as DICT_FOLDER, READERS, RUNTIME as RUNTIME_PATH } from '../components/screen-translate/src/ocr-models.ts';
import { DICTS, DIRECTML, LICENSES, nuspecVersion, ORT, PACKAGES, unpackedPresent, wanted } from '../scripts/vendor-ocr.ts';
import { strays } from '../scripts/fetch-verified.ts';
import { sha256 } from '../scripts/fetch-verified.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHA256 = /^[0-9a-f]{64}$/;
const temp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-vendor-ocr-'));

test('各个包：https，按版本号取，记着字节数和 sha256', () => {
  assert.deepEqual(PACKAGES.map(p => p.url), [
    `https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/${ORT}/microsoft.ml.onnxruntime.directml.${ORT}.nupkg`,
    `https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/${DIRECTML}/microsoft.ai.directml.${DIRECTML}.nupkg`,
  ]);
  assert.deepEqual(PACKAGES.map(p => p.version), [ORT, DIRECTML]);
  for (const p of PACKAGES) {
    assert.match(p.version, /^\d+\.\d+\.\d+$/);
    assert.match(p.sha256, SHA256);
    assert.ok(Number.isInteger(p.bytes) && p.bytes > 0);
  }
  assert.equal(new Set(PACKAGES.map(p => path.basename(p.url))).size, PACKAGES.length);
});

test('包里的版本号：取说明文件中 metadata 记录的版本号', () => {
  const nuspec = '\uFEFF<?xml version="1.0"?>\r\n<package>\r\n  <metadata>\r\n    <id>A</id>\r\n    <version>1.2.3</version>\r\n    <dependencies><dependency id="B" version="4.5.6" /></dependencies>\r\n  </metadata>\r\n</package>';
  assert.equal(nuspecVersion(nuspec), '1.2.3');
  assert.equal(nuspecVersion('<package></package>'), undefined);
  assert.deepEqual(PACKAGES.map(p => p.nuspec), ['Microsoft.ML.OnnxRuntime.DirectML.nuspec', 'Microsoft.AI.DirectML.nuspec']);
});

test('从包里解出的文件：每个都记着 sha256，运行库放在组件找它的位置，DirectML.dll 和它在一起', () => {
  assert.deepEqual(PACKAGES.map(p => Object.keys(p.files)), [
    ['onnxruntime.dll', 'licenses/onnxruntime.txt', 'licenses/onnxruntime-third-party.txt'],
    ['DirectML.dll', 'licenses/DirectML.txt', 'licenses/DirectML-third-party.txt'],
  ]);
  for (const [from, hash] of PACKAGES.flatMap(p => Object.values(p.files))) {
    assert.match(from, /^[\w./-]+$/);
    assert.match(hash, SHA256);
  }
  assert.deepEqual(RUNTIME_PATH, ['vendor', 'ocr', 'onnxruntime.dll']);
});

test('字典和许可证：https，按 40 位提交号取，每项都记着 sha256', () => {
  for (const [name, [url, hash]] of [...Object.entries(DICTS), ...Object.entries(LICENSES)]) {
    assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[0-9a-f]{40}\//, name);
    assert.match(hash, SHA256, name);
    assert.equal(path.basename(name), name);
  }
  for (const [name, [url]] of Object.entries(DICTS)) assert.ok(url.endsWith(`/ppocr/utils/dict/${name}`), name);
  assert.deepEqual(Object.keys(LICENSES), ['PaddleOCR.txt']);
});

test('字典覆盖模型表里各组用到的全部，没有多的；放在组件找它的文件夹里', () => {
  const used = new Set(Object.values(READERS).map(r => r.dict));
  assert.deepEqual(Object.keys(DICTS).sort(), [...used].sort());
  assert.deepEqual(DICT_FOLDER, ['vendor', 'ocr', 'dict']);
  for (const name of used) assert.ok(wanted().includes(`${DICT_FOLDER.slice(2).join('/')}/${name}`));
});

test('该有的文件名单：运行库、许可证、字典、来源说明', () => {
  assert.deepEqual(wanted().filter(f => !f.startsWith('dict/')).sort(), [
    'DirectML.dll', 'NOTICE.txt', 'licenses/DirectML-third-party.txt', 'licenses/DirectML.txt', 'licenses/PaddleOCR.txt',
    'licenses/onnxruntime-third-party.txt', 'licenses/onnxruntime.txt', 'onnxruntime.dll',
  ]);
  assert.equal(new Set(wanted().map(f => f.toLowerCase())).size, wanted().length);
});

test('已有的文件：解出的几个都在、sha256 都对得上才算有', () => {
  const dir = temp();
  for (const pkg of PACKAGES) {
    assert.equal(unpackedPresent(dir, pkg), false);
    for (const to of Object.keys(pkg.files)) {
      fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
      fs.writeFileSync(path.join(dir, to), 'not the real thing');
    }
    assert.equal(unpackedPresent(dir, pkg), false);
    const real = { ...pkg, files: Object.fromEntries(Object.entries(pkg.files).map(([to, [from]]) => [to, [from, sha256(Buffer.from('not the real thing'))] as const])) };
    assert.equal(unpackedPresent(dir, real), true);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('名单以外的文件：不在名单里的都算，只差大小写的不算', () => {
  const dir = temp();
  const put = (file: string): void => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), 'x');
  };
  for (const file of ['onnxruntime.dll', 'ONNXRUNTIME.PDB', 'dict/a.txt', 'dict/old.txt', 'notice.txt', 'onnxruntime.dll.part']) put(file);
  assert.deepEqual(strays(dir, ['onnxruntime.dll', 'dict/A.txt', 'NOTICE.txt']).sort(), ['ONNXRUNTIME.PDB', 'dict/old.txt', 'onnxruntime.dll.part'].sort());
  fs.rmSync(dir, { recursive: true, force: true });
});

test('命令和忽略名单：package.json 里有 vendor:ocr，vendor/ocr 不进 git，头文件不进安装包', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string>; build: { files: string[] } };
  assert.equal(pkg.scripts['vendor:ocr'], 'node scripts/vendor-ocr.ts');
  assert.ok(pkg.build.files.includes('!vendor/**/*.h'));
  assert.ok(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/).includes('vendor/ocr/'));
  assert.ok(fs.existsSync(path.join(ROOT, 'vendor', 'onnxruntime', 'onnxruntime_c_api.h')));
  assert.match(fs.readFileSync(path.join(ROOT, 'vendor', 'onnxruntime', 'LICENSE'), 'utf8'), /MIT License/);
});
