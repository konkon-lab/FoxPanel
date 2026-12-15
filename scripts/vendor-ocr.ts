// 下载截图翻译组件识别文字所需的文件到 vendor/ocr(不纳入 git)：带 DirectML 的 onnxruntime.dll(Windows x64，官方只发布在 NuGet 上)
// 和用显卡时它要的 DirectML.dll，PaddleOCR 仓库里各识别模型的字典，以及它们的许可证和来源说明。识别模型本身不在这里，由用户在组件详情里下载。
// 各个包按版本号取，核对字节数和 sha256，下载完成的文件保存在 node_modules/.cache/foxpanel-ocr；从包里解出的每个文件再各对一次 sha256。
// 字典和许可证按完整的提交号取，对 sha256。vendor/ocr 里已经有、内容对得上的不重下。全部备齐后，名单以外的文件删掉。
// 用法：node scripts/vendor-ocr.ts

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { download, type Wanted } from '../components/_shared/download.ts';
import { fetchVerified, sha256 } from './fetch-verified.ts';

const root = path.resolve(import.meta.dirname, '..');
const dest = path.join(root, 'vendor', 'ocr');
const cache = path.join(root, 'node_modules', '.cache', 'foxpanel-ocr');
// Windows 自带的 bsdtar，可解 zip
const TAR = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
const GH = 'https://github.com';
const RAW = 'https://raw.githubusercontent.com';

export const ORT = '1.24.4';                                        // ONNX Runtime(带 DirectML 的包)的版本
export const DIRECTML = '1.15.4';                                   // DirectML 的版本：ONNX Runtime 包中声明依赖的版本
const PADDLEOCR = 'b03f46425e8ff4442b268ce449e3eef758146cd4';       // PaddleOCR 仓库的提交(标签 v3.7.0)

// 一个要下载的 NuGet 包(zip 格式)
export interface Package extends Wanted {
  url: string;
  version: string;
  nuspec: string;                                                    // 包里的说明文件，里面写着版本号
  files: Readonly<Record<string, readonly [string, string]>>;        // 要解出的文件：保存到 vendor/ocr 下的路径 → [包里的路径, sha256]
}

// NuGet 包的说明文件(.nuspec)的内容 → 版本号
export const nuspecVersion = (text: string): string | undefined => /<metadata\b[\s\S]*?<version>([^<]+)<\/version>/.exec(text)?.[1]?.trim();

const nuget = (id: string, version: string): string => `https://api.nuget.org/v3-flatcontainer/${id}/${version}/${id}.${version}.nupkg`;

export const PACKAGES: readonly Package[] = [
  // ONNX Runtime。处理器和显卡都用这一份
  {
    url: nuget('microsoft.ml.onnxruntime.directml', ORT),
    version: ORT,
    bytes: 12_458_649,
    sha256: '57e9f11b73437bef7a309496135d4c1f96b1a8e9ddba60013fa27bfc1d788681',
    nuspec: 'Microsoft.ML.OnnxRuntime.DirectML.nuspec',
    files: {
      'onnxruntime.dll': ['runtimes/win-x64/native/onnxruntime.dll', 'e7eedec6a6f26dc39dc948276a75ef6d2bee3fff944d874ceed0bbd3b97bff40'],
      'licenses/onnxruntime.txt': ['LICENSE', 'c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674'],
      'licenses/onnxruntime-third-party.txt': ['ThirdPartyNotices.txt', 'fb0af774b4d7cffc5b9d046f2aaeade2f37df2f80abf8033c95dfffcc77a8866'],
    },
  },
  // DirectML。运行库用显卡时从自己所在的文件夹加载它，不用 Windows 自带的(版本常常太旧)
  {
    url: nuget('microsoft.ai.directml', DIRECTML),
    version: DIRECTML,
    bytes: 202_292_617,
    sha256: '4e7cb7ddce8cf837a7a75dc029209b520ca0101470fcdf275c1f49736a3615b9',
    nuspec: 'Microsoft.AI.DirectML.nuspec',
    files: {
      'DirectML.dll': ['bin/x64-win/DirectML.dll', '9c9e6d822561c6c41b90e6994b3e8857cf1d66dbfb1e0c4c799c7c89b4e92da1'],
      'licenses/DirectML.txt': ['LICENSE.txt', 'a05138e3a085ff60a44881eedfa58dccb03ecc1d7b1f6ae888418e8c2fec4b8d'],
      'licenses/DirectML-third-party.txt': ['ThirdPartyNotices.txt', '2c95795c13ff48a58b6ed916f37901c23d964b5d9d601af422f17ad2172e7950'],
    },
  },
];

const dict = (name: string): string => `${RAW}/PaddlePaddle/PaddleOCR/${PADDLEOCR}/ppocr/utils/dict/${name}`;
// 识别模型的字典(一行一项，行号对着模型输出的类别)：保存到 vendor/ocr/dict 下的文件名 → [地址, sha256]
export const DICTS: Readonly<Record<string, readonly [string, string]>> = {
  'ppocrv6_dict.txt': [dict('ppocrv6_dict.txt'), 'b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d'],
  'ppocrv5_korean_dict.txt': [dict('ppocrv5_korean_dict.txt'), 'a88071c68c01707489baa79ebe0405b7beb5cca229f4fc94cc3ef992328802d7'],
  'ppocrv5_eslav_dict.txt': [dict('ppocrv5_eslav_dict.txt'), '3e95f1581557162870cacdba5af91a4c6be2890710d395b0c3c7578e7ee5e6eb'],
  'ppocrv5_cyrillic_dict.txt': [dict('ppocrv5_cyrillic_dict.txt'), 'db40aa52ceb112055be80c694afdf655d5d2c4f7873704524cc16a447ca913ba'],
  'ppocrv5_arabic_dict.txt': [dict('ppocrv5_arabic_dict.txt'), '7f92f7dbb9b75a4787a83bfb4f6d14a8ab515525130c9d40a9036f61cf6999e9'],
  'ppocrv5_el_dict.txt': [dict('ppocrv5_el_dict.txt'), '31defc62c0c3ad3674a82da6192226a2ba98ef4ff014a7045cb88d59f9c3de31'],
  'ppocrv5_th_dict.txt': [dict('ppocrv5_th_dict.txt'), '57f5406f94bb6688fb7077f7be65f08bbd71cecf48c01ea26c522cb5c4836b7a'],
};

// 直接下载的许可证：保存到 vendor/ocr/licenses 下的文件名 → [地址, sha256]
export const LICENSES: Readonly<Record<string, readonly [string, string]>> = {
  // 字典和各识别模型都是 Apache-2.0，这一份是 Apache 许可证第 2 版全文
  'PaddleOCR.txt': [`${RAW}/PaddlePaddle/PaddleOCR/${PADDLEOCR}/LICENSE`, '3840c5c0c61c294264d2dd77b8777be6ddd90121ef4e0e64abcd22edea581d6e'],
};

// 来源说明，写进 vendor/ocr/NOTICE.txt
const NOTICE = [
  '本文件夹里的文件及其来源：',
  '',
  `onnxruntime.dll  ONNX Runtime ${ORT}，带 DirectML，Microsoft Corporation(MIT)`,
  `                 ${PACKAGES[0]?.url}`,
  '                 里面带着的第三方代码的声明见 licenses/onnxruntime-third-party.txt',
  `DirectML.dll     DirectML ${DIRECTML}，Microsoft Corporation(微软软件许可条款，不是开源软件，见 licenses/DirectML.txt)`,
  `                 ${PACKAGES[1]?.url}`,
  '                 里面带着的第三方代码的声明见 licenses/DirectML-third-party.txt',
  'dict/            PP-OCRv6、PP-OCRv5 各识别模型的字典，PaddlePaddle Authors(Apache-2.0)',
  `                 ${GH}/PaddlePaddle/PaddleOCR/tree/${PADDLEOCR}/ppocr/utils/dict`,
  '',
  '识别模型(PP-OCRv6、PP-OCRv5，Apache-2.0)不在这里，由用户在组件详情里下载：',
  '                 https://huggingface.co/PaddlePaddle',
  '',
  '许可证全文在 licenses/ 下。',
  '',
].join('\n');

// vendor/ocr 里该有的全部文件(相对路径，正斜杠)
export function wanted(): string[] {
  return [...PACKAGES.flatMap(p => Object.keys(p.files)), ...Object.keys(DICTS).map(name => `dict/${name}`), ...Object.keys(LICENSES).map(name => `licenses/${name}`), 'NOTICE.txt'];
}

// 一个文件夹里名单以外的文件。文件名不分大小写地比：Windows 的文件系统里只差大小写的是同一个文件
export function strays(dir: string, names: readonly string[]): string[] {
  const keep = new Set(names.map(name => name.toLowerCase()));
  const found = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
  return found.filter(f => !keep.has(f.toLowerCase()));
}

// 这个位置上的文件内容对不对得上 sha256
const matches = (file: string, hash: string): boolean => fs.existsSync(file) && sha256(fs.readFileSync(file)) === hash;

// 一个包所需的文件在 dir 中是否齐全且内容一致
export function unpackedPresent(dir: string, pkg: Package): boolean {
  return Object.entries(pkg.files).every(([to, [, hash]]) => matches(path.join(dir, to), hash));
}

// 下载一个包(缓存中已有且一致的不重复下载)，解压所需的文件到 vendor/ocr；版本号、哪个文件的 sha256 对不上时抛出异常
async function unpack(pkg: Package): Promise<void> {
  const zip = path.join(cache, path.basename(pkg.url));
  if (!(fs.existsSync(zip) && fs.statSync(zip).size === pkg.bytes && matches(zip, pkg.sha256))) {
    fs.rmSync(zip, { force: true });
    console.log(`下载 ${pkg.url}`);
    await download(zip, [pkg.url], pkg, { fetch });
  }
  const out = path.join(cache, 'unpacked');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  execFileSync(TAR, ['-xf', zip, '-C', out, pkg.nuspec, ...Object.values(pkg.files).map(([from]) => from)]);
  const version = nuspecVersion(fs.readFileSync(path.join(out, pkg.nuspec), 'utf8'));
  if (version !== pkg.version) throw new Error(`${path.basename(zip)} 里的版本号是 ${version}，不是 ${pkg.version}`);
  for (const [to, [from, hash]] of Object.entries(pkg.files)) {
    const data = fs.readFileSync(path.join(out, from));
    const got = sha256(data);
    if (got !== hash) throw new Error(`sha256 不一致：${path.basename(zip)} 里的 ${from}\n  记下的 ${hash}\n  解出的 ${got}`);
    fs.mkdirSync(path.dirname(path.join(dest, to)), { recursive: true });
    fs.writeFileSync(path.join(dest, to), data);
  }
  fs.rmSync(out, { recursive: true, force: true });
}

async function main(): Promise<void> {
  for (const pkg of PACKAGES) {
    if (unpackedPresent(dest, pkg)) console.log(`已有 ${Object.keys(pkg.files)[0]}`);
    else await unpack(pkg);
  }
  for (const [name, [url, hash]] of Object.entries(DICTS)) await fetchVerified(url, path.join(dest, 'dict', name), hash);
  for (const [name, [url, hash]] of Object.entries(LICENSES)) await fetchVerified(url, path.join(dest, 'licenses', name), hash);
  fs.writeFileSync(path.join(dest, 'NOTICE.txt'), NOTICE);
  // 整个文件夹进安装包：只留名单里的文件
  for (const stray of strays(dest, wanted())) {
    fs.rmSync(path.join(dest, stray));
    console.log(`已删除 ${stray}`);
  }
  console.log('vendor/ocr 已就绪');
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  await main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
