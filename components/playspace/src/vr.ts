// 和 SteamVR 的一次连接：components/_shared/openvr/base.ts 的公共部分之上，加空间配置(站立空间的原点和安全边界)的读写。
// 姿态按原始空间读取，追踪不正常(超出范围、正在校准)的设备视为无效，以免其姿态跳变移动世界。

import koffi from 'koffi';
import type { Pose } from '../../_shared/openvr/api.ts';
import { identify, type AppOptions } from '../../_shared/openvr/app.ts';
import { OpenVrCore } from '../../_shared/openvr/base.ts';
import { closeOpenVr, openTables, runtimeRunning } from '../../_shared/openvr/entry.ts';
import { IDENTITY, invert, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import type { Tables } from '../../_shared/openvr/protos.ts';
import { CONFIG_LIVE, HmdQuad, matrixOf, ORIGIN_RAW, SIZE, TRACKING_OK } from '../../_shared/openvr/structs.ts';
import { isObject } from '../../_shared/util.ts';
import type { SpaceBackend, SpaceVr } from './api.ts';
import type { Quad } from './space.ts';

// 用到的四个接口的函数表
export type SpaceTables = Pick<Tables, 'system' | 'input' | 'applications' | 'chaperone'>;

const vec = (raw: unknown): Vec3 => {
  const v = isObject(raw) ? raw['v'] : null;
  const list = Array.isArray(v) || v instanceof Float32Array ? Array.from(v as ArrayLike<unknown>, Number) : [];
  return [list[0] ?? 0, list[1] ?? 0, list[2] ?? 0];
};

// 为 count 面墙分配内存供 use 使用，使用后释放(koffi.alloc 返回裸指针，不随垃圾回收释放)
function withQuads<T>(count: number, use: (buf: unknown) => T): T {
  const buf: unknown = koffi.alloc(HmdQuad, count);
  try {
    return use(buf);
  } finally {
    koffi.free(buf);
  }
}

// IVRChaperoneSetup 里用到的函数
function bindChaperone(t: Tables['chaperone']) {
  return {
    commit: t.fn<[number], boolean>('CommitWorkingCopy'),
    revert: t.fn<[], void>('RevertWorkingCopy'),
    getBounds: t.fn<[unknown, number[]], boolean>('GetWorkingCollisionBoundsInfo'),
    getStanding: t.fn<[Record<string, unknown>], boolean>('GetWorkingStandingZeroPoseToRawTrackingPose'),
    setBounds: t.fn<[unknown, number], void>('SetWorkingCollisionBoundsInfo'),
    setStanding: t.fn<[object], void>('SetWorkingStandingZeroPoseToRawTrackingPose'),
    show: t.fn<[], void>('ShowWorkingSetPreview'),
    hide: t.fn<[], void>('HideWorkingSetPreview'),
  };
}

export class OpenVrSpace extends OpenVrCore implements SpaceVr {
  private readonly chap: ReturnType<typeof bindChaperone>;

  constructor(tables: SpaceTables, close?: () => void) {
    super(tables, close);
    this.chap = bindChaperone(tables.chaperone);
  }

  poses(): (index: number) => Pose {
    const raw = this.rawPoses(ORIGIN_RAW);
    return index => {
      const p = raw(index);
      if (!p) return { valid: false, mat: IDENTITY };
      return { valid: p.bPoseIsValid && p.bDeviceIsConnected && p.eTrackingResult === TRACKING_OK, mat: Array.from(p.mDeviceToAbsoluteTracking.m) as Mat34 };
    };
  }

  revert(): void {
    this.chap.revert();
  }

  // 工作副本中不存在(该追踪空间未进行房间设置)时，使用当前生效的原始空间到站立空间变换的逆
  standing(): Mat34 | null {
    const out: Record<string, unknown> = {};
    const kept = this.chap.getStanding(out) ? matrixOf(out) : null;
    if (kept) return kept;
    const live = matrixOf(this.sys.rawToStanding());
    return live ? invert(live) : null;
  }

  bounds(): Quad[] {
    const count = [0];
    this.chap.getBounds(null, count);
    const n = count[0] ?? 0;
    if (n <= 0) return [];
    return withQuads(n, buf => {
      if (!this.chap.getBounds(buf, count)) return [];
      const got = Math.min(n, count[0] ?? 0);
      const quads: Quad[] = [];
      for (let k = 0; k < got; k++) {
        const q = koffi.decode(buf, k * SIZE.quad, HmdQuad) as { vCorners: unknown[] };
        quads.push([vec(q.vCorners[0]), vec(q.vCorners[1]), vec(q.vCorners[2]), vec(q.vCorners[3])]);
      }
      return quads;
    });
  }

  setStanding(m: Mat34): void {
    this.chap.setStanding({ m: [...m] });
  }

  setBounds(quads: readonly Quad[]): void {
    if (quads.length === 0) return this.chap.setBounds(null, 0);
    withQuads(quads.length, buf => {
      quads.forEach((q, k) => koffi.encode(buf, k * SIZE.quad, HmdQuad, { vCorners: q.map(c => ({ v: [...c] })) }));
      this.chap.setBounds(buf, quads.length);
    });
  }

  showPreview(): void { this.chap.show(); }
  hidePreview(): void { this.chap.hide(); }
  commit(): boolean { return this.chap.commit(CONFIG_LIVE); }
}

// 连接 SteamVR；失败时抛出异常并结束已完成的初始化
function connect(options: AppOptions): OpenVrSpace {
  const tables = openTables(['system', 'input', 'applications', 'chaperone']);
  try {
    const vr = new OpenVrSpace(tables);
    identify(tables.applications, vr, options);
    return vr;
  } catch (e) {
    closeOpenVr();
    throw e;
  }
}

// 原生的探测和连接方式
export const NATIVE: SpaceBackend = { running: runtimeRunning, connect };
