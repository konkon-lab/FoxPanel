// 面板页面和画布页面：核心按页面 id 持有页面。面板页面的 id 是面板 id(一块面板一页)，显示方组件所在的进程来开；
// 画布页面是主进程组件自己开的离屏页面，id 是「组件 id/入口路径」(一个入口一页)，只有这个组件所在的进程能开。
// 离屏方式下每一帧把 GPU 共享纹理的 NT 句柄复制进收帧的进程交给它，收帧方使用完毕并释放(pnRelease)后，核心才释放该帧；
// 窗口方式下页面是一个普通窗口(只有面板页面有)。
// VR 运行时要的页面(wanted 名单里、要它的组件就是开这一页的组件)的帧不进收帧的进程，句柄直接交给运行时，运行时回执(release)后才释放；
// 页面销毁、重建时告诉运行时(gone)，交给它的帧照样等回执；运行时的线程没了时停止交给它并释放它没回执的帧。
// 收帧的进程退出或开它的组件停用时页面停画并保留一段时间，保留期内再次打开时复用原页面。
// 面板页面的宽高一开始是清单里的，页面可以自己改(resize)；画布页面的宽高由开它的组件给、由它改(pnResize)：
// 窗口同步调整大小，收帧方获得新的纹理像素。
// 建窗口、复制句柄、计时都是注入项，这里不导入 electron。

import { canvasId, isCanvasEntry, SIGNAL_MAX, type CanvasShape, type KindOf, type Received } from '../shared/host-protocol.ts';
import type { PartHost } from './components/part.ts';
import { plainSize } from './payload.ts';
import { throttle, WARN_MS } from './throttle.ts';
import { isInnerPath, PANEL_FPS_MAX, PANEL_SIDE_MAX, PANEL_SIDE_MIN, PANEL_TEXELS_MAX } from '../shared/manifest.ts';
import type { Text } from '../shared/public/base.ts';
import { PANEL_MODES, type PanelInfo, type PanelInput, type PanelMode, type PanelPageState } from '../shared/public/main.ts';
import { PANEL_SCALES } from '../shared/public/manifest.ts';
import { PAGE_IPC, type CanvasPlan, type PageSize, type PanelPagePlan, type PanelPlan } from '../shared/types.ts';
import type { Log } from './logs.ts';
import { errorText, isObject } from '../shared/util.ts';
import type { ToRuntime, XrWanted } from '../shared/xr-thread.ts';

export const HELD_MAX = 4;             // 核心为每页持有的帧数上限：收帧方超出时释放最早的帧并通知它(以免页面无纹理可绘制)；VR 运行时已有这么多帧没回执时新来的帧不交给它
export const LINGER_MS = 120_000;      // 收帧方不存在后页面的保留时长(毫秒)
export const PANEL_PAGES_MAX = 12;     // 同时存在的面板页面数上限
export const CANVAS_PER_OWNER = 2;     // 一个组件同时存在的画布页面数上限(保留期里的也算)
export const CANVAS_PAGES_MAX = 8;     // 全部组件的画布页面数上限
const SIZE_SLACK = 4;                  // 系统把离屏窗口改到和登记的尺寸差多少像素以内不算被改
const FIT_TRIES = 2;                   // 为使画面与登记尺寸一致，每页离屏窗口调整大小的次数上限

// 页面画出的一帧(GPU 共享纹理)里用到的部分
export interface SharedFrame {
  release(): void;
  textureInfo: {
    widgetType: string;                           // 'frame' = 页面本身的那一层
    codedSize: { width: number; height: number }; // 纹理的宽高(像素)
    handle: { ntHandle?: Buffer };                // 纹理的 NT 句柄(8 字节，小端)
  };
}

// 发给页面的鼠标事件(坐标是页面像素)
export type PageInputEvent =
  | { type: 'mouseMove'; x: number; y: number; modifiers: 'leftbuttondown'[] }
  | { type: 'mouseDown' | 'mouseUp'; x: number; y: number; button: 'left'; clickCount: 1 }
  | { type: 'mouseWheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { type: 'mouseLeave'; x: number; y: number };

// 要建的一个页面窗口：页面宽高(CSS 像素)、纹理倍数(窗口方式下是 1)、出不出声、窗口方式下能不能取得焦点
export interface PanelWindowSpec {
  id: string;        // 页面 id(面板 id 或画布页面的 id)
  name: Text;        // 面板的名字(窗口方式下作窗口标题)；画布页面的是开它的组件 id
  mode: PanelMode;
  width: number;
  height: number;
  scale: number;
  sound: boolean;
  focusable: boolean;
}

// 页面窗口发生的事
export interface PageEvents {
  paint(frame: SharedFrame | undefined): void;   // 离屏页面画出一帧
  resized(): void;                               // 窗口的大小变了
  loaded(): void;                                // 页面加载完了
  failed(detail: string): void;                  // 页面加载失败，或它的渲染进程退出了
  restarted(): void;                             // 页面开始加载新的文档(重新加载)
  closed(): void;                                // 窗口已关闭(用户关闭的和经 destroy 关闭的都报)
}

// 页面窗口里用到的部分
export interface PageWindow {
  readonly id: number;                           // webContents 的 id
  loadURL(url: string): void;
  reload(): void;
  destroy(): void;
  show(): void;
  hide(): void;
  setContentSize(width: number, height: number): void;
  getContentSize(): number[];
  sendInputEvent(e: PageInputEvent): void;
  startPainting(): void;
  stopPainting(): void;
  invalidate(): void;                            // 让离屏页面重画一帧
  setFrameRate(fps: number): void;
  setBackgroundThrottling(on: boolean): void;
  send(channel: string, ...args: unknown[]): void;   // 发给页面的 IPC
}

// 这里用到的组件进程接口
export type PanelHost = Pick<PartHost, 'pid' | 'post' | 'runs'>;

// 面板目录中的一项及其页面需加载的内容
export interface PanelSpec {
  info: PanelInfo;
  plan: PanelPlan;
}

export interface PanelPagesDeps {
  display(): string | undefined;                                        // 当前生效的显示方：远程服务 panels 生效的提供者
  canvas(component: string, entry: string): CanvasPlan | null;          // 组件自身画布页面需加载的内容；无法打开(组件未启用或包内无此入口)时为 null
  createWindow(spec: PanelWindowSpec, events: PageEvents): PageWindow;  // 建窗口(不加载地址)；建不了时抛出异常
  // 窗口建好(加载地址之前)或它的计划变了：登记这一页是哪块面板或哪个组件的画布页面、能用哪些组件 id 和远程服务；抛出异常时这一页不开
  adopt(page: number, plan: PanelPlan | CanvasPlan): void;
  dropped(page: number): void;                                          // 该页的窗口已关闭
  restarted(page: number): void;                                        // 这一页开始重新加载
  openProcess(pid: number): bigint | null;                              // 打开一个能往里复制句柄的进程句柄；打不开返回 null
  duplicate(process: bigint, handle: bigint): bigint | null;            // 将本进程的句柄复制到目标进程，返回目标进程中的句柄值；失败返回 null
  closeHandle(handle: bigint): void;
  setTimer(fn: () => void, ms: number): () => void;                     // 过 ms 毫秒调 fn；返回取消函数
  listed(list: readonly PanelInfo[]): void;                             // 面板目录变了
  failed(): void;                                                       // 出错的页面(errors)变了
  toRuntime(m: Extract<ToRuntime, { t: 'frame' | 'gone' }>): void;      // 交给 VR 运行时的一帧、它要的页面没了
  log: Log;
  now(): number;   // 当前时间(毫秒)，警告的限频用
}

// 收帧方：开这一页的组件和它所在的进程
interface Receiver {
  host: PanelHost;
  component: string;
}

// 画布页面是哪个组件的哪个入口
interface CanvasRef {
  component: string;
  entry: string;
}

// 要建的一页
interface PageSpec {
  id: string;                          // 页面 id：面板 id，或画布页面的 id(见 canvasId)
  owner: string;                       // 日志来源及页面出错时所属的组件 id(面板页面为面板 id)
  canvas: CanvasRef | null;            // 画布页面；面板页面为 null
  name: Text;
  mode: PanelMode;
  shape: CanvasShape;                  // 声明的宽高、纹理倍数、帧率上限：面板的取自清单，画布页面的是开它的组件给的
  size: PageSize;                      // 页面一开始的宽高(CSS 像素)
  plan: PanelPlan | CanvasPlan;
  build: string | null;                // 面板页面建窗口时定下的部分(见 buildOf)；画布页面为 null
  sound: boolean;
  focusable: boolean;
  url: string;                         // 页面宿主页的地址
}

interface Page {
  id: string;
  owner: string;
  canvas: CanvasRef | null;
  token: object;                       // 这一次建的窗口(同一页重建窗口后，旧窗口的事件不算)
  win: PageWindow;
  mode: PanelMode;
  shape: CanvasShape;
  size: PageSize;                      // 页面这一刻的宽高(CSS 像素)：声明的，或改成的
  plan: PanelPlan | CanvasPlan;
  sig: string;                         // 计划(JSON)：发生变化时重新加载该页
  build: string | null;                // 面板页面建窗口时定下的部分(见 buildOf)，变了要重建窗口；画布页面为 null
  scale: number;                       // 纹理像素 / 页面像素
  frames: Map<number, SharedFrame>;    // 已交付收帧方且尚未释放的帧
  seq: number;
  repaint: number;                     // 当前收帧方最近一次重画请求的编号，随帧交给 VR 运行时；没有请求过时为 0
  receiver: Receiver | null;           // 为 null 表示处于保留期
  painting: boolean;                   // 在画(窗口方式下 = 窗口显示着)
  state: PanelPageState;
  detail: string;                      // 出错的原因
  cancelLinger: (() => void) | null;   // 保留期的计时
  sizeWarned: boolean;                 // 是否已记录窗口被系统调整大小的警告
  trimW: number;                       // 离屏窗口比页面的宽高少设多少像素(见 fit)
  trimH: number;
  fits: number;                        // 为匹配尺寸已调整窗口大小的次数
  fitSeen: string;                     // 上一次比对过的帧的像素(宽x高)
}

// 两个收帧方是不是同一个：同一个进程里的同一个组件
const sameReceiver = (a: Receiver, b: Receiver): boolean => a.host === b.host && a.component === b.component;

const isMode = (v: unknown): v is PanelMode => (PANEL_MODES as readonly unknown[]).includes(v);
const isCoord = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// 日志里怎么称呼一页
const titleOf = (p: { canvas: CanvasRef | null }): string => (p.canvas ? `canvas page ${p.canvas.entry}` : 'panel page');

// 面板声明的宽高、纹理倍数、帧率上限
const shapeOf = ({ width, height, scale, fps }: PanelInfo): CanvasShape => ({ width, height, scale, fps });

// 画布页面的宽高、纹理倍数、帧率上限(进程消息)收窄：宽高是 PANEL_SIDE_MIN–PANEL_SIDE_MAX 的整数，scale 在 PANEL_SCALES 里，
// fps 是 1–PANEL_FPS_MAX 的整数，纹理像素(宽 × 高 × scale²)不超过 PANEL_TEXELS_MAX；有一项不合格时为 null
export function canvasShape(m: { width: unknown; height: unknown; scale: unknown; fps: unknown }): CanvasShape | null {
  const { width, height, scale, fps } = m;
  const within = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  const side = (v: unknown): v is number => within(v, PANEL_SIDE_MIN, PANEL_SIDE_MAX);
  const factor = PANEL_SCALES.find(x => x === scale);
  if (!side(width) || !side(height) || factor === undefined || !within(fps, 1, PANEL_FPS_MAX)) return null;
  return width * height * factor * factor > PANEL_TEXELS_MAX ? null : { width, height, scale: factor, fps };
}

// 面板页面要改成的宽高(CSS 像素；null = 清单里的值)：取整，夹在面板页面宽高的范围里。不是数、纹理像素超过上限时为 null
export function pageSize(info: Pick<CanvasShape, 'width' | 'height' | 'scale'>, width: unknown, height: unknown): PageSize | null {
  const side = (v: unknown, declared: number): number | null => {
    if (v === null) return declared;
    return isCoord(v) ? Math.min(PANEL_SIDE_MAX, Math.max(PANEL_SIDE_MIN, Math.round(v))) : null;
  };
  const w = side(width, info.width);
  const h = side(height, info.height);
  return w === null || h === null || w * h * info.scale * info.scale > PANEL_TEXELS_MAX ? null : { width: w, height: h };
}

// 建窗口时定下、变了要重建窗口的部分：离屏方式的纹理倍数、窗口方式下能不能取得焦点、出不出声
const buildOf = (spec: PanelSpec, mode: PanelMode): string => `${mode === 'frames' ? spec.info.scale : spec.plan.focusable} ${spec.plan.sound}`;

// 一块面板的页面加载的全部组件 id：根组件、各插槽的部件、服务
export function planIds(plan: PanelPlan): string[] {
  return [...new Set([plan.root, ...Object.values(plan.parts).flat(), ...plan.services].map(c => c.id))];
}

// 组件进程发来的指点事件(进程消息)收窄；格式不对时为 null。给页面的消息(signal)只看大小和是否为普通数据
export function parseInput(raw: unknown): PanelInput | null {
  if (!isObject(raw)) return null;
  const { kind, x, y, dx, dy, held } = raw;
  if (kind === 'leave') return { kind };
  if (kind === 'signal') {
    const { data } = raw;
    const size = data === undefined ? null : plainSize(data);
    return size !== null && size <= SIGNAL_MAX ? { kind, data } : null;
  }
  if (!isCoord(x) || !isCoord(y)) return null;
  if (kind === 'move') return { kind, x, y, held: held === true };
  if (kind === 'down' || kind === 'up') return { kind, x, y };
  return kind === 'wheel' && isCoord(dx) && isCoord(dy) ? { kind, x, y, dx, dy } : null;
}

// 指点事件 → 发给页面的鼠标事件；scale = 纹理像素 / 页面像素，坐标换成页面像素(取整)。
// 滚轮：页面收到的 deltaY 为正是往上滚，和指点事件的 dy 方向相反
export function toInputEvents(e: Exclude<PanelInput, { kind: 'signal' }>, scale: number): PageInputEvent[] {
  if (e.kind === 'leave') return [{ type: 'mouseLeave', x: 0, y: 0 }];
  const x = Math.round(e.x / scale);
  const y = Math.round(e.y / scale);
  switch (e.kind) {
    case 'move': return [{ type: 'mouseMove', x, y, modifiers: e.held ? ['leftbuttondown'] : [] }];
    case 'down': return [{ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }];
    case 'up': return [{ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }];
    case 'wheel': return [{ type: 'mouseWheel', x, y, deltaX: -Math.round(e.dx), deltaY: -Math.round(e.dy) }];
  }
}

// 要建的一块面板的页面，页面的宽高是 size
const panelPage = (spec: PanelSpec, mode: PanelMode, size: PageSize): PageSpec => ({
  id: spec.info.id, owner: spec.info.id, canvas: null, name: spec.info.name, mode, shape: shapeOf(spec.info), size, plan: spec.plan,
  build: buildOf(spec, mode), sound: spec.plan.sound, focusable: spec.plan.focusable, url: `fox://${spec.info.id}.panel/panel.html`,
});

// 要建的一张画布页面：离屏方式，不出声
const canvasPage = (canvas: CanvasRef, shape: CanvasShape, plan: CanvasPlan): PageSpec => ({
  id: canvasId(canvas.component, canvas.entry), owner: canvas.component, canvas, name: canvas.component, mode: 'frames', shape,
  size: { width: shape.width, height: shape.height }, plan, build: null, sound: false, focusable: false,
  url: `fox://${canvas.component}.canvas/canvas.html`,
});

export class PanelPages {
  private readonly deps: PanelPagesDeps;
  private readonly pages = new Map<string, Page>();                                    // 页面 id → 页面
  private specs = new Map<string, PanelSpec>();                                        // 面板目录
  private listSig = '[]';                                                              // 上次通知出去的面板目录(JSON)
  private readonly procs = new Map<PanelHost, { pid: number; handle: bigint }>();      // 收帧的进程 → 它的进程句柄(复制句柄用)
  private readonly failures = new Map<string, { owner: string; detail: string }>();    // 页面 id → 出错页面所属的组件 id 及原因
  private readonly fresh: (key: string) => boolean;                                    // 一句警告这一次是否写(限频)
  private wanted = new Map<string, Set<string>>();                                     // VR 运行时要的页面：页面 id → 要它的组件 id
  // 已交给 VR 运行时且它还没回执的帧：页面 id → 序号 → 帧。按 id 记，页面销毁、重建后照样等回执
  private readonly runtimeHeld = new Map<string, Map<number, SharedFrame>>();
  private runtimeSeq = 0;                                                              // 交给运行时的帧的序号(各页共用，只增)

  constructor(deps: PanelPagesDeps) {
    this.deps = deps;
    this.fresh = throttle(WARN_MS, deps.now);
  }

  // 面板目录，按组件顺序
  get list(): PanelInfo[] {
    return [...this.specs.values()].map(s => s.info);
  }

  // 页面出错的组件：组件 id → 原因(组件页显示在这个组件上)。面板页面计入面板 id，画布页面计入打开它的组件；
  // 同一组件有多个页面出错时，取最早出错页面的原因
  get errors(): ReadonlyMap<string, string> {
    const errors = new Map<string, string>();
    for (const { owner, detail } of this.failures.values()) if (!errors.has(owner)) errors.set(owner, detail);
    return errors;
  }

  // 一个页面(webContents 的 id)要加载的计划，面板页面的另带这一页此刻的状态；不是这里的页面时为 null
  planOf(page: number): PanelPagePlan | CanvasPlan | null {
    for (const p of this.pages.values()) {
      if (p.win.id !== page) continue;
      return p.plan.kind === 'panel' ? { ...p.plan, size: p.size, preview: p.mode === 'window', visible: p.painting } : p.plan;
    }
    return null;
  }

  // 面板页面改自己的宽高(见 pageSize)：可调整时同步调整窗口大小并通知收帧方。返回该页当前的宽高；
  // page(webContents 的 id)不是面板页面时为 null
  resize(page: number, width: unknown, height: unknown): PageSize | null {
    const found = [...this.pages.values()].find(p => p.win.id === page);
    if (!found || found.canvas) return null;
    const size = pageSize(found.shape, width, height);
    if (size) this.setSize(found, size);
    return found.size;
  }

  // 给全部面板页面、画布页面发一条 IPC
  sendAll(channel: string, ...args: unknown[]): void {
    for (const p of this.pages.values()) p.win.send(channel, ...args);
  }

  // 写一行警告；同样的内容 WARN_MS 内只写一次
  private warn(text: string, source = ''): void {
    if (this.fresh(`${source} ${text}`)) this.deps.log(text, 'warn', source);
  }

  // 组件进程发来的消息。pnOpen、pnCanvas 以外的消息仅接受该页当前收帧方(对应进程中的对应组件)发送的
  message(m: Received<KindOf<'pages'>>, host: PanelHost): void {
    if (m.t === 'pnCanvas') return this.openCanvas(host, m);
    const id = m['id'];
    if (typeof id !== 'string') return;
    if (m.t === 'pnOpen') return this.open(host, m.component, id, m['mode']);
    const page = this.pages.get(id);
    if (!page || page.receiver?.host !== host || page.receiver.component !== m.component) return;
    switch (m.t) {
      case 'pnClose': return m['linger'] === true ? this.detach(page) : this.destroy(page);
      case 'pnRelease': {
        const seq = m['seq'];
        if (typeof seq !== 'number') return;
        page.frames.get(seq)?.release();
        page.frames.delete(seq);
        return;
      }
      case 'pnInput': {
        const e = parseInput(m['event']);
        // 显示方给页面的消息经页面 IPC 交给面板页面(画布页面不接收)；指点事件转换为鼠标事件
        if (e?.kind === 'signal') {
          if (page.canvas === null) page.win.send(PAGE_IPC.signalEvent, e.data);
        } else if (e) for (const event of toInputEvents(e, page.scale)) page.win.sendInputEvent(event);
        return;
      }
      case 'pnPaint': return this.paint(page, m['on'] === true);
      case 'pnFps': {
        // 帧率不超过这一页声明的上限
        const fps = m['fps'];
        if (page.mode === 'frames' && isCoord(fps)) page.win.setFrameRate(Math.min(page.shape.fps, Math.max(1, Math.round(fps))));
        return;
      }
      case 'pnResize': return this.resizeCanvas(page, m['width'], m['height']);
      case 'pnRepaint': return this.repaint(page, m['request']);
      default: m satisfies never;
    }
  }

  // 现有的页面数：canvas 为 true 数画布页面(给了 owner 时只数这个组件的)，否则数面板页面
  private count(canvas: boolean, owner?: string): number {
    let n = 0;
    for (const p of this.pages.values()) if ((p.canvas !== null) === canvas && (owner === undefined || p.owner === owner)) n++;
    return n;
  }

  // 开一块面板的页面。发起的组件要是当前生效的显示方、在这个进程里，面板要在目录里，否则回 failed。
  // 页面已存在且显示方式相同时转交当前收帧方(包括其他收帧方已打开的及处于保留期的页面)；显示方式不同或页面出过错时销毁重建
  private open(host: PanelHost, component: string, id: string, mode: unknown): void {
    const refuse = (detail: string): void => host.post({ t: 'pnState', component, id, state: 'failed', detail });
    if (!isMode(mode)) return refuse('bad request');
    if (component !== this.deps.display() || !host.runs(component)) {
      this.warn(`cannot open panel ${id}: only the active display component can open panel pages`, component);
      return refuse('not the active display');
    }
    const spec = this.specs.get(id);
    if (!spec) return refuse('no such panel');
    let page = this.pages.get(id);
    if (page && (page.mode !== mode || page.state === 'failed')) {
      this.destroy(page);
      this.takenOver(page, { host, component });
      page = undefined;
    }
    if (!page) {
      if (this.count(false) >= PANEL_PAGES_MAX) {
        this.warn(`cannot open panel ${id}: ${PANEL_PAGES_MAX} panel pages are open already`, component);
        return refuse('too many panels');
      }
      page = this.create(panelPage(spec, mode, { width: spec.info.width, height: spec.info.height })) ?? undefined;
      if (!page) return refuse('cannot open the page');
    }
    this.attach(page, { host, component }, true);
  }

  // 开一个组件自己的画布页面(pnCanvas)。发起的组件要在这个进程里、在用、包里有这个入口，入口路径要是唯一的写法(见 isCanvasEntry)，
  // 宽高、纹理倍数、帧率要合格(见 canvasShape)，否则回 failed。页面已存在且纹理倍数相同时转交当前收帧方(含处于保留期的页面)，
  // 宽高、帧率、计划以本次请求为准，大小和状态仅通知收帧方一次；倍数不同或页面出过错时销毁重建
  private openCanvas(host: PanelHost, { component, entry, width, height, scale, fps }: Received<'pnCanvas'>): void {
    const id = typeof entry === 'string' ? canvasId(component, entry) : '';
    const refuse = (detail: string): void => host.post({ t: 'pnState', component, id, state: 'failed', detail });
    const shape = canvasShape({ width, height, scale, fps });
    if (typeof entry !== 'string' || !isInnerPath(entry) || !isCanvasEntry(entry) || !shape) return refuse('bad request');
    if (!host.runs(component)) {
      this.warn(`cannot open canvas page ${entry}: the component is not in this process`, component);
      return refuse('not in this process');
    }
    const plan = this.deps.canvas(component, entry);
    if (!plan) return refuse('no such entry');
    let page = this.pages.get(id);
    if (page && (page.scale !== shape.scale || page.state === 'failed')) {
      this.destroy(page);
      this.takenOver(page, { host, component });
      page = undefined;
    }
    if (page) {
      // 原收帧方释放后再修改，修改不单独通知，由 attach 统一通知新的收帧方
      this.unhand(page, { host, component });
      page.shape = shape;
      this.setSize(page, { width: shape.width, height: shape.height });
      page.win.setFrameRate(shape.fps);
      this.replan(page, plan);
    } else {
      if (this.count(true, component) >= CANVAS_PER_OWNER) {
        this.warn(`cannot open canvas page ${entry}: ${CANVAS_PER_OWNER} canvas pages of this component are open already`, component);
        return refuse('too many pages');
      }
      if (this.count(true) >= CANVAS_PAGES_MAX) {
        this.warn(`cannot open canvas page ${entry}: ${CANVAS_PAGES_MAX} canvas pages are open already`, component);
        return refuse('too many pages');
      }
      page = this.create(canvasPage({ component, entry }, shape, plan)) ?? undefined;
      if (!page) return refuse('cannot open the page');
    }
    this.attach(page, { host, component }, true);
  }

  // 开画布页面的组件改它的宽高(CSS 像素)：合格(同 canvasShape 对宽高的要求)时同步调整窗口大小并通知收帧方，
  // 不合格时不改并写一行警告。面板页面不认
  private resizeCanvas(page: Page, width: unknown, height: unknown): void {
    if (!page.canvas) return;
    const shape = canvasShape({ width, height, scale: page.shape.scale, fps: page.shape.fps });
    if (!shape) return this.warn(`canvas page ${page.canvas.entry} not resized: the size is out of range`, page.owner);
    page.shape = shape;
    this.setSize(page, { width: shape.width, height: shape.height });
  }

  // 开画布页面的组件请求重画一帧：记录编号 request，此后交给 VR 运行时的帧均带有该编号；停画时在恢复绘制后画。面板页面不认
  private repaint(page: Page, request: unknown): void {
    if (!page.canvas || typeof request !== 'number' || !Number.isSafeInteger(request) || request <= 0) return;
    page.repaint = request;
    if (page.painting) page.win.invalidate();
  }

  // 页面计划变化时按新计划重新加载；未变化时不处理
  private replan(page: Page, plan: PanelPlan | CanvasPlan): void {
    if (JSON.stringify(plan) !== page.sig) this.reload(page, plan);
  }

  // 按 plan 重新登记该页并重新加载
  private reload(page: Page, plan: PanelPlan | CanvasPlan): void {
    page.sig = JSON.stringify(plan);
    page.plan = plan;
    this.deps.adopt(page.win.id, plan);
    this.setState(page, 'loading');
    page.win.reload();
  }

  // 建一页的窗口并加载它的宿主页；建不了或登记不了时写日志并返回 null
  private create(spec: PageSpec): Page | null {
    const { id, owner, canvas, mode, shape, size, plan } = spec;
    const title = titleOf(spec);
    const token = {};
    const scale = mode === 'frames' ? shape.scale : 1;
    // 这一次建的窗口对应的页面；页面已经销毁或换了窗口时为 undefined
    const mine = (): Page | undefined => {
      const p = this.pages.get(id);
      return p?.token === token ? p : undefined;
    };
    const run = (fn: (p: Page) => void) => (): void => {
      const p = mine();
      if (p) fn(p);
    };
    let win: PageWindow;
    try {
      win = this.deps.createWindow({ id, name: spec.name, mode, ...size, scale, sound: spec.sound, focusable: spec.focusable }, {
        paint: frame => {
          const p = mine();
          if (p) this.frame(p, frame);
          else frame?.release();
        },
        resized: run(p => this.keepSize(p)),
        loaded: run(p => this.setState(p, 'ready')),
        failed: detail => {
          const p = mine();
          if (p) this.setState(p, 'failed', detail);
        },
        restarted: run(p => {
          this.deps.restarted(p.win.id);
          if (p.state === 'ready') this.setState(p, 'loading');
        }),
        closed: run(p => this.evict(p, 'closed')),
      });
    } catch (e) {
      this.deps.log(`${title} not opened: ${errorText(e)}`, 'error', owner);
      return null;
    }
    try {
      this.deps.adopt(win.id, plan);
    } catch (e) {
      this.deps.log(`${title} not opened: ${errorText(e)}`, 'error', owner);
      win.destroy();
      return null;
    }
    const page: Page = {
      id, owner, canvas, token, win, mode, shape, size, plan, sig: JSON.stringify(plan), build: spec.build, scale,
      frames: new Map(), seq: 0, repaint: 0, receiver: null, painting: false, state: 'loading', detail: '', cancelLinger: null, sizeWarned: false,
      trimW: 0, trimH: 0, fits: 0, fitSeen: '',
    };
    this.pages.set(id, page);
    // 窗口创建后内容区可能与请求尺寸不一致(超出桌面的会被系统缩小；屏幕缩放非整数倍时普通窗口相差一两个像素，可能小于页面)：
    // 加载前按页面尺寸重新设置
    win.setContentSize(size.width, size.height);
    if (mode === 'frames') win.setFrameRate(shape.fps);
    win.loadURL(spec.url);
    return page;
  }

  // 页面由 next 接管：原收帧方不是 next 时通知它页面已转交
  private takenOver(page: Page, next: Receiver): void {
    const old = page.receiver;
    if (old && !sameReceiver(old, next)) old.host.post({ t: 'pnState', component: old.component, id: page.id, state: 'gone', detail: 'taken over' });
  }

  // 当前收帧方释放页面，next 为新的收帧方：释放已交付的帧并通知转交，它的重画请求作废；此后该页无收帧方
  private unhand(page: Page, next: Receiver): void {
    this.releaseFrames(page);
    this.takenOver(page, next);
    page.receiver = null;
    page.repaint = 0;
  }

  // 把收帧方换成 receiver：原收帧方释放(见 unhand)；向新收帧方发送大小和状态，绘制状态设为 painting(在画时重画一帧)
  private attach(page: Page, receiver: Receiver, painting: boolean): void {
    this.unhand(page, receiver);
    page.cancelLinger?.();
    page.cancelLinger = null;
    page.receiver = receiver;
    this.postSize(page);
    this.postState(page);
    this.setPainting(page, painting);
  }

  private postSize(page: Page): void {
    const { width, height } = page.size;
    const to = page.receiver;
    to?.host.post({ t: 'pnSize', component: to.component, id: page.id, width: Math.round(width * page.scale), height: Math.round(height * page.scale) });
  }

  private postState(page: Page): void {
    const to = page.receiver;
    to?.host.post({ t: 'pnState', component: to.component, id: page.id, state: page.state, ...(page.detail ? { detail: page.detail } : {}) });
  }

  // 页面的状态变了：告诉收帧方；出错时记录原因并写日志，加载完成时清除错误记录
  private setState(page: Page, state: PanelPageState, detail = ''): void {
    if (page.state === state && page.detail === detail) return;
    page.state = state;
    page.detail = detail;
    this.postState(page);
    if (state === 'failed') {
      this.deps.log(`${titleOf(page)} failed: ${detail}`, 'error', page.owner);
      this.setError(page, detail || `${titleOf(page)} failed`);
    } else if (state === 'ready') this.setError(page, null);
  }

  // 记下或清掉一页的错误(各页记各的)
  private setError(page: Page, error: string | null): void {
    if ((this.failures.get(page.id)?.detail ?? null) === error) return;
    if (error === null) this.failures.delete(page.id);
    else this.failures.set(page.id, { owner: page.owner, detail: error });
    this.deps.failed();
  }

  private releaseFrames(page: Page): void {
    for (const f of page.frames.values()) f.release();
    page.frames.clear();
  }

  // 停画 / 恢复(见 setPainting)；已处于该状态时不处理
  private paint(page: Page, on: boolean): void {
    if (page.painting !== on) this.setPainting(page, on);
  }

  // 设定绘制状态并应用到窗口：离屏页面停画时放开后台节流，在画时重画一帧；窗口方式下是隐藏 / 显示窗口。页面自己也得到通知。
  // 与当前状态相同时也应用：离屏窗口建好后即在绘制，新的收帧方需要一帧画面
  private setPainting(page: Page, on: boolean): void {
    page.painting = on;
    const win = page.win;
    if (page.mode === 'window') {
      if (on) win.show();
      else win.hide();
    } else if (on) {
      win.setBackgroundThrottling(false);
      win.startPainting();
      win.invalidate();
    } else {
      win.stopPainting();
      win.setBackgroundThrottling(true);
    }
    win.send(PAGE_IPC.visibleEvent, on);
  }

  // 收帧的进程的进程句柄：每个进程只打开一次，进程换了(重启)时重新打开；打不开时为 null
  private processOf(host: PanelHost): bigint | null {
    const pid = host.pid;
    const had = this.procs.get(host);
    if (had && had.pid === pid) return had.handle;
    if (had) {
      this.procs.delete(host);
      this.deps.closeHandle(had.handle);
    }
    if (!pid) return null;
    const handle = this.deps.openProcess(pid);
    if (handle !== null) this.procs.set(host, { pid, handle });
    return handle;
  }

  // 新的一帧：有收帧方且在画时把句柄复制进它的进程交过去，持有的帧超过 HELD_MAX 时释放最早的帧并通知收帧方；
  // 其他层的帧(原生弹出层)及无法复制的帧立即释放
  private frame(page: Page, frame: SharedFrame | undefined): void {
    if (!frame) return;
    if (frame.textureInfo.widgetType === 'frame') this.fit(page, frame.textureInfo.codedSize);
    const nt = frame.textureInfo.handle.ntHandle;
    const receiver = page.receiver;
    if (!receiver || !page.painting || !nt || frame.textureInfo.widgetType !== 'frame') return frame.release();
    if (this.routed(page)) return this.toRuntime(page, frame, nt);
    let handle: bigint | null = null;
    try {
      const proc = this.processOf(receiver.host);
      if (proc !== null) handle = this.deps.duplicate(proc, nt.readBigUInt64LE(0));
    } catch (e) {
      this.warn(`${page.canvas ? titleOf(page) : 'panel'} frame: ${errorText(e)}`, page.owner);
    }
    if (handle === null) return frame.release();
    const seq = ++page.seq;
    page.frames.set(seq, frame);
    for (const [old, f] of page.frames) {
      if (page.frames.size <= HELD_MAX) break;
      f.release();
      page.frames.delete(old);
      receiver.host.post({ t: 'pnDrop', component: receiver.component, id: page.id, seq: old });
    }
    const { width, height } = frame.textureInfo.codedSize;
    receiver.host.post({ t: 'pnFrame', component: receiver.component, id: page.id, seq, handle: handle.toString(), width, height });
  }

  // VR 运行时要不要这一页的帧：名单里要它的组件是开这一页的组件(面板页面是当前收帧方，画布页面是它所属的组件)
  private routed(page: Page): boolean {
    const opener = page.canvas?.component ?? page.receiver?.component;
    return opener !== undefined && (this.wanted.get(page.id)?.has(opener) ?? false);
  }

  // 一帧交给 VR 运行时(句柄是本进程里的)，回执前一直持有；这一页已有 HELD_MAX 帧没回执时这一帧直接释放、不交，写一行警告(限频)
  private toRuntime(page: Page, frame: SharedFrame, nt: Buffer): void {
    let held = this.runtimeHeld.get(page.id);
    if (held && held.size >= HELD_MAX) {
      frame.release();
      this.warn(`${titleOf(page)} frames are not released by the VR runtime, skipping new frames`, page.owner);
      return;
    }
    if (!held) this.runtimeHeld.set(page.id, held = new Map<number, SharedFrame>());
    const seq = ++this.runtimeSeq;
    held.set(seq, frame);
    const { width, height } = frame.textureInfo.codedSize;
    this.deps.toRuntime({ t: 'frame', id: page.id, seq, handle: nt.readBigUInt64LE(0).toString(), width, height, repaint: page.repaint });
  }

  // VR 运行时要哪些页面的帧(整份)。交帧的去向因此变了的、在画的离屏页面重画一帧，新的去向马上有画面
  want(pages: readonly XrWanted[]): void {
    const before = new Map([...this.pages.values()].map(p => [p, this.routed(p)]));
    this.wanted = new Map();
    for (const { component, id } of pages) this.wanted.set(id, (this.wanted.get(id) ?? new Set()).add(component));
    for (const [page, was] of before) {
      if (was !== this.routed(page) && page.painting && page.mode === 'frames') page.win.invalidate();
    }
  }

  // VR 运行时用完了一页的一帧(页面可能已经销毁)；不认识的回执不理
  runtimeRelease(id: string, seq: number): void {
    const held = this.runtimeHeld.get(id);
    const frame = held?.get(seq);
    if (!held || !frame) return;
    frame.release();
    held.delete(seq);
    if (!held.size) this.runtimeHeld.delete(id);
  }

  // VR 运行时的线程没了：不再把帧交给它，释放它没回执的帧
  runtimeGone(): void {
    this.wanted = new Map();
    for (const held of this.runtimeHeld.values()) for (const f of held.values()) f.release();
    this.runtimeHeld.clear();
  }

  // 离屏页面画出的大小(帧的像素 ÷ 纹理倍数)与页面宽高相差若干像素时，按差值反向调整窗口大小，使绘制尺寸恰为页面宽高。
  // 屏幕缩放非整数倍时会产生偏差：窗口的大小按屏幕像素取整，换回页面像素时又往上取整。
  // 同一个大小的帧只比对一次，一页最多改 FIT_TRIES 次；偏差较大的情况(窗口被系统缩小)不在此处理
  private fit(page: Page, coded: { width: number; height: number }): void {
    if (page.mode !== 'frames') return;
    const seen = `${coded.width}x${coded.height}`;
    if (seen === page.fitSeen) return;
    page.fitSeen = seen;
    const overW = Math.round(coded.width / page.scale) - page.size.width;
    const overH = Math.round(coded.height / page.scale) - page.size.height;
    if ((!overW && !overH) || Math.abs(overW) > SIZE_SLACK || Math.abs(overH) > SIZE_SLACK || page.fits >= FIT_TRIES) return;
    page.fits++;
    page.trimW += overW;
    page.trimH += overH;
    page.win.setContentSize(page.size.width - page.trimW, page.size.height - page.trimH);
  }

  // 页面宽高变化时：同步调整窗口大小(尺寸微调重新计数)并通知收帧方；与当前一致时不处理
  private setSize(page: Page, size: PageSize): void {
    if (size.width === page.size.width && size.height === page.size.height) return;
    Object.assign(page, { size, trimW: 0, trimH: 0, fits: 0, fitSeen: '' });
    page.win.setContentSize(size.width, size.height);
    this.postSize(page);
  }

  // 离屏窗口被系统改了大小(多屏缩放比例不同时)：改回页面的宽高；同一页的警告只写一次
  private keepSize(page: Page): void {
    if (page.mode !== 'frames') return;
    const [w = 0, h = 0] = page.win.getContentSize();
    const { width, height } = page.size;
    if (Math.abs(w - width) <= SIZE_SLACK && Math.abs(h - height) <= SIZE_SLACK) return;
    page.win.setContentSize(width - page.trimW, height - page.trimH);
    if (page.sizeWarned) return;
    page.sizeWarned = true;
    this.deps.log(`${titleOf(page)} was resized to ${w}×${h} by the system, restored to ${width}×${height}`, 'warn', page.owner);
  }

  // 收帧方释放该页(其进程退出或打开它的组件停用)：释放帧、停止绘制，页面保留 LINGER_MS，到期无人接管则销毁
  private detach(page: Page): void {
    this.releaseFrames(page);
    page.receiver = null;
    this.paint(page, false);
    page.cancelLinger?.();
    page.cancelLinger = this.deps.setTimer(() => {
      page.cancelLinger = null;
      if (this.pages.get(page.id) === page && !page.receiver) this.destroy(page);
    }, LINGER_MS);
  }

  // 销毁一个页面：释放交给收帧方的帧，VR 运行时要这一页或手里有它的帧时告诉它页面没了(它的帧等它回执后释放)，
  // 从表中删除、注销并销毁窗口(窗口已关闭时销毁不起作用)
  private destroy(page: Page): void {
    this.releaseFrames(page);
    if (this.wanted.has(page.id) || this.runtimeHeld.has(page.id)) this.deps.toRuntime({ t: 'gone', id: page.id });
    page.cancelLinger?.();
    page.cancelLinger = null;
    this.pages.delete(page.id);
    this.setError(page, null);
    try {
      this.deps.dropped(page.win.id);
    } catch (e) {
      this.deps.log(`${titleOf(page)} closed: ${errorText(e)}`, 'warn', page.owner);
    }
    page.win.destroy();
  }

  // 页面在收帧方未请求关闭时失效：销毁页面并通知收帧方(gone，detail 为原因)
  private evict(page: Page, detail: string): void {
    const { receiver } = page;
    this.destroy(page);
    receiver?.host.post({ t: 'pnState', component: receiver.component, id: page.id, state: 'gone', detail });
  }

  // 一个组件进程停了或退出了：它收帧的页面进保留期，关掉它的进程句柄
  hostGone(host: PanelHost): void {
    for (const page of [...this.pages.values()]) if (page.receiver?.host === host) this.detach(page);
    const proc = this.procs.get(host);
    if (!proc) return;
    this.procs.delete(host);
    this.deps.closeHandle(proc.handle);
  }

  // 重建一块面板的窗口(建窗口时定下的部分变了)：收帧方和绘制状态保持不变；页面调整过的宽高在新纹理倍数下仍可容纳且清单宽高未变时同样保持不变。
  // 处于保留期的页面(无收帧方)仅销毁，再次打开时按新配置创建
  private rebuild(page: Page, spec: PanelSpec): void {
    const { receiver, painting, mode } = page;
    this.destroy(page);
    if (!receiver) return;
    const declared = page.shape.width === spec.info.width && page.shape.height === spec.info.height;
    const kept = declared ? pageSize(spec.info, page.size.width, page.size.height) : null;
    const next = this.create(panelPage(spec, mode, kept ?? { width: spec.info.width, height: spec.info.height }));
    if (!next) return void receiver.host.post({ t: 'pnState', component: receiver.component, id: page.id, state: 'failed', detail: 'cannot open the page' });
    this.attach(next, receiver, painting);
  }

  // 组件变了。面板页面：面板不在目录里的页面销毁并通知收帧方；计划变了的只重载那一页；清单里的页面宽高变了的回到清单的宽高并重载；
  // 纹理倍数(离屏方式)、能不能取得焦点(窗口方式)或出不出声变了的重建窗口。
  // 画布页面：打开它的组件已停用或包内已无此入口时销毁并通知收帧方；计划变了的只重载那一页。面板目录变了时通知出去
  sync(list: readonly PanelSpec[]): void {
    this.specs = new Map(list.map(s => [s.info.id, s]));
    for (const page of [...this.pages.values()]) {
      if (page.canvas) {
        const plan = this.deps.canvas(page.canvas.component, page.canvas.entry);
        if (plan) this.replan(page, plan);
        else this.evict(page, 'removed');
        continue;
      }
      const spec = this.specs.get(page.id);
      if (!spec) {
        this.evict(page, 'removed');
        continue;
      }
      if (buildOf(spec, page.mode) !== page.build) {
        this.rebuild(page, spec);
        continue;
      }
      const old = page.shape;
      page.shape = shapeOf(spec.info);
      const resized = old.width !== spec.info.width || old.height !== spec.info.height;
      if (resized) this.setSize(page, { width: spec.info.width, height: spec.info.height });
      if (old.fps !== spec.info.fps && page.mode === 'frames') page.win.setFrameRate(spec.info.fps);
      // 页面只在加载时取宽高：清单的宽高变了，计划未变也重新加载
      if (resized) this.reload(page, spec.plan);
      else this.replan(page, spec.plan);
    }
    const sig = JSON.stringify(this.list);
    if (sig === this.listSig) return;
    this.listSig = sig;
    this.deps.listed(this.list);
  }

  // 退出：销毁全部页面，关掉进程句柄。交给 VR 运行时的帧在它的线程退出后释放(runtimeGone)，所以先停运行时
  stop(): void {
    for (const page of [...this.pages.values()]) this.destroy(page);
    for (const proc of this.procs.values()) this.deps.closeHandle(proc.handle);
    this.procs.clear();
  }
}
