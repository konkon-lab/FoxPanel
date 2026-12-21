// 下载虚拟麦克风所用的驱动包 VB-CABLE 到 vendor/vbcable(不纳入 git)：VB-Audio 发布的驱动包(zip)中的全部文件原样存放于该文件夹，并另写一份来源说明。
// VB-CABLE 是 VB-Audio 的捐赠软件，不是开源软件；按 VB-Audio 的许可条款原样分发，包内文件不得缺少、不得修改。
// 驱动包按固定地址获取，核对字节数和 sha256，下载完成的文件保存在 node_modules/.cache/foxpanel-vbcable；解出的每个文件逐一核对 sha256，
// 包内文件与名单不一致时报错。vendor/vbcable 中文件齐全且内容匹配时不重复下载。全部备齐后，删除名单以外的文件。
// 用法：node scripts/vendor-vbcable.ts

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { download, type Wanted } from '../components/_shared/download.ts';
import { sha256, strays } from './fetch-verified.ts';

const root = path.resolve(import.meta.dirname, '..');
const dest = path.join(root, 'vendor', 'vbcable');
const cache = path.join(root, 'node_modules', '.cache', 'foxpanel-vbcable');
// Windows 自带的 bsdtar，可解 zip
const TAR = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');

export const PACK = 46;                                              // 驱动包的版本(文件名中的 Pack 号)
export const PRODUCT_URL = 'https://vb-cable.com';                   // 产品页面，含捐赠入口
export const TERMS_URL = 'https://vb-audio.com/Services/licensing.htm';   // VB-Audio 的许可条款
export const SETUP = 'VBCABLE_Setup_x64.exe';                        // 64 位系统的安装程序
export const NOTICE_FILE = 'NOTICE.txt';                             // 来源说明的文件名
export const ATTEMPTS = 12;                                          // 驱动包的最大下载次数
export const PAUSE_MS = 5_000;                                       // 两次下载之间的等待时间(毫秒)

// 驱动包(zip)
export interface Pack extends Wanted {
  url: string;
  files: Readonly<Record<string, string>>;                           // 包内的全部文件：文件名 → sha256
}

export const PACKAGE: Pack = {
  url: `https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack${PACK}.zip`,
  bytes: 1_324_680,
  sha256: 'bc44e8974191a5a2427d6c979e2dab08dbb09925f3f435dfa2f0ba3e45b6eb90',
  files: {
    'VBCABLE_ControlPanel.exe': '057d0965a633924acbb6bf6f74f3920e7abc65920f56976bb1d8d1e9fb8c43a1',
    'VBCABLE_Setup.exe': '01ffc86b623ff3c75a883aa900c0215a89482988e1c8e55988fc0a9fb513dbed',
    'VBCABLE_Setup_x64.exe': '734c35dfa6d98f48782a451633ceb471166ec70d60482fd89a1123d0ee3c4f41',
    'pin_in.ico': '934865449455103c1c5997d8220acd160c3891f8a870f8e745b743d12681ac42',
    'pin_out.ico': 'e8728a811e1f1af7d2ba31f77e47d449d5bba091e3e89a0df325ac7a3e67652c',
    'readme.txt': 'f865f3e78e37006d48e56c93f51eff4ca79acda9969854400d79bfa3db38a8d5',
    'vbMmeCable64_2003.inf': '73aa40eef245da221c6fc6ea3299983421c9a9051df8da7414652304f01bb835',
    'vbMmeCable64_vista.inf': '340feb0ce66ffb7922595a763bf23d2fec07bed9e50b6cb6327e559174c515d4',
    'vbMmeCable64_win10.inf': 'cecf9181b6c85842d707330efc594824a749a1d9e01db46eba0e60e72f0a66ee',
    'vbMmeCable64_win7.inf': 'da35387ccfe813f5c553bb7e0caf4e67adbb4429e742c2bd3c2014f80e6ec516',
    'vbMmeCable_2003.inf': '64b67f80535d92a1a8625b4c9b9f7302ed959cb375947ca993b8cbaf205d3569',
    'vbMmeCable_vista.inf': '50761a7e817b3a5e96a4eb8e3d31fbc249b0601343dcb732dd3cbe0b0a70f232',
    'vbMmeCable_win7.inf': '5664f33116c1021f4280cfde1c571554fbb70b5480bd58a4fd53b281cd4f515c',
    'vbMmeCable_xp.inf': '58d9737fa732c11c8cc52839a3f61ecf2cb2a98a7dfffe423e3e591de7f56d46',
    'vbaudio_cable64_2003.cat': '70f88e34c857c999367eb5b0303e23f5676b15a79ed4054f374749232baa0e3a',
    'vbaudio_cable64_2003.sys': '5a726f3f1616f587c9f118bf337fd359df3f7cb9fc967a14229d59a31f2a9720',
    'vbaudio_cable64_vista.cat': 'cc17731e91f2f071e4a108bba34a2b8dcb69ea5975f4b9c39fcbc670e5cf15fb',
    'vbaudio_cable64_vista.sys': '703572fa9e8aa1616e6b2abd36b91a4718de77eadc02ae05ed2c8f304d058afc',
    'vbaudio_cable64_win10.cat': '5d24c17858b49ad83bb856c66c24c5c2aecdb89cbaae2f8179c15d351124fa9f',
    'vbaudio_cable64_win10.sys': '7ebcbbe7004d185f7b29613cd27fdc2dd71c1712224b767a74d2f66bdc33a7ef',
    'vbaudio_cable64_win7.cat': '800b541f06bba3925ba058e7cc7ca837cfd4d845e073309eb2a9d36a2626403a',
    'vbaudio_cable64_win7.sys': 'c7f3be383c81ab9aa642479f95872e40e19a4cfd72d4c8d7de80abc11b713e21',
    'vbaudio_cable64arm_win10.sys': '85c217af826c2e1d478b52afc7c2248889c8478030d44e8134bd4c23b8915216',
    'vbaudio_cable_2003.cat': '23a10e3bcd6ffe0de6d3d67830be4c447724b3299e13e954dd6bd2257cf55da1',
    'vbaudio_cable_2003.sys': '9650e20c38429d4680a7e603ecbe6601914ec4c94f8473112f21515bf53b84cf',
    'vbaudio_cable_vista.cat': '810b30193a400b1559302c23f81ef8aaadf038b3caf3aff9bf200b59688a2def',
    'vbaudio_cable_vista.sys': '8b02c26313b75ceb8fb9bd16b6b167cf70d7f3bc977dfc1986c0859f8c72b49f',
    'vbaudio_cable_win7.cat': '1c38afacf115818c925bc26faf216e3563e85bbc4d6d793e5f76f2aa670d08e7',
    'vbaudio_cable_win7.sys': 'd047e3ee66e3ee023e598232ea22aa28dbb39adeabe818adfb2a72ab738df0b9',
    'vbaudio_cable_xp.cat': '51434ebbda13caf3c7617ef3035126baacca3e523feaf6828b398d52503d70d2',
    'vbaudio_cable_xp.sys': '9f9bc80a96cc94c761887749e51d9b4fb7ee6741ce624b8b2f9f85cd2e3fb02e',
  },
};

// 来源说明，写入 vendor/vbcable/NOTICE.txt
export const NOTICE = [
  '本文件夹里的文件及其来源：',
  '',
  `除本文件外，都是 VB-CABLE 驱动包(Pack ${PACK})里的文件，原样未改，一个不少。`,
  '',
  'VB-CABLE 是 VB-Audio Software(Vincent Burel)的产品，版权归 Vincent Burel 所有。',
  'VB-CABLE 是捐赠软件(donationware)，不是开源软件；按 VB-Audio 的许可条款原样分发：',
  `                 ${TERMS_URL}`,
  '驱动包的来源：',
  `                 ${PACKAGE.url}`,
  '产品页面，可在此向作者捐赠：',
  `                 ${PRODUCT_URL}`,
  '',
  '这里只有 VB-CABLE；VB-CABLE A+B、VB-CABLE C+D 不在其中。',
  '包里自带的说明和最终用户许可协议见 readme.txt。',
  '',
  `All files in this folder except this notice are the VB-CABLE driver package (Pack ${PACK}), unmodified and complete.`,
  'VB-CABLE is a product of VB-Audio Software (Vincent Burel). It is donationware, not open-source software,',
  `and is redistributed as is under the VB-Audio licensing terms: ${TERMS_URL}`,
  `Product page and donations: ${PRODUCT_URL}`,
  'VB-CABLE A+B and VB-CABLE C+D are not included.',
  '',
].join('\n');

// vendor/vbcable 中应有的全部文件(均位于最外层)
export function wanted(): string[] {
  return [...Object.keys(PACKAGE.files), NOTICE_FILE];
}

// 该路径的文件内容是否与 sha256 匹配
const matches = (file: string, hash: string): boolean => fs.existsSync(file) && sha256(fs.readFileSync(file)) === hash;

// 驱动包的全部文件在 dir 中是否齐全且内容一致
export function unpackedPresent(dir: string, pack: Pack): boolean {
  return Object.entries(pack.files).every(([name, hash]) => matches(path.join(dir, name), hash));
}

// 文件夹中的全部文件(相对路径，正斜杠，按名称排序)
export function listed(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
}

// 解出的文件与名单的差异：包内多出的、包内缺少的；均为空时一致
export function mismatch(found: readonly string[], pack: Pack): { extra: string[]; missing: string[] } {
  const names = Object.keys(pack.files);
  return { extra: found.filter(f => !names.includes(f)), missing: names.filter(n => !found.includes(n)) };
}

// 执行 run，失败时等待 pauseMs 毫秒后重试，最多 attempts 次；每次失败调用 failed，全部失败时抛出最后一次的异常
export async function retrying<T>(run: () => Promise<T>, attempts: number, pauseMs: number, wait: (ms: number) => Promise<void>, failed: (attempt: number, e: unknown) => void): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (e) {
      failed(attempt, e);
      if (attempt >= attempts) throw e;
      await wait(pauseMs);
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

// 将 zip 中的全部文件解压到 to(解压前清空 to)，核对文件名单和每个文件的 sha256；不匹配时抛出异常
export function extract(zip: string, to: string, pack: Pack): void {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  execFileSync(TAR, ['-xf', zip, '-C', to]);
  const { extra, missing } = mismatch(listed(to), pack);
  if (extra.length || missing.length) {
    throw new Error(`${path.basename(zip)} 里的文件和名单不一致\n  名单里没有的：${extra.join('、') || '无'}\n  包里没有的：${missing.join('、') || '无'}`);
  }
  for (const [name, hash] of Object.entries(pack.files)) {
    const got = sha256(fs.readFileSync(path.join(to, name)));
    if (got !== hash) throw new Error(`sha256 不一致：${path.basename(zip)} 里的 ${name}\n  记下的 ${hash}\n  解出的 ${got}`);
  }
}

// 下载驱动包(缓存中已有且一致的不重复下载)，解压全部文件到 vendor/vbcable；文件名单或任一文件的 sha256 不匹配时抛出异常
async function unpack(pack: Pack): Promise<void> {
  const zip = path.join(cache, path.basename(pack.url));
  if (!(fs.existsSync(zip) && fs.statSync(zip).size === pack.bytes && matches(zip, pack.sha256))) {
    fs.rmSync(zip, { force: true });
    console.log(`下载 ${pack.url}`);
    // 该服务器常在 TLS 握手时断开连接：间隔片刻后重试
    await retrying(() => download(zip, [pack.url], pack, { fetch }), ATTEMPTS, PAUSE_MS, sleep, (attempt, e) => {
      console.log(`第 ${attempt} / ${ATTEMPTS} 次下载失败：${e instanceof Error ? e.message : String(e)}`);
    });
  }
  const out = path.join(cache, 'unpacked');
  extract(zip, out, pack);
  fs.mkdirSync(dest, { recursive: true });
  for (const name of Object.keys(pack.files)) fs.copyFileSync(path.join(out, name), path.join(dest, name));
  fs.rmSync(out, { recursive: true, force: true });
}

async function main(): Promise<void> {
  if (unpackedPresent(dest, PACKAGE)) console.log(`已有 ${SETUP}`);
  else await unpack(PACKAGE);
  fs.writeFileSync(path.join(dest, NOTICE_FILE), NOTICE);
  // 整个文件夹打入安装包：仅保留名单内的文件
  for (const stray of strays(dest, wanted())) {
    fs.rmSync(path.join(dest, stray));
    console.log(`已删除 ${stray}`);
  }
  console.log('vendor/vbcable 已就绪');
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  await main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
