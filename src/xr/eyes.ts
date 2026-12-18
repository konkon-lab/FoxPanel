// 一次连接里眼睛图像的读回。组件要的一块图像按到的先后排队，在途的字节数有余量时开始：取镜像纹理、把这一块复制进读回用纹理；
// GPU 做完后放掉镜像纹理，映射读回用纹理，建一段和它一样大的共享内存，每帧在原生内存之间拷不超过 chunk 字节(各组件的读回合用这个量，
// 先到的先拷)；拷完核对一次显卡设备，解除映射、读回用纹理还回池里，把段的句柄交给组件的进程，结果写进它的事件队列。像素不进 JS。
//
// 归属：结果写进事件队列之后，段归组件(组件读完关掉句柄)，运行时不再碰它；写不进去时运行时立刻关掉交过去的句柄。
// 放弃一次读回(组件放掉了、断开、超时、出错)只动运行时自己的东西，次序是 解除映射 → 放掉读回用纹理 → 关掉段，哪一步出错都接着做下一步。
// 设备丢失这类错误照常抛给帧循环，由它断开；断开时 dispose 放弃全部读回。

import type { LogLevel, XrBox, XrEye, XrPose, XrSpace } from '@konkon-lab/foxpanel-sdk';
import { EYE_BYTES_MAX, type EyeSection } from '../shared/xr-codec.ts';
import type { PixelOrder } from '../shared/xr-codes.ts';
import { errorText } from '../shared/util.ts';
import type { Mat34 } from '../shared/xr-mat.ts';
import type { Frustum, Gpu, Ipc, Mapped, Section, TextureInfo, Vr } from './backend.ts';
import type { Client } from './clients.ts';
import type { FramePoses } from './spaces.ts';

export const EYE_WAIT_MS = 2000;      // 一次读回从指令到 GPU 做完(排队也算)最多这么久(毫秒)，到时按没有回
export const EYE_COPY_MS = 2000;      // GPU 做完后到交给组件最多这么久(毫秒)，到时按没有回；两段加一帧要短于组件等结果的时限
export const POOL_IDLE_MS = 5000;     // 读回用纹理闲了这么久就放掉(毫秒)
export const SLOW_COPY_MS = 8;        // 一帧里为一次读回拷像素超过这么久时记一行(毫秒)
export const LARGE_BYTES = 1024 * 1024;   // 像素不少于这么多字节的读回算大图：交出单占一帧，交出时记各段的用时
const PIXEL_BYTES = 4;

// 读回的上限(字节)：chunk 一帧里最多拷这么多，flight 在途的读回(已开始、还没交给组件)的像素合计最多这么多，image 一张图最多这么多
export interface EyeLimits {
  chunk: number;
  flight: number;
  image: number;
}

export const EYE_LIMITS: EyeLimits = { chunk: 8 * 1024 * 1024, flight: 512 * 1024 * 1024, image: EYE_BYTES_MAX };

// 组件要的一块图像
export interface EyeRequest {
  request: number;
  eye: XrEye;
  box: XrBox;
  space: XrSpace;
}

export interface EyeDeps {
  vr: Vr;
  gpu: Gpu;
  ipc: Ipc;
  limits: EyeLimits;
  now(): number;                                   // 单调时钟(毫秒)，量各段的用时
  lost(e: unknown): boolean;                       // e 表示显卡设备丢了
  mirrorError(e: unknown): number | null;          // e 表示取不到镜像纹理时的错误码
  log(text: string, level?: LogLevel): void;
  warnOnce(text: string): void;
}

// 取到的一只眼的镜像纹理：视图还给 SteamVR，纹理是它背后的那一张(另持一份引用)
interface Mirror {
  eye: XrEye;
  view: unknown;
  texture: unknown;
  info: TextureInfo;
}

// 同一帧里开始的几次读回：复制命令一起提交，query 上看 GPU 做完没有；做完(或都放弃了)时放掉查询和镜像纹理
interface Batch {
  query: unknown;
  mirrors: Mirror[];
  missing: Set<XrEye>;        // 这一批里取不到镜像纹理的眼
  reads: Read[];              // 还在等 GPU 的读回
}

// 读回用纹理的规格
interface StagingKind {
  width: number;
  height: number;
  format: number;
}

// 映射之后：拷进段里的进度和用时
interface Copying {
  mapped: Mapped;
  section: Section | null;    // 建好之前为 null
  total: number;              // 要拷的字节数(最后一行只拷像素)
  done: number;
  mapMs: number;
  copyMs: number;
  frames: number;
  longest: number;            // 一帧里拷得最久的一次(毫秒)
  slow: boolean;              // 记过「拷得久」
}

// 开始之后的一次读回
interface Shot {
  batch: Batch | null;        // 等 GPU 的那一批；GPU 做完后为 null
  staging: unknown;
  kind: StagingKind;
  order: PixelOrder;
  image: { width: number; height: number };   // 整只眼图像的像素
  frustum: Frustum;
  eyeToHead: Mat34;
  head: XrPose;
  started: number;
  ready: number;              // GPU 做完的时刻
  copy: Copying | null;
}

// 一次读回：shot 为 null 时还在排队
interface Read extends EyeRequest {
  client: Client;
  width: number;              // 这一块的像素
  height: number;
  bytes: number;              // 这一块的像素字节数，计入在途的量
  asked: number;
  shot: Shot | null;
}

// 出错也接着做下一步的收尾
function quiet(fn: () => void): void {
  try {
    fn();
  } catch { /* 设备已丢失或 SteamVR 已退出 */ }
}

const ms = (n: number): string => n.toFixed(1);

// 闲着的读回用纹理：规格相同的接着用，闲了 POOL_IDLE_MS 的放掉
class StagingPool {
  private readonly gpu: Gpu;
  private idle: { staging: unknown; kind: StagingKind; since: number }[] = [];

  constructor(gpu: Gpu) {
    this.gpu = gpu;
  }

  take(kind: StagingKind): unknown {
    const i = this.idle.findIndex(e => e.kind.width === kind.width && e.kind.height === kind.height && e.kind.format === kind.format);
    const found = i < 0 ? undefined : this.idle.splice(i, 1)[0];
    return found ? found.staging : this.gpu.createStaging(kind.width, kind.height, kind.format);
  }

  give(staging: unknown, kind: StagingKind, now: number): void {
    this.idle.push({ staging, kind, since: now });
  }

  sweep(now: number): void {
    const old = this.idle.filter(e => now - e.since >= POOL_IDLE_MS);
    if (old.length === 0) return;
    this.idle = this.idle.filter(e => !old.includes(e));
    for (const e of old) this.gpu.release(e.staging);
  }

  dispose(): void {
    for (const e of this.idle.splice(0)) quiet(() => this.gpu.release(e.staging));
  }
}

export class EyeReads {
  private readonly deps: EyeDeps;
  private readonly pool: StagingPool;
  private reads: Read[] = [];              // 没结束的读回，按到的先后
  private batches: Batch[] = [];
  private described = false;               // 这次连接记过镜像纹理的样子

  constructor(deps: EyeDeps) {
    this.deps = deps;
    this.pool = new StagingPool(deps.gpu);
  }

  // 没结束的读回有几次
  get pending(): number {
    return this.reads.length;
  }

  // 组件 client 要一块图像：排进队里，之后一定回它一次(它被放掉时除外)；这一块超过一张图的上限时马上按没有回
  request(client: Client, req: EyeRequest, now: number): void {
    const width = req.box.right - req.box.left;
    const height = req.box.bottom - req.box.top;
    const read: Read = { ...req, client, width, height, bytes: width * height * PIXEL_BYTES, asked: now, shot: null };
    if (read.bytes > this.deps.limits.image) {
      this.deps.log(`${client.component} eye image: ${width}x${height} pixels are over the limit of ${this.deps.limits.image} bytes`, 'warn');
      this.answer(read, null);
      return;
    }
    this.reads.push(read);
  }

  // 一帧：到时的按没有回 → 开始排着的 → 看 GPU 做完没有 → 拷像素、交给组件 → 放掉闲久了的读回用纹理
  step(now: number, poses: FramePoses): void {
    this.expire(now);
    this.admit(now, poses);
    this.poll(now);
    this.copy(now);
    this.pool.sweep(now);
  }

  // 组件被放掉了：它的读回都放弃，不回
  drop(client: Client): void {
    for (const r of this.reads.filter(r => r.client === client)) this.end(r, false);
  }

  // 断开：没结束的读回都放弃并按没有回，读回用纹理都放掉
  dispose(): void {
    for (const r of [...this.reads]) this.end(r, true);
    for (const b of [...this.batches]) this.closeBatch(b);
    this.pool.dispose();
  }

  // 回一次读回的结果(null = 没有)；返回写进组件的事件队列没有
  private answer(r: Read, eye: EyeSection | null): boolean {
    return r.client.push({ kind: 'eye', request: r.request, eye }, this.deps.log);
  }

  // 在途的像素字节数
  private flight(): number {
    return this.reads.reduce((sum, r) => sum + (r.shot ? r.bytes : 0), 0);
  }

  // 结束一次读回：从名单里拿掉，放掉它占着的；answer 为真时按没有回
  private end(r: Read, answer: boolean): void {
    this.reads = this.reads.filter(x => x !== r);
    this.free(r);
    if (answer) this.answer(r, null);
  }

  // 放掉一次读回占着的：解除映射 → 放掉读回用纹理 → 关掉段；它那一批没有读回在等了时收掉那一批
  private free(r: Read): void {
    const { shot } = r;
    if (!shot) return;
    r.shot = null;
    const { gpu } = this.deps;
    const { copy, batch } = shot;
    if (copy) quiet(() => gpu.unmap(shot.staging));
    quiet(() => gpu.release(shot.staging));
    if (copy?.section) quiet(() => copy.section?.close());
    if (!batch) return;
    batch.reads = batch.reads.filter(x => x !== r);
    if (batch.reads.length === 0) this.closeBatch(batch);
  }

  // 收掉一批：放掉查询、镜像纹理，还掉视图
  private closeBatch(batch: Batch): void {
    if (!this.batches.includes(batch)) return;
    this.batches = this.batches.filter(b => b !== batch);
    quiet(() => this.deps.gpu.release(batch.query));
    this.returnMirrors(batch.mirrors.splice(0));
  }

  private returnMirrors(mirrors: Mirror[]): void {
    const { gpu, vr } = this.deps;
    for (const m of mirrors) {
      quiet(() => gpu.release(m.texture));
      quiet(() => vr.releaseMirror(m.view));
    }
  }

  // 到时的读回按没有回：还没开始、GPU 还没做完的看 EYE_WAIT_MS，做完了还没交出去的看 EYE_COPY_MS
  private expire(now: number): void {
    for (const r of [...this.reads]) {
      const ready = r.shot && !r.shot.batch ? r.shot.ready : null;
      if (ready === null ? now - r.asked < EYE_WAIT_MS : now - ready < EYE_COPY_MS) continue;
      this.deps.log(`${r.client.component} eye image not ${ready === null ? `read back in ${EYE_WAIT_MS}` : `copied in ${EYE_COPY_MS}`} ms`, 'warn');
      this.end(r, true);
    }
  }

  // 按先后开始排着的读回，在途的量放不下排在最前的那一次时停下。这一帧开始的是一批：取镜像纹理、排复制命令、一起提交。
  // 中途出错时这一批都按没有回、用到的都放掉；设备丢了的再抛给帧循环
  private admit(now: number, poses: FramePoses): void {
    const picked: Read[] = [];
    let flight = this.flight();
    for (const r of this.reads) {
      if (r.shot) continue;
      if (flight + r.bytes > this.deps.limits.flight) break;
      flight += r.bytes;
      picked.push(r);
    }
    if (picked.length === 0) return;
    const { gpu } = this.deps;
    const batch: Batch = { query: null, mirrors: [], missing: new Set(), reads: [] };
    this.batches.push(batch);
    try {
      for (const r of picked) this.begin(batch, r, now, poses);
      if (batch.reads.length > 0) {
        batch.query = gpu.createQuery();
        gpu.submit(batch.query);
      }
      this.describe(batch);
    } catch (e) {
      for (const r of picked) if (this.reads.includes(r)) this.end(r, true);
      this.closeBatch(batch);
      if (this.deps.lost(e)) throw e;
      this.deps.log(`eye image: ${errorText(e)}`, 'warn');
      return;
    }
    if (batch.reads.length === 0) this.closeBatch(batch);
  }

  // 开始一次读回：这一块复制进读回用纹理(只排命令)。取不到镜像纹理、读不了这种纹理、区域不在图像里时按没有回
  private begin(batch: Batch, r: Read, now: number, poses: FramePoses): void {
    const { vr, gpu } = this.deps;
    const mirror = this.mirrorOf(batch, r.eye);
    if (!mirror) return this.end(r, true);
    const { info } = mirror;
    const target = gpu.readFormat(info.format);
    const { left, top, right, bottom } = r.box;
    const why = !target ? `format ${info.format} cannot be read back`
      : info.samples !== 1 ? `the image has ${info.samples} samples per pixel`
        : right > info.width || bottom > info.height ? `box ${left},${top}-${right},${bottom} is outside the ${info.width}x${info.height} image`
          : null;
    if (!target || why) {
      this.deps.log(`${r.client.component} eye image: ${why}`, 'warn');
      return this.end(r, true);
    }
    const frustum = vr.frustum(r.eye);
    const eyeToHead = vr.eyeToHead(r.eye);
    const kind: StagingKind = { width: r.width, height: r.height, format: target.format };
    r.shot = {
      batch, staging: this.pool.take(kind), kind, order: target.order, image: { width: info.width, height: info.height },
      frustum, eyeToHead, head: poses[r.space](0), started: now, ready: 0, copy: null,
    };
    batch.reads.push(r);
    gpu.copyBox(r.shot.staging, mirror.texture, r.box);
  }

  // 这一批里 eye 这只眼的镜像纹理(一批里每只眼取一次)；取不到时记一次、为 null
  private mirrorOf(batch: Batch, eye: XrEye): Mirror | null {
    const had = batch.mirrors.find(m => m.eye === eye);
    if (had) return had;
    if (batch.missing.has(eye)) return null;
    try {
      return this.takeMirror(eye, batch.mirrors);
    } catch (e) {
      const code = this.deps.mirrorError(e);
      if (code === null) throw e;
      batch.missing.add(eye);
      this.deps.warnOnce(`eye image is not available: ${code}`);
      return null;
    }
  }

  // 取一只眼的镜像纹理，记进 into(由它的主人放掉)；取不到时抛出
  private takeMirror(eye: XrEye, into: Mirror[]): Mirror {
    const { vr, gpu } = this.deps;
    const mirror: Mirror = { eye, view: vr.mirror(eye, gpu.device), texture: null, info: { width: 0, height: 0, format: 0, samples: 0 } };
    into.push(mirror);
    mirror.texture = gpu.textureOf(mirror.view);
    mirror.info = gpu.describe(mirror.texture);
    return mirror;
  }

  // 每次连接记一行镜像纹理的样子：尺寸、格式和通道次序、两只眼是不是同一张纹理、再取一次给的是不是同一张。
  // 为此另取的镜像纹理记完就还；出错时只记一行(设备丢了的照常抛出)
  private describe(batch: Batch): void {
    const first = batch.mirrors[0];
    if (this.described || !first) return;
    this.described = true;
    const { gpu } = this.deps;
    const extra: Mirror[] = [];
    const again = (eye: XrEye): Mirror | null => {
      try {
        return this.takeMirror(eye, extra);
      } catch (e) {
        if (this.deps.mirrorError(e) === null) throw e;
        return null;
      }
    };
    try {
      const mate: XrEye = first.eye === 0 ? 1 : 0;
      const other = batch.mirrors.find(m => m.eye === mate) ?? again(mate);
      const repeat = again(first.eye);
      const { info } = first;
      const order = gpu.readFormat(info.format)?.order ?? 'not readable';
      const samples = info.samples === 1 ? '' : `, ${info.samples} samples`;
      const shared = !other ? 'the other eye is not available' : gpu.same(first.texture, other.texture) ? 'both eyes share one texture' : 'each eye has its own texture';
      const stable = !repeat ? 'a second request failed' : gpu.same(first.texture, repeat.texture) ? 'a second request returns the same texture' : 'a second request returns another texture';
      this.deps.log(`eye image ${info.width}x${info.height}, format ${info.format} (${order})${samples}; ${shared}; ${stable}`);
    } catch (e) {
      if (this.deps.lost(e)) throw e;
      this.deps.log(`eye image could not be described: ${errorText(e)}`, 'warn');
    } finally {
      this.returnMirrors(extra);
    }
  }

  // GPU 做完的一批：放掉查询和镜像纹理，它的读回等着拷
  private poll(now: number): void {
    for (const batch of [...this.batches]) {
      if (!this.deps.gpu.done(batch.query)) continue;
      for (const r of batch.reads) {
        if (!r.shot) continue;
        r.shot.batch = null;
        r.shot.ready = now;
      }
      batch.reads = [];
      this.closeBatch(batch);
    }
  }

  // 这一帧拷像素：按先后给 GPU 做完的读回映射、建段、拷，合计不超过 chunk 字节；拷完的交给组件。
  // 排在最前的还映射不了时停下，下一帧再试。大图(不少于 LARGE_BYTES)的交出要解除一大段内存的映射、耗时几毫秒：
  // 拷完的下一帧才交出，交出的那一帧不再做别的读回
  private copy(now: number): void {
    const { gpu, ipc, limits } = this.deps;
    let budget = limits.chunk;
    for (const r of [...this.reads]) {
      const shot = r.shot;
      if (!shot || shot.batch) continue;
      if (budget <= 0) break;
      if (!shot.copy) {
        const at = this.deps.now();
        const mapped = gpu.map(shot.staging);
        if (!mapped) break;
        const row = r.width * PIXEL_BYTES;
        const total = (r.height - 1) * mapped.pitch + row;
        shot.copy = { mapped, section: null, total, done: 0, mapMs: 0, copyMs: 0, frames: 0, longest: 0, slow: false };
        const size = mapped.pitch * r.height;
        const why = mapped.pitch < row || mapped.block.bytes < total ? `row pitch ${mapped.pitch} does not hold ${r.width} pixels`
          : size > limits.image ? `${size} bytes are over the limit of ${limits.image} bytes` : null;
        if (why === null) {
          try {
            shot.copy.section = ipc.section(size);
          } catch (e) {
            this.deps.log(`${r.client.component} eye image: ${errorText(e)}`, 'warn');
          }
        } else this.deps.log(`${r.client.component} eye image: ${why}`, 'warn');
        if (!shot.copy.section) {
          this.end(r, true);
          continue;
        }
        shot.copy.mapMs = this.deps.now() - at;
      }
      const { copy } = shot;
      const { section } = copy;
      if (!section) continue;
      const large = r.bytes >= LARGE_BYTES;
      if (copy.done < copy.total) {
        const n = Math.min(budget, copy.total - copy.done);
        const at = this.deps.now();
        ipc.copy(section.block, copy.done, copy.mapped.block, copy.done, n);
        const took = this.deps.now() - at;
        copy.done += n;
        budget -= n;
        copy.frames++;
        copy.copyMs += took;
        copy.longest = Math.max(copy.longest, took);
        if (took > SLOW_COPY_MS && !copy.slow) {
          copy.slow = true;
          this.deps.log(`${r.client.component} eye image: copying ${n} bytes took ${ms(took)} ms in one frame`, 'warn');
        }
        // 没拷完的下一帧接着拷；大图拷完的这一帧不交出
        if (copy.done < copy.total || large) break;
      }
      this.publish(r, shot, copy, section, now);
      if (large) break;
    }
  }

  // 拷完的一次读回交给组件：核对设备 → 解除映射、读回用纹理还回池里 → 段的句柄交给组件的进程 → 结果写进事件队列。
  // 核对和解除映射出错时这次读回还在名单里，由断开收尾；从名单里拿掉之后的每一步只做一次
  private publish(r: Read, shot: Shot, copy: Copying, section: Section, now: number): void {
    const { gpu } = this.deps;
    const at = this.deps.now();
    gpu.check();
    gpu.unmap(shot.staging);
    this.reads = this.reads.filter(x => x !== r);
    r.shot = null;
    this.pool.give(shot.staging, shot.kind, now);
    const bytes = copy.mapped.pitch * r.height;
    const theirs = r.client.handOver(section.detach());
    if (theirs === null) {
      this.deps.log(`${r.client.component} eye image cannot be handed to its process`, 'warn');
      this.answer(r, null);
      return;
    }
    const pushed = this.answer(r, {
      eye: r.eye, box: r.box, width: shot.image.width, height: shot.image.height, handle: theirs, bytes, pitch: copy.mapped.pitch, order: shot.order,
      frustum: shot.frustum, eyeToHead: shot.eyeToHead, head: shot.head,
    });
    if (!pushed) {
      r.client.takeBack(theirs);
      this.deps.log(`${r.client.component} eye image dropped, its event queue is full`, 'warn');
      return;
    }
    if (r.bytes < LARGE_BYTES) return;
    this.deps.log(`${r.client.component} eye ${r.eye} image ${r.width}x${r.height}, ${bytes} bytes: queued ${ms(shot.started - r.asked)} ms, gpu ${ms(shot.ready - shot.started)} ms, `
      + `map ${ms(copy.mapMs)} ms, copy ${ms(copy.copyMs)} ms in ${copy.frames} frames (longest ${ms(copy.longest)} ms), publish ${ms(this.deps.now() - at)} ms`);
  }
}
