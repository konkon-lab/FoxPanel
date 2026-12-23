import assert from 'node:assert/strict';

export type Stop = { preventDefault(): void };
// 监听函数各自的参数不同：登记时不看参数类型
type Listener = (e: Stop & { isMainFrame: boolean; isSameDocument: boolean }, ...args: never[]) => void;

// 模拟的 webContents：记录注册的监听和新窗口处理函数；fire 触发一个事件，返回该事件是否被阻止
export class FakeContents {
  readonly id: number;
  url = 'fox://yanuo.shell-classic.panel/panel.html';
  openHandler: (() => { action: 'deny' }) | null = null;
  rtcPolicy = '';
  private readonly listeners = new Map<string, Listener>();

  constructor(id = 0) {
    this.id = id;
  }

  getURL(): string {
    return this.url;
  }

  on(event: string, fn: Listener): void {
    this.listeners.set(event, fn);
  }

  once(event: string, fn: Listener): void {
    this.listeners.set(event, fn);
  }

  // 挂了监听的事件
  get events(): string[] {
    return [...this.listeners.keys()].sort();
  }

  setWindowOpenHandler(fn: () => { action: 'deny' }): void {
    this.openHandler = fn;
  }

  setWebRTCIPHandlingPolicy(policy: string): void {
    this.rtcPolicy = policy;
  }

  // 触发子框架或主框架中的一次导航，返回是否被阻止
  frameNavigate(isMainFrame: boolean): boolean {
    return this.navigation('will-frame-navigate', isMainFrame, false);
  }

  // 主框架或子框架开始加载；isSameDocument = 只改了地址的 # 部分，文档不变
  startNavigation(isMainFrame: boolean, isSameDocument: boolean): void {
    this.navigation('did-start-navigation', isMainFrame, isSameDocument);
  }

  fire(event: string, ...args: unknown[]): boolean {
    let stopped = false;
    const fn = this.listeners.get(event) as ((e: Stop, ...args: unknown[]) => void) | undefined;
    assert.ok(fn, event);
    fn({ preventDefault: () => { stopped = true; } }, ...args);
    return stopped;
  }

  private navigation(event: string, isMainFrame: boolean, isSameDocument: boolean): boolean {
    let stopped = false;
    const fn = this.listeners.get(event);
    assert.ok(fn, event);
    fn({ preventDefault: () => { stopped = true; }, isMainFrame, isSameDocument });
    return stopped;
  }
}
