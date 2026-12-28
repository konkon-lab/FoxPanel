// 下载 VR 键盘的输入法引擎和词库到 vendor/rime(不纳入 git)：
// librime 官方 Windows 版的 rime.dll、librime 依赖包里的 OpenCC 简繁数据、四叶草拼音方案(含 THUOCL 和搜狗网络流行新词词库)、
// jaroomaji 日语罗马字方案(mozc、JMdict、KANJIDIC2 词库)、easy_en 英文单词方案、rime-prelude 的标点和按键配置，
// libhangul 的韩文汉字词库(hanja.txt)，librime-predict 的联想数据(整理成 predict/ 下繁体、简体两份联想表)，
// 以及各项目的许可证(含 rime.dll 里静态带着的插件和依赖库的)。
// 方案和词库的单个文件按完整的提交号取；发布包、方案、词库核对字节数和 sha256，许可证核对 sha256，不一致时报错并退出。
// 同一版本 librime 的 C 头文件和许可证放到 vendor/librime(纳入 git，scripts/gen-rime.ts 据此生成函数表)，已有且一致时不下载。
// 用法：node scripts/vendor-rime.ts

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extract, fetchResumable, fetchVerified, runScript, type RemoteFile } from './fetch-verified.ts';
import { predictTable } from './predict-table.ts';

const root = path.resolve(import.meta.dirname, '..');
const dest = path.join(root, 'vendor', 'rime');
const headers = path.join(root, 'vendor', 'librime');

export const LIBRIME = '1.17.0';
const LIBRIME_BUILD = '33e7814';
// rime.dll 里静态带着的三个插件的提交(librime 发布包里的 version-info.txt 写着)
const LIBRIME_LUA = 'ec52e48';
const LIBRIME_OCTAGRAM = 'dfcc151';
const LIBRIME_PREDICT = '920bd41';
const CLOVER = '1.1.4';
const PRELUDE = '082425ea0684bca36474415d4a0e8db9b016487e';
const JAROOMAJI = 'ff24623f1edb93e722d4886f1b522a6cbffa7291';
const EASY_EN = '54a4a07289412efc54134092c0d945f895a71ed3';
const LIBHANGUL = '23d2cd9d10d516d523d60c562dbcc7ea08139a09';
// 联想数据的两份语料(许可证取自这两个提交)
const ESSAY = '231c194e114d0cdd33cb8efb436d31faac55b8bc';
const OCTAGRAM_DATA = '97064b16a044c0766770e5805cf614e0c20cb535';
const GH = 'https://github.com';
const RAW = 'https://raw.githubusercontent.com';

// 三个发布包
export const SOURCES: Readonly<Record<'librime' | 'deps' | 'clover', RemoteFile>> = {
  librime: {
    url: `${GH}/rime/librime/releases/download/${LIBRIME}/rime-${LIBRIME_BUILD}-Windows-msvc-x64.7z`,
    bytes: 7_428_809, sha256: '7478c7caa4ff6b37de86daba1f7ce4a994a4f5ba24872a820fb2b3a9b01fed15',
  },
  deps: {
    url: `${GH}/rime/librime/releases/download/${LIBRIME}/rime-deps-${LIBRIME_BUILD}-Windows-msvc-x64.7z`,
    bytes: 3_622_532, sha256: '9ef5608d8a54ff52bbad7a9b4128de42b232f8e3dd1f5fd3bff42a0b1bacd7e8',
  },
  clover: {
    url: `${GH}/fkxxyz/rime-cloverpinyin/releases/download/${CLOVER}/clover.schema-${CLOVER}.zip`,
    bytes: 14_025_144, sha256: '327d6a6f9a67772440199ce4961ddae0aba40078285122d327584ff116fd478b',
  },
};

// 联想数据：librime-predict 发布 data-1.0 里生成 predict.db 用的文本(繁体，由 rime-essay 和 rime-octagram-data 的语料生成)
export const PREDICT: RemoteFile = {
  url: `${GH}/rime/librime-predict/releases/download/data-1.0/predict.txt`,
  bytes: 10_157_763, sha256: 'df0f7a9ef96569da402d9ea2376aefad4d15382ebcccb05ec84a0acbc00c7f83',
};
// 两份联想表在 vendor/rime/predict 下的文件名：繁体的照原文整理，简体的先经 OpenCC 转换
export const PREDICT_TABLES = { hant: 'hant.txt', hans: 'hans.txt' } as const;

const prelude = (name: string): string => `${RAW}/rime/rime-prelude/${PRELUDE}/${name}`;
const jaroomaji = (name: string): string => `${RAW}/lazyfoxchan/rime-jaroomaji/${JAROOMAJI}/${name}`;
const easyEn = (name: string): string => `${RAW}/BlindingDark/rime-easy-en/${EASY_EN}/${name}`;
// 直接下载的方案和词库文件，按保存到 vendor/rime 下的路径登记
export const FILES: Readonly<Record<string, RemoteFile>> = {
  'data/default.yaml': { url: prelude('default.yaml'), bytes: 1_593, sha256: '0628ada16651d56c4cdfcb8e45ddba23d4d585cc8be0580a62c4e077c0bcc141' },
  'data/key_bindings.yaml': { url: prelude('key_bindings.yaml'), bytes: 3_117, sha256: 'ee2476598b4cae89068b823868196eb07b5f72007a600814fe5804b39008b3ed' },
  'data/punctuation.yaml': { url: prelude('punctuation.yaml'), bytes: 2_107, sha256: 'd6f89592149098f0a2d0ed3e5c83f49adb6226cdf1d967b0bc0d293f4e5c496a' },
  'data/symbols.yaml': { url: prelude('symbols.yaml'), bytes: 28_473, sha256: '6d08969525bd66c67abf1791c99928079356bd0e673386c49c1959d2a52fdbba' },
  'data/jaroomaji.schema.yaml': { url: jaroomaji('jaroomaji.schema.yaml'), bytes: 21_454, sha256: 'c5602acc778686861f200d397259d0c93cacc2cbfc98391d33c10471c6cbbbd8' },
  'data/jaroomaji.dict.yaml': { url: jaroomaji('jaroomaji.dict.yaml'), bytes: 345, sha256: 'bd7053825bb00e7a4839a3aed3f14ffa5ddb847553d802068a0e9a1ec1744f1e' },
  'data/jaroomaji.user.dict.yaml': { url: jaroomaji('jaroomaji.user.dict.yaml'), bytes: 1_239, sha256: '4986e940ccff1760a1700f24e52cea5f0369e5eeeef40c364fe676e797d2a631' },
  'data/jaroomaji.kana_kigou.dict.yaml': { url: jaroomaji('jaroomaji.kana_kigou.dict.yaml'), bytes: 13_545, sha256: 'b615f1b902e60953516c9212e2d8a8c18b92c65e74bacc21e854d4dc65c1fc32' },
  'data/jaroomaji.mozc.dict.yaml': { url: jaroomaji('jaroomaji.mozc.dict.yaml'), bytes: 70_133_667, sha256: '5bfcd8c81e89d4c6d4dfed6468988f51f4d1ce1537c14fbb9110dcc880f8209a' },
  'data/jaroomaji.mozcemoji.dict.yaml': { url: jaroomaji('jaroomaji.mozcemoji.dict.yaml'), bytes: 304_812, sha256: 'fd03c26ab280c7140c9f54f1c572dab81d4ae98779904ce666278b888a8ff7bb' },
  'data/jaroomaji.jmdict.dict.yaml': { url: jaroomaji('jaroomaji.jmdict.dict.yaml'), bytes: 18_115_247, sha256: '7be22cbe0352cc236630f5c3df94d2d84e1cdb9b77812faf0c75420f76ea19a5' },
  'data/jaroomaji.kanjidic2.dict.yaml': { url: jaroomaji('jaroomaji.kanjidic2.dict.yaml'), bytes: 685_848, sha256: '6433cd8c4706f285e18e7b59b0e375e905a31f98001135ce8cb8d6a2c0afaf30' },
  'data/easy_en.schema.yaml': { url: easyEn('easy_en.schema.yaml'), bytes: 1_359, sha256: '34fad4619104f2f6ddd2571b650f6f9b4090cef17e60eb2ba957d9eb439f89e7' },
  'data/easy_en.dict.yaml': { url: easyEn('easy_en.dict.yaml'), bytes: 14_566_541, sha256: '4f039026b2746fa9b0d4d7a248cdf866b64609dca2317708f04e9e68ac7d868a' },
  'hanja.txt': { url: `${RAW}/libhangul/libhangul/${LIBHANGUL}/data/hanja/hanja.txt`, bytes: 6_452_537, sha256: 'b1004034589f1357daaea3534a6136f6b5ef825afa8779886b20f0b7908bbe3b' },
};
// librime 的许可证：[地址, sha256]
const LIBRIME_LICENSE = [`${RAW}/rime/librime/${LIBRIME}/LICENSE`, 'f67d27a6d2d586fcfed4b4c886a83747095396a39b6641e18e855086be2ec400'] as const;
// librime 的 C 头文件和许可证：保存到 vendor/librime 下的文件名 → [地址, sha256]
export const HEADERS: Readonly<Record<string, readonly [string, string]>> = {
  'rime_api.h': [`${RAW}/rime/librime/${LIBRIME}/src/rime_api.h`, '6eb5629162c44761e7b878f1b122f464de5c8685bd3cd5ac1e8519badc6d6424'],
  'rime_levers_api.h': [`${RAW}/rime/librime/${LIBRIME}/src/rime_levers_api.h`, 'b2ec30a89125f0fe5e91ea6cb209e8ae71e5f67fa87bc3d4a1dd3be3b5753b5a'],
  LICENSE: LIBRIME_LICENSE,
};
// 许可证：保存到 vendor/rime/licenses 下的文件名 → [地址, sha256]
export const LICENSES: Readonly<Record<string, readonly [string, string]>> = {
  'librime.txt': LIBRIME_LICENSE,
  'rime-cloverpinyin.txt': [`${RAW}/fkxxyz/rime-cloverpinyin/${CLOVER}/LICENSE`, 'e3a994d82e644b03a792a930f574002658412f62407f5fee083f2555c5f23118'],
  'rime-prelude.txt': [prelude('LICENSE'), 'da7eabb7bafdf7d3ae5e9f223aa5bdc1eece45ac569dc21b3b037520b4464768'],
  'OpenCC.txt': [`${RAW}/BYVoid/OpenCC/ver.1.1.9/LICENSE`, 'b534e465949558eec2597b04f5092b5e161236a68dfbfd04d547592ac3964308'],
  'THUOCL.txt': [`${RAW}/thunlp/THUOCL/master/LICENSE`, 'db4b8cca414db4cf487b933d07a0514f77caf44f9f3d392f2bc9d7ba0d511c58'],
  'rime-jaroomaji.txt': [jaroomaji('LICENSE'), '1ad7585641ef7b7f3468b2b954c281061b7c35a470efe63d07b9b35627bda662'],
  'mozc.txt': [`${RAW}/google/mozc/master/LICENSE`, '44cdd923b91ea9199293abecc2762c70c87dbf1e581c027a94c416368d1a648c'],
  'rime-easy-en.txt': [easyEn('LICENSE'), 'e3a994d82e644b03a792a930f574002658412f62407f5fee083f2555c5f23118'],
  'rime-essay.txt': [`${RAW}/rime/rime-essay/${ESSAY}/LICENSE`, 'da7eabb7bafdf7d3ae5e9f223aa5bdc1eece45ac569dc21b3b037520b4464768'],
  'rime-octagram-data.txt': [`${RAW}/lotem/rime-octagram-data/${OCTAGRAM_DATA}/LICENSE`, 'da7eabb7bafdf7d3ae5e9f223aa5bdc1eece45ac569dc21b3b037520b4464768'],
  // rime.dll 里静态带着的插件和依赖库(依赖库的版本是 librime 依赖包里的)
  'librime-lua.txt': [`${RAW}/hchunhui/librime-lua/${LIBRIME_LUA}/LICENSE`, 'c6bd4f58b13ae9d45c5e53adddeea5049114a25862797c6c6f64920431eea249'],
  // librime-octagram 的许可证文件是 GPL 第 3 版全文；LGPL-3.0 的几份数据引用的 GPL 也是这一份
  'GPL-3.0.txt': [`${RAW}/lotem/librime-octagram/${LIBRIME_OCTAGRAM}/LICENSE`, '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'],
  'librime-predict.txt': [`${RAW}/rime/librime-predict/${LIBRIME_PREDICT}/LICENSE`, '9b1bbdf15a381884b47dfd9422e68f6382170b2841c476afc076f2d448c7a59f'],
  'glog.txt': [`${RAW}/google/glog/v0.7.1/COPYING`, '136d48dea7a681413691f3db3098f6cf5ffaa3119d96d97bb83b8cff3ce38c4a'],
  'leveldb.txt': [`${RAW}/google/leveldb/1.23/LICENSE`, 'ccc19f1da0798ed666609b65a5b44dd8b3abe6fc08b9c0592eb76e82e174db19'],
  'marisa-trie.txt': [`${RAW}/s-yata/marisa-trie/v0.3.1/COPYING.md`, 'edf58dab34c3dc239ba4ba2d5d3d844d8c5b442aa4dd1149fac81b2d8c6cb8d1'],
  'yaml-cpp.txt': [`${RAW}/jbeder/yaml-cpp/0.8.0/LICENSE`, 'aa6fcc27be034e41e21dd832f9175bfe694a48491d9e14ff0fa278e19ad14f1b'],
  'Boost.txt': [`${RAW}/boostorg/boost/boost-1.84.0/LICENSE_1_0.txt`, 'c9bff75738922193e67fa726fa225535870d2aa1059f91452c411736284ad566'],
};
// Lua 的许可证写在 lua.h 末尾的注释里：[地址, sha256]
const LUA_HEADER = [`${RAW}/lua/lua/v5.4.8/lua.h`, '3b77329f9deed929a5cbe7a7d5fc81ebbb63fd869a49e0a9302fe9240caf1930'] as const;
// darts-clone 的许可证在 librime 依赖包里的位置
const DARTS_LICENSE = ['include', 'COPYING.darts-clone'];
// JMdict / KANJIDIC2 是 CC BY-SA 4.0，许可证全文在线提供
const JMDICT_NOTICE = [
  'JMdict 和 KANJIDIC2 词库(jaroomaji.jmdict / jaroomaji.kanjidic2)来自 Electronic Dictionary Research and Development Group，',
  '按 Creative Commons Attribution-ShareAlike 4.0 许可分发：https://www.edrdg.org/edrdg/licence.html',
  'https://creativecommons.org/licenses/by-sa/4.0/legalcode',
  '',
].join('\n');

// hanja.txt 开头的 # 注释为其 BSD 许可证
export function hanjaLicense(text: string): string {
  const lines = text.split('\n');
  const header = lines.slice(0, Math.max(0, lines.findIndex(l => !l.startsWith('#'))));
  return `${header.map(l => l.replace(/^# ?/, '')).join('\n')}\n`;
}

// lua.h 末尾那段用整行星号框起来的注释是 Lua 的许可证；找不到时抛出异常
export function luaLicense(header: string): string {
  const lines = header.split(/\r?\n/);
  const end = lines.findLastIndex(l => /^\*{20,}\/$/.test(l));
  const start = lines.findLastIndex((l, i) => i < end && /^\/\*{20,}$/.test(l));
  if (start < 0 || end < 0) throw new Error('lua.h 中缺少许可证注释');
  return `${lines.slice(start + 1, end).map(l => l.replace(/^\* ?/, '')).join('\n')}\n`;
}

// 把联想数据 source 整理成 to 文件夹里的两份联想表；简体的一份用 librime 依赖包(解压在 deps)里的 OpenCC 转换，
// 与 rime.dll 里的 OpenCC 同一版本。转换后的文本放在 source 旁边
export function writePredictTables(source: string, deps: string, to: string): void {
  const simplified = `${source}.hans`;
  execFileSync(path.join(deps, 'bin', 'opencc.exe'), ['-c', path.join(deps, 'share', 'opencc', 't2s.json'), '-i', source, '-o', simplified]);
  fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(to, PREDICT_TABLES.hant), predictTable(fs.readFileSync(source, 'utf8')));
  fs.writeFileSync(path.join(to, PREDICT_TABLES.hans), predictTable(fs.readFileSync(simplified, 'utf8')));
}

// 全部内容在临时目录的 out/ 里备齐，都成功了才换掉 vendor/rime；中途失败时 vendor/rime 保持原样
async function main(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-rime-'));
  const out = path.join(tmp, 'out');
  const data = path.join(out, 'data');
  const licenses = path.join(out, 'licenses');
  try {
    fs.mkdirSync(data, { recursive: true });
    fs.mkdirSync(licenses);

    for (const [name, source] of Object.entries(SOURCES)) {
      const file = path.join(tmp, path.basename(source.url));
      await fetchResumable(source, file);
      extract(file, path.join(tmp, name));
    }
    fs.copyFileSync(path.join(tmp, 'librime', 'dist', 'lib', 'rime.dll'), path.join(out, 'rime.dll'));
    fs.cpSync(path.join(tmp, 'deps', 'share', 'opencc'), path.join(data, 'opencc'), { recursive: true });
    fs.cpSync(path.join(tmp, 'clover'), data, { recursive: true });

    for (const [f, source] of Object.entries(FILES)) await fetchResumable(source, path.join(out, f));
    const predict = path.join(tmp, 'predict.txt');
    await fetchResumable(PREDICT, predict);
    writePredictTables(predict, path.join(tmp, 'deps'), path.join(out, 'predict'));
    for (const [f, [url, hash]] of Object.entries(LICENSES)) await fetchVerified(url, path.join(licenses, f), hash);
    fs.copyFileSync(path.join(tmp, 'deps', ...DARTS_LICENSE), path.join(licenses, 'darts-clone.txt'));
    const luaHeader = path.join(tmp, 'lua.h');
    await fetchVerified(LUA_HEADER[0], luaHeader, LUA_HEADER[1]);
    fs.writeFileSync(path.join(licenses, 'Lua.txt'), luaLicense(fs.readFileSync(luaHeader, 'utf8')));
    fs.writeFileSync(path.join(licenses, 'JMdict-KANJIDIC2.txt'), JMDICT_NOTICE);
    fs.writeFileSync(path.join(licenses, 'libhangul-hanja.txt'), hanjaLicense(fs.readFileSync(path.join(out, 'hanja.txt'), 'utf8')));

    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(out, dest, { recursive: true });
    for (const [f, [url, hash]] of Object.entries(HEADERS)) await fetchVerified(url, path.join(headers, f), hash);
    console.log(`已下载到 ${dest}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

await runScript(import.meta.filename, main);
