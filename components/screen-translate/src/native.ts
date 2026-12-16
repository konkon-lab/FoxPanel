// 原生的连接方式：openvr_api.dll 和 D3D11。连接后将本进程识别为应用清单中的应用，SteamVR 据此按其动作清单和绑定提供按键输入。

import { GpuLost } from '../../_shared/d3d/com.ts';
import { D3D, type Box, type Reading } from '../../_shared/d3d/device.ts';
import type { Handle, Pose } from '../../_shared/openvr/api.ts';
import { OpenVrBase } from '../../_shared/openvr/base.ts';
import { closeOpenVr, openTables, runtimeRunning } from '../../_shared/openvr/entry.ts';
import { EyeSource, MirrorError, type EyeFrustum } from '../../_shared/openvr/eye.ts';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import type { Tables } from '../../_shared/openvr/protos.ts';
import { ORIGIN_STANDING, type Eye } from '../../_shared/openvr/structs.ts';
import type { Bitmap } from '../../_shared/bitmap.ts';
import type { ConnectOptions, EyeImage, SnapBackend, SnapGpu, SnapLink, SnapVr } from './api.ts';

// 用到的五个接口的函数表
type SnapTables = Pick<Tables, 'system' | 'overlay' | 'input' | 'applications' | 'compositor'>;

// 姿态和悬浮窗口的位置按站立空间；眼睛的视锥和相对头显的变换取自 eyes
class StandingVr extends OpenVrBase implements SnapVr {
  private readonly eyes: EyeSource;

  constructor(tables: SnapTables, eyes: EyeSource) {
    super(tables);
    this.eyes = eyes;
  }

  poses(): (index: number) => Pose { return this.posesIn(ORIGIN_STANDING); }
  frustum(eye: Eye): EyeFrustum { return this.eyes.frustum(eye); }
  eyeToHead(eye: Eye): Mat34 { return this.eyes.eyeToHead(eye); }
  place(h: Handle, mat: Mat34): void { this.setTransform(h, ORIGIN_STANDING, mat); }
  placeOn(h: Handle, device: number, mat: Mat34): void { this.ov.setTransformRelative(h, device, { m: mat }); }
}

// 一次读回：进度查询和读回用的纹理
interface Read {
  query: unknown;
  reading: Reading;
}

// 头显所在显卡上的设备，加上从 SteamVR 取眼睛图像
class EyeGpu implements SnapGpu {
  private readonly d3d: D3D;
  private readonly eyes: EyeSource;
  private readonly log: ConnectOptions['log'];
  private noted = '';   // 最近一次因无法获取眼睛图像而记录的日志；相同内容不重复记录

  constructor(d3d: D3D, eyes: EyeSource, log: ConnectOptions['log']) {
    this.d3d = d3d;
    this.eyes = eyes;
    this.log = log;
  }

  openEye(eye: Eye): EyeImage | null {
    let view: unknown;
    try {
      view = this.eyes.mirror(eye, this.d3d.devicePointer);
    } catch (e) {
      if (!(e instanceof MirrorError)) throw e;
      const text = `eye image is not available: ${e.code}`;
      if (text !== this.noted) this.log(text, 'warn');
      this.noted = text;
      return null;
    }
    this.noted = '';
    const { d3d, eyes } = this;
    let texture: unknown = null;
    let size: { width: number; height: number };
    try {
      texture = d3d.textureOf(view);
      size = d3d.describe(texture);
    } catch (e) {
      d3d.release(texture);
      eyes.releaseMirror(view);
      throw e;
    }
    const { width, height } = size;
    const reads: Read[] = [];
    let open = true;
    return {
      width,
      height,
      begin(box: Box): unknown {
        const query = d3d.createQuery();
        try {
          const read: Read = { query, reading: d3d.beginRead(texture, box, query) };
          reads.push(read);
          return read;
        } catch (e) {
          d3d.release(query);
          throw e;
        }
      },
      close(): void {
        if (!open) return;
        open = false;
        for (const read of reads) {
          d3d.release(read.reading.staging);
          d3d.release(read.query);
        }
        d3d.release(texture);
        eyes.releaseMirror(view);
      },
    };
  }

  poll(token: unknown): Bitmap | null {
    const { query, reading } = token as Read;
    return this.d3d.done(query) ? this.d3d.finishRead(reading) : null;
  }

  lost(error: unknown): boolean { return error instanceof GpuLost; }

  createQuery(): unknown { return this.d3d.createQuery(); }
  createTexture(width: number, height: number): unknown { return this.d3d.createTexture(width, height); }
  beginCopy(handle: bigint, dst: unknown, query: unknown): unknown { return this.d3d.beginCopy(handle, dst, query); }
  done(query: unknown): boolean { return this.d3d.done(query); }
  release(obj: unknown): void { this.d3d.release(obj); }
  closeHandle(handle: bigint): void { this.d3d.closeHandle(handle); }
  dispose(): void { this.d3d.dispose(); }
}

// 把本进程认成应用清单里键是 appKey 的应用，并设好动作清单：应用清单只登记到 SteamVR 这次运行结束。
// 三步各自出错只记日志，连接照常
function identify(tables: SnapTables, vr: StandingVr, options: ConnectOptions): void {
  const add = tables.applications.fn<[string, boolean], number>('AddApplicationManifest');
  const claim = tables.applications.fn<[number, string], number>('IdentifyApplication');
  const added = add(options.appManifest, true);
  if (added !== 0) options.log(`cannot add steamvr app manifest: ${added}`, 'warn');
  const claimed = claim(process.pid, options.appKey);
  if (claimed !== 0) options.log(`cannot identify as ${options.appKey}: ${claimed}`, 'warn');
  const set = vr.setManifest(options.actionManifest);
  if (set !== 0) options.log(`action manifest failed: ${set}`, 'warn');
}

// 连接 SteamVR；创建失败时结束已完成的初始化
function connect(options: ConnectOptions): SnapLink {
  const tables = openTables(['system', 'overlay', 'input', 'applications', 'compositor']);
  try {
    const eyes = new EyeSource(tables);
    const vr = new StandingVr(tables, eyes);
    identify(tables, vr, options);
    return { vr, gpu: new EyeGpu(new D3D(vr.outputLuid()), eyes, options.log) };
  } catch (e) {
    closeOpenVr();
    throw e;
  }
}

export const NATIVE: SnapBackend = { running: runtimeRunning, connect };
