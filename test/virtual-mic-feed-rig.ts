// 续写(src/main/virtual-mic/feed.ts)的各个测试共用的夹具：接上假驱动并查每一次写入和取数的 Feed、
// 取采样和放完排着的段、送一整段、查取到的采样的升降和取值。
import assert from 'node:assert/strict';
import { AHEAD_SAMPLES, FADE_SAMPLES, Feed, GUARD_SAMPLES, PREROLL_SAMPLES } from '../src/main/virtual-mic/feed.ts';
import { HEADER_BYTES, OFFSET, RING_SAMPLES } from '../src/main/virtual-mic/layout.ts';
import { FakeDriver } from './virtual-mic-helpers.ts';

export const A = AHEAD_SAMPLES;
export const G = GUARD_SAMPLES;
export const F = FADE_SAMPLES;
export const P = PREROLL_SAMPLES;
export const S = G + P;   // 没在写的使用方另起一条时离读位置的距离

export const filled = (n: number, v: number): Int16Array => new Int16Array(n).fill(v);

// 一段里淡入的第 k 个(0 起)、淡出的倒数第 j 个(1 起)采样的值
export const fadeIn = (v: number, k: number): number => Math.round(v * ((k + 1) / F));
export const fadeOut = (v: number, j: number): number => Math.round(v * (j / (F + 1)));

// 接上一个假驱动的 Feed。写进共享内存的每一次都查：已写到的位置只在读位置之后的不能改的范围以外才改，写的都在领先量以内；
// writeCount 不低于读位置、不超出领先量；驱动取到的每个采样都是为它那个位置写的(不是上一圈留下的、没写过的)。查到的问题记进 faults
export function rig(start = 0n): { driver: FakeDriver; feed: Feed; faults: string[] } {
  const driver = new FakeDriver(start);
  const mem = driver.mem;
  const faults: string[] = [];
  const ring = BigInt(RING_SAMPLES);
  const stamp = new Float64Array(RING_SAMPLES).fill(-1);   // 环形缓冲每个下标最近一次是为哪个位置写的
  const put = mem.put.bind(mem);
  mem.put = (offset, data) => {
    if (offset >= HEADER_BYTES) {
      const read = driver.read;
      const written = mem.u64(OFFSET.writeCount);
      const index = (offset - HEADER_BYTES) / 2;
      let at = read - (read % ring) + BigInt(index);   // 读位置起一圈以内、下标对得上的位置
      if (at < read) at += ring;
      const end = at + BigInt(data.length / 2);
      const guard = read + BigInt(Math.max(G, 3 * driver.packet));
      if (at < written && at < guard) faults.push(`rewrote ${at}: read ${read}, written ${written}`);
      if (end > read + BigInt(A)) faults.push(`wrote up to ${end}: read ${read}`);
      for (let k = 0; k < data.length / 2; k++) stamp[index + k] = Number(at) + k;
    }
    put(offset, data);
  };
  const setU64 = mem.setU64.bind(mem);
  mem.setU64 = (offset, value) => {
    if (offset === OFFSET.writeCount && (value < driver.read || value > driver.read + BigInt(A))) {
      faults.push(`writeCount ${value}: read ${driver.read}`);
    }
    setU64(offset, value);
  };
  const take = driver.take.bind(driver);
  driver.take = count => {
    const pending = mem.u64(OFFSET.writeCount) - driver.read;
    const read = Number(driver.read);
    const n = pending >= 0n && pending <= ring ? Math.min(count, Number(pending)) : 0;
    for (let p = read; p < read + n; p++) {
      if (stamp[p % RING_SAMPLES] !== p) {
        faults.push(`took ${p}, written for ${stamp[p % RING_SAMPLES]}`);
        break;
      }
    }
    return take(count);
  };
  const feed = new Feed();
  feed.attach(mem, 1234);
  return { driver, feed, faults };
}

// 驱动取 count 个，取到的(不含补的静音)接在 tape 后面；返回取到的个数
export function takeInto(driver: FakeDriver, count: number, tape: number[]): number {
  const before = driver.read;
  const got = driver.take(count);
  const taken = Number(driver.read - before);
  for (let i = 0; i < taken; i++) tape.push(got[i] ?? 0);
  return taken;
}

// 反复续写(时刻 now)、取走 480 个，直到没有段了又取不满；取到的接在 tape 后面
export function drain(driver: FakeDriver, feed: Feed, tape: number[] = [], now = 0): number[] {
  for (let round = 0; round < 5000; round++) {
    feed.pump(now);
    if (takeInto(driver, 480, tape) < 480 && !feed.busy) break;
  }
  return tape;
}

// 一整段：开始、送一块、送完
export function clip(feed: Feed, owner: string, id: number, pcm: Int16Array, now = 0): void {
  assert.ok(feed.begin(owner, id, now));
  assert.equal(feed.audio(owner, id, pcm, now), 'ok');
  assert.ok(feed.end(owner, id));
}

// tape[from…to) 不降
export function rising(tape: readonly number[], from: number, to: number): boolean {
  for (let i = from + 1; i < to; i++) if ((tape[i] ?? 0) < (tape[i - 1] ?? 0)) return false;
  return true;
}

// tape[from…to) 不升
export function falling(tape: readonly number[], from: number, to: number): boolean {
  for (let i = from + 1; i < to; i++) if ((tape[i] ?? 0) > (tape[i - 1] ?? 0)) return false;
  return true;
}

export const all = (tape: readonly number[], from: number, to: number, v: number): boolean => tape.slice(from, to).every(x => x === v);

// 固定种子的伪随机数，[0, 1)
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
