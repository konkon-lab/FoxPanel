// 合成所需的模型文件：说话和音色设计各用哪些文件，及其字节数、sha256 和下载地址。文件名即模型文件夹中的文件名。

import type { ModelFile } from '../../_shared/model-library.ts';
import type { Pack, Size } from './state.ts';

// 下载源，按顺序尝试，末尾拼接「/文件名」；各源文件内容一致，均固定到指定提交
export const SOURCES: readonly string[] = [
  'https://modelscope.cn/models/tardigrade4ai/Qwen3-TTS-GGUF/resolve/ef827021b75965cb2f07ae51fa54b1c5160fec8f',
  'https://huggingface.co/Serveurperso/Qwen3-TTS-GGUF/resolve/b7ee2e8c7459c3bea99da23e3d178125a7d1713c',
  'https://hf-mirror.com/Serveurperso/Qwen3-TTS-GGUF/resolve/b7ee2e8c7459c3bea99da23e3d178125a7d1713c',
];

const file = (name: string, bytes: number, sha256: string): ModelFile => ({ name, bytes, sha256, urls: SOURCES.map(s => `${s}/${name}`) });

// 编解码器：说话和设计音色都要
export const CODEC = file('qwen-tokenizer-12hz-Q8_0.gguf', 291_150_624, '1883beeed99348fc35e23dd225e9082f93f6f8c109330a33d935baa8acdbfd94');

// 说话用的：按一段参考音频的音色说话
export const SPEAKERS: Readonly<Record<Size, ModelFile>> = {
  '1.7b': file('qwen-talker-1.7b-base-Q8_0.gguf', 2_079_448_256, '4b9a33a236908dd9435a42f7a396e38038329d053b704342a6413c08544c4fda'),
  '0.6b': file('qwen-talker-0.6b-base-Q8_0.gguf', 992_615_488, 'd54dbaf10591421fa764ed630d764efa717ae40cd959bd48c66d4eb1af226426'),
};

// 音色设计模型：根据文字描述生成音色
export const DESIGNER = file('qwen-talker-1.7b-voicedesign-Q8_0.gguf', 2_042_833_824, '575610ab1ddcca4dca6bd9a64bcd859d93bbad8764f9cab24e1dbc0c51f62276');

// 一组模型：talker 为语音生成模型，codec 为编解码器
export function modelsOf(pack: Pack, size: Size): { talker: ModelFile; codec: ModelFile } {
  return { talker: pack === 'design' ? DESIGNER : SPEAKERS[size], codec: CODEC };
}

// 各组模型的全部文件
export function packsOf(size: Size): Record<Pack, ModelFile[]> {
  const files = (pack: Pack): ModelFile[] => {
    const { talker, codec } = modelsOf(pack, size);
    return [talker, codec];
  };
  return { speak: files('speak'), design: files('design') };
}
