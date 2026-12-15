// 翻译用的模型文件：名字、字节数、sha256 和下载地址，以及设置里线程数的收窄。

import { intSetting } from '../../_shared/int-setting.ts';
import type { ModelFile } from '../../_shared/model-library.ts';

// 下载源，依次尝试：后接「/文件名」；各源文件内容相同，提交版本均固定
export const SOURCES: readonly string[] = [
  'https://modelscope.cn/models/Xylolabs/Hy-MT3-1.8B-GGUF/resolve/16a2127b07bca44d6b9dfa69e61bbe7d482f6c3b',
  'https://huggingface.co/Xylolabs/Hy-MT3-1.8B-GGUF/resolve/48ef857287adb8e397c3f195712775ed011402f1',
  'https://hf-mirror.com/Xylolabs/Hy-MT3-1.8B-GGUF/resolve/48ef857287adb8e397c3f195712775ed011402f1',
];

const NAME = 'Hy-MT3-1.8B-IQ4_XS.gguf';
// Hy-MT3-1.8B 的 IQ4_XS 量化
export const MODEL: ModelFile = {
  name: NAME, bytes: 1_033_860_736, sha256: '88644e31bfd98daac80ecda6977cb57694f8af4b67b50caaacf4c83bc8836057', urls: SOURCES.map(s => `${s}/${NAME}`),
};

// 设置里的线程数：1–8 的整数，其他值取 4
export const threadsOf = (raw: unknown): number => intSetting(raw, 1, 8, 4);
