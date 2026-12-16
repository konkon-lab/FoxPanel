// 将一个键作为真实按键提交给系统，等待处理完成，判断输入法是否处理了该键。不加载原生库。
// 键进入系统输入队列，由持有前台的输入窗口所在线程取出：TSF 在输入法处理前报告一次(按键跟踪)，输入法未处理的键才作为键盘消息送达窗口。
// 无法确定该键是否送达输入法时抛出，既不视为已处理也不视为未处理。

const KEY_WAIT_MS = 1000;      // 单个按键从发出到处理完成的最长等待时间(毫秒)
const RELEASE_WAIT_MS = 100;   // 修饰键处于按下状态时等待其松开的最长时间(毫秒)：请求前台时模拟的 Alt 可能尚未处理完成
const SLICE_MS = 10;           // 等待消息时单次的最长等待时间(毫秒)
const SERIAL_BASE = 0x46500000;

// 键在路上经过的一处
export type KeyEvent =
  | { at: 'input'; up: boolean; key: number }                     // TSF 看到了这个键(输入法处理之前)
  | { at: 'window'; up: boolean; key: number; serial: number };   // 键盘消息到了输入窗口，serial 是发键时带的序号

// 发键和取消息的原生操作
export interface KeyPort {
  focused(): boolean;                         // 输入窗口持有 Windows 前台和键盘焦点
  held(): boolean;                            // 实体键盘的 Shift、Ctrl、Alt、Win 有按着的
  send(key: number, serial: number): number;  // 发一个键的按下和抬起，返回进了输入队列的事件数
  wait(ms: number): KeyEvent[];               // 最多等待 ms 毫秒，处理收到的消息，返回并清空期间按键经过的各处
  now(): number;                              // 单调时钟(毫秒)
}

let serial = SERIAL_BASE;

// 发送一个键(虚拟键码)并等待处理完成：输入法处理了该键时返回 true，未处理(键盘消息送达窗口)时返回 false。
// 窗口不在前台、修饰键持续按下、系统未接受、等待超时、按键未经过 TSF 时抛出
export function strike(port: KeyPort, key: number): boolean {
  if (!port.focused()) throw new Error('输入窗口不在 Windows 前台');
  for (const from = port.now(); port.held(); port.wait(SLICE_MS)) {
    if (port.now() - from >= RELEASE_WAIT_MS) throw new Error('键盘上的 Shift、Ctrl、Alt 或 Win 键处于按下状态');
  }
  port.wait(0);
  const id = ++serial;
  if (port.send(key, id) !== 2) throw new Error('Windows 未接受该按键');
  let reached = false;   // TSF 看到了按下
  let passed = false;    // 按下作为键盘消息到了窗口
  for (const sent = port.now(); ;) {
    const left = KEY_WAIT_MS - (port.now() - sent);
    if (left <= 0) throw new Error('按键没有回到输入窗口');
    for (const event of port.wait(Math.min(left, SLICE_MS))) {
      if (event.key !== key) continue;
      if (event.at === 'input') {
        if (!event.up) reached = true;
        continue;
      }
      if (event.serial !== id) continue;
      if (!event.up) {
        passed = true;
        continue;
      }
      // 抬起的键盘消息已送达窗口：输入法对该键的处理至此完成
      if (passed) return false;
      if (reached) return true;
      throw new Error('按键没有到输入法');
    }
  }
}
