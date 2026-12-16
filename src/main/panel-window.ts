// 面板页面的窗口和句柄复制：将 Electron 窗口、kernel32(复制句柄)和 user32(不取得焦点的窗口的标题栏)封装为
// panels.ts 和 title-bar.ts 用的接口，这里不放逻辑。
// 页面在沙箱里，只有窄 preload(PageApi)；地址由核心给，页面无法自行导航到其他地址。

import { BrowserWindow } from 'electron';
import koffi from 'koffi';
import type { PageEvents, PageWindow, PanelWindowSpec, SharedFrame } from './panels.ts';
import { lockDown } from './senders.ts';
import { titleBar } from './title-bar.ts';

const PROCESS_DUP_HANDLE = 0x40;    // OpenProcess 的权限：可以往这个进程里复制句柄
const DUPLICATE_SAME_ACCESS = 0x2;  // DuplicateHandle 的选项：新句柄的权限和原句柄相同
const ERR_ABORTED = -3;             // 加载被新的加载打断(重新加载时)，不算失败
const WM_MOUSEACTIVATE = 0x21;      // 窗口消息：鼠标按在没激活的窗口上
const VK_LBUTTON = 1;               // 鼠标左键的虚拟键码
const VK_RBUTTON = 2;               // 鼠标右键的虚拟键码
const SM_SWAPBUTTON = 23;           // GetSystemMetrics 的项：系统设置中是否交换了鼠标左右键
const MOVE_ONLY = 0x15;             // SetWindowPos 的选项 SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE：只改位置

// koffi 的 uint64：安全整数范围内是 number，否则是 bigint
type Handle = number | bigint;

interface Kernel32 {
  open: (access: number, inherit: boolean, pid: number) => Handle;
  dup: (srcProc: Handle, src: Handle, dstProc: Handle, out: [Handle], access: number, inherit: boolean, options: number) => boolean;
  close: (h: Handle) => boolean;
  self: () => Handle;
}

// kernel32：把本进程的句柄复制进另一个进程
let k32: Kernel32 | null = null;
function kernel(): Kernel32 {
  if (k32) return k32;
  const lib = koffi.load('kernel32.dll');
  k32 = {
    open: lib.func('uint64 __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)') as Kernel32['open'],
    dup: lib.func('bool __stdcall DuplicateHandle(uint64 srcProc, uint64 src, uint64 dstProc, _Out_ uint64 *dst, uint32 access, bool inherit, uint32 options)') as Kernel32['dup'],
    close: lib.func('bool __stdcall CloseHandle(uint64 h)') as Kernel32['close'],
    self: lib.func('uint64 __stdcall GetCurrentProcess()') as Kernel32['self'],
  };
  return k32;
}

// 打开 pid 进程、可向其复制句柄的进程句柄；无法打开时返回 null
export function openProcess(pid: number): bigint | null {
  const handle = BigInt(kernel().open(PROCESS_DUP_HANDLE, false, pid));
  return handle ? handle : null;
}

// 把本进程的句柄复制进 process 进程，返回目标进程中的句柄值；失败返回 null
export function duplicate(process: bigint, handle: bigint): bigint | null {
  const k = kernel();
  const out: [Handle] = [0n];
  return k.dup(k.self(), handle, process, out, 0, false, DUPLICATE_SAME_ACCESS) ? BigInt(out[0]) : null;
}

export function closeHandle(handle: bigint): void {
  kernel().close(handle);
}

interface User32 {
  key: (key: number) => number;
  metric: (index: number) => number;
  cursor: (point: Buffer) => boolean;
  rect: (window: Handle, rect: Buffer) => boolean;
  place: (window: Handle, after: Handle, x: number, y: number, width: number, height: number, flags: number) => boolean;
}

// user32：鼠标的位置和按键、窗口的位置。位置都用屏幕的物理像素
let u32: User32 | null = null;
function user(): User32 {
  if (u32) return u32;
  const lib = koffi.load('user32.dll');
  u32 = {
    key: lib.func('int16_t __stdcall GetAsyncKeyState(int key)') as User32['key'],
    metric: lib.func('int __stdcall GetSystemMetrics(int index)') as User32['metric'],
    cursor: lib.func('bool __stdcall GetCursorPos(void *point)') as User32['cursor'],
    rect: lib.func('bool __stdcall GetWindowRect(uint64 window, void *rect)') as User32['rect'],
    place: lib.func('bool __stdcall SetWindowPos(uint64 window, uint64 after, int x, int y, int width, int height, uint32 flags)') as User32['place'],
  };
  return u32;
}

// 鼠标主键当前是否按下。GetAsyncKeyState 看的是实际的左右键，交换了左右键的系统上主键为右键
function primaryDown(): boolean {
  const u = user();
  return (u.key(u.metric(SM_SWAPBUTTON) ? VK_RBUTTON : VK_LBUTTON) & 0x8000) !== 0;
}

// 不取得焦点的窗口的标题栏：鼠标按在窗口的边框和标题栏上时，按下的部位和鼠标消息交给 title-bar.ts。
// 移动窗口使用物理像素、只改位置：窗口的大小不经过缩放换算，多次移动后保持不变
function serveTitleBar(win: BrowserWindow): void {
  const handle = win.getNativeWindowHandle().readBigUInt64LE();
  const bar = titleBar({
    cursor() {
      const point = Buffer.alloc(8);   // POINT
      return user().cursor(point) ? { x: point.readInt32LE(0), y: point.readInt32LE(4) } : null;
    },
    position() {
      const rect = Buffer.alloc(16);   // RECT
      return !win.isDestroyed() && user().rect(handle, rect) ? { x: rect.readInt32LE(0), y: rect.readInt32LE(4) } : null;
    },
    move: to => { user().place(handle, 0, to.x, to.y, 0, 0, MOVE_ONLY); },
    close: () => win.close(),
    primaryDown,
    every(run, ms) {
      const timer = setInterval(run, ms);
      return () => clearInterval(timer);
    },
  });
  // lParam 的低 16 位是按下的部位，其上 16 位是引起它的鼠标消息
  win.hookWindowMessage(WM_MOUSEACTIVATE, (_wParam, lParam) => bar.pressed(lParam.readUInt16LE(0), lParam.readUInt16LE(2)));
  win.on('closed', () => bar.stop());
}

// 创建面板窗口：离屏的(画面是 GPU 共享纹理，隐藏、无边框、透明)或普通窗口(初始隐藏，无菜单)；title 是普通窗口的标题。
// 点击不取得焦点的普通窗口时不改变桌面前台，该窗口始终在别的窗口上面，不能最小化，标题栏由 serveTitleBar 处理。
// 仅离屏窗口在创建时关闭后台节流(窗口一直隐藏，绘制期间页面须正常运行)。普通窗口不关：页面的可见状态随窗口的
// 隐藏、显示和被完全遮住变化，隐藏时按浏览器的规则降低计时器频率、暂停渲染；页面里接收鼠标消息的子窗口靠这个状态
// 在窗口重新显示时恢复，不取得焦点的窗口上鼠标按下须经由该子窗口才能传达到页面。
// 窗口销毁后各方法不执行任何操作
export function createPanelWindow(spec: PanelWindowSpec, preload: string, title: string, events: PageEvents): PageWindow {
  const offscreen = spec.mode === 'frames';
  const passive = !offscreen && !spec.focusable;
  const win = new BrowserWindow({
    show: false, width: spec.width, height: spec.height, useContentSize: true,
    ...(offscreen ? { frame: false, transparent: true } : { title, resizable: false }),
    ...(passive ? { focusable: false, alwaysOnTop: true, minimizable: false } : {}),
    webPreferences: {
      preload, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
      ...(offscreen ? { backgroundThrottling: false, offscreen: { useSharedTexture: true, deviceScaleFactor: spec.scale } } : {}),
    },
  });
  if (!offscreen) win.removeMenu();
  if (passive) serveTitleBar(win);
  const wc = win.webContents;
  const id = wc.id;
  if (!spec.sound) wc.setAudioMuted(true);
  lockDown(wc);
  wc.on('paint', (e: { texture?: SharedFrame }) => events.paint(e.texture));
  wc.on('did-finish-load', () => events.loaded());
  wc.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
    if (isMainFrame && code !== ERR_ABORTED) events.failed(`${description} (${code})`);
  });
  wc.on('render-process-gone', (_e, details) => events.failed(`page process gone: ${details.reason} ${details.exitCode}`));
  wc.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) events.restarted();
  });
  win.on('resize', () => events.resized());
  win.on('closed', () => events.closed());
  // 仅在窗口未销毁时执行
  const alive = (fn: () => void): void => {
    if (!win.isDestroyed()) fn();
  };
  return {
    id,
    loadURL: url => alive(() => { wc.loadURL(url).catch(() => undefined); }),   // 加载失败经 did-fail-load 报
    reload: () => alive(() => wc.reload()),
    destroy: () => alive(() => win.destroy()),
    show: () => alive(() => win.showInactive()),
    hide: () => alive(() => win.hide()),
    setContentSize: (width, height) => alive(() => win.setContentSize(width, height)),
    getContentSize: () => (win.isDestroyed() ? [] : win.getContentSize()),
    sendInputEvent: e => alive(() => wc.sendInputEvent(e)),
    startPainting: () => alive(() => wc.startPainting()),
    stopPainting: () => alive(() => wc.stopPainting()),
    invalidate: () => alive(() => wc.invalidate()),
    setFrameRate: fps => alive(() => wc.setFrameRate(fps)),
    setBackgroundThrottling: on => alive(() => wc.setBackgroundThrottling(on)),
    send: (channel, ...args) => alive(() => wc.send(channel, ...args)),
  };
}
