// 识别所需的模型文件：各档位所用文件、在模型文件夹中的位置、字节数和 sha256，以及 scripts/vendor-asr.ts 的下载来源。
// 模型文件夹是程序目录的 vendor/asr，随程序分发。

import path from 'node:path';
import { intSetting } from '../../_shared/int-setting.ts';
import { hasBytes } from '../../_shared/model-library.ts';

export type Tier = 'instant' | 'accurate' | 'best';   // 识别档位：即时、高精度、最高精度
export const TIERS: readonly Tier[] = ['instant', 'accurate', 'best'];

export const MODELS_FOLDER: readonly string[] = ['vendor', 'asr'];   // 模型文件夹在程序目录里的位置

// 随程序分发的一个模型文件：在模型文件夹中的位置、来源仓库及提交
export interface VendorFile {
  path: string;      // 在模型文件夹里的相对路径(/ 分隔)
  repo: string;      // Hugging Face 上的仓库
  revision: string;  // 仓库的提交
  file: string;      // 仓库里的文件名
  bytes: number;     // 字节数
  sha256: string;    // 内容的 sha256(十六进制小写)
}

const STREAMING_REPO = 'csukuangfj/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30';
const STREAMING_REV = 'a65c41b60ff6b0a4da38b0e64eabf038861c2318';
const WHOLE_REPO = 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17';
const WHOLE_REV = '2365baeacb507f821a0c8120fcee3d484dba7a07';
const VAD_REPO = 'csukuangfj/vad';
const VAD_REV = 'fba88cd2e921609e7675c3aaf51e0b9b295da4bc';
const LARGE_REPO = 'csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30';
const LARGE_REV = '6f16bd378457e13f36ccf3910df9017f96c346fb';

// 流式模型：边说边出字，三档都用
export const STREAMING = {
  encoder: { path: 'streaming/encoder.int8.onnx', repo: STREAMING_REPO, revision: STREAMING_REV, file: 'encoder.int8.onnx', bytes: 161_141_793, sha256: '5ac51e27981bb4dab01bb9be4958453ba50c3b61c063ddda0eab23fd3671aa4f' },
  decoder: { path: 'streaming/decoder.onnx', repo: STREAMING_REPO, revision: STREAMING_REV, file: 'decoder.onnx', bytes: 5_165_083, sha256: '06522ad63cec0fdf6809f4e1db9bb4f7d710c34582e3b35db62ac60eccafac7e' },
  joiner: { path: 'streaming/joiner.int8.onnx', repo: STREAMING_REPO, revision: STREAMING_REV, file: 'joiner.int8.onnx', bytes: 1_033_416, sha256: 'b34584dc6f561089e1d747fedebb3765f2caa72c927ef54d7ca55e5ae40a814b' },
  tokens: { path: 'streaming/tokens.txt', repo: STREAMING_REPO, revision: STREAMING_REV, file: 'tokens.txt', bytes: 20_628, sha256: '6193c7ea1c96d0d9a1e9652789b40d13a8a913b434a5451e93158f5a09fd6652' },
} as const satisfies Record<string, VendorFile>;

// 整句模型：一句说完后重新识别，带标点和数字规整，高精度档用
export const WHOLE = {
  model: { path: 'whole/model.int8.onnx', repo: WHOLE_REPO, revision: WHOLE_REV, file: 'model.int8.onnx', bytes: 239_233_841, sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51' },
  tokens: { path: 'whole/tokens.txt', repo: WHOLE_REPO, revision: WHOLE_REV, file: 'tokens.txt', bytes: 315_894, sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc' },
} as const satisfies Record<string, VendorFile>;

// 以语言模型解码的整句模型：一句说完后重新识别，带标点，最高精度档用。tokenizer 的三个文件在同一个文件夹里
export const LARGE = {
  encoderAdaptor: { path: 'large/encoder_adaptor.int8.onnx', repo: LARGE_REPO, revision: LARGE_REV, file: 'encoder_adaptor.int8.onnx', bytes: 237_792_748, sha256: 'f36dea2e30fbc33b5db1d7a7265cc976c5e5586c77b042d5adb1ad27c72db422' },
  llm: { path: 'large/llm.int8.onnx', repo: LARGE_REPO, revision: LARGE_REV, file: 'llm.int8.onnx', bytes: 600_356_593, sha256: 'dfbf9aa3be41bccc257587f151e15c63fbe1b549f2b517f5ccd5bdce3bf4322a' },
  embedding: { path: 'large/embedding.int8.onnx', repo: LARGE_REPO, revision: LARGE_REV, file: 'embedding.int8.onnx', bytes: 155_584_380, sha256: '95e61cd0c9c3b9543339a4cf973c95c116815e745ccc1e0285cbd81f76d18644' },
  merges: { path: 'large/tokenizer/merges.txt', repo: LARGE_REPO, revision: LARGE_REV, file: 'Qwen3-0.6B/merges.txt', bytes: 1_671_853, sha256: '8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5' },
  tokenizer: { path: 'large/tokenizer/tokenizer.json', repo: LARGE_REPO, revision: LARGE_REV, file: 'Qwen3-0.6B/tokenizer.json', bytes: 11_422_654, sha256: 'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4' },
  vocab: { path: 'large/tokenizer/vocab.json', repo: LARGE_REPO, revision: LARGE_REV, file: 'Qwen3-0.6B/vocab.json', bytes: 2_776_833, sha256: 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910' },
} as const satisfies Record<string, VendorFile>;
export const LARGE_TOKENIZER = 'large/tokenizer';   // tokenizer 的文件夹在模型文件夹里的相对路径

// 断句模型：判断一句话的起止位置，供高精度档和最高精度档使用
export const VAD = {
  model: { path: 'vad/silero_vad_v5.onnx', repo: VAD_REPO, revision: VAD_REV, file: 'silero_vad_v5.onnx', bytes: 2_313_101, sha256: '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396' },
} as const satisfies Record<string, VendorFile>;

// 一个档位所需的全部文件
export function filesOf(tier: Tier): VendorFile[] {
  const streaming: VendorFile[] = Object.values(STREAMING);
  if (tier === 'instant') return streaming;
  const whole: VendorFile[] = tier === 'best' ? Object.values(LARGE) : Object.values(WHOLE);
  return [...streaming, ...whole, ...Object.values(VAD)];
}

// 各档要的文件合在一起(同一个文件只算一次)
export function allFiles(): VendorFile[] {
  return [...new Set(TIERS.flatMap(filesOf))];
}

// 一个模型文件在磁盘上的位置
export function vendorPath(dir: string, file: VendorFile): string {
  return path.join(dir, ...file.path.split('/'));
}

// 一个档位中缺失的文件(不存在或字节数不符)；内容的校验在 scripts/vendor-asr.ts 下载时做
export function missingFiles(dir: string, tier: Tier): VendorFile[] {
  return filesOf(tier).filter(f => !hasBytes(vendorPath(dir, f), f.bytes));
}

// 设置里的档位；不认识的值按即时
export function tierOf(raw: unknown): Tier {
  return TIERS.find(t => t === raw) ?? 'instant';
}

// 设置里的线程数：1–4 的整数，别的值按 2
export const threadsOf = (raw: unknown): number => intSetting(raw, 1, 4, 2);
