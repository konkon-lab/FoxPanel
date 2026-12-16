import test from 'node:test';
import assert from 'node:assert/strict';
import { strike, type KeyEvent, type KeyPort } from '../components/windows-ime/src/keystroke.ts';

const N = 0x4e;

// 假的发键口：send 之后按 route 给出的顺序，一次 wait 交一个事件；每次 wait 时钟走 step 毫秒
class Port implements KeyPort {
  isFocused = true;
  heldFor = 0;          // 修饰键还要按着多少毫秒
  accepted = 2;         // send 回的事件数
  step = 1;
  clock = 0;
  sent: { key: number; serial: number }[] = [];
  private queue: KeyEvent[] = [];
  private readonly route: (key: number, serial: number) => KeyEvent[];

  constructor(route: (key: number, serial: number) => KeyEvent[]) {
    this.route = route;
  }

  focused(): boolean { return this.isFocused; }
  held(): boolean { return this.heldFor > 0; }
  now(): number { return this.clock; }

  send(key: number, serial: number): number {
    this.sent.push({ key, serial });
    if (this.accepted === 2) this.queue.push(...this.route(key, serial));
    return this.accepted;
  }

  wait(): KeyEvent[] {
    this.clock += this.step;
    this.heldFor -= this.step;
    const next = this.queue.shift();
    return next ? [next] : [];
  }
}

const input = (key: number, up: boolean): KeyEvent => ({ at: 'input', up, key });
const window = (key: number, up: boolean, serial: number): KeyEvent => ({ at: 'window', up, key, serial });
// 按键由输入法处理：TSF 收到按下和抬起，窗口仅收到抬起
const eaten = (key: number, serial: number): KeyEvent[] => [input(key, false), input(key, true), window(key, true, serial)];
// 按键未经输入法处理：按下和抬起均到达窗口
const passed = (key: number, serial: number): KeyEvent[] => [input(key, false), window(key, false, serial), input(key, true), window(key, true, serial)];

test('按键：按键由输入法处理时为真，键盘消息到了窗口为假；每个键一个新的序号', () => {
  const ate = new Port(eaten);
  assert.equal(strike(ate, N), true);
  assert.equal(strike(ate, N), true);
  const through = new Port(passed);
  assert.equal(strike(through, N), false);
  const serials = [...ate.sent, ...through.sent].map(s => s.serial);
  assert.equal(new Set(serials).size, 3);
  assert.deepEqual(ate.sent.map(s => s.key), [N, N]);
});

test('按键：别的键、别的序号的键盘消息不算数', () => {
  // 实体键盘上同时按了别的键；上一次迟到的同一个键的消息带着旧序号
  const port = new Port((key, serial) => [
    window(0x41, false, 0), window(key, false, serial - 1), window(key, true, serial - 1), input(0x41, true),
    ...eaten(key, serial),
  ]);
  assert.equal(strike(port, N), true);
});

test('按键：TSF 未收到按下即收到抬起(按下被其他程序截获)时抛出，不视为已处理', () => {
  const port = new Port((key, serial) => [input(key, true), window(key, true, serial)]);
  assert.throws(() => strike(port, N), /没有到输入法/);
});

test('按键：窗口不在前台、系统未接受按键时抛出；不在前台时不发键', () => {
  const away = new Port(eaten);
  away.isFocused = false;
  assert.throws(() => strike(away, N), /不在 Windows 前台/);
  assert.deepEqual(away.sent, []);
  const refused = new Port(eaten);
  refused.accepted = 0;
  assert.throws(() => strike(refused, N), /未接受/);
});

test('按键：修饰键按着时等它松开，一直按着就抛出、不发键', () => {
  const brief = new Port(eaten);
  brief.heldFor = 30;
  brief.step = 10;
  assert.equal(strike(brief, N), true);
  const stuck = new Port(eaten);
  stuck.heldFor = 5000;
  stuck.step = 10;
  assert.throws(() => strike(stuck, N), /处于按下状态/);
  assert.deepEqual(stuck.sent, []);
});

test('按键：超时未收到时抛出；TSF 报告抬起但窗口未收到抬起消息也视为未完成', () => {
  const port = new Port(() => []);
  port.step = 50;
  assert.throws(() => strike(port, N), /没有回到输入窗口/);
  assert.equal(port.sent.length, 1);
  assert.ok(port.clock >= 1000 && port.clock < 1200);
  const traced = new Port(key => [input(key, false), input(key, true)]);
  traced.step = 50;
  assert.throws(() => strike(traced, N), /没有回到输入窗口/);
});
