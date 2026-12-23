// 一次连接里眼睛图像的读回。组件要的一块图像按到的先后排队，在途的字节数有余量时开始：取镜像纹理，同一帧开始的各块先挨着
// 各自复制进显存里的一张快照纹理(显存之间的复制快，各块取自合成器的同一帧画面的机会大)，再从快照复制进读回用纹理；
// GPU 做完后放掉镜像纹理和快照，映射读回用纹理，建一段和它一样大的共享内存，每帧在原生内存之间拷不超过 chunk 字节(各组件的读回合用这个量，
// 先到的先拷)；拷完核对一次显卡设备，解除映射、放掉读回用纹理，把段的句柄交给组件的进程，结果写进它的事件队列。像素不进 JS。
// 快照和读回用纹理每次读回各建一张、用完就放：各次要的区域大小不同，留着也复用不上，还占着内存；
// 建纹理的用时记在交出时的日志里(setup)，独立显卡上实测不到 1 毫秒。
// 两只眼共用一张镜像纹理时不读：一只眼在纹理里占哪一块不知道。
//
// 归属：结果写进事件队列之后，段归组件(组件读完关掉句柄)，运行时不再碰它；写不进去时运行时立刻关掉交过去的句柄。
// 放弃一次读回(组件放掉了、断开、超时、出错)只动运行时自己的东西，次序是 解除映射 → 放掉快照 → 放掉读回用纹理 → 关掉段，
// 哪一步出错都接着做下一步。
// 显卡设备丢失照常抛给帧循环，由它断开，断开时 dispose 放弃全部读回；别的错误只让出错的那一次(或那一批)读回按没有回。

import type { LogLevel } from '../shared/public/base.ts';
import type { XrBox, XrEye, XrPose, XrSpace } from '../shared/public/xr.ts';
import { EYE_BYTES_MAX, type EyeSection } from '../shared/xr-codec.ts';
import type { PixelOrder } from '../shared/xr-codes.ts';
import { errorText } from '../shared/util.ts';
import type { Mat34 } from '../shared/xr-mat.ts';
import type { Frustum, Gpu, Ipc, Mapped, Section, TextureInfo, Vr } from './backend.ts';
import type { Client } from './clients.ts';
import type { FramePoses } from './spaces.ts';

export const EYE_WAIT_MS = 2000;      // 一次读回从指令到 GPU 做完(排队也算)最多这么久(毫秒)，到时按没有回
export const EYE_COPY_MS = 2000;      // GPU 做完后到交给组件最多这么久(毫秒)，到时按没有回；两段加一帧要短于组件等结果的时限
export const SLOW_COPY_MS = 8;        // 一帧里为一次读回拷像素超过这么久时记一行(毫秒)
export const LARGE_BYTES = 1024 * 1024;   // 像素不少于这么多字节的读回算大图：交出单占一帧，交出时记各段的用时
const PIXEL_BYTES = 4;

// 读回的上限(字节)：chunk 一帧里最多拷这么多，flight 在途的读回(已开始、还没交给组件)的像素合计最多这么多，image 一张图的像素最多这么多。
// flight、image 量的都是像素的字节数(区域宽 × 高 × 4)，读回用纹理每行多出的字节不计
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

// 同一帧里开始的几次读回：复制命令一起提交，query 上看 GPU 做完没有；做完(或都放弃了)时放掉查询和镜像纹理，做完时各次的快照也放掉
interface Batch {
  query: unknown;
  mirrors: Mirror[];
  missing: Set<XrEye>;        // 这一批里取不到镜像纹理的眼
  reads: Read[];              // 还在等 GPU 的读回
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
  snapshot: unknown;          // 显存里这一块的快照；GPU 做完后放掉、为 null
  staging: unknown;           // 这一块大小的读回用纹理，这次读回结束时放掉
  order: PixelOrder;
  image: { width: number; height: number };   // 整只眼图像的像素
  frustum: Frustum;
  eyeToHead: Mat34;
  head: XrPose;
  started: number;
  setupMs: number;            // 建快照和读回用纹理用了多久(毫秒)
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

// 一帧里推进一次读回的结果：copied 拷了多少字节，last 为真时这一帧不再推进后面的读回
interface Turn {
  copied: number;
  last: boolean;
}

// 出错也接着做下一步的收尾
function quiet(fn: () => void): void {
  try {
    fn();
  } catch { /* 设备已丢失或 SteamVR 已退出 */ }
}

const ms = (n: number): string => n.toFixed(1);

const SHARED = 'eye images cannot be read: both eyes share one texture, which is not supported';

export class EyeReads {
  private readonly deps: EyeDeps;
  private reads: Read[] = [];              // 没结束的读回，按到的先后
  private batches: Batch[] = [];
  private described = false;               // 这次连接记过镜像纹理的样子
  private shared: boolean | null = null;   // 两只眼的镜像是同一张纹理；两只眼都取到过才知道，之前为 null

  constructor(deps: EyeDeps) {
    this.deps = deps;
  }

  // 组件 client 要一块图像：排进队里，之后一定回它一次(它被放掉时除外)。这一块的像素超过一张图的上限、
  // 已知两只眼共用一张镜像纹理(一只眼在纹理里占哪一块不知道，不猜)时马上按没有回
  request(client: Client, req: EyeRequest, now: number): void {
    const width = req.box.right - req.box.left;
    const height = req.box.bottom - req.box.top;
    const read: Read = { ...req, client, width, height, bytes: width * height * PIXEL_BYTES, asked: now, shot: null };
    if (read.bytes > this.deps.limits.image) {
      this.deps.log(`${client.component} eye image: ${width}x${height} pixels are over the limit of ${this.deps.limits.image} bytes`, 'warn');
      this.answer(read, null);
      return;
    }
    if (this.shared) {
      this.deps.warnOnce(SHARED);
      this.answer(read, null);
      return;
    }
    this.reads.push(read);
  }

  // 一帧：到时的按没有回 → 开始排着的 → 看 GPU 做完没有 → 拷像素、交给组件
  step(now: number, poses: FramePoses): void {
    this.expire(now);
    this.admit(now, poses);
    this.poll(now);
    this.copy();
  }

  // 组件被放掉了：它的读回都放弃，不回
  drop(client: Client): void {
    for (const r of this.reads.filter(r => r.client === client)) this.end(r, false);
  }

  // 断开：没结束的读回都放弃并按没有回
  dispose(): void {
    for (const r of [...this.reads]) this.end(r, true);
    for (const b of [...this.batches]) this.closeBatch(b);
  }

  // 一次读回或一批读回出错(不是设备丢失)：记一行，由调用方把它们按没有回；设备丢了的抛给帧循环
  private failed(e: unknown, who: string): void {
    if (this.deps.lost(e)) throw e;
    this.deps.log(`${who}eye image: ${errorText(e)}`, 'warn');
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

  // 放掉一次读回占着的：解除映射 → 放掉快照 → 放掉读回用纹理 → 关掉段；它那一批没有读回在等了时收掉那一批
  private free(r: Read): void {
    const { shot } = r;
    if (!shot) return;
    r.shot = null;
    const { gpu } = this.deps;
    const { copy, batch } = shot;
    if (copy) quiet(() => gpu.unmap(shot.staging));
    quiet(() => gpu.release(shot.snapshot));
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

  // 按先后开始排着的读回，在途的量放不下排在最前的那一次时停下。这一帧开始的是一批：取镜像纹理、建好各自的快照和读回用纹理，
  // 看两只眼是不是共用一张镜像纹理(共用时这一批都按没有回)，再挨着排「镜像纹理 → 快照」的复制(中间不建纹理、不提交)，
  // 然后排「快照 → 读回用纹理」的复制，一起提交。中途出错时这一批都按没有回、用到的都放掉；设备丢了的再抛给帧循环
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
      const begun = picked.flatMap(r => {
        const mirror = this.begin(batch, r, now, poses);
        return mirror && r.shot ? [{ r, shot: r.shot, mirror }] : [];
      });
      this.inspect(batch);
      if (this.shared) {
        this.deps.warnOnce(SHARED);
        for (const { r } of begun) this.end(r, true);
      } else {
        for (const { r, shot, mirror } of begun) gpu.copyBox(shot.snapshot, mirror.texture, r.box);
        for (const { r, shot } of begun) gpu.copyBox(shot.staging, shot.snapshot, { left: 0, top: 0, right: r.width, bottom: r.height });
      }
      if (batch.reads.length > 0) {
        batch.query = gpu.createQuery();
        gpu.submit(batch.query);
      }
    } catch (e) {
      for (const r of picked) if (this.reads.includes(r)) this.end(r, true);
      this.closeBatch(batch);
      this.failed(e, '');
      return;
    }
    if (batch.reads.length === 0) this.closeBatch(batch);
  }

  // 开始一次读回：建它的快照(格式和镜像纹理相同)和读回用纹理，记下视锥和头显姿态，返回要复制的镜像纹理。
  // 取不到镜像纹理、读不了这种纹理、区域不在图像里时按没有回，返回 null
  private begin(batch: Batch, r: Read, now: number, poses: FramePoses): Mirror | null {
    const { vr, gpu } = this.deps;
    const mirror = this.mirrorOf(batch, r.eye);
    if (!mirror) {
      this.end(r, true);
      return null;
    }
    const { info } = mirror;
    const target = gpu.readFormat(info.format);
    const { left, top, right, bottom } = r.box;
    const why = !target ? `format ${info.format} cannot be read back`
      : info.samples !== 1 ? `the image has ${info.samples} samples per pixel`
        : right > info.width || bottom > info.height ? `box ${left},${top}-${right},${bottom} is outside the ${info.width}x${info.height} image`
          : null;
    if (!target || why) {
      this.deps.log(`${r.client.component} eye image: ${why}`, 'warn');
      this.end(r, true);
      return null;
    }
    const frustum = vr.frustum(r.eye);
    const eyeToHead = vr.eyeToHead(r.eye);
    const at = this.deps.now();
    const snapshot = gpu.createSnapshot(r.width, r.height, info.format);
    r.shot = {
      batch, snapshot, staging: null, order: target.order, image: { width: info.width, height: info.height },
      frustum, eyeToHead, head: poses[r.space](0), started: now, setupMs: 0, ready: 0, copy: null,
    };
    batch.reads.push(r);
    r.shot.staging = gpu.createStaging(r.width, r.height, target.format);
    r.shot.setupMs = this.deps.now() - at;
    return mirror;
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

  // 看镜像纹理的样子：两只眼是不是同一张纹理(两只眼都取得到时才知道，知道之后不再看)；每次连接第一次看时记一行
  // 尺寸、格式和通道次序、两只眼是不是同一张、再取一次给的是不是同一张。为此另取的镜像纹理看完就还
  private inspect(batch: Batch): void {
    const first = batch.mirrors[0];
    if (this.shared !== null || !first) return;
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
      if (other) this.shared = gpu.same(first.texture, other.texture);
      if (this.described) return;
      this.described = true;
      const repeat = again(first.eye);
      const { info } = first;
      const order = gpu.readFormat(info.format)?.order ?? 'not readable';
      const samples = info.samples === 1 ? '' : `, ${info.samples} samples`;
      const pair = this.shared === null ? 'the other eye is not available' : this.shared ? 'both eyes share one texture' : 'each eye has its own texture';
      const stable = !repeat ? 'a second request failed' : gpu.same(first.texture, repeat.texture) ? 'a second request returns the same texture' : 'a second request returns another texture';
      this.deps.log(`eye image ${info.width}x${info.height}, format ${info.format} (${order})${samples}; ${pair}; ${stable}`);
    } finally {
      this.returnMirrors(extra);
    }
  }

  // GPU 做完的一批：放掉各次的快照、查询和镜像纹理，它的读回等着拷。查询出错(不是设备丢失)的一批都按没有回
  private poll(now: number): void {
    for (const batch of [...this.batches]) {
      let done: boolean;
      try {
        done = this.deps.gpu.done(batch.query);
      } catch (e) {
        for (const r of [...batch.reads]) this.end(r, true);
        this.closeBatch(batch);
        this.failed(e, '');
        continue;
      }
      if (!done) continue;
      for (const r of batch.reads) {
        const { shot } = r;
        if (!shot) continue;
        shot.batch = null;
        shot.ready = now;
        const { snapshot } = shot;
        shot.snapshot = null;
        this.deps.gpu.release(snapshot);
      }
      batch.reads = [];
      this.closeBatch(batch);
    }
  }

  // 这一帧拷像素：按先后给 GPU 做完的读回映射、建段、拷，合计不超过 chunk 字节；拷完的交给组件。
  // 排在最前的还映射不了时停下，下一帧再试。大图(不少于 LARGE_BYTES)的交出要解除一大段内存的映射、耗时几毫秒：
  // 拷完的下一帧才交出，交出的那一帧不再做别的读回。一次读回出错(映射不了、建不了段，不是设备丢失)时只有它按没有回
  private copy(): void {
    let budget = this.deps.limits.chunk;
    for (const r of [...this.reads]) {
      const shot = r.shot;
      if (!shot || shot.batch) continue;
      if (budget <= 0) break;
      let turn: Turn;
      try {
        turn = this.advance(r, shot, budget);
      } catch (e) {
        if (this.reads.includes(r)) this.end(r, true);
        this.failed(e, `${r.client.component} `);
        continue;
      }
      budget -= turn.copied;
      if (turn.last) break;
    }
  }

  // 推进一次 GPU 做完的读回：没映射的先映射、建段(映射不了时等下一帧)；没拷完的拷至多 budget 字节；拷完的交给组件
  private advance(r: Read, shot: Shot, budget: number): Turn {
    const { gpu, ipc } = this.deps;
    if (!shot.copy) {
      const at = this.deps.now();
      const mapped = gpu.map(shot.staging);
      if (!mapped) return { copied: 0, last: true };
      const row = r.width * PIXEL_BYTES;
      const total = (r.height - 1) * mapped.pitch + row;
      shot.copy = { mapped, section: null, total, done: 0, mapMs: 0, copyMs: 0, frames: 0, longest: 0, slow: false };
      if (mapped.pitch < row || mapped.block.bytes < total) throw new Error(`row pitch ${mapped.pitch} does not hold ${r.width} pixels`);
      shot.copy.section = ipc.section(mapped.pitch * r.height);
      shot.copy.mapMs = this.deps.now() - at;
    }
    const { copy } = shot;
    const { section } = copy;
    if (!section) throw new Error('the image has no shared memory');
    const large = r.bytes >= LARGE_BYTES;
    let copied = 0;
    if (copy.done < copy.total) {
      copied = Math.min(budget, copy.total - copy.done);
      const at = this.deps.now();
      ipc.copy(section.block, copy.done, copy.mapped.block, copy.done, copied);
      const took = this.deps.now() - at;
      copy.done += copied;
      copy.frames++;
      copy.copyMs += took;
      copy.longest = Math.max(copy.longest, took);
      if (took > SLOW_COPY_MS && !copy.slow) {
        copy.slow = true;
        this.deps.log(`${r.client.component} eye image: copying ${copied} bytes took ${ms(took)} ms in one frame`, 'warn');
      }
      // 没拷完的下一帧接着拷；大图拷完的这一帧不交出
      if (copy.done < copy.total || large) return { copied, last: true };
    }
    this.publish(r, shot, copy, section);
    return { copied, last: large };
  }

  // 拷完的一次读回交给组件：核对设备 → 解除映射、放掉读回用纹理 → 段的句柄交给组件的进程 → 结果写进事件队列。
  // 核对和解除映射出错时这次读回还在名单里，由调用方或断开收尾；从名单里拿掉之后的每一步只做一次
  private publish(r: Read, shot: Shot, copy: Copying, section: Section): void {
    const { gpu } = this.deps;
    const at = this.deps.now();
    gpu.check();
    gpu.unmap(shot.staging);
    this.reads = this.reads.filter(x => x !== r);
    r.shot = null;
    quiet(() => gpu.release(shot.staging));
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
    this.deps.log(`${r.client.component} eye ${r.eye} image ${r.width}x${r.height}, ${bytes} bytes: queued ${ms(shot.started - r.asked)} ms, setup ${ms(shot.setupMs)} ms, gpu ${ms(shot.ready - shot.started)} ms, `
      + `map ${ms(copy.mapMs)} ms, copy ${ms(copy.copyMs)} ms in ${copy.frames} frames (longest ${ms(copy.longest)} ms), publish ${ms(this.deps.now() - at)} ms`);
  }
}
