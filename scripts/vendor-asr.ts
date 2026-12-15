// 下载本地识别服务的模型到 vendor/asr(不纳入 git)：流式识别模型、两个整句识别模型、断句模型，以及原生库和各模型的许可证。
// 模型文件的仓库、提交、字节数、sha256 写在 components/asr-local/src/models.ts；按完整的提交号取，字节数和 sha256 均一致才保留，
// 未下载完成的文件保留，下次继续下载；已存在且内容一致的文件(模型和许可证)不重复下载。一个下载源取不了时换下一个。
// 全部下载完成后，删除文件夹中模型表以外的文件。
// 用法：node scripts/vendor-asr.ts

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { allFiles, vendorPath, type VendorFile } from '../components/asr-local/src/models.ts';
import { download } from '../components/_shared/download.ts';
import { hasBytes } from '../components/_shared/model-library.ts';
import { fetchVerified } from './fetch-verified.ts';

const root = path.resolve(import.meta.dirname, '..');
const dest = path.join(root, 'vendor', 'asr');
const RAW = 'https://raw.githubusercontent.com';
const MB = 1_048_576;

// 模型文件的下载源(按先后试)：文件地址是 <下载源>/<仓库>/resolve/<提交>/<文件名>
export const SOURCES: readonly string[] = ['https://huggingface.co', 'https://hf-mirror.com'];

// 许可证：保存到 vendor/asr/licenses 下的文件名 → [地址, sha256]
export const LICENSES: Readonly<Record<string, readonly [string, string]>> = {
  // sherpa-onnx、流式识别模型、Fun-ASR-Nano 和它的分词器都是 Apache-2.0，这一份是 Apache 许可证第 2 版全文
  'sherpa-onnx.txt': [`${RAW}/k2-fsa/sherpa-onnx/v2.0.4/LICENSE`, 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'],
  'onnxruntime.txt': [`${RAW}/microsoft/onnxruntime/v1.28.2/LICENSE`, '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c'],
  // sherpa-onnx 的原生库里静态带着的 JSON for Modern C++(MIT)；别的几个静态带着的库同为 Apache-2.0，用 sherpa-onnx 那一份全文
  'nlohmann-json.txt': [`${RAW}/nlohmann/json/v3.12.0/LICENSE.MIT`, '46a65cffd1ea955132d95a8dd921640714a8d6b537d2e4e482d31145ae95b603'],
  'SenseVoiceSmall.txt': [`${RAW}/modelscope/FunASR/a88f2d15366327d88924db50326fba7f29e9881a/MODEL_LICENSE`, '7dba975a2069691db4992b0592d70828b330d2f8a30a71450f4e152a554e84f8'],
  'silero-vad.txt': [`${RAW}/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE`, '2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b'],
};

// 各模型的来源，写进 vendor/asr/NOTICE.txt
const NOTICE = [
  '本文件夹里的模型及其来源：',
  '',
  'streaming/  Zipformer 中文流式识别模型(Apache-2.0)',
  '            https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30',
  'whole/      SenseVoiceSmall，阿里巴巴集团 FunASR 团队发布(FunASR Model Open Source License Agreement 1.1)',
  '            https://github.com/FunAudioLLM/SenseVoice',
  '            ONNX 文件取自 https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17',
  'large/      Fun-ASR-Nano，阿里巴巴集团通义实验室发布(Apache-2.0)；tokenizer/ 是 Qwen3-0.6B 的分词器(Apache-2.0)',
  '            https://github.com/FunAudioLLM/Fun-ASR',
  '            ONNX 文件取自 https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30',
  'vad/        Silero VAD，Silero Team(MIT)',
  '            https://github.com/snakers4/silero-vad',
  '',
  '运行它们的原生库 sherpa-onnx(Apache-2.0)在程序的 node_modules 里，里面带着 ONNX Runtime(MIT)，静态带着',
  'kaldi-decoder、kaldifst、OpenFst、kaldi-native-fbank、kaldi_native_io、kaldi-hmm-gmm、simple-sentencepiece(都是 Apache-2.0)',
  '和 JSON for Modern C++(MIT)。',
  '',
  '许可证全文在 licenses/ 下。',
  '',
].join('\n');

export function urlOf(source: string, file: VendorFile): string {
  return `${source}/${file.repo}/resolve/${file.revision}/${file.file}`;
}

// 磁盘上的文件内容的 sha256(十六进制)
export async function fileSha256(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

// 这个文件已经在、字节数和 sha256 都对得上
export async function isPresent(dir: string, file: VendorFile): Promise<boolean> {
  const at = vendorPath(dir, file);
  return hasBytes(at, file.bytes) && await fileSha256(at) === file.sha256;
}

// vendor/asr 里不该有的文件：不是模型表里的、不是许可证和来源说明的(模型表换过文件后留下的、没下完的)。
// 文件名不分大小写地比：Windows 的文件系统里只差大小写的是同一个文件
export function strays(dir: string, licenses: readonly string[]): string[] {
  const names = [...allFiles().map(f => f.path), ...licenses.map(name => `licenses/${name}`), 'NOTICE.txt'];
  const wanted = new Set(names.map(name => name.toLowerCase()));
  const found = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
  return found.filter(f => !wanted.has(f.toLowerCase()));
}

async function main(): Promise<void> {
  const licenses = path.join(dest, 'licenses');
  for (const [name, [url, hash]] of Object.entries(LICENSES)) await fetchVerified(url, path.join(licenses, name), hash);
  fs.writeFileSync(path.join(dest, 'NOTICE.txt'), NOTICE);

  let sources = [...SOURCES];
  for (const file of allFiles()) {
    if (await isPresent(dest, file)) {
      console.log(`已有 ${file.path}`);
      continue;
    }
    let shown = 0;
    const urls = sources.map(s => urlOf(s, file));
    const from = await download(vendorPath(dest, file), urls, file, {
      fetch,
      onBytes(done) {
        const mb = Math.floor(done / MB);
        if (mb < shown + 20 && mb >= shown) return;
        shown = mb;
        console.log(`  ${file.path} ${mb} / ${Math.ceil(file.bytes / MB)} MB`);
      },
    });
    // 后续文件优先使用已下载成功的下载源
    const used = sources[urls.indexOf(from)];
    if (used === undefined) throw new Error(`下载 ${file.path} 的地址不在下载源里：${from}`);
    sources = [used, ...sources.filter(s => s !== used)];
    console.log(`已下载 ${file.path}(${new URL(from).host})`);
  }
  // 整个文件夹进安装包：只留模型表里的文件、许可证和来源说明
  for (const stray of strays(dest, Object.keys(LICENSES))) {
    fs.rmSync(path.join(dest, stray));
    console.log(`已删除 ${stray}`);
  }
  console.log(`vendor/asr 已就绪`);
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  await main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
