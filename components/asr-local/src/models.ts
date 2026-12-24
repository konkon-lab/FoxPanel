// 识别用的模型：各文件在模型文件夹中的位置、字节数、sha256 和下载地址，各档位所需的文件，以及设置里的值的收窄。
// 模型由用户按档位下载到数据文件夹；几个档位共用的文件只存一份。

import { intSetting } from '../../_shared/int-setting.ts';
import type { ModelFile } from '../../_shared/model-library.ts';

export type Tier = 'instant' | 'accurate' | 'best';   // 识别档位：即时、高精度、最高精度；也是一组模型文件的名字
export const TIERS: readonly Tier[] = ['instant', 'accurate', 'best'];

export const MODELS_FOLDER: readonly string[] = ['asr-local', 'models'];   // 模型文件夹，在数据文件夹里

// 一个仓库的一次提交：[仓库, 提交]
type Source = readonly [repo: string, revision: string];

// ModelScope 上的仓库
const MS_STREAMING: Source = ['manyeyes/k2transducer-zipformer-large-zh-onnx-online-yuekai-20250630', '05639a783e06b22a4d90650cdb8df95b7c8ee6ad'];
const MS_TOKENS: Source = ['liaowenbin/sherpa-onnx-streaming-zipformer-zh-int8', '22f93cf6dcae48bb079f83f8a3227be455591866'];
const MS_WHOLE: Source = ['pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue', '73eca47697f980daa3d16112404174b6b950b514'];
const MS_LARGE: Source = ['pengzhendong/Fun-ASR-Nano-int8', '2d968eea71885fef12db0e5c03f160ce42fa2a26'];
const MS_VAD: Source = ['manyeyes/silero-vad-v5-onnx', 'b2bf381b23d363a00fe09d40168abcd0ec168c02'];

// Hugging Face 上的仓库
const HF_STREAMING: Source = ['csukuangfj/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30', 'a65c41b60ff6b0a4da38b0e64eabf038861c2318'];
const HF_WHOLE: Source = ['csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17', '2365baeacb507f821a0c8120fcee3d484dba7a07'];
const HF_LARGE: Source = ['csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30', '6f16bd378457e13f36ccf3910df9017f96c346fb'];
const HF_VAD: Source = ['csukuangfj/vad', 'fba88cd2e921609e7675c3aaf51e0b9b295da4bc'];

// 一个模型文件：name 是在模型文件夹里的相对路径(/ 分隔)，file 是在仓库里的路径，msFile 是 ModelScope 的仓库里不同的路径；
// 下载地址依次是 ModelScope、Hugging Face、Hugging Face 的镜像，三处内容相同
function model(name: string, bytes: number, sha256: string, modelscope: Source, huggingface: Source, file: string, msFile = file): ModelFile {
  const at = (host: string, [repo, revision]: Source, path: string): string => `${host}/${repo}/resolve/${revision}/${path}`;
  return {
    name, bytes, sha256,
    urls: [
      at('https://modelscope.cn/models', modelscope, msFile),
      at('https://huggingface.co', huggingface, file),
      at('https://hf-mirror.com', huggingface, file),
    ],
  };
}

// 流式模型：边说边出字，三档都用
export const STREAMING = {
  encoder: model('streaming/encoder.int8.onnx', 161_141_793, '5ac51e27981bb4dab01bb9be4958453ba50c3b61c063ddda0eab23fd3671aa4f', MS_STREAMING, HF_STREAMING, 'encoder.int8.onnx'),
  decoder: model('streaming/decoder.onnx', 5_165_083, '06522ad63cec0fdf6809f4e1db9bb4f7d710c34582e3b35db62ac60eccafac7e', MS_STREAMING, HF_STREAMING, 'decoder.onnx'),
  joiner: model('streaming/joiner.int8.onnx', 1_033_416, 'b34584dc6f561089e1d747fedebb3765f2caa72c927ef54d7ca55e5ae40a814b', MS_STREAMING, HF_STREAMING, 'joiner.int8.onnx'),
  tokens: model('streaming/tokens.txt', 20_628, '6193c7ea1c96d0d9a1e9652789b40d13a8a913b434a5451e93158f5a09fd6652', MS_TOKENS, HF_STREAMING, 'tokens.txt'),
} as const;

// 整句模型：一句说完后重新识别，带标点和数字规整，高精度档用
export const WHOLE = {
  model: model('whole/model.int8.onnx', 239_233_841, 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51', MS_WHOLE, HF_WHOLE, 'model.int8.onnx'),
  tokens: model('whole/tokens.txt', 315_894, 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc', MS_WHOLE, HF_WHOLE, 'tokens.txt'),
} as const;

// 以语言模型解码的整句模型：一句说完后重新识别，带标点，最高精度档用。tokenizer 的三个文件在同一个文件夹里
export const LARGE = {
  encoderAdaptor: model('large/encoder_adaptor.int8.onnx', 237_792_748, 'f36dea2e30fbc33b5db1d7a7265cc976c5e5586c77b042d5adb1ad27c72db422', MS_LARGE, HF_LARGE, 'encoder_adaptor.int8.onnx'),
  llm: model('large/llm.int8.onnx', 600_356_593, 'dfbf9aa3be41bccc257587f151e15c63fbe1b549f2b517f5ccd5bdce3bf4322a', MS_LARGE, HF_LARGE, 'llm.int8.onnx'),
  embedding: model('large/embedding.int8.onnx', 155_584_380, '95e61cd0c9c3b9543339a4cf973c95c116815e745ccc1e0285cbd81f76d18644', MS_LARGE, HF_LARGE, 'embedding.int8.onnx'),
  merges: model('large/tokenizer/merges.txt', 1_671_853, '8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5', MS_LARGE, HF_LARGE, 'Qwen3-0.6B/merges.txt'),
  tokenizer: model('large/tokenizer/tokenizer.json', 11_422_654, 'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4', MS_LARGE, HF_LARGE, 'Qwen3-0.6B/tokenizer.json'),
  vocab: model('large/tokenizer/vocab.json', 2_776_833, 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910', MS_LARGE, HF_LARGE, 'Qwen3-0.6B/vocab.json'),
} as const;
export const LARGE_TOKENIZER = 'large/tokenizer';   // tokenizer 的文件夹在模型文件夹里的相对路径

// 断句模型：判断一句话的起止位置，供高精度档和最高精度档使用
export const VAD = {
  model: model('vad/silero_vad_v5.onnx', 2_313_101, '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396', MS_VAD, HF_VAD, 'silero_vad_v5.onnx', 'silero_vad.onnx'),
} as const;

// 各档位所需的全部文件
export const PACKS: Readonly<Record<Tier, readonly ModelFile[]>> = {
  instant: Object.values(STREAMING),
  accurate: [...Object.values(STREAMING), ...Object.values(WHOLE), ...Object.values(VAD)],
  best: [...Object.values(STREAMING), ...Object.values(LARGE), ...Object.values(VAD)],
};

export const isTier = (v: unknown): v is Tier => (TIERS as readonly unknown[]).includes(v);

// 设置里的档位；不认识的值按即时
export const tierOf = (raw: unknown): Tier => (isTier(raw) ? raw : 'instant');

// 设置里的线程数：1–4 的整数，别的值按 2
export const threadsOf = (raw: unknown): number => intSetting(raw, 1, 4, 2);
