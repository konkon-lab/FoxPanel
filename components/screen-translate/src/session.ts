// 经 ctx.xr 使用 VR 运行时：取用(要站立空间的姿态和眼睛图像)、每帧的快照、动作集、悬浮层、眼睛图像。
// 每帧：取头显和两只手的姿态 → 算取景矩形 → 读握把(键和力度)和扳机 → 推进一步手势状态 → 角标依手势事件显示、移动、隐藏 →
// 写动作集(取景框显示着、需屏蔽游戏按键时挡住游戏，最早下一帧生效) → 将事件和本帧交给外部模块(截图流程、译文的悬浮层)。
// 快照里的连接状态由 off 变为 tracking 时算连上，变回 off 或收到断开事件时算断开。

import type { LogLevel, XrActionValue, XrBox, XrEye, XrEyeImage, XrFrame, XrHand, XrHandle, XrLayer, XrLayerState, XrService } from '@konkon-lab/foxpanel-sdk';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import { errorText } from '../../_shared/util.ts';
import { asMat, frameRect } from './frame.ts';
import { blocks, REST, stepGesture, type GestureEvent, type GestureState, type Grip } from './gesture.ts';
import { Marks } from './marks.ts';
import type { Framing } from './settings.ts';

const TICK_MAX_MS = 50;              // 手势计时中单帧计入的最长时间(毫秒)：长于最慢帧间隔、短于取消取景的时间，卡顿的单帧不会一次计满

// 动作清单(vr/actions.json)里的名字
export const ACTION_SET = '/actions/screen-translate';
export const ACTION_FRAME = '/actions/screen-translate/in/Frame';   // 取景键(默认是握把)：两只手同时按住取景
export const ACTION_SQUEEZE = '/actions/screen-translate/in/Squeeze';   // 握把力度(0–1)：可报告力度的手柄据此判断握把是否按下或松开
export const ACTION_SHOOT = '/actions/screen-translate/in/Shoot';   // 扳机：截图
// 摇杆使用单独的动作集：取景期间屏蔽握把和扳机时，摇杆输入仍传给游戏
export const MOVE_SET = '/actions/screen-translate-move';
export const ACTION_STICK = '/actions/screen-translate-move/in/Stick';   // 摇杆：游戏中的移动和转向
export const STICK_MIN = 0.3;                              // 摇杆推离中心达到此值(0–1)视为正在移动
const HANDS: readonly XrHand[] = ['left', 'right'];

export interface SessionDeps {
  xr: XrService;
  log(text: string, level?: LogLevel): void;
  blockInput(): boolean;           // 取景框显示期间握把和扳机不传给游戏
  framing(): Framing;              // 取景设置：角标的颜色和不透明度、握把力度、按住时长
  changed(): void;                 // 连接状态变了
  attach(): void;                  // 连上了 SteamVR
  detach(reason: string): void;    // 断开了，或一帧出错后从头开始(之后紧接着 attach)；reason 写进作废的截图的日志
  gesture(event: GestureEvent): void;   // 手势事件；断开时若取景框仍在显示，追加一个 hide 事件
  pull(): void;                    // 非取景状态(手势空闲且本帧未开始取景)下扳机由松开变为按下
  moving(): void;                  // 任一摇杆推离中心期间每帧一次，在 tick 之前
  tick(): void;                    // 每帧一次，在这一帧的手势事件之后
}

// 摇杆已推离中心
const pushed = (v: XrActionValue | null): boolean => v !== null && v.bound && Math.hypot(v.x, v.y) >= STICK_MIN;

export class Session {
  private readonly deps: SessionDeps;
  private readonly corners: Marks;
  private handle: XrHandle | null = null;
  private live = false;                // 连着
  private last = 0;                    // 上一帧的时间(毫秒)
  private state: GestureState = REST;  // 手势的状态
  private head: Mat34 | null = null;   // 最新一帧头显的姿态；无效时为 null
  private layerStates: Readonly<Record<string, XrLayerState>> = {};   // 最新一帧各悬浮层的情况
  private readonly groups = new Map<string, readonly XrLayer[]>();   // 各部分的悬浮层
  private layersWritten = '';          // 写过的悬浮层(比较用)
  private setsWritten = '';            // 写过的动作集(比较用)
  private fault = '';                  // 最近一帧出错的原因(相同的只记一行)

  constructor(deps: SessionDeps) {
    this.deps = deps;
    this.corners = new Marks({
      image: (name, { width, height, rgba }) => this.handle?.image(name, width, height, rgba),
      set: layers => this.layers('marks', layers),
    });
  }

  get connected(): boolean {
    return this.live;
  }

  // 角标：截图流程用
  readonly marks = {
    busy: (rect: Parameters<Marks['busy']>[0]): void => { this.corners.busy(rect); },
    hide: (): void => { this.corners.hide(); },
  };

  // 取用 VR 运行时；已经取用了时不做
  start(): void {
    if (this.handle) return;
    const handle = this.deps.xr.acquire({ spaces: ['standing'], eyes: true });
    this.handle = handle;
    this.layersWritten = '';
    this.setsWritten = '';
    handle.onFrame(frame => this.frame(frame));
    handle.onEvent(event => {
      if (event.kind === 'disconnected') this.down();
    });
    this.corners.upload(this.deps.framing());
    this.activate();
  }

  // 放掉 VR 运行时
  stop(): void {
    const { handle } = this;
    if (!handle) return;
    this.down();
    this.handle = null;
    handle.release();
  }

  // 最新一帧头显在站立空间里的姿态；无效或未连接时为 null
  headPose(): Mat34 | null {
    return this.live ? this.head : null;
  }

  // 读回一只眼图像里的一块(姿态在站立空间里)；未取用时为 null
  eye(eye: XrEye, box: XrBox): Promise<XrEyeImage | null> {
    return this.handle ? this.handle.eye(eye, box, 'standing') : Promise.resolve(null);
  }

  // 本组件一个悬浮层在最新一帧的情况；还没有时为 null
  layerState(key: string): XrLayerState | null {
    return this.layerStates[key] ?? null;
  }

  // 一部分(group)的悬浮层换成 layers；合起来和写过的不同时写进期望状态
  layers(group: string, layers: readonly XrLayer[]): void {
    this.groups.set(group, layers);
    const all = [...this.groups.values()].flat();
    const text = JSON.stringify(all);
    if (!this.handle || text === this.layersWritten) return;
    this.layersWritten = text;
    this.handle.setLayers(all);
  }

  // 一帧的快照
  private frame(f: XrFrame): void {
    if (f.session !== 'tracking') return this.down();
    if (!this.live) this.up(f);
    const dtMs = Math.min(Math.max(f.time - this.last, 0), TICK_MAX_MS);
    this.last = f.time;
    this.layerStates = f.layers;
    try {
      const poses = f.poses.standing;
      const pose = (device: 'head' | XrHand): Mat34 | null => {
        const p = poses?.[device];
        return p?.valid ? asMat(p.mat) : null;
      };
      this.head = pose('head');
      const rect = frameRect(this.head, pose('left'), pose('right'));
      const read = (action: string, hand: XrHand): XrActionValue | null => f.actions[action]?.[hand] ?? null;
      const triggers = HANDS.map(hand => read(ACTION_SHOOT, hand));
      const down = (v: XrActionValue | null): boolean => v !== null && v.bound && v.down;
      const shoot = triggers.some(v => down(v) && v?.changed === true);
      const idle = this.state.phase === 'idle';
      const grip = (hand: XrHand): Grip => this.grip(read(ACTION_FRAME, hand), read(ACTION_SQUEEZE, hand));
      const { state, event } = stepGesture(this.state, {
        grips: [grip('left'), grip('right')],
        triggers: [down(triggers[0] ?? null), down(triggers[1] ?? null)],
        shoot,
        rect,
        dtMs,
      }, this.deps.framing());
      this.state = state;
      if (event) {
        this.mark(event);
        this.deps.gesture(event);
      }
      if (shoot && idle && state.phase === 'idle') this.deps.pull();
      if (HANDS.some(hand => pushed(read(ACTION_STICK, hand)))) this.deps.moving();
      this.activate();
      this.deps.tick();
      this.fault = '';
    } catch (e) {
      const text = errorText(e);
      if (text !== this.fault) this.deps.log(`vr: ${text}`, 'error');
      this.fault = text;
      this.recover();
    }
  }

  // 一帧出错后从头开始，和断开再连上一样：取景框收起、手势回到空闲，未完成的截图作废、译文撤掉；连接保持
  private recover(): void {
    this.settle('frame error');
    try {
      this.deps.attach();
    } catch (e) {
      this.deps.log(`vr: ${errorText(e)}`, 'error');
    }
  }

  // 放掉手势、截图和译文的状态：取景框还在时先收起，角标隐藏，动作集不挡住游戏；reason 写进作废的截图的日志
  private settle(reason: string): void {
    const framing = this.state.phase === 'framing';
    this.state = REST;
    this.head = null;
    try {
      if (framing) this.deps.gesture({ kind: 'hide' });
      this.deps.detach(reason);
    } catch (e) {
      this.deps.log(`vr: ${errorText(e)}`, 'error');
    }
    try {
      this.corners.hide();
      this.activate();
    } catch (e) {
      this.deps.log(`vr: ${errorText(e)}`, 'error');
    }
  }

  // 连上：手势从头开始
  private up(f: XrFrame): void {
    this.live = true;
    this.state = REST;
    this.head = null;
    this.last = f.time;
    this.deps.attach();
    this.deps.log('steamvr connected');
    this.deps.changed();
  }

  // 断开：取景框还在时先收起；没连着时不做
  private down(): void {
    if (!this.live) return;
    this.live = false;
    this.layerStates = {};
    this.fault = '';
    this.settle('steamvr disconnected');
    this.deps.log('steamvr disconnected');
    this.deps.changed();
  }

  // 激活两个动作集：取景框显示着、按键还没完全松开并且设置为屏蔽时，取景的动作集挡住游戏；和写过的相同时不写
  private activate(): void {
    const sets = [{ name: ACTION_SET, block: this.deps.blockInput() && blocks(this.state) }, { name: MOVE_SET, block: false }];
    const text = JSON.stringify(sets);
    if (!this.handle || text === this.setsWritten) return;
    this.setsWritten = text;
    this.handle.setActionSets(sets);
  }

  // 一只手的握把这一帧的读数。默认绑定里取景键和力度都来自握把，这时只看力度；取景键绑定到其他按键时，以该按键按下为准
  private grip(frame: XrActionValue | null, squeeze: XrActionValue | null): Grip {
    const force = squeeze?.bound ? squeeze.x : null;
    const down = frame !== null && frame.bound && frame.down;
    if (force === null || !frame || !down) return { force, key: down };
    return { force, key: frame.origin !== 0 && frame.origin !== squeeze?.origin };
  }

  // 角标依手势事件显示、移动；取消和截图时隐藏(截图后的角标由截图流程经 marks 显示)
  private mark(event: GestureEvent): void {
    switch (event.kind) {
      case 'show': return this.corners.show(event.rect);
      case 'move': return this.corners.move(event.rect);
      case 'hide':
      case 'capture': return this.corners.hide();
    }
  }
}
