// VR 运行时(ctx.xr)：核心在主进程的一个工作线程里连 SteamVR、跑每帧循环、合成悬浮层；主进程组件经逐帧的异步通道使用。
// 运行时每帧把快照写给取用了的组件；组件写期望状态(悬浮层、动作集)和一次性指令，最早下一帧生效。
// 坐标：右手系，Y 朝上，单位米；矩阵是行主序 3×4(12 个数)，和 OpenVR 的 HmdMatrix34_t 相同。
// 动作和默认绑定不经通道：组件包里的 vr/actions.json、vr/bindings_<手柄种类>.json(OpenVR 的格式)由运行时读取，
// 和别的组件的合在一个应用身份下。动作集的名字只有一级(/actions/<名字>，字母、数字、_、-)，按本组件起名，不和别的组件重名；
// 和排在前面的组件的动作集重名时，本组件的动作和绑定整份不收(运行日志里记一行)。动作写在自己的动作集下：<动作集>/in/<名字>、<动作集>/out/<名字>。

// 行主序 3×4 矩阵
export type XrMat = readonly number[];
export type XrVec3 = readonly [number, number, number];

// 姿态所在的空间：standing 站立空间(随游戏世界移动)；raw 驱动的原始空间；
// anchored 锚定空间(原始空间乘基准，固定在真实房间里，别的程序挪动游玩空间时不动)
export type XrSpace = 'standing' | 'raw' | 'anchored';

export type XrHand = 'left' | 'right';
// 设备：头显和两只手
export type XrDevice = 'head' | XrHand;

// 一个设备在某个空间里的姿态：valid = 姿态有效、设备连着并且追踪正常
export interface XrPose {
  valid: boolean;
  mat: XrMat;
}

// 一只手的手柄：设备序号、手柄模型名(读不到时为空串)、模型里指尖相对手柄的变换(取不到时为 null)
export interface XrController {
  index: number;
  model: string;
  tip: XrMat | null;
}

// 一个动作在一只手上这一帧的读数。bound = 这只手上有按键绑定了这个动作并且动作集激活着；
// 数字动作看 down / changed，一维模拟动作看 x，二维动作看 x、y；origin 是按键的标识(同一个按键的一样，0 = 不知道)
export interface XrActionValue {
  bound: boolean;
  down: boolean;
  changed: boolean;
  x: number;
  y: number;
  origin: number;
}

// 本组件取用时要的东西
export interface XrOptions {
  spaces?: readonly XrSpace[];   // 快照里给哪几个空间的姿态；默认 ['standing']
  frames?: boolean;              // 每帧都要快照；为假时只在有事件时醒来(快照照样写，醒来时读到最新的)；默认 true
  eyes?: boolean;                // 要眼睛图像：为真时 eye() 才读得到(只是许可，取用时不预留内存)；默认 false
}

// 连接的状态：off 没连 SteamVR；tracking 连着
export type XrSession = 'off' | 'tracking';

// 本组件的一个悬浮层这一帧的情况：纹理里画面的像素(页面的帧复制进纹理之后才有，之前为 0；换了大小的帧复制完之前是上一帧的)、
// 实际宽度(米)、SteamVR 里显示着没有、纹理里的画面属于哪次重画请求(CanvasFeed.repaint 返回的编号；收到请求之后页面交出的帧完整复制进纹理后才报，
// 没有请求过、来源不是画布页面时为 0)
export interface XrLayerState {
  width: number;
  height: number;
  span: number;
  shown: boolean;
  repaint: number;
}

// 每帧的快照
export interface XrFrame {
  seq: number;                   // 帧序号
  time: number;                  // 运行时取姿态时的墙上时间(毫秒，performance.timeOrigin + performance.now()，各进程之间可比)
  hz: number;                    // 头显刷新率
  session: XrSession;
  headset: string;               // 头显型号；不知道时为空串
  dashboard: boolean;            // SteamVR 的系统菜单打开着
  poses: Partial<Record<XrSpace, Readonly<Record<XrDevice, XrPose>>>>;
  controllers: Readonly<Record<XrHand, XrController | null>>;
  actions: Readonly<Record<string, Readonly<Record<XrHand, XrActionValue>>>>;   // 本组件声明的动作(完整路径) → 两只手上的读数
  layers: Readonly<Record<string, XrLayerState>>;                                // 本组件的悬浮层(组件给的键) → 情况
}

// 悬浮层的内容来源：面板页面(面板 id)、本组件的画布页面(入口路径)、本组件上传的图像(名字，见 XrHandle.image)
export type XrSource = { panel: string } | { canvas: string } | { image: string };

// 悬浮层的位置：所选空间里的绝对位置，或相对设备(运行时每帧把它贴在设备上)
export type XrPlace = { space: XrSpace; mat: XrMat } | { device: XrDevice; mat: XrMat };

// 一个悬浮层的期望状态
export interface XrLayer {
  key: string;                   // 本组件里的键(运行时加上应用键和组件 id 拼成 SteamVR 里的键)
  name?: string;                 // 给人看的名字
  source: XrSource;
  bounds?: readonly [left: number, top: number, right: number, bottom: number];   // 只显示纹理里的一块(0–1，顶部为 0)
  place: XrPlace | null;         // null = 还没放
  meters: number;                // 宽度(米)；fullWidth 给了时是纹理宽为 fullWidth 时的宽度，纹理变宽变窄时等比变
  fullWidth?: number;
  sort?: number;                 // 上下次序，大的画在上面
  shown: boolean;
  standby?: boolean;             // 不显示时也照常复制画面，显示时即是最新的
  everyFrame?: boolean;          // 纹理每个显示帧都交给 SteamVR；默认只在画面变了、刚显示时交
  backside?: boolean;            // 从背面可见 SteamVR 原生背板，默认关闭
}

// 激活的动作集：name 是完整路径；block = 挡住游戏(用悬浮窗口应用能用的最高优先级)
export interface XrActionSet {
  name: string;
  block: boolean;
}

// 原生求交的结果：u 从左到右、v 从下到上(v 按边长等于宽度的正方形算)，point 是交点
export interface XrHit {
  u: number;
  v: number;
  point: XrVec3;
}

// 站立空间的原点(相对原始空间)和安全边界(每块 4 个角，原始空间里)
export interface XrRoom {
  standing: XrMat;
  bounds: readonly (readonly XrVec3[])[];
}

// 一只眼睛：0 左、1 右
export type XrEye = 0 | 1;

// 眼睛图像里的一块区域(像素)：左、上含，右、下不含
export interface XrBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// 读回的一块眼睛图像：rgba 是 box 这块的像素(自上而下逐行)，width × height 是整只眼图像的像素；
// frustum 是这只眼的视锥(离眼 1 米处四条边的正切)，eyeToHead 是眼睛相对头显的变换，head 是取图这一帧头显在 space 里的姿态
export interface XrEyeImage {
  eye: XrEye;
  box: XrBox;
  rgba: Uint8Array;
  width: number;
  height: number;
  frustum: { left: number; right: number; top: number; bottom: number };
  eyeToHead: XrMat;
  head: XrPose;
}

// 运行时发给本组件的事件
export type XrEvent =
  | { kind: 'connected' }                 // 连上 SteamVR
  | { kind: 'disconnected' }              // 断开
  | { kind: 'universe' }                  // 头显的追踪空间编号换成了另一个(连上后第一次报出编号时不发)
  | { kind: 'standingReset' }             // 站立空间的原点重置了(重新居中)
  | { kind: 'roomSetup' }                 // 房间设置写进了配置
  | { kind: 'overflow' };                 // 事件太多丢了一些，组件按需重新同步

// 取用的把手。期望状态整份覆盖，写了就在下一帧生效；一次性指令按顺序执行。断开期间、运行时停着时写的期望状态在连上后生效
export interface XrHandle {
  readonly session: XrSession;
  readonly frame: XrFrame | null;                         // 最近的一帧；还没有时为 null
  onFrame(fn: (frame: XrFrame) => void): () => void;      // 每帧回调；返回取消函数
  onEvent(fn: (event: XrEvent) => void): () => void;
  setLayers(layers: readonly XrLayer[]): void;
  setActionSets(sets: readonly XrActionSet[]): void;
  image(name: string, width: number, height: number, rgba: Uint8Array): void;   // 上传或更换一张图像(不预乘透明度)，悬浮层的来源可以引用它
  pulse(hand: XrHand, action: string, seconds: number, strength: number): void;  // 用振动动作 action 让一只手的手柄振动
  hit(layer: string, source: XrVec3, dir: XrVec3, space: XrSpace): Promise<XrHit | null>;   // SteamVR 求交
  bindings(set: string): void;                            // 在桌面上打开手柄按键绑定界面，初始显示动作集 set
  room(): Promise<XrRoom | null>;                         // 读工作副本(没有时读生效的配置)；读不到时为 null
  preview(room: XrRoom): void;                            // 工作副本设为 room 并立即生效，不写配置；bounds 为空时现有的安全边界留在真实房间里
  commit(): Promise<boolean>;                             // 工作副本写进配置
  revert(): void;                                         // 工作副本恢复成生效的配置并收起预览
  eye(eye: XrEye, box: XrBox, space: XrSpace): Promise<XrEyeImage | null>;   // 读回一块眼睛图像；没要 eyes、取不到时为 null
  release(): void;                                        // 放掉；组件卸载时自动放掉
}

// VR 运行时(ctx.xr)
export interface XrService {
  // 取用：有组件取用时运行时才探测和连接 SteamVR，全部放掉 2 秒后还没人取用时断开。一个组件同时只有一个把手，再取用时放掉之前的。
  // 把手在组件放掉(或卸载)之前一直有效：运行时的线程退出、连续退出后停下等手动重启期间，快照的 session 为 off(连着时先发 disconnected)，
  // 等结果的回空；运行时再起来时宿主用同样的选项重新取用，期望状态和上传过的图像自动重写，组件不用另外处理。运行时停着时取用照样返回把手。
  // 和运行时之间的通道读不了时同样处理：session 变成 off，宿主过一会儿用同样的选项重新取用；一分钟里读不了 3 次时不再取用，
  // 记一行 error，session 一直为 off，组件要用时再取用。
  // 选项不合格时抛出 TypeError；进程打不开这类取用不成的情况这次取用结束(session 一直为 off，等结果的回空)，组件要用时再取用
  acquire(options?: XrOptions): XrHandle;
}
