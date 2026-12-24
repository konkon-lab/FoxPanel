// 识别文字用的模型：各组(一个检测模型、一个识别模型、识别模型的字典)的文件名、字节数、sha256 和下载地址，
// 设置里的值的收窄，以及模型、运行库、字典各在哪个文件夹。模型由用户下载到数据文件夹，运行库和字典随程序分发。

import { intSetting } from '../../_shared/int-setting.ts';
import type { ModelFile } from '../../_shared/model-library.ts';

// 一组模型，也是设置 reader 的值
export type Pack = 'standard' | 'accurate' | 'korean' | 'eslav' | 'cyrillic' | 'arabic' | 'greek' | 'thai';
export const PACKS: readonly Pack[] = ['standard', 'accurate', 'korean', 'eslav', 'cyrillic', 'arabic', 'greek', 'thai'];

const ORG = 'PaddlePaddle';   // 各模型仓库所在的组织
const FILE = 'inference.onnx';   // 模型在各仓库里的文件名

// 一个模型：repo 是仓库名(放在模型文件夹里的文件名是它去掉末尾的 _onnx 再加 .onnx)，
// modelscope、huggingface 是两处仓库各自的提交；下载地址依次是 ModelScope、Hugging Face、Hugging Face 的镜像，三处内容相同
function model(repo: string, bytes: number, sha256: string, modelscope: string, huggingface: string): ModelFile {
  return {
    name: `${repo.replace(/_onnx$/, '')}.onnx`, bytes, sha256,
    urls: [
      `https://modelscope.cn/models/${ORG}/${repo}/resolve/${modelscope}/${FILE}`,
      `https://huggingface.co/${ORG}/${repo}/resolve/${huggingface}/${FILE}`,
      `https://hf-mirror.com/${ORG}/${repo}/resolve/${huggingface}/${FILE}`,
    ],
  };
}

// 检测模型(找出各行文字在哪)
const DET_SMALL = model('PP-OCRv6_small_det_onnx', 9_880_512, 'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e',
  '37b02eded8dbca659f8ee5d51f822ea1ebd9bcba', '28fe5895c24fd108c19eb3e8479f4ab385fbfc62');
const DET_MEDIUM = model('PP-OCRv6_medium_det_onnx', 62_032_837, 'eb13b44b25bb36f89528b68720af8a61d9cf381176107f465db1757b65d086e1',
  '8cb026ecab7a28b7f7e479dccd7f93ebe3ff47c1', '61323801669c338b7891481ec7bac61ce31b576a');

// 一组模型的文件，和它识别的文字的书写方向
export interface ReaderFiles {
  det: ModelFile;   // 检测模型
  rec: ModelFile;   // 识别模型
  dict: string;     // 识别模型的字典(DICTS 文件夹里的文件名)
  rtl: boolean;     // 识别的文字从右往左书写
}

export const READERS: Readonly<Record<Pack, ReaderFiles>> = {
  // 中文、英文、日文和拉丁字母的语言
  standard: {
    det: DET_SMALL, dict: 'ppocrv6_dict.txt', rtl: false,
    rec: model('PP-OCRv6_small_rec_onnx', 21_159_378, '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634',
      'ba215b1cc49d9ed4459d161b96778e8643fe0c1f', 'b8f84f0b80c529de40b4fbb3544b84fa7233a513'),
  },
  accurate: {
    det: DET_MEDIUM, dict: 'ppocrv6_dict.txt', rtl: false,
    rec: model('PP-OCRv6_medium_rec_onnx', 76_554_979, '9c09abf0957f7968c7586464b7397b84ad2387a0497a351af40e9acc71b673ba',
      '4b0e4965d5d68d048ec6ff9e1fdaaaaed0b7abd5', '50c7eacafc52fa7bcf4194e8cd08e46f8558504b'),
  },
  korean: {
    det: DET_SMALL, dict: 'ppocrv5_korean_dict.txt', rtl: false,
    rec: model('korean_PP-OCRv5_mobile_rec_onnx', 13_418_787, '92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08',
      '680fae0e83e0b3866d54bd8a4ea1684c9786e19e', '5c6f574b8e2230adf4287b33e736d71b9fabd28e'),
  },
  // 俄文、乌克兰文、白俄罗斯文
  eslav: {
    det: DET_SMALL, dict: 'ppocrv5_eslav_dict.txt', rtl: false,
    rec: model('eslav_PP-OCRv5_mobile_rec_onnx', 7_887_627, 'b3018ef2b09a0250b6e0c8e871c927098363e5fd4df890cc68e8358eb0aaf1bd',
      'c21f261c5b4a858315067123f27381468351b67b', '9a32171fc5718746875e1a261818884517975013'),
  },
  // 其余用西里尔字母的语言
  cyrillic: {
    det: DET_SMALL, dict: 'ppocrv5_cyrillic_dict.txt', rtl: false,
    rec: model('cyrillic_PP-OCRv5_mobile_rec_onnx', 8_048_799, '5371ee1ddaa7983cc62d0818d99e982b6804638c85e4f960d59a574094e172e5',
      'a4528d69e41a699dac521f47c8ea41741a12e6f9', '2cef88145434beb8afa9dd82d77d799eb1ad7b29'),
  },
  arabic: {
    det: DET_SMALL, dict: 'ppocrv5_arabic_dict.txt', rtl: true,
    rec: model('arabic_PP-OCRv5_mobile_rec_onnx', 7_998_947, '799113ebf267fbe742deb99eb36e8d42c9ddc5291ceacf92add41b4d52a59110',
      '359e599dfbc299d025184914c423d571adb70fc4', '14aaedcd75825982689ecf5cd64ab33ee083215a'),
  },
  greek: {
    det: DET_SMALL, dict: 'ppocrv5_el_dict.txt', rtl: false,
    rec: model('el_PP-OCRv5_mobile_rec_onnx', 7_808_735, '2acf17fcaea2bc81b878e311e6263b8885f48bb03796f75f9f30ed3242bbaa6d',
      'a4cfdc1e7e6f02f09418ac8481b56e1ca6ed6de0', '8152b89d2ee0e1d4c92decab75fe75e5e3d836b6'),
  },
  thai: {
    det: DET_SMALL, dict: 'ppocrv5_th_dict.txt', rtl: false,
    rec: model('th_PP-OCRv5_mobile_rec_onnx', 7_891_015, '27618be66018f8598ac0a526a593f9f1cebf794e7eded93428e8fb016e537f5f',
      '484b1b156c94afe243654f64ee374a7568d522a5', '1d4adbbafb1034a2fd6618498575b81ea7b69f69'),
  },
};

// 各组要下载的全部文件
export function packsOf(): Record<Pack, ModelFile[]> {
  const files = (pack: Pack): ModelFile[] => [READERS[pack].det, READERS[pack].rec];
  return {
    standard: files('standard'), accurate: files('accurate'), korean: files('korean'), eslav: files('eslav'),
    cyrillic: files('cyrillic'), arabic: files('arabic'), greek: files('greek'), thai: files('thai'),
  };
}

// 设置里的 reader：PACKS 里的值用它，别的值按 standard
export function packOf(raw: unknown): Pack {
  return PACKS.find(pack => pack === raw) ?? 'standard';
}

// 设置里的线程数：1–8 的整数，别的值按 4
export const threadsOf = (raw: unknown): number => intSetting(raw, 1, 8, 4);

export const MODELS_FOLDER: readonly string[] = ['screen-translate', 'models'];      // 模型文件夹，在数据文件夹里
export const RUNTIME: readonly string[] = ['vendor', 'ocr', 'onnxruntime.dll'];      // 运行库(带 DirectML)，在程序目录里
export const DICTS: readonly string[] = ['vendor', 'ocr', 'dict'];                   // 字典所在的文件夹，在程序目录里
