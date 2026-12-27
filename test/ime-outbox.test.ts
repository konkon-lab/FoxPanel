import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { KeyboardSettings, OutputPayload } from '@konkon-lab/foxpanel-sdk';
import { Outbox } from '../components/ime/src/outbox.ts';
import { DEFAULT_KEYBOARD } from '../components/ime/src/settings.ts';

// 等待挂起的 promise 回调执行完毕
const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

interface Rig {
  box: Outbox;
  env: { text: string; settings: KeyboardSettings; live: boolean; canType: boolean; translate: (text: string) => Promise<string> };
  sent: { payload: OutputPayload; live: boolean }[];
  typing: boolean[];
  logs: string[];
}

// 使用模拟定时器；默认包含接收实时内容、可显示「正在输入」的输出
function rig(t: TestContext, settings: Partial<KeyboardSettings> = {}): Rig {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const env: Rig['env'] = { text: '', settings: { ...DEFAULT_KEYBOARD, ...settings }, live: true, canType: true, translate: text => Promise.resolve(text) };
  const sent: Rig['sent'] = [];
  const typing: boolean[] = [];
  const logs: string[] = [];
  const box = new Outbox({
    settings: () => env.settings,
    text: () => env.text,
    output: (payload, live) => { sent.push({ payload, live }); },
    hasLive: () => env.live,
    hasTyping: () => env.canType,
    typing: on => { typing.push(on); },
    translate: text => env.translate(text),
    log: text => { logs.push(text); },
  });
  return { box, env, sent, typing, logs };
}

// 改输入框的文字并通知
function setText(r: Rig, text: string): void {
  r.env.text = text;
  r.box.textChanged();
}

test('自动送出：文字停下 1.5 秒后送一次实时内容，中途再变就重新计时', async t => {
  const r = rig(t, { autoSend: true });
  setText(r, 'he');
  t.mock.timers.tick(1000);
  setText(r, 'hello');
  t.mock.timers.tick(1499);
  await flush();
  assert.deepEqual(r.sent, []);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(r.sent, [{ payload: { text: 'hello', spoken: 'hello', notify: true }, live: true }]);
  // 文字不变时不重复送
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(r.sent.length, 1);
});

test('自动送出：清空后再打出同一句会再送；空文字、没开开关、没有收实时内容的输出时不送', async t => {
  const r = rig(t, { autoSend: true });
  setText(r, 'hello');
  t.mock.timers.tick(1500);
  await flush();
  setText(r, '');
  t.mock.timers.tick(1500);
  await flush();
  assert.equal(r.sent.length, 1);
  setText(r, 'hello');
  t.mock.timers.tick(1500);
  await flush();
  assert.equal(r.sent.length, 2);

  r.env.live = false;
  setText(r, 'a');
  t.mock.timers.tick(1500);
  r.env.live = true;
  r.env.settings = { ...r.env.settings, autoSend: false };
  setText(r, 'b');
  t.mock.timers.tick(1500);
  await flush();
  assert.equal(r.sent.length, 2);
  // 计时中关掉开关：到时不送
  r.env.settings = { ...r.env.settings, autoSend: true };
  setText(r, 'c');
  r.env.settings = { ...r.env.settings, autoSend: false };
  t.mock.timers.tick(1500);
  await flush();
  assert.equal(r.sent.length, 2);
});

test('自动送出：同一句只送一次——文字没变的编辑、改了又回到同一句、值没变的开关都不重发', async t => {
  const r = rig(t, { autoSend: true });
  // 等待达到自动送出的时长，返回截至此时已送出的文字
  const rested = async (): Promise<string[]> => {
    t.mock.timers.tick(1500);
    await flush();
    return r.sent.map(s => s.payload.text);
  };
  setText(r, 'a');
  assert.deepEqual(await rested(), ['a']);
  // 光标移动、边界上的退格 / Delete：文字没变
  r.box.textChanged();
  assert.deepEqual(await rested(), ['a']);
  setText(r, 'ab');
  t.mock.timers.tick(500);
  setText(r, 'a');
  assert.deepEqual(await rested(), ['a']);
  r.box.settingsChanged({ autoSend: true });
  assert.deepEqual(await rested(), ['a']);
  // 停在另一句上照常送，之后回到前一句也送
  setText(r, 'ab');
  assert.deepEqual(await rested(), ['a', 'ab']);
  setText(r, 'a');
  assert.deepEqual(await rested(), ['a', 'ab', 'a']);
  assert.ok(r.sent.every(s => s.live && s.payload.notify));
});

test('自动送出：手动发送后留在输入框里的同一句，再编辑时不重发', async t => {
  const r = rig(t, { autoSend: true });
  setText(r, 'hi');
  t.mock.timers.tick(1500);
  await flush();
  r.box.send('hi');
  await flush();
  r.box.textChanged();
  t.mock.timers.tick(1500);
  await flush();
  assert.deepEqual(r.sent.map(s => s.live), [true, false]);
});

test('自动送出：翻译返回时未发出的不计为已送出；同一句有两次等待翻译时只发送一次', async t => {
  const r = rig(t, { autoSend: true });
  const waiting: ((spoken: string) => void)[] = [];
  r.env.translate = () => new Promise(resolve => { waiting.push(resolve); });
  setText(r, 'a');
  t.mock.timers.tick(1500);
  setText(r, 'ab');
  waiting.shift()?.('A');
  await flush();
  assert.deepEqual(r.sent, []);
  setText(r, 'a');
  t.mock.timers.tick(1500);
  // 翻译还没回来时做了文字没变的编辑，又等到了时间
  r.box.textChanged();
  t.mock.timers.tick(1500);
  assert.equal(waiting.length, 1);
  waiting.shift()?.('A');
  await flush();
  assert.deepEqual(r.sent, [{ payload: { text: 'a', spoken: 'A', notify: true }, live: true }]);
});

test('自动送出：打开开关时输入框里已有的文字也计时送出', async t => {
  const r = rig(t);
  setText(r, 'hi');
  r.env.settings = { ...r.env.settings, autoSend: true };
  r.box.settingsChanged({ autoSend: true });
  t.mock.timers.tick(1500);
  await flush();
  assert.equal(r.sent[0]?.payload.text, 'hi');
});

test('实时内容：翻译回来时输入框已经变了就不发', async t => {
  const r = rig(t, { autoSend: true });
  let translated = (_text: string): void => undefined;
  r.env.translate = () => new Promise(resolve => { translated = resolve; });
  setText(r, 'hello');
  t.mock.timers.tick(1500);
  r.env.text = 'hello!';
  translated('你好');
  await flush();
  assert.deepEqual(r.sent, []);
});

test('PIN：开启时立即显示一次，之后每 2 秒重发；输入框为空时不发送，关闭后停止', async t => {
  const r = rig(t);
  r.env.text = 'pin';
  r.env.settings = { ...r.env.settings, pinMessage: true };
  r.box.settingsChanged({ pinMessage: true });
  await flush();
  assert.deepEqual(r.sent, [{ payload: { text: 'pin', spoken: 'pin', notify: false }, live: true }]);
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(r.sent.length, 2);
  r.env.text = '  ';
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(r.sent.length, 2);
  r.env.text = 'pin';
  r.env.settings = { ...r.env.settings, pinMessage: false };
  r.box.settingsChanged({ pinMessage: false });
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(r.sent.length, 2);
});

test('PIN：设置中已开启时创建后即开始，与 rime 无关', async t => {
  const r = rig(t, { pinMessage: true });
  r.env.text = 'pin';
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(r.sent.length, 1);
  r.box.stop();
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(r.sent.length, 1);
});

test('正在输入：打字时显示，6 秒内无输入则取消；关闭提示时立即取消；无可显示的输出时不发送', t => {
  const r = rig(t);
  r.box.typed();
  t.mock.timers.tick(5000);
  r.box.typed();
  t.mock.timers.tick(5999);
  assert.deepEqual(r.typing, [true, true]);
  t.mock.timers.tick(1);
  assert.deepEqual(r.typing, [true, true, false]);

  // 没有显示着时关闭提示：不通知
  const set = (showTyping: boolean): void => {
    r.env.settings = { ...r.env.settings, showTyping };
    r.box.settingsChanged({ showTyping });
  };
  set(false);
  r.box.typed();
  assert.equal(r.typing.length, 3);
  // 正在显示时关闭提示：立即取消，到时限后不重复取消
  set(true);
  r.box.typed();
  set(false);
  assert.deepEqual(r.typing.slice(3), [true, false]);
  t.mock.timers.tick(6000);
  set(true);
  r.env.canType = false;
  r.box.typed();
  assert.equal(r.typing.length, 5);
});

test('发送：发给全部开着的输出，带译文；翻译失败用原文，再次发送同一句时重新翻译', async t => {
  const r = rig(t);
  r.env.translate = text => Promise.resolve(`<${text}>`);
  r.box.send(' hi ');
  await flush();
  r.box.send('');
  await flush();
  assert.deepEqual(r.sent, [
    { payload: { text: 'hi', spoken: '<hi>', notify: true }, live: false },
    { payload: { text: '', spoken: '', notify: true }, live: false },
  ]);

  r.env.translate = () => Promise.reject(new Error('no key'));
  r.box.send('bad');
  await flush();
  r.box.send('bad');
  await flush();
  // 翻译恢复后，失败过的一句带译文
  r.env.translate = text => Promise.resolve(`<${text}>`);
  r.box.send('bad');
  await flush();
  assert.deepEqual(r.sent.slice(2).map(s => s.payload.spoken), ['bad', 'bad', '<bad>']);
  assert.deepEqual(r.logs, ['translate failed: no key', 'translate failed: no key']);
});

test('连续手动发送时并行翻译，译文提前返回或翻译失败均按发送顺序输出', async t => {
  const r = rig(t);
  const asked: string[] = [];
  let finish = (_text: string): void => undefined;
  r.env.translate = text => {
    asked.push(text);
    if (text === 'a') return new Promise(resolve => { finish = resolve; });
    if (text === 'b') return Promise.resolve('B');
    return Promise.reject(new Error('timeout'));
  };
  r.box.send('a');
  r.box.send('b');
  r.box.send('c');
  r.box.send('');
  await flush();
  assert.deepEqual(asked, ['a', 'b', 'c']);
  assert.equal(r.sent.length, 0);
  finish('A');
  await flush();
  assert.deepEqual(r.sent.map(s => s.payload.spoken), ['A', 'B', 'c', '']);
});

test('PIN 和自动送出：同一段文字翻译失败后只试一次；文字变化或手动发送之后重新翻译', async t => {
  const r = rig(t, { pinMessage: true, autoSend: true });
  const asked: string[] = [];
  let works = false;
  r.env.translate = text => {
    asked.push(text);
    return works ? Promise.resolve(`<${text}>`) : Promise.reject(new Error('timeout'));
  };
  // 经过 ms 毫秒，返回这段时间内请求翻译的文字和送出的译文
  const pass = async (ms: number): Promise<[string[], string[]]> => {
    asked.length = r.sent.length = 0;
    t.mock.timers.tick(ms);
    await flush();
    return [[...asked], r.sent.map(s => s.payload.spoken)];
  };
  setText(r, 'a');
  assert.deepEqual(await pass(1500), [['a'], ['a']]);
  assert.deepEqual(await pass(4000), [[], ['a', 'a']]);
  assert.deepEqual(r.logs, ['translate failed: timeout']);
  // 文字未变的编辑不清除记录
  r.box.textChanged();
  assert.deepEqual(await pass(2000), [[], ['a']]);

  // 换成另一段再换回来：重新翻译
  setText(r, 'ab');
  setText(r, 'a');
  assert.deepEqual(await pass(2000), [['a'], ['a']]);
  assert.deepEqual(await pass(2000), [[], ['a']]);

  // 手动发送同一段成功后，实时内容同样带译文
  works = true;
  r.box.send('a');
  await flush();
  assert.equal(r.sent.at(-1)?.payload.spoken, '<a>');
  assert.deepEqual(await pass(2000), [['a'], ['<a>']]);
  r.box.stop();
});

test('PIN 和自动送出：同一段文字等待翻译期间只请求一次，返回后只发送一次，含自动送出时带提示音；失败时只记一次', async t => {
  const r = rig(t, { autoSend: true });
  const waiting: { text: string; done: (spoken: string) => void; fail: (e: Error) => void }[] = [];
  r.env.translate = text => new Promise((done, fail) => { waiting.push({ text, done, fail }); });
  const pin = (pinMessage: boolean): void => {
    r.env.settings = { ...r.env.settings, pinMessage };
    r.box.settingsChanged({ pinMessage });
  };
  // 自动送出等待翻译时打开 PIN，其间 PIN 到时三次
  setText(r, 'a');
  t.mock.timers.tick(1500);
  pin(true);
  t.mock.timers.tick(6000);
  assert.deepEqual(waiting.map(w => w.text), ['a']);
  waiting.shift()?.done('A');
  await flush();
  assert.deepEqual(r.sent, [{ payload: { text: 'a', spoken: 'A', notify: true }, live: true }]);

  // PIN 等待翻译时自动送出到时；其间换成另一段再换回来，仍并入等待中的一次
  pin(false);
  setText(r, 'b');
  pin(true);
  setText(r, 'bc');
  setText(r, 'b');
  t.mock.timers.tick(1500);
  assert.deepEqual(waiting.map(w => w.text), ['b']);
  waiting.shift()?.fail(new Error('timeout'));
  await flush();
  assert.deepEqual(r.sent.slice(1), [{ payload: { text: 'b', spoken: 'b', notify: true }, live: true }]);
  assert.deepEqual(r.logs, ['translate failed: timeout']);
  r.box.stop();
});

test('PIN：翻译失败时文字已变化的不计入：改回这段文字后重新翻译', async t => {
  const r = rig(t, { pinMessage: true });
  let fail = (_e: Error): void => undefined;
  r.env.translate = () => new Promise((_resolve, reject) => { fail = reject; });
  setText(r, 'a');
  t.mock.timers.tick(2000);
  setText(r, 'ab');
  fail(new Error('timeout'));
  await flush();
  assert.equal(r.sent.length, 0);
  setText(r, 'a');
  r.env.translate = text => Promise.resolve(`<${text}>`);
  t.mock.timers.tick(2000);
  await flush();
  assert.deepEqual(r.sent.map(s => s.payload.spoken), ['<a>']);
  r.box.stop();
});

test('翻译失败且错误没有文字：按原文发送；发送和实时内容交给输出后不等结果、不另记日志', async t => {
  const r = rig(t);
  r.env.translate = () => Promise.reject(new Error(''));
  r.box.send('hi');
  await flush();
  assert.deepEqual(r.sent, [{ payload: { text: 'hi', spoken: 'hi', notify: true }, live: false }]);
  assert.deepEqual(r.logs, ['translate failed: Error']);

  r.env.translate = text => Promise.resolve(text);
  r.box.send('one');
  await flush();
  setText(r, 'live');
  r.env.settings = { ...r.env.settings, pinMessage: true };
  r.box.settingsChanged({ pinMessage: true });
  await flush();
  assert.deepEqual(r.sent.slice(1).map(s => [s.payload.text, s.live]), [['one', false], ['live', true]]);
  assert.equal(r.logs.length, 1);
  r.box.stop();
});
