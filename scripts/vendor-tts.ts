// 从源码构建本地合成服务的引擎到 vendor/tts(不纳入 git)：qwentts.cpp 和 ggml 各打上一个补丁(scripts/vendor-tts.*.patch)，
// 编成一个带 Vulkan 后端的 qwen.dll，运行库静态链接，只依赖显卡驱动带的 vulkan-1.dll 和系统库；附源码和头文件的许可证。
// 源码按完整的提交号取；CMake、Ninja、Vulkan SDK 按写死的版本下载，核对字节数和 sha256。源码、工具和中间文件放在
// node_modules/.cache/foxpanel-tts，保留供下次构建使用。vendor/tts 里已经是同样的源码、补丁、工具和选项构建出来的时不重建。
// 要有 Git，和带 C++ 工具集的 Visual Studio 2022 或更新的版本。
// 用法：node scripts/vendor-tts.ts

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { download, type Wanted } from '../components/_shared/download.ts';
import { systemProgram } from '../src/main/paths.ts';
import { fetchVerified, sha256 } from './fetch-verified.ts';

const root = path.resolve(import.meta.dirname, '..');
const dest = path.join(root, 'vendor', 'tts');
const cache = path.join(root, 'node_modules', '.cache', 'foxpanel-tts');
const DLL = 'qwen.dll';
const STAMP = 'build.json';   // vendor/tts 中记录构建所用的来源和选项
const GH = 'https://github.com';
const RAW = 'https://raw.githubusercontent.com';
const MB = 1_048_576;

// 源码：[仓库, 提交]。ggml 是引擎的计算库，提交是引擎的子模块指着的那一个
type Source = 'engine' | 'ggml';
export const SOURCES: Readonly<Record<Source, readonly [string, string]>> = {
  engine: [`${GH}/ServeurpersoCom/qwentts.cpp.git`, '70396792bbc6064a2771500db8d492f657125293'],
  ggml: [`${GH}/ServeurpersoCom/ggml.git`, 'e6b59ff2f127a23b775cb4c3d7e373c131e3aa56'],
};
// 打在源码上的补丁
export const PATCHES: Readonly<Record<Source, string>> = {
  engine: path.join(import.meta.dirname, 'vendor-tts.engine.patch'),
  ggml: path.join(import.meta.dirname, 'vendor-tts.ggml.patch'),
};

// 构建工具：下载地址和内容
export const TOOLS: Readonly<Record<'cmake' | 'ninja' | 'vulkan', Wanted & { url: string }>> = {
  cmake: {
    url: `${GH}/Kitware/CMake/releases/download/v4.5.1/cmake-4.5.1-windows-x86_64.zip`,
    bytes: 56_581_138, sha256: 'bfe6eadb245dc8213e0d3feea316b520cb2aae92f5667ffd76059ba6b05c430c',
  },
  ninja: {
    url: `${GH}/ninja-build/ninja/releases/download/v1.13.2/ninja-win.zip`,
    bytes: 291_570, sha256: '07fc8261b42b20e71d1720b39068c2e14ffcee6396b76fb7a795fb460b78dc65',
  },
  vulkan: {
    url: 'https://sdk.lunarg.com/sdk/download/1.4.363.1/windows/vulkansdk-windows-X64-1.4.363.1.exe',
    bytes: 303_066_832, sha256: 'c02932bd9a968b22d404536108adaacac908c081cd6b0113f5bfefc523dd0a6a',
  },
};

// CMake 的选项：一个 DLL(计算库和运行库都静态链接)，Vulkan 后端，处理器代码按 AVX2 编，不用 OpenMP
export const OPTIONS: readonly string[] = [
  '-DCMAKE_BUILD_TYPE=Release', '-DQWEN_SHARED=ON', '-DBUILD_SHARED_LIBS=OFF', '-DGGML_VULKAN=ON',
  '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded',
];

// 不影响产物的选项，不计入构建记录：不经 ccache 或 sccache 调用编译器，构建过程与机器上是否安装它们无关
const NO_CACHE = '-DGGML_CCACHE=OFF';

// 许可证：保存到 vendor/tts/licenses 下的文件名 → [地址, sha256]；引擎和 ggml 的取自源码
export const LICENSES: Readonly<Record<string, readonly [string, string]>> = {
  // 模型的许可证，Apache 许可证第 2 版全文
  'Qwen3-TTS.txt': [`${RAW}/QwenLM/Qwen3-TTS/022e286b98fbec7e1e916cb940cdf532cd9f488e/LICENSE`, 'a44a6081c73ad75f0255bb2bb5cab74ef1829565a895a24e53a4f11290ab7655'],
  // ggml 里的 YaRN 位置编码
  'yarn.txt': [`${RAW}/jquesnelle/yarn/995db5b575e75230b3384d658f8b944c9662f775/LICENSE`, 'c3ec00ded224ebaaa673373961babc2d79f3081914897f3325cb7927a76234c1'],
  // 编进去的两份头文件：Vulkan-Hpp(MIT 或 Apache-2.0，取 MIT)、SPIR-V 的记号
  'Vulkan-Hpp.txt': [`${RAW}/KhronosGroup/Vulkan-Headers/vulkan-sdk-1.4.363.0/LICENSES/MIT.txt`, '1ca3502222d967f3be5751c55f6b7ee735b5383909c3b501495f54b216dbf227'],
  'SPIRV-Headers.txt': [`${RAW}/KhronosGroup/SPIRV-Headers/vulkan-sdk-1.4.363.0/LICENSE`, 'ea43b1de38a6f90c488800d66dec1ed671e68cda530266bc96951fb5b6307613'],
};

const NOTICE = [
  '本文件夹里是本地合成服务的引擎 qwen.dll 和它的来源：',
  '',
  `qwentts.cpp(MIT)  ${SOURCES.engine[0].replace(/\.git$/, '')}`,
  `                  提交 ${SOURCES.engine[1]}，有改动：缓存长度 1024、缓存满了就结束、前两帧不结束、版本号带 patch 记号`,
  `ggml(MIT)         ${SOURCES.ggml[0].replace(/\.git$/, '')}`,
  `                  提交 ${SOURCES.ggml[1]}，有改动：释放最后一个模型时销毁 Vulkan 设备`,
  '                  其中 YaRN 位置编码取自 https://github.com/jquesnelle/yarn(MIT)',
  'Vulkan-Hpp(MIT)、SPIRV-Headers(MIT)  https://github.com/KhronosGroup',
  '',
  '模型不在这里：Qwen3-TTS，阿里巴巴集团通义千问团队发布(Apache-2.0)，使用时下载，是转换成 GGUF 格式并量化过的版本',
  '                  https://github.com/QwenLM/Qwen3-TTS',
  '',
  '许可证全文在 licenses/ 下。',
  '',
].join('\n');

// vendor/tts 是用什么构建的：源码的提交、补丁(给的是内容)、工具、选项
export function stampOf(patches: Readonly<Record<Source, string>>): string {
  const tools = Object.fromEntries(Object.entries(TOOLS).map(([name, t]) => [name, t.sha256]));
  return `${JSON.stringify({ sources: SOURCES, patches: { engine: sha256(patches.engine), ggml: sha256(patches.ggml) }, tools, options: OPTIONS }, null, 2)}\n`;
}

// 构建产物里带着的本机路径：paths 里的路径(不分大小写，两种斜杠都算)出现在内容里的那些
export function leaksOf(data: Buffer, paths: readonly string[]): string[] {
  const text = data.toString('latin1').replaceAll('\\', '/').toLowerCase();
  return paths.filter(p => text.includes(Buffer.from(p.replaceAll('\\', '/').toLowerCase()).toString('latin1')));
}

// dumpbin /dependents 的输出里列出的 DLL，小写
export const dependentsOf = (text: string): string[] => [...text.matchAll(/^\s+(\S+\.dll)\s*$/gim)].map(m => (m[1] ?? '').toLowerCase());
const ALLOWED = ['vulkan-1.dll', 'kernel32.dll', 'advapi32.dll'];

// 取一个仓库的一个提交到 dir；已是该提交时仅撤销本地修改
function checkout([url, commit]: readonly [string, string], dir: string): void {
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', ...args], { cwd: dir, encoding: 'utf8' });
  const ready = (): boolean => {
    try {
      return fs.existsSync(path.join(dir, '.git')) && git('rev-parse', 'HEAD').trim() === commit;
    } catch {
      return false;
    }
  };
  if (!ready()) {
    console.log(`取源码 ${url} ${commit.slice(0, 8)}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    git('init', '--quiet');
    git('fetch', '--quiet', '--depth', '1', url, commit);
    git('checkout', '--quiet', '--detach', 'FETCH_HEAD');
    if (!ready()) throw new Error(`${url} 取到的不是 ${commit}`);
  }
  git('checkout', '--quiet', '--force', 'HEAD');
}

// 用备好的文件夹 fresh 替换 dest：将现有的 dest 重命名为 aside，再将 fresh 重命名为 dest；全程只做重命名，dest 始终为旧版或新版之一。
// 现有文件夹无法重命名(其中文件被运行中的程序占用，或不在同一磁盘)时抛出异常，dest 保持不变
export function swap(fresh: string, dest: string, aside: string): void {
  fs.rmSync(aside, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const had = fs.existsSync(dest);
  try {
    if (had) fs.renameSync(dest, aside);
  } catch (e) {
    throw new Error(`无法替换 ${dest}(${e instanceof Error ? e.message : String(e)})：请关闭正在使用它的程序`, { cause: e });
  }
  try {
    fs.renameSync(fresh, dest);
  } catch (e) {
    if (had) fs.renameSync(aside, dest);
    throw e;
  }
  fs.rmSync(aside, { recursive: true, force: true });
}

// 下载一个工具并解开，返回它的文件夹；已解压的不重复处理
async function tool(name: keyof typeof TOOLS, unpack: (file: string, dir: string) => void): Promise<string> {
  const { url, ...want } = TOOLS[name];
  const dir = path.join(cache, `${name}-${want.sha256.slice(0, 12)}`);
  if (fs.existsSync(dir)) return dir;
  const file = path.join(cache, path.basename(url));
  if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== want.sha256) {
    console.log(`下载 ${path.basename(url)}(${Math.ceil(want.bytes / MB)} MB)`);
    await download(file, [url], want, { fetch });
  }
  // 解压到临时文件夹，完成后重命名为最终名称
  const tmp = `${dir}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  unpack(file, tmp);
  fs.renameSync(tmp, dir);
  fs.rmSync(file);
  return dir;
}

const unzip = (file: string, dir: string): void => { execFileSync(systemProgram('tar.exe'), ['-xf', file, '-C', dir]); };
// Vulkan SDK 的安装程序：只拷贝文件，不写注册表和环境变量
const copySdk = (file: string, dir: string): void => {
  execFileSync(file, ['--root', dir, '--accept-licenses', '--default-answer', '--confirm-command', 'install', 'copy_only=1'], { windowsHide: true });
};

// 装着的 Visual Studio 里建立 64 位编译环境的脚本；没有带 C++ 工具集的、没有环境变量 ProgramFiles(x86) 时抛出异常
function vcvars(): string {
  const programs = process.env['ProgramFiles(x86)'];
  if (programs === undefined) throw new Error('没有环境变量 ProgramFiles(x86)，找不到 Visual Studio');
  const vswhere = path.join(programs, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const args = ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'];
  const vs = fs.existsSync(vswhere) ? execFileSync(vswhere, args, { encoding: 'utf8' }).trim() : '';
  if (!vs) throw new Error('要有带 C++ 工具集的 Visual Studio 2022 或更新的版本');
  return path.join(vs, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
}

// 配置、编译，返回 DLL 的路径；编译时从源文件名中移除本机路径
function compile(dirs: Record<'cmake' | 'ninja' | 'vulkan' | 'engine' | 'ggml', string>): string {
  const out = path.join(cache, 'build');
  fs.rmSync(out, { recursive: true, force: true });
  const script = path.join(cache, 'build.cmd');
  const bin = path.join(dirs.cmake, path.basename(TOOLS.cmake.url, '.zip'), 'bin');
  fs.writeFileSync(script, [
    '@echo off',
    'chcp 65001 >nul',
    `call "${vcvars()}" >nul || exit /b 1`,
    `set "VULKAN_SDK=${dirs.vulkan}"`,
    `set "PATH=${bin};${dirs.ninja};${path.join(dirs.vulkan, 'Bin')};%PATH%"`,
    `set "CL=/d1trimfile:"${cache}""`,
    `cmake -S "${dirs.engine}" -B "${out}" -G Ninja "-DGGML_SOURCE_DIR=${dirs.ggml}" ${OPTIONS.join(' ')} ${NO_CACHE} || exit /b 1`,
    `cmake --build "${out}" --target qwen || exit /b 1`,
    `dumpbin /nologo /dependents "${path.join(out, DLL)}" > "${path.join(out, 'dependents.txt')}" || exit /b 1`,
    '',
  ].join('\r\n'));
  execFileSync('cmd.exe', ['/d', '/c', script], { stdio: ['ignore', 'inherit', 'inherit'] });
  const dll = path.join(out, DLL);
  const extra = dependentsOf(fs.readFileSync(path.join(out, 'dependents.txt'), 'utf8')).filter(d => !ALLOWED.includes(d));
  if (extra.length) throw new Error(`${DLL} 多依赖了 ${extra.join('、')}`);
  const leaks = leaksOf(fs.readFileSync(dll), [root, cache, os.homedir()]);
  if (leaks.length) throw new Error(`${DLL} 里带着本机的路径 ${leaks.join('、')}`);
  return dll;
}

async function main(): Promise<void> {
  const stamp = stampOf({ engine: fs.readFileSync(PATCHES.engine, 'utf8'), ggml: fs.readFileSync(PATCHES.ggml, 'utf8') });
  const stampFile = path.join(dest, STAMP);
  if (fs.existsSync(path.join(dest, DLL)) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp) {
    console.log('vendor/tts 已就绪');
    return;
  }
  const started = Date.now();
  fs.mkdirSync(cache, { recursive: true });
  // 获取源码并应用补丁，返回它的文件夹
  const source = (name: Source): string => {
    const dir = path.join(cache, name);
    checkout(SOURCES[name], dir);
    execFileSync('git', ['apply', PATCHES[name]], { cwd: dir });
    return dir;
  };
  const engine = source('engine');
  const ggml = source('ggml');
  const dll = compile({
    engine, ggml,
    cmake: await tool('cmake', unzip),
    ninja: await tool('ninja', unzip),
    vulkan: await tool('vulkan', copySdk),
  });

  // 全部内容备齐后才换掉 vendor/tts
  const out = path.join(cache, 'out');
  const licenses = path.join(out, 'licenses');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(licenses, { recursive: true });
  fs.copyFileSync(dll, path.join(out, DLL));
  fs.copyFileSync(path.join(engine, 'LICENSE'), path.join(licenses, 'qwentts.cpp.txt'));
  fs.copyFileSync(path.join(ggml, 'LICENSE'), path.join(licenses, 'ggml.txt'));
  for (const [name, [url, hash]] of Object.entries(LICENSES)) await fetchVerified(url, path.join(licenses, name), hash);
  fs.writeFileSync(path.join(out, 'NOTICE.txt'), NOTICE);
  fs.writeFileSync(path.join(out, STAMP), stamp);
  swap(out, dest, path.join(cache, 'old'));
  console.log(`vendor/tts 已就绪，用时 ${Math.round((Date.now() - started) / 1000)} 秒`);
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  await main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
