// 构建脚本共用：算 sha256、核对下载到的内容，取一个小文件(许可证这类)并核对。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TIMEOUT_MS = 60_000;   // 单个小文件从请求到下载完成的最长时间(毫秒)

// 内容的 sha256(十六进制)
export function sha256(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

// 下载内容与记录的 sha256 不一致时抛出异常
export function verify(url: string, data: Uint8Array, want: string): void {
  const got = sha256(data);
  if (got !== want) throw new Error(`sha256 不一致：${url}\n  预期 ${want}\n  实际 ${got}`);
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

// url 的内容；获取失败(状态非 2xx、无法连接、超时)时抛出异常，附带地址和原因
async function fetchBytes(url: string, get: typeof fetch): Promise<Buffer> {
  try {
    const request = requestOf(url);
    const res = await get(request.url, { headers: request.headers, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow' });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new Error(`下载失败：${url}(${e instanceof Error ? e.message : String(e)})`, { cause: e });
  }
}

// 把 url 的内容放到 file，want 是它的 sha256：文件已存在且校验一致时不下载，下载内容校验不一致时抛出异常、不写文件。返回是否进行了下载
export async function fetchVerified(url: string, file: string, want: string, get: typeof fetch = fetch): Promise<boolean> {
  if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === want) return false;
  const data = await fetchBytes(url, get);
  verify(url, data, want);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return true;
}

// 一个文件夹里名单以外的文件(换过版本后留下的、没下完的)。文件名不分大小写地比：Windows 的文件系统里只差大小写的是同一个文件
export function strays(dir: string, names: readonly string[]): string[] {
  const keep = new Set(names.map(name => name.toLowerCase()));
  const found = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
  return found.filter(f => !keep.has(f.toLowerCase()));
}
