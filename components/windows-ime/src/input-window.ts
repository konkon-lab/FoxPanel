// 输入会话用的屏幕外窗口：取得和归还 Windows 前台与键盘焦点、处理窗口消息；桌面当前的鼠标和前台状态。只在 64 位 Windows 上用。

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
const waitInput = user.func('uint32_t MsgWaitForMultipleObjects(uint32_t count, void *handles, int all, uint32_t ms, uint32_t mask)');
const extraInfo = user.func('intptr_t GetMessageExtraInfo()');
const INPUT_BYTES = 40;
const FOCUS_RETRY_MS = 1000; // 前台请求失败后再次尝试 Alt 的最短间隔(毫秒)
const MODIFIERS = [0x10, 0x11, 0x12, 0x5b, 0x5c];   // Shift、Ctrl、Alt、左右 Win 的虚拟键码
// 键盘上和小键盘重码的键：Page Up / Page Down、End、Home、方向键、Insert、Delete，发送时需设置扩展键标志
const EXTENDED = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e]);
let denied: { window: Pointer; until: number } | undefined;

// 到了窗口的一条键盘消息：serial 为发送该键时附加的序号，非本模块发送的键为 0
export interface KeyMessage {
  up: boolean;
  key: number;      // 虚拟键码
  serial: number;
}

// 实体键盘的 Shift、Ctrl、Alt、Win 中有键处于按下状态
export function modifierHeld(): boolean {
  return MODIFIERS.some(key => ((keyState(key) as number) & 0x8000) !== 0);
}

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

  // 处理这个线程收到的窗口消息；其中的键盘消息(按下、抬起)交给 seen
  pump(seen?: (message: KeyMessage) => void): void {
    for (let i = 0; i < 64 && peek(this.message, null, 0, 0, 1); i++) {
      const id = this.message.readUInt32LE(8);
      // WM_KEYDOWN、WM_KEYUP、WM_SYSKEYDOWN、WM_SYSKEYUP
      if (seen && (id === 0x100 || id === 0x101 || id === 0x104 || id === 0x105)) {
        seen({ up: (id & 1) === 1, key: Number(this.message.readBigUInt64LE(16)), serial: Number(extraInfo() as number | bigint) });
      }
      translate(this.message);
      dispatch(this.message);
    }
  }

  // 等这个线程有新的消息，最多 ms 毫秒
  wait(ms: number): void {
    waitInput(0, null, 0, Math.max(0, Math.ceil(ms)), 0x04ff); // QS_ALLINPUT
  }

  // 往系统的输入队列里发一个键的按下和抬起，附加序号；返回成功进入队列的事件数(全部成功为 2)。
  // 按键送达的窗口由系统根据当时的前台窗口决定
  send(key: number, serial: number): number {
    const inputs = Buffer.alloc(INPUT_BYTES * 2);
    const flags = EXTENDED.has(key) ? 1 : 0; // KEYEVENTF_EXTENDEDKEY
    for (const offset of [0, INPUT_BYTES]) {
      inputs.writeUInt32LE(1, offset); // INPUT_KEYBOARD
      inputs.writeUInt16LE(key, offset + 8);
      inputs.writeUInt16LE(scanCode(key, 0) as number, offset + 10);
      inputs.writeUInt32LE(flags | (offset ? 2 : 0), offset + 12); // KEYEVENTF_KEYUP
      inputs.writeBigUInt64LE(BigInt(serial), offset + 24);
    }
    return sendInput(2, inputs, INPUT_BYTES) as number;
  }

  close(): void {
    this.restore();
    destroy(this.handle);
  }
}
