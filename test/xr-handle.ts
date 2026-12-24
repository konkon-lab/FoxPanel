// ctx.xr 把手的测试替身的公共部分，由游玩空间、截图翻译、SteamVR 组件的测试各自继承：回调的登记、最近的一帧、等待结果的指令和收尾规则。
// 收尾规则与组件进程的把手(src/component-host/xr.ts 的 Client)一致：释放后写入类指令不生效、等结果的指令立即得到空结果(包括未完成的)、
// 回调清除、没有快照；断开事件之后 session 为 off，直到下一份快照；事件溢出时未完成的指令得到空结果；取用时未要求 eyes 的，eye() 得到空结果。

import type {
  XrActionSet, XrBox, XrEvent, XrEye, XrEyeImage, XrFrame, XrHand, XrHandle, XrHit, XrLayer, XrOptions, XrRoom, XrSession, XrSpace, XrVec3,
} from '@konkon-lab/foxpanel-sdk';

export abstract class HandleBase implements XrHandle {
  released = false;
  private readonly withEyes: boolean;
  private latest: XrFrame | null = null;
  private down = false;                          // 收到断开事件后还没有新的快照
  private readonly frameFns = new Set<(frame: XrFrame) => void>();
  private readonly eventFns = new Set<(event: XrEvent) => void>();
  private readonly waiting = new Set<() => void>();   // 等待结果的指令，调用时得到空结果

  constructor(options: XrOptions = {}) {
    this.withEyes = options.eyes === true;
  }

  // ---- 指令的去处，由子类给出；释放后不调用。子类没有给出的，写入类不做任何事，等结果的得到空结果 ----

  protected putLayers(_layers: readonly XrLayer[]): void {}
  protected putActionSets(_sets: readonly XrActionSet[]): void {}
  protected putImage(_name: string, _width: number, _height: number, _rgba: Uint8Array): void {}
  protected putPulse(_hand: XrHand, _action: string, _seconds: number, _strength: number): void {}
  protected putBindings(_set: string): void {}
  protected putPreview(_room: XrRoom): void {}
  protected putRevert(): void {}
  protected askHit(answer: (hit: XrHit | null) => void, _layer: string, _source: XrVec3, _dir: XrVec3, _space: XrSpace): void { answer(null); }
  protected askRoom(answer: (room: XrRoom | null) => void): void { answer(null); }
  protected askCommit(answer: (ok: boolean) => void): void { answer(false); }
  protected askEye(answer: (image: XrEyeImage | null) => void, _eye: XrEye, _box: XrBox, _space: XrSpace): void { answer(null); }
  // 把手释放时调用一次
  protected gone(): void {}

  // ---- 运行时一侧，由测试调用 ----

  // 写来一帧快照
  frameIn(frame: XrFrame): void {
    if (this.released) return;
    this.latest = frame;
    this.down = false;
    for (const fn of [...this.frameFns]) fn(frame);
  }

  // 发来一个事件
  eventIn(event: XrEvent): void {
    if (this.released) return;
    if (event.kind === 'overflow') this.dropWaiting();
    if (event.kind === 'disconnected') this.down = true;
    for (const fn of [...this.eventFns]) fn(event);
  }

  private dropWaiting(): void {
    for (const drop of [...this.waiting]) drop();
  }

  // ---- XrHandle ----

  get session(): XrSession {
    return this.latest && !this.down ? this.latest.session : 'off';
  }

  get frame(): XrFrame | null {
    return this.latest;
  }

  onFrame(fn: (frame: XrFrame) => void): () => void {
    this.frameFns.add(fn);
    return () => { this.frameFns.delete(fn); };
  }

  onEvent(fn: (event: XrEvent) => void): () => void {
    this.eventFns.add(fn);
    return () => { this.eventFns.delete(fn); };
  }

  setLayers(layers: readonly XrLayer[]): void { if (!this.released) this.putLayers(layers); }
  setActionSets(sets: readonly XrActionSet[]): void { if (!this.released) this.putActionSets(sets); }
  image(name: string, width: number, height: number, rgba: Uint8Array): void { if (!this.released) this.putImage(name, width, height, rgba); }
  pulse(hand: XrHand, action: string, seconds: number, strength: number): void { if (!this.released) this.putPulse(hand, action, seconds, strength); }
  bindings(set: string): void { if (!this.released) this.putBindings(set); }
  preview(room: XrRoom): void { if (!this.released) this.putPreview(room); }
  revert(): void { if (!this.released) this.putRevert(); }

  hit(layer: string, source: XrVec3, dir: XrVec3, space: XrSpace): Promise<XrHit | null> {
    return this.ask<XrHit | null>(answer => { this.askHit(answer, layer, source, dir, space); }, null);
  }

  room(): Promise<XrRoom | null> {
    return this.ask<XrRoom | null>(answer => { this.askRoom(answer); }, null);
  }

  commit(): Promise<boolean> {
    return this.ask<boolean>(answer => { this.askCommit(answer); }, false);
  }

  eye(eye: XrEye, box: XrBox, space: XrSpace): Promise<XrEyeImage | null> {
    if (!this.withEyes) return Promise.resolve(null);
    return this.ask<XrEyeImage | null>(answer => { this.askEye(answer, eye, box, space); }, null);
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.latest = null;
    this.frameFns.clear();
    this.eventFns.clear();
    this.dropWaiting();
    this.gone();
  }

  // 一条等结果的指令：start 发出它并给出结果；释放、事件溢出时仍未给出的得到 empty，随后给出的结果不用
  private ask<T>(start: (answer: (value: T) => void) => void, empty: T): Promise<T> {
    if (this.released) return Promise.resolve(empty);
    return new Promise(resolve => {
      const drop = (): void => settle(empty);
      const settle = (value: T): void => {
        this.waiting.delete(drop);
        resolve(value);
      };
      this.waiting.add(drop);
      start(settle);
    });
  }
}
