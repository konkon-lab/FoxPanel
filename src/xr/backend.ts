// 运行时用到的原生能力的接口：一次 SteamVR 连接(Vr)、头显所在显卡上的设备(Gpu)、探测和连接的方式(Backend)、和组件进程之间的通道(Ipc)。
// 原生实现在 native.ts(openvr_api.dll、D3D11、kernel32)，不碰原生库的实现在 fake.ts(测试、模拟模式)。
// 位置、姿态、射线所在的空间用 Origin 指明：standing 站立空间、raw 驱动的原始空间；锚定空间由 spaces.ts 换算成这两种。

import type { XrHand } from '../shared/public/xr.ts';
import type { Memory } from '../shared/xr-channel.ts';
import type { PixelOrder } from '../shared/xr-codes.ts';
import type { Peer } from '../shared/xr-memory.ts';
import type { Box, TextureInfo } from './native/device.ts';
import type { Mat34, Vec3 } from '../shared/xr-mat.ts';

export type { Box, TextureInfo };

// 悬浮窗口、动作集、动作、手的句柄(uint64；小的数是 number，大的是 bigint)
export type Handle = number | bigint;

// 两只手在 SteamVR 里的路径，取手的句柄用
export const HAND_PATHS: Readonly<Record<XrHand, string>> = { left: '/user/hand/left', right: '/user/hand/right' };

// SteamVR 的追踪空间
export type Origin = 'standing' | 'raw';

// 一个设备的姿态：valid = 姿态有效、设备连着并且追踪正常
export interface Pose {
  valid: boolean;
  mat: Mat34;
}

// 数字动作在一只手上的读数：bound = 绑定着并且动作集激活着；origin = 按键的标识(0 = 不知道)
export interface Digital {
  bound: boolean;
  down: boolean;
  changed: boolean;
  origin: number;
}

// 模拟动作(一维、二维)在一只手上的读数
export interface Analog {
  bound: boolean;
  x: number;
  y: number;
  origin: number;
}

// 一只手柄的模型名(读不到时为空串)和模型里指尖相对手柄的变换(取不到时为 null)
export interface Tip {
  model: string;
  mat: Mat34 | null;
}

// SteamVR 的求交结果：u 从左到右、v 从下到上(v 按边长等于宽度的正方形算)，distance 是交点离射线起点多远(米)
export interface NativeHit {
  u: number;
  v: number;
  distance: number;
}

// 安全边界的一块：四个角(相对站立空间的原点)
export type Quad = readonly [Vec3, Vec3, Vec3, Vec3];

// 一只眼的视锥：眼睛坐标系里离眼 1 米处视锥四条边的坐标(正切)，即 GetProjectionRaw 返回的四个值
export interface Frustum {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// 激活的动作集和它的优先级
export interface ActiveSet {
  set: Handle;
  priority: number;
}

// 和 SteamVR 的一次连接。各方法出错时抛出
export interface Vr {
  // 结束这次连接
  shutdown(): void;

  // ---------- 系统 ----------
  refreshRate(): number;                         // 头显刷新率(Hz)；读不到时为 90
  headset(): string;                             // 头显型号；读不到时为空串
  outputLuid(): bigint;                          // 头显所在显卡的 LUID，0 = 不知道
  universeId(): bigint;                          // 头显当前的追踪空间编号，0 = 没有
  events(): number[];                            // 取出全部待处理事件的类型
  roleIndex(role: number): number;               // 一只手(ROLE_LEFT / ROLE_RIGHT)的设备序号；没有时是 1–63 以外的数
  poses(origin: Origin): (index: number) => Pose;   // 取一次全部设备在 origin 里的姿态，按设备序号读；0 号是头显
  rawToStanding(): Mat34 | null;                 // 原始空间到站立空间的变换；不是刚体变换时为 null
  dashboard(): boolean;                          // SteamVR 的系统菜单打开着
  waitSync(timeoutMs: number): number;           // 等合成器的下一帧(WaitFrameSync)；返回错误码，0 = 成功
  tip(index: number, hand: Handle): Tip;         // 设备 index 的手柄模型名和指尖

  // ---------- 应用登记 ----------
  installed(key: string): boolean;               // 应用键登记过
  addManifest(file: string): number;             // 永久登记应用清单；返回错误码
  autoLaunch(key: string): number;               // 设为随 SteamVR 启动；返回错误码
  identify(pid: number, key: string): number;    // 把进程认作应用键 key 的应用；返回错误码
  setManifest(file: string): number;             // 设动作清单(actions.json 的绝对路径)；返回错误码

  // ---------- 动作 ----------
  handle(kind: 'set' | 'action' | 'hand', name: string): Handle;   // 动作集、动作、手(/user/hand/left)的句柄；取不到时抛出
  activate(sets: readonly ActiveSet[]): void;    // 更新动作状态：激活 sets 里的，其余不激活
  digital(action: Handle, hand: Handle): Digital;
  analog(action: Handle, hand: Handle): Analog;
  pulse(action: Handle, hand: Handle, seconds: number, strength: number): void;
  openBindings(key: string, set: Handle): number;   // 在桌面上打开绑定界面；返回错误码

  // ---------- 悬浮窗口 ----------
  // 建一个悬浮窗口(隐藏着)；键已被占用(上一个运行时线程没收尾)时按键找回来、隐藏后接着用；都不行时抛出
  overlay(key: string, name: string): Handle;
  destroy(h: Handle): boolean;
  show(h: Handle): boolean;
  hide(h: Handle): boolean;
  setWidth(h: Handle, meters: number): void;
  setSortOrder(h: Handle, order: number): void;
  setTextureBounds(h: Handle, left: number, top: number, right: number, bottom: number): void;   // 只显示纹理的一块(0–1，顶部为 0)
  setPremultiplied(h: Handle, on: boolean): void;   // 纹理按预乘透明度画
  setBackside(h: Handle, on: boolean): number;      // 原生背板，返回 SteamVR 错误码
  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number;   // 贴 RGBA 像素；返回错误码
  setTexture(h: Handle, texture: unknown): number;   // 贴显卡设备的纹理；返回错误码
  place(h: Handle, origin: Origin, mat: Mat34): void;   // 绝对位置
  placeOn(h: Handle, device: number, mat: Mat34): void;   // 相对设备(设备序号)，由 SteamVR 驱动
  intersect(h: Handle, origin: Origin, source: Vec3, dir: Vec3): NativeHit | null;

  // ---------- 空间配置(站立空间的原点在原始空间里，安全边界相对这个原点) ----------
  standing(): Mat34 | null;                      // 工作副本里站立空间的原点；没有时取生效的；都读不到时为 null
  bounds(): Quad[];                              // 工作副本里的安全边界
  setStanding(m: Mat34): void;
  setBounds(quads: readonly Quad[]): void;
  showPreview(): void;                           // 工作副本立即生效，不写配置
  hidePreview(): void;
  commit(): boolean;                             // 工作副本写进生效的配置
  revert(): void;                                // 工作副本恢复成生效的配置

  // ---------- 眼睛图像 ----------
  frustum(eye: 0 | 1): Frustum;
  eyeToHead(eye: 0 | 1): Mat34;
  mirror(eye: 0 | 1, device: unknown): unknown;  // 这只眼的镜像纹理(着色器资源视图)；取不到时抛出 MirrorError
  releaseMirror(view: unknown): void;
}

// 头显所在显卡上的设备。设备丢失时各方法抛出(Backend.lost 认得出)
export interface Gpu {
  readonly device: unknown;                      // 设备的指针(取镜像纹理用)
  createQuery(): unknown;                        // GPU 进度查询
  createTexture(width: number, height: number): unknown;   // 常驻的 BGRA 纹理
  beginCopy(handle: bigint, dst: unknown, query: unknown): unknown;   // 打开共享纹理并提交整张复制，返回打开的源纹理(完成后释放)
  done(query: unknown): boolean;                 // query 之前提交的命令都做完了(不等)
  release(obj: unknown): void;                   // 释放纹理、查询等；空值时忽略
  dispose(): void;
  textureOf(view: unknown): unknown;             // 着色器资源视图背后的纹理(调用方释放)
  describe(texture: unknown): TextureInfo;
  same(a: unknown, b: unknown): boolean;         // 两个纹理是同一个对象

  // ---------- 读回 ----------
  readFormat(format: number): ReadFormat | null; // 这种格式的纹理读回时用的格式和通道次序；不能读回时为 null
  createSnapshot(width: number, height: number, format: number): unknown;  // 显存里的一张纹理，存放复制来的一块图像(格式和来源相同)
  createStaging(width: number, height: number, format: number): unknown;   // 能映射进内存的读回用纹理
  copyBox(dst: unknown, src: unknown, box: Box): void;   // 排一条命令：src 里 box 这一块复制到 dst 的左上角
  submit(query: unknown): void;                  // 在 query 上标记并提交排着的命令
  map(staging: unknown): Mapped | null;          // 映射读回用纹理(不等)；GPU 还没做完时为 null
  unmap(staging: unknown): void;
  check(): void;                                 // 设备丢了时抛出
}

// 读回用纹理的格式(DXGI_FORMAT)和像素的通道次序
export interface ReadFormat {
  format: number;
  order: PixelOrder;
}

// 映射着的读回用纹理：自上而下逐行，每行占 pitch 字节
export interface Mapped {
  block: Block;
  pitch: number;
}

// 一段共享内存
export interface Segment {
  readonly mem: Memory;
  readonly handle: bigint;
  close(): void;
}

// 映射着的一块原生内存(地址和字节数)。内容只经 Ipc.copy 在原生内存之间拷，不进 JS
export interface Block {
  readonly address: bigint;
  readonly bytes: number;
}

// 交给组件进程的一张图像所在的共享内存段：建好时映射着
export interface Section {
  readonly block: Block;                        // 映射的范围；detach、close 之后不能再用
  detach(): bigint;                             // 解除映射并交出句柄(交给 Ipc.handOver)；之后 close 不做什么
  close(): void;                                // 解除映射并关掉句柄；交出过句柄、关过时不做什么
}

// 和组件进程之间的通道用的原生能力：共享内存、事件、进程句柄
export interface Ipc {
  segment(size: number): Segment;               // 建一段不命名的共享内存并映射
  section(bytes: number): Section;              // 建一段 bytes 字节的不命名共享内存并映射；失败时抛出
  // 从 from 的 offset 处拷 bytes 字节到 into 的 at 处；超出任何一块的范围时抛出
  copy(into: Block, at: number, from: Block, offset: number, bytes: number): void;
  // 把 Section.detach 交出的句柄交给 peer(那边只能读)；本进程的句柄成功或失败都已关掉。返回那边的句柄值，失败时为 null
  handOver(peer: Peer, handle: bigint): bigint | null;
  event(): bigint;                              // 自动复位的不命名事件
  signal(event: bigint): void;
  close(handle: bigint): void;
  peer(pid: number): Peer | null;               // 按 pid 打开进程；打不开时为 null
  duplicate(peer: Peer, handle: bigint): bigint | null;   // 把句柄复制进 peer，返回那边的句柄值；失败时为 null
  closeIn(peer: Peer, handle: bigint): void;    // 关掉 peer 里的句柄(复制进去又用不上的)
  exited(peer: Peer): boolean;                  // 进程句柄有信号
}

// 探测和连接的方式
export interface Backend {
  running(): boolean;                            // SteamVR 装了并且在运行
  connect(): Vr;                                 // 以悬浮窗口应用身份连接；失败时抛出
  gpu(luid: bigint): Gpu;                        // 在 luid 的显卡上建设备(0 = 默认显卡)；失败时抛出
  sleep(ms: number): void;                       // 阻塞地等 ms 毫秒(高精度计时器)；WaitFrameSync 不能用时定拍
  lost(e: unknown): boolean;                     // e 表示显卡设备丢了
  mirrorError(e: unknown): number | null;        // e 表示取不到镜像纹理时的错误码；不是这种错误时为 null
}
