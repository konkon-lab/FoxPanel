// 共用的大文件下载(components/_shared/download.ts)：断点续传、切换地址、无响应、内容核对、中止。下载用假的 fetch，文件写在临时目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discard, download, PART, partial, type Wanted } from '../components/_shared/download.ts';

const bytesOf = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const wanted = (text: string): Wanted => ({ bytes: bytesOf(text).byteLength, sha256: crypto.createHash('sha256').update(text).digest('hex') });

// 一个地址怎么回应：content 是它有的内容；cut 写了时传输到该位置时中断；ranges 为假时不支持 range，始终从头返回；
// status 写了时只回这个状态；hang 时一直不回应
interface Host {
  content?: string;
  cut?: number;
  ranges?: boolean;
  status?: number;
  hang?: boolean;
}

// 假的下载源：记下每次请求的地址和 range
function network(hosts: Record<string, Host>) {
  const asked: string[] = [];
  const f: typeof fetch = async (input, init) => {
    const url = String(input);
    const host = hosts[url] ?? { status: 404 };
    const range = new Headers(init?.headers).get('range');
    asked.push(range ? `${url} ${range}` : url);
    if (host.hang) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    if (host.status) return new Response(null, { status: host.status });
    const all = bytesOf(host.content ?? '');
    const from = range && host.ranges !== false ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
    const end = host.cut ?? all.length;
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      // 每次返回两个字节
      start(c) {
        for (let at = from; at < end; at += 2) c.enqueue(all.slice(at, Math.min(at + 2, end)));
        if (host.cut === undefined) c.close();
      },
      pull(c) {
        if (host.cut !== undefined) c.error(new Error('connection reset'));
      },
    });
    const partial = range !== null && host.ranges !== false;
    return new Response(body, { status: partial ? 206 : 200, headers: partial ? { 'content-range': `bytes ${from}-${all.length - 1}/${all.length}` } : {} });
  };
  return { fetch: f, asked };
}

async function inTemp(run: (target: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-download-'));
  try {
    await run(path.join(dir, 'models', 'a.bin'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const files = (target: string): string[] => fs.readdirSync(path.dirname(target)).sort();
const A = 'https://a.test/a.bin';
const B = 'https://b.test/a.bin';

test('下载：内容校验通过后移至最终位置，不留 .part；报的是已经有的字节数', async () => {
  await inTemp(async target => {
    const net = network({ [A]: { content: '0123456789' } });
    const seen: number[] = [];
    assert.equal(await download(target, [A, B], wanted('0123456789'), { fetch: net.fetch, onBytes: n => { seen.push(n); } }), A);
    assert.equal(fs.readFileSync(target, 'utf8'), '0123456789');
    assert.deepEqual(files(target), ['a.bin']);
    assert.deepEqual(seen, [2, 4, 6, 8, 10]);
    assert.deepEqual(net.asked, [A]);
  });
});

test('下载：中途断开时由下一个地址续传，不重新开始；同一地址在下一轮同样续传', async () => {
  await inTemp(async target => {
    const net = network({ [A]: { content: '0123456789', cut: 4 }, [B]: { content: '0123456789' } });
    assert.equal(await download(target, [A, B], wanted('0123456789'), { fetch: net.fetch }), B);
    assert.deepEqual(net.asked, [A, `${B} bytes=4-`]);
    assert.equal(fs.readFileSync(target, 'utf8'), '0123456789');
  });
  await inTemp(async target => {
    const host: Host = { content: '0123456789', cut: 4 };
    const net = network({ [A]: host });
    const seen: number[] = [];
    const onBytes = (n: number): void => {
      seen.push(n);
      if (n === 4) delete host.cut;
    };
    assert.equal(await download(target, [A], wanted('0123456789'), { fetch: net.fetch, onBytes }), A);
    assert.deepEqual(net.asked, [A, `${A} bytes=4-`]);
    assert.deepEqual(seen, [2, 4, 6, 8, 10]);
  });
});

test('下载：续传磁盘上已有的部分；地址不支持 range 而从头返回时从头写入；比要的还长的部分不用', async () => {
  for (const [left, ranges, ask] of [['0123', true, `${A} bytes=4-`], ['0123', false, `${A} bytes=4-`], ['0123456789xx', true, A]] as const) {
    await inTemp(async target => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(`${target}${PART}`, left);
      const net = network({ [A]: { content: '0123456789', ranges } });
      await download(target, [A], wanted('0123456789'), { fetch: net.fetch });
      assert.deepEqual(net.asked, [ask]);
      assert.equal(fs.readFileSync(target, 'utf8'), '0123456789');
      assert.deepEqual(files(target), ['a.bin']);
    });
  }
});

test('下载：已有部分长度足够时仅校验内容，不再请求', async () => {
  await inTemp(async target => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}${PART}`, '0123456789');
    const net = network({});
    await download(target, [A], wanted('0123456789'), { fetch: net.fetch });
    assert.deepEqual(net.asked, []);
    assert.deepEqual(files(target), ['a.bin']);
  });
});

test('下载：内容错误的(sha256、长了)不予保留，改用下一个地址重新下载；都不对时报出文件名、主机名和原因', async () => {
  await inTemp(async target => {
    const net = network({ [A]: { content: '012345678x' }, [B]: { content: '0123456789' } });
    assert.equal(await download(target, [A, B], wanted('0123456789'), { fetch: net.fetch }), B);
    assert.deepEqual(net.asked, [A, B]);
  });
  for (const [host, reason] of [[{ content: '012345678x' }, 'sha256 校验不一致'], [{ content: '0123456789ab' }, '长度超过 10 字节'], [{ status: 403 }, 'http 403']] as const) {
    await inTemp(async target => {
      const net = network({ [A]: host });
      await assert.rejects(download(target, [A], wanted('0123456789'), { fetch: net.fetch }), { message: `无法下载 a.bin(a.test：${reason})` });
      assert.deepEqual(files(target), []);
    });
  }
});

test('下载：几个地址接出来的一份对不上时，每个地址分别下载完整文件，无论错误内容来自哪一个；全部失败时结束，不反复重新下载', async () => {
  const C = 'https://c.test/a.bin';
  // 前一个给了短的错内容，后一个是对的
  await inTemp(async target => {
    const net = network({ [A]: { content: 'xx' }, [B]: { content: '0123456789' }, [C]: { status: 503 } });
    assert.equal(await download(target, [A, B, C], wanted('0123456789'), { fetch: net.fetch }), B);
    assert.deepEqual(net.asked, [A, `${B} bytes=2-`, A, `${A} bytes=2-`, B]);
    assert.equal(fs.readFileSync(target, 'utf8'), '0123456789');
  });
  // 前一个是对的、断过一次，后一个长度对、内容错：最终由前一个地址续传完成
  await inTemp(async target => {
    const host: Host = { content: '0123456789', cut: 4 };
    const net = network({ [A]: host, [B]: { content: '0123xxxxxx' } });
    // 只有第一次请求断在中间
    const once: typeof fetch = (input, init) => {
      if (net.asked.length >= 1) delete host.cut;
      return net.fetch(input, init);
    };
    assert.equal(await download(target, [A, B], wanted('0123456789'), { fetch: once }), A);
    assert.deepEqual(net.asked, [A, `${B} bytes=4-`, A]);
    assert.equal(fs.readFileSync(target, 'utf8'), '0123456789');
  });
  await inTemp(async target => {
    const net = network({ [A]: { content: 'xx' }, [B]: { content: '012345678x' }, [C]: { status: 503 } });
    await assert.rejects(download(target, [A, B, C], wanted('0123456789'), { fetch: net.fetch }), /无法下载 a\.bin/);
    assert.deepEqual(net.asked, [A, `${B} bytes=2-`, A, `${A} bytes=2-`, B, C]);
    assert.deepEqual(files(target), []);
  });
});

test('下载：回应说的文件大小不对时不写；已有部分长度达标但内容错误时删除并重新下载', async () => {
  await inTemp(async target => {
    const page: typeof fetch = async () => new Response('<html>sign in</html>', { headers: { 'content-length': '20' } });
    await assert.rejects(download(target, [A], wanted('0123456789'), { fetch: page }), { message: '无法下载 a.bin(a.test：文件大小为 20 字节，与预期不符)' });
    assert.deepEqual(files(target), []);
  });
  await inTemp(async target => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}${PART}`, '012345678x');
    const net = network({ [A]: { content: '0123456789' } });
    assert.equal(await download(target, [A], wanted('0123456789'), { fetch: net.fetch }), A);
    assert.deepEqual(net.asked, [A]);
    assert.equal(fs.readFileSync(target, 'utf8'), '0123456789');
  });
});

test('下载：内容对上、无法移至最终位置时抛出异常，不换地址，保留 .part，下次不再请求', async () => {
  await inTemp(async target => {
    // 最终的位置被一个文件夹占着
    fs.mkdirSync(target, { recursive: true });
    const net = network({ [A]: { content: '0123456789' }, [B]: { content: '0123456789' } });
    await assert.rejects(download(target, [A, B], wanted('0123456789'), { fetch: net.fetch }), (e: Error) => !e.message.startsWith('无法下载'));
    assert.deepEqual(net.asked, [A]);
    assert.equal(fs.readFileSync(`${target}${PART}`, 'utf8'), '0123456789');
    assert.equal(partial(target), 10);
    fs.rmdirSync(target);
    await download(target, [A, B], wanted('0123456789'), { fetch: net.fetch });
    assert.deepEqual(net.asked, [A]);
    assert.deepEqual(files(target), ['a.bin']);
    assert.equal(partial(target), 0);
  });
});

test('下载：长度不足视为中断，保留已下载部分；discard 将其删除', async () => {
  await inTemp(async target => {
    const net = network({ [A]: { content: '01234' } });
    await assert.rejects(download(target, [A], wanted('0123456789'), { fetch: net.fetch }), /无法下载 a\.bin\(a\.test：/);
    assert.deepEqual(files(target), ['a.bin.part']);
    assert.equal(fs.readFileSync(`${target}${PART}`, 'utf8'), '01234');
    await discard(target);
    assert.deepEqual(files(target), []);
  });
});

test('下载：无响应的地址超时后切换到下一个', async () => {
  await inTemp(async target => {
    const net = network({ [A]: { hang: true }, [B]: { content: '0123456789' } });
    assert.equal(await download(target, [A, B], wanted('0123456789'), { fetch: net.fetch, stallMs: 20 }), B);
  });
});

test('下载：中止时停止，不切换地址，保留已下载部分', async () => {
  await inTemp(async target => {
    const stop = new AbortController();
    const net = network({ [A]: { content: '0123456789', cut: 4 }, [B]: { content: '0123456789' } });
    const reason = new Error('stopped');
    await assert.rejects(download(target, [A, B], wanted('0123456789'), { fetch: net.fetch, signal: stop.signal, onBytes: n => { if (n === 4) stop.abort(reason); } }), reason);
    assert.deepEqual(net.asked, [A]);
    assert.equal(fs.readFileSync(`${target}${PART}`, 'utf8'), '0123');
  });
});
