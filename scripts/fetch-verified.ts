// 构建脚本共用：核对 sha256，下载小文件(许可证这类)和大文件并核对，解压，按名单清理文件夹，以脚本方式运行时执行入口。

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { download, type Wanted } from '../components/_shared/download.ts';
import { systemProgram } from '../src/main/paths.ts';
import { errorText } from '../src/shared/util.ts';

const TIMEOUT_MS = 60_000;   // 单个小文件从请求到下载完成的最长时间(毫秒)

// 一个要下载的大文件：地址、字节数、sha256
export interface RemoteFile extends Wanted {
  url: string;
}

// 内容的 sha256(十六进制)
export function sha256(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

// 文件存在且内容的 sha256 是 want
export const matches = (file: string, want: string): boolean => fs.existsSync(file) && sha256(fs.readFileSync(file)) === want;

// 内容与记录的 sha256 不一致时抛出异常；from 是内容的来源(地址，或压缩包里的文件)
export function verify(from: string, data: Uint8Array, want: string): void {
  const got = sha256(data);
  if (got !== want) throw new Error(`sha256 不一致：${from}\n  预期 ${want}\n  实际 ${got}`);
}

// 取 url 实际请求的地址和请求头。GitHub 仓库里的文件(raw.githubusercontent.com 的 /所有者/仓库/版本/路径)在有令牌时经 GitHub 的接口取，
// 请求次数计入令牌的额度，不与同一 IP 上的其他请求合计；没有令牌时，以及其他地址，原样请求，不带令牌
export function requestOf(url: string, token = process.env['GITHUB_TOKEN']): { url: string; headers: Record<string, string> } {
  const [, repo, ref, file] = /^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/([^/]+)\/(.+)$/.exec(url) ?? [];
  if (!token || !repo || !ref || !file) return { url, headers: {} };
  return {
    url: `https://api.github.com/repos/${repo}/contents/${file}?ref=${encodeURIComponent(ref)}`,
    headers: { accept: 'application/vnd.github.raw+json', authorization: `Bearer ${token}` },
  };
}

// 以 get 请求 requestOf 给出的地址，请求头与调用方给出的合并
const viaApi = (get: typeof fetch): typeof fetch => (input, init) => {
  const { url, headers } = requestOf(input instanceof Request ? input.url : String(input));
  return get(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), ...headers } });
};

// url 的内容；获取失败(状态非 2xx、无法连接、超时)时抛出异常，附带地址和原因
async function fetchBytes(url: string, get: typeof fetch): Promise<Buffer> {
  try {
    const res = await viaApi(get)(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow' });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new Error(`下载失败：${url}(${errorText(e)})`, { cause: e });
  }
}

// 把 url 的内容放到 file，want 是它的 sha256：文件已存在且校验一致时不下载，下载内容校验不一致时抛出异常、不写文件。返回是否进行了下载
export async function fetchVerified(url: string, file: string, want: string, get: typeof fetch = fetch): Promise<boolean> {
  if (matches(file, want)) return false;
  const data = await fetchBytes(url, get);
  verify(url, data, want);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return true;
}

// 把一个大文件下载到 file：文件已存在且校验一致时不下载，不一致时删除后重新下载。
// 总时长不限，无响应、续传和内容的核对见 components/_shared/download.ts
export async function fetchResumable(source: RemoteFile, file: string, get: typeof fetch = fetch): Promise<void> {
  if (matches(file, source.sha256)) return;
  fs.rmSync(file, { force: true });
  console.log(`下载 ${source.url}(${source.bytes} 字节)`);
  await download(file, [source.url], source, { fetch: viaApi(get) });
}

// 把压缩包(zip、7z)解压到 to，files 是要解出的文件，未提供时为全部
export function extract(archive: string, to: string, files: readonly string[] = []): void {
  fs.mkdirSync(to, { recursive: true });
  execFileSync(systemProgram('tar.exe'), ['-xf', archive, '-C', to, ...files]);
}

// 文件夹中的全部文件(相对路径，正斜杠，按名称排序)
export function listed(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
}

// 一个文件夹里名单以外的文件(换过版本后留下的、没下完的)。文件名不分大小写地比：Windows 的文件系统里只差大小写的是同一个文件
export function strays(dir: string, names: readonly string[]): string[] {
  const keep = new Set(names.map(name => name.toLowerCase()));
  return listed(dir).filter(f => !keep.has(f.toLowerCase()));
}

// 删除一个文件夹里名单以外的文件：整个进安装包的文件夹只保留名单里的
export function removeStrays(dir: string, names: readonly string[]): void {
  for (const stray of strays(dir, names)) {
    fs.rmSync(path.join(dir, stray));
    console.log(`已删除 ${stray}`);
  }
}

// file 是直接运行的脚本时执行 main，失败时输出一行原因、退出码为 1；被别的文件导入时不执行
export async function runScript(file: string, main: () => Promise<void>): Promise<void> {
  if (path.resolve(process.argv[1] ?? '') !== file) return;
  await main().catch((e: unknown) => {
    console.error(errorText(e));
    process.exitCode = 1;
  });
}
