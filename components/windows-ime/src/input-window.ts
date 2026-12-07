// 输入会话用的屏幕外窗口：取得和归还 Windows 前台与键盘焦点、处理窗口消息；桌面这一刻的鼠标和前台状态。只在 64 位 Windows 上用。

import koffi from 'koffi';
import type { Pointer } from './com.ts';
import type { ClickState } from './focus.ts';

const user = koffi.load('user32.dll');
const create = user.func('void *CreateWindowExW(uint32_t ex, str16 className, str16 name, uint32_t style, int x, int y, int width, int height, void *parent, void *menu, void *instance, void *param)');
const destroy = user.func('int DestroyWindow(void *window)');
const foreground = user.func('void *GetForegroundWindow()');
const focus = user.func('void *GetFocus()');
const setForeground = user.func('int SetForegroundWindow(void *window)');
const setFocus = user.func('void *SetFocus(void *window)');
const validWindow = user.func('int IsWindow(void *window)');
const guiState = user.func('int GetGUIThreadInfo(uint32_t thread, void *info)');
const keyState = user.func('int16_t GetAsyncKeyState(int key)');
const sendInput = user.func('uint32_t SendInput(uint32_t count, const void *inputs, int size)');
const peek = user.func('int PeekMessageW(void *message, void *window, uint32_t min, uint32_t max, uint32_t remove)');
const translate = user.func('int TranslateMessage(const void *message)');
const dispatch = user.func('intptr_t DispatchMessageW(const void *message)');
const scanCode = user.func('uint32_t MapVirtualKeyW(uint32_t key, uint32_t mapType)');
const INPUT_BYTES = 40;
const FOCUS_RETRY_MS = 1000; // 前台请求失败后再次尝试 Alt 的最短间隔(毫秒)
let denied: { window: Pointer; until: number } | undefined;

export const clickState: ClickState = {
  foreground: () => foreground() as Pointer | null,
  leftDown: () => ((keyState(1) as number) & 0x8000) !== 0,
};

function idleDesktop(): boolean {
  const info = Buffer.alloc(72); // GUITHREADINFO，Windows x64
  info.writeUInt32LE(info.length);
  if (!guiState(0, info) || (info.readUInt32LE(4) & 0x1e)) return false;
  for (let key = 1; key < 255; key++) {
    // NLS 模式键可能一直报告按下，直到输入模式再次切换。
    if (key >= 0xf0 && key <= 0xf2) continue;
    if ((keyState(key) as number) & 0x8000) return false;
  }
  return true;
}

function tapAlt(): boolean {
  const inputs = Buffer.alloc(INPUT_BYTES * 2);
  for (const offset of [0, INPUT_BYTES]) {
    inputs.writeUInt32LE(1, offset); // INPUT_KEYBOARD
    inputs.writeUInt16LE(0x12, offset + 8); // VK_MENU
  }
  inputs.writeUInt32LE(2, INPUT_BYTES + 12); // KEYEVENTF_KEYUP
  return sendInput(2, inputs, INPUT_BYTES) === 2;
}

export class InputWindow {
  readonly handle: Pointer;
  private previous: Pointer | null = null;
  private readonly message = Buffer.alloc(48); // MSG，Windows x64

  constructor() {
    const window = create(0x80, 'STATIC', 'FoxPanel IME', 0x80000000, -32000, -32000, 16, 16, null, null, null, null) as Pointer | null;
    if (!window) throw new Error('无法创建 Windows 输入法窗口');
    this.handle = window;
  }

  get focused(): boolean {
    return foreground() === this.handle && focus() === this.handle;
  }

  acquire(): boolean {
    if (this.focused) return true;
    const previous = foreground() as Pointer | null;
    if (previous !== this.handle) this.previous = previous;
    setFocus(this.handle);
    if (this.focused) return true;
    const requested = (setForeground(this.handle) as number) !== 0;
    if (foreground() === this.handle) setFocus(this.handle);
    if (this.focused) return true;
    // Windows 拒绝普通前台请求时，仅在原窗口仍在前台且桌面空闲时试一次。
    const now = performance.now();
    if (requested || !previous || foreground() !== previous) return false;
    if (denied?.window === previous && now < denied.until) return false;
    if (!idleDesktop() || foreground() !== previous) return false;
    denied = { window: previous, until: now + FOCUS_RETRY_MS };
    if (!tapAlt() || foreground() !== previous) return false;
    setForeground(this.handle);
    if (foreground() === this.handle) setFocus(this.handle);
    const acquired = this.focused;
    if (acquired) denied = undefined;
    return acquired;
  }

  restore(): void {
    const previous = this.previous;
    this.previous = null;
    if (previous && foreground() === this.handle && validWindow(previous)) setForeground(previous);
  }

  pump(): void {
    for (let i = 0; i < 64 && peek(this.message, null, 0, 0, 1); i++) {
      translate(this.message);
      dispatch(this.message);
    }
  }

  close(): void {
    this.restore();
    destroy(this.handle);
  }
}

export function keyData(key: number, up: boolean): number {
  const scan = scanCode(key, 4) as number;
  return (1 | ((scan & 0xff) << 16) | (scan > 0xff ? 1 << 24 : 0) | (up ? 0xc0000000 : 0)) >>> 0;
}
