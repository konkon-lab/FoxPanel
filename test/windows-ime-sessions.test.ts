import test from 'node:test';
import assert from 'node:assert/strict';
import type { KeyboardEngineUpdate } from '@konkon-lab/foxpanel-sdk';
import { resolveMethods, type InputMethod } from '../components/windows-ime/src/methods.ts';
import { inputSessions, type InputSessions, type SessionInput } from '../components/windows-ime/src/sessions.ts';
import type { InputSnapshot } from '../components/windows-ime/src/tsf.ts';

// 假的输入上下文：字母键进入输入串，其他键不处理
class Input implements SessionInput {
  isFocused = false;
  grants = true;                 // start 时给不给前台
  broken: Error | undefined;     // 按键、读状态时抛出它
  composition = '';
  commit = '';
  pressed: number[] = [];
  cancelled = 0;
  closed = false;

  get focused(): boolean { return this.isFocused; }

  start(): boolean {
    this.isFocused = this.grants;
    return this.grants;
  }

  press(key: number): boolean {
    if (this.broken) throw this.broken;
    this.pressed.push(key);
    if (key < 0x41 || key > 0x5a) return false;
    this.composition += String.fromCharCode(key).toLowerCase();
    return true;
  }

  read(): InputSnapshot {
    if (this.broken) throw this.broken;
    const commit = this.commit;
    this.commit = '';
    return { composition: this.composition, compositionCaret: this.composition.length, candidates: [], commit };
  }

  cancel(): void {
    this.cancelled++;
    this.composition = '';
  }

  close(): void {
    this.closed = true;
    this.isFocused = false;
  }
}

const [SOGOU, PINYIN] = resolveMethods([
  { name: '搜狗拼音输入法', locale: 'zh-CN', profile: { language: 0x0804, service: 'e7ea138e-69f8-11d7-a6ea-00065b844310', profile: 'e7ea138f-69f8-11d7-a6ea-00065b844311' } },
  { name: '另一种输入法', locale: 'zh-CN', profile: { language: 0x0804, service: '11111111-2222-3333-4444-555555555555', profile: '66666666-7777-8888-9999-aaaaaaaaaaaa' } },
], true) as [InputMethod, InputMethod];

function setup(): { sessions: InputSessions; opened: Input[]; updates: KeyboardEngineUpdate[]; warnings: string[]; tick: () => void; polling: () => boolean } {
  const opened: Input[] = [];
  const updates: KeyboardEngineUpdate[] = [];
  const warnings: string[] = [];
  let run: (() => void) | undefined;
  const sessions = inputSessions([SOGOU, PINYIN], {
    open() {
      const input = new Input();
      opened.push(input);
      return input;
    },
    click: { foreground: () => 1n, leftDown: () => false },
    publish: update => updates.push(update),
    warn: text => warnings.push(text),
    every(fn) {
      run = fn;
      return () => { run = undefined; };
    },
  });
  return { sessions, opened, updates, warnings, tick: () => run?.(), polling: () => run !== undefined };
}

test('会话：第一个键开会话并取前台，之后的键用同一个；输入法未处理的键 handled 为假，序号只增', async () => {
  const { sessions, opened, updates, polling } = setup();
  const first = await sessions.key(SOGOU.id, 'KeyN');
  const second = await sessions.key(SOGOU.id, 'KeyI');
  const third = await sessions.key(SOGOU.id, 'Digit1');
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0]!.pressed, [0x4e, 0x49, 0x31]);
  assert.deepEqual([first.composition, first.handled, second.composition, second.handled, third.handled], ['n', true, 'ni', true, false]);
  assert.ok(first.revision < second.revision && second.revision < third.revision);
  assert.equal(polling(), true);
  assert.deepEqual(updates, []);
  assert.throws(() => sessions.key('nothing', 'KeyN'), /没有 nothing/);
});

test('会话：按键出错时结束会话，调用按失败回，键盘侧经 update 清空；下一个键新建会话', async () => {
  const { sessions, opened, updates, polling } = setup();
  const before = await sessions.key(SOGOU.id, 'KeyN');
  opened[0]!.broken = new Error('按键没有到输入法');
  await assert.rejects(async () => sessions.key(SOGOU.id, 'KeyI'), /没有到输入法/);
  assert.equal(opened[0]!.closed, true);
  assert.equal(polling(), false);
  assert.equal(updates.length, 1);
  const update = updates[0]!;
  assert.deepEqual([update.input, update.composition, update.handled, update.candidates], [SOGOU.id, '', true, []]);
  assert.ok(update.revision > before.revision);
  assert.equal((await sessions.key(SOGOU.id, 'KeyN')).composition, 'n');
  assert.equal(opened.length, 2);
});

test('会话：无法获得前台时调用失败、会话结束；换一种输入法时结束前一个', async () => {
  const refused = setup();
  refused.sessions.end();
  const origin = Input.prototype.start;
  Input.prototype.start = function () { return false; };
  try {
    await assert.rejects(async () => refused.sessions.key(SOGOU.id, 'KeyN'), /未授予输入焦点/);
  } finally {
    Input.prototype.start = origin;
  }
  assert.equal(refused.opened[0]!.closed, true);
  assert.deepEqual(refused.opened[0]!.pressed, []);

  const { sessions, opened } = setup();
  await sessions.key(SOGOU.id, 'KeyN');
  await sessions.key(PINYIN.id, 'KeyA');
  assert.equal(opened.length, 2);
  assert.equal(opened[0]!.closed, true);
  assert.deepEqual(opened[1]!.pressed, [0x41]);
});

test('会话：按间隔处理时输入法自己变了的发一份 update，没变不发；失焦、出错时结束会话并清空', async () => {
  const { sessions, opened, updates, warnings, tick, polling } = setup();
  await sessions.key(SOGOU.id, 'KeyN');
  tick();
  assert.equal(updates.length, 0);
  opened[0]!.composition = 'ni';
  tick();
  tick();
  assert.deepEqual(updates.map(u => [u.input, u.composition, u.commit, u.handled]), [[SOGOU.id, 'ni', '', true]]);
  // 上屏的文字只在一份 update 里
  opened[0]!.composition = '';
  opened[0]!.commit = '你';
  tick();
  tick();
  tick();
  assert.deepEqual(updates.map(u => u.commit).filter(Boolean), ['你']);
  const settled = updates.length;
  tick();
  assert.equal(updates.length, settled);
  opened[0]!.isFocused = false;
  tick();
  assert.equal(opened[0]!.closed, true);
  assert.equal(polling(), false);
  assert.equal(updates.length, settled + 1);
  assert.deepEqual(warnings, []);

  await sessions.key(SOGOU.id, 'KeyN');
  opened[1]!.broken = new Error('回调出错');
  tick();
  assert.equal(opened[1]!.closed, true);
  assert.deepEqual(warnings, ['input session: 回调出错']);
  assert.equal(updates.length, settled + 2);
  assert.ok(updates.at(-1)!.revision > updates.at(-2)!.revision);
});

test('会话：取消时清掉输入串、会话保留；已失去焦点或属于其他输入法的会话立即结束；reset 结束会话', async () => {
  const { sessions, opened } = setup();
  await sessions.key(SOGOU.id, 'KeyN');
  const cancelled = await sessions.cancel(SOGOU.id);
  assert.deepEqual([cancelled.composition, cancelled.handled, opened[0]!.cancelled, opened[0]!.closed], ['', true, 1, false]);
  opened[0]!.isFocused = false;
  await sessions.cancel(SOGOU.id);
  assert.deepEqual([opened[0]!.cancelled, opened[0]!.closed], [1, true]);

  await sessions.key(SOGOU.id, 'KeyN');
  await sessions.cancel(PINYIN.id);
  assert.deepEqual([opened[1]!.cancelled, opened[1]!.closed], [0, true]);

  await sessions.key(SOGOU.id, 'KeyN');
  await sessions.reset();
  assert.equal(opened[2]!.closed, true);
  // 没有会话时选词、续取回空的
  assert.equal((await sessions.select(SOGOU.id, 1)).composition, '');
  assert.deepEqual(await sessions.candidateSlice(SOGOU.id, 1, 10), { items: [], next: null });
});
