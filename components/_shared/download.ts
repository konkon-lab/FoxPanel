// 将大文件下载到磁盘：边写入边计算 sha256，地址中断或无响应时切换至下一地址续传，字节数和 sha256 均一致后移至目标位置。
// 未完成的部分保存在同目录的 .part 文件中，下次从断点续传；内容校验失败的予以删除。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { errorText } from './util.ts';

export const PART = '.part';       // 未完成下载的文件名后缀
const STALL_MS = 30_000;           // 超过此时长(毫秒)未收到响应或下一段数据时视为该地址中断

// 要下到的内容
export interface Wanted {
  bytes: number;    // 字节数
  sha256: string;   // 内容的 sha256(十六进制小写)
}

export interface DownloadOptions {
  fetch: typeof fetch;
  signal?: AbortSignal;           // 中止：保留已下载的部分
  stallMs?: number;
  onBytes?(done: number): void;   // 已下载字节数变化时回调；续传时从既有字节数起算
}

// 未完成的下载：已有字节数、截至此处的 sha256，以及内容来源(地址，按先后)
interface Received {
  bytes: number;
  hash: crypto.Hash;
  from: Set<string>;
}

const EARLIER = '';   // 内容的来源之一：本次调用之前已存于磁盘的部分

const fresh = (): Received => ({ bytes: 0, hash: crypto.createHash('sha256'), from: new Set() });

// 内容是否正确：长度达到且 sha256 一致
const matches = (have: Received, want: Wanted): boolean => have.bytes === want.bytes && have.hash.copy().digest('hex') === want.sha256;

// 磁盘上的未完成文件；不存在时从头下载，超长或长度足够但内容不符时删除后从头下载
async function resume(part: string, want: Wanted): Promise<Received> {
  const size = fs.existsSync(part) ? fs.statSync(part).size : 0;
  if (size === 0) return fresh();
  const have = fresh();
  if (size <= want.bytes) {
    for await (const chunk of fs.createReadStream(part)) have.hash.update(chunk as Buffer);
    have.bytes = size;
    have.from.add(EARLIER);
  }
  if (size < want.bytes || matches(have, want)) return have;
  await fs.promises.rm(part, { force: true });
  return fresh();
}

// 续传时，响应是否从 from 处开始
const continues = (res: Response, from: number): boolean => res.status === 206 && (res.headers.get('content-range') ?? '').startsWith(`bytes ${from}-`);

// 响应声明的文件总字节数：续传取 content-range 斜线后的值，完整下载取 content-length；未声明或经压缩时为 null
function declared(res: Response, partial: boolean): number | null {
  const text = partial ? /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1] : res.headers.get('content-encoding') ? undefined : res.headers.get('content-length') ?? undefined;
  return text === undefined ? null : Number(text);
}

// 从一个地址续写 have，直至完成或中断；响应并非续传内容时从头写入。中断时抛出异常，have 中为已写入的部分。
// 响应声明的文件大小不符时不写入并抛出异常
async function pull(part: string, url: string, want: Wanted, have: Received, o: DownloadOptions): Promise<void> {
  const wait = o.stallMs ?? STALL_MS;
  const stall = new AbortController();
  const signal = o.signal ? AbortSignal.any([o.signal, stall.signal]) : stall.signal;
  let timer = setTimeout(() => stall.abort(), wait);
  try {
    const res = await o.fetch(url, { signal, redirect: 'follow', ...(have.bytes ? { headers: { range: `bytes=${have.bytes}-` } } : {}) });
    if (!res.ok || !res.body) throw new Error(`http ${res.status}`);
    const onward = have.bytes > 0 && continues(res, have.bytes);
    const size = declared(res, onward);
    if (size !== null && size !== want.bytes) throw new Error(`文件大小为 ${size} 字节，与预期不符`);
    if (!onward) Object.assign(have, fresh());
    const file = await fs.promises.open(part, have.bytes ? 'a' : 'w');
    try {
      for await (const chunk of res.body) {
        clearTimeout(timer);
        timer = setTimeout(() => stall.abort(), wait);
        const { bytesWritten } = await file.write(chunk);
        if (bytesWritten !== chunk.byteLength) throw new Error(`仅写入 ${bytesWritten} / ${chunk.byteLength} 字节`);
        have.from.add(url);
        have.hash.update(chunk);
        have.bytes += chunk.byteLength;
        if (have.bytes > want.bytes) throw new Error(`长度超过 ${want.bytes} 字节`);
        o.onBytes?.(have.bytes);
      }
    } finally {
      await file.close();
    }
    if (have.bytes < want.bytes) throw new Error(`仅收到 ${have.bytes} / ${want.bytes} 字节`);
  } catch (e) {
    if (stall.signal.aborted) throw new Error('无响应', { cause: e });
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// 下载到 target，返回完成下载的地址。中止时抛出 signal 的原因；所有地址均失败时抛出异常，附带最后一个地址的主机名和原因。
// 依次尝试 urls，一个中断后由下一个续传同一文件，每轮有进展则继续下一轮；长度已满但内容不符的文件整体丢弃：
// 单一来源时此后不再使用该地址；由多个来源拼接时无法判定出错来源，转为各地址分别完整下载。
export async function download(target: string, urls: readonly string[], want: Wanted, o: DownloadOptions): Promise<string> {
  const part = `${target}${PART}`;
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  let have = await resume(part, want);
  let last = '';

  // 从一个地址续传一次；中断时记录原因
  const pullFrom = async (url: string): Promise<void> => {
    try {
      if (have.bytes < want.bytes) await pull(part, url, want, have, o);
    } catch (e) {
      o.signal?.throwIfAborted();
      last = `${new URL(url).host}：${errorText(e)}`;
    }
  };
  // 长度已满的文件：内容一致时移至目标位置(移动失败或磁盘上的文件长度不符时抛出异常，保留 .part)，不一致时返回 false
  const settle = async (url: string): Promise<boolean> => {
    if (!matches(have, want)) {
      if (have.bytes === want.bytes) last = `${new URL(url).host}：sha256 校验不一致`;
      return false;
    }
    const onDisk = partial(target);
    if (onDisk !== want.bytes) throw new Error(`${path.basename(part)} 在磁盘上是 ${onDisk} 字节，不是写下的 ${want.bytes} 字节`);
    await fs.promises.rename(part, target);
    return true;
  };
  const restart = async (): Promise<void> => {
    await fs.promises.rm(part, { force: true });
    have = fresh();
    o.onBytes?.(0);
  };

  const wrong = new Set<string>();
  let spliced = false;   // 存在由多个来源拼接且校验不一致的文件
  for (let moved = true; moved && !spliced;) {
    moved = false;
    for (const url of urls) {
      if (wrong.has(url)) continue;
      const before = have.bytes;
      await pullFrom(url);
      if (have.bytes < want.bytes) {
        if (have.bytes > before) moved = true;
        continue;
      }
      if (await settle(url)) return url;
      spliced = have.from.size > 1;
      if (!spliced) wrong.add(url);
      await restart();
      if (spliced) break;
      moved = true;
    }
  }
  if (!spliced) throw new Error(`无法下载 ${path.basename(target)}(${last})`);

  // 各地址分别完整下载：中断时仅由同一地址续传，无进展时换下一地址重新下载
  for (const url of urls) {
    if (wrong.has(url)) continue;
    await restart();
    for (let before = -1; have.bytes > before && have.bytes < want.bytes;) {
      before = have.bytes;
      await pullFrom(url);
    }
    if (have.bytes >= want.bytes && await settle(url)) return url;
  }
  throw new Error(`无法下载 ${path.basename(target)}(${last})`);
}

// 未完成下载的文件已有的字节数；不存在时为 0
export function partial(target: string): number {
  try {
    return fs.statSync(`${target}${PART}`).size;
  } catch {
    return 0;
  }
}

// 删除未完成下载的部分
export async function discard(target: string): Promise<void> {
  await fs.promises.rm(`${target}${PART}`, { force: true });
}
