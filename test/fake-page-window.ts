import type { PageEvents, PageInputEvent, PageWindow, PanelWindowSpec } from '../src/main/panels.ts';

// 模拟的面板窗口：记录对其执行的每项操作、发给页面的 IPC 和输入事件；窗口事件由测试调用 events 中的函数触发
export class FakeWindow implements PageWindow {
  readonly id: number;
  readonly spec: PanelWindowSpec;
  readonly events: PageEvents;
  readonly calls: string[] = [];
  readonly sent: unknown[][] = [];
  readonly inputs: PageInputEvent[] = [];
  size: number[];
  destroyed = false;

  constructor(id: number, spec: PanelWindowSpec, events: PageEvents) {
    this.id = id;
    this.spec = spec;
    this.events = events;
    this.size = [spec.width, spec.height];
  }

  // 取走已经记下的调用
  take(): string[] {
    return this.calls.splice(0);
  }

  loadURL(url: string): void { this.calls.push(`loadURL ${url}`); }
  reload(): void { this.calls.push('reload'); }
  destroy(): void {
    this.calls.push('destroy');
    this.destroyed = true;
  }
  show(): void { this.calls.push('show'); }
  hide(): void { this.calls.push('hide'); }
  setContentSize(width: number, height: number): void {
    this.calls.push(`setContentSize ${width}x${height}`);
    this.size = [width, height];
  }
  getContentSize(): number[] { return [...this.size]; }
  sendInputEvent(e: PageInputEvent): void { this.inputs.push(e); }
  startPainting(): void { this.calls.push('startPainting'); }
  stopPainting(): void { this.calls.push('stopPainting'); }
  invalidate(): void { this.calls.push('invalidate'); }
  setFrameRate(fps: number): void { this.calls.push(`setFrameRate ${fps}`); }
  setBackgroundThrottling(on: boolean): void { this.calls.push(`throttle ${on}`); }
  send(channel: string, ...args: unknown[]): void { this.sent.push([channel, ...args]); }
}
