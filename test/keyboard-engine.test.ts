import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller, KeyboardEngineResult } from '@konkon-lab/foxpanel-sdk';
import { serveKeyboardEngine, type KeyboardEngine } from '../components/_shared/keyboard-engine.ts';
import { readEngineResult, readEngineState, readSlice } from '../components/ime/src/external.ts';
import { loadServing } from './served-relay.ts';

const CALLER: Caller = { component: 'yanuo.ime', where: 'process' };
// 不是主进程组件的调用者：键盘面板的页面、媒体页面
const PAGES: Caller[] = [{ component: 'yanuo.shell-classic', where: 'panel' }, { component: '', where: 'media' }];

const RESULT: KeyboardEngineResult = { revision: 1, handled: true, composition: 'ni', compositionCaret: 2, candidates: [{ index: 3, text: '你' }], next: 3, commit: '' };

// 登记一个记下收到的调用的引擎；call 由 caller 发起一次调用，activate 告知登记生效(为假：转为待命)
async function rig(t: TestContext) {
  const got: unknown[][] = [];
  const logs: string[] = [];
  const note = (method: string) => (...args: unknown[]): KeyboardEngineResult => {
    got.push([method, ...args]);
    return RESULT;
  };
  const engine: KeyboardEngine = {
    key: note('key'), select: note('select'), cancel: note('cancel'), reset: note('reset'),
    candidateSlice: (...args) => {
      got.push(['candidateSlice', ...args]);
      return { items: [], next: null };
    },
  };
  const relay = await loadServing(t, ctx => serveKeyboardEngine(ctx, engine), { log: text => { logs.push(text); } });
  return {
    relay, got, logs, engine,
    call: (caller: Caller, method: string, ...args: unknown[]): Promise<unknown> => relay.call('keyboard-engine', caller, method, ...args),
    activate: (on: boolean): void => relay.activate('keyboard-engine', on),
  };
}

test('外接输入引擎的提供侧：登记成 keyboard-engine；参数收窄后交给实现，结果原样给调用方', async t => {
  const r = await rig(t);
  assert.deepEqual(r.relay.open, ['keyboard-engine']);
  assert.equal(await r.call(CALLER, 'key', 'pinyin', 'KeyN'), RESULT);
  assert.equal(await r.call(CALLER, 'select', 'pinyin', 7), RESULT);
  assert.deepEqual(await r.call(CALLER, 'candidateSlice', 'pinyin', 7, 900), { items: [], next: null });
  assert.deepEqual(await r.call(CALLER, 'candidateSlice', 'pinyin', 7), { items: [], next: null });
  assert.equal(await r.call(CALLER, 'cancel', 'pinyin'), RESULT);
  assert.equal(await r.call(CALLER, 'reset'), RESULT);
  // 续取的个数：超过上限的按上限，不写是上限
  assert.deepEqual(r.got, [['key', 'pinyin', 'KeyN'], ['select', 'pinyin', 7], ['candidateSlice', 'pinyin', 7, 200], ['candidateSlice', 'pinyin', 7, 200], ['cancel', 'pinyin'], ['reset']]);
});

test('外接输入引擎的提供侧：页面发出的调用、格式错误的参数返回失败，不交给实现', async t => {
  const r = await rig(t);
  for (const page of PAGES) {
    await assert.rejects(r.call(page, 'key', 'pinyin', 'KeyN'), /仅接受主进程组件的调用/);
    await assert.rejects(r.call(page, 'select', 'pinyin', 0), /仅接受主进程组件的调用/);
    await assert.rejects(r.call(page, 'candidateSlice', 'pinyin', 0, 1), /仅接受主进程组件的调用/);
    await assert.rejects(r.call(page, 'cancel', 'pinyin'), /仅接受主进程组件的调用/);
    await assert.rejects(r.call(page, 'reset'), /仅接受主进程组件的调用/);
  }
  for (const input of [undefined, 5, '', 'Bad Id', 'a'.repeat(33)]) await assert.rejects(r.call(CALLER, 'key', input, 'KeyN'), /参数无效/);
  await assert.rejects(r.call(CALLER, 'key', 'pinyin', 'F1'), /参数无效/);
  for (const index of [-1, 1.5, '1', null]) await assert.rejects(r.call(CALLER, 'select', 'pinyin', index), /参数无效/);
  await assert.rejects(r.call(CALLER, 'candidateSlice', 'pinyin', null, 5), /参数无效/);
  await assert.rejects(r.call(CALLER, 'candidateSlice', 'pinyin', 3, 0), /参数无效/);
  await assert.rejects(r.call(CALLER, 'cancel'), /参数无效/);
  assert.deepEqual(r.got, []);
});

test('外接输入引擎的提供侧：登记转为待命时结束会话，恢复生效时不变；结束时出错记录一行日志', async t => {
  const r = await rig(t);
  r.activate(true);
  await Promise.resolve();
  assert.deepEqual(r.got, []);
  r.activate(false);
  await Promise.resolve();
  assert.deepEqual(r.got, [['reset']]);
  r.engine.reset = () => { throw new Error('busy'); };
  r.activate(true);
  r.activate(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(r.logs, ['keyboard-engine reset: busy']);
});

test('外接输入引擎的状态收窄：语言仅保留格式正确且 id 不重复的；自身产生的变化格式错误时视为无变化；非对象时为 null', () => {
  const pinyin = { id: 'pinyin', name: '拼音', short: '拼', lang: 'zh-Hans' };
  assert.equal(readEngineState(null), null);
  assert.equal(readEngineState('x'), null);
  assert.deepEqual(readEngineState({}), { inputs: [], update: null });
  assert.deepEqual(readEngineState({ inputs: 'x', update: 5 }), { inputs: [], update: null });
  const bad = [
    5, null, { ...pinyin, id: 'A' }, { ...pinyin, id: '' }, { ...pinyin, name: '' }, { ...pinyin, name: 'x'.repeat(81) },
    { ...pinyin, short: '' }, { ...pinyin, short: 'x'.repeat(9) }, { ...pinyin, lang: 'not a tag' }, { ...pinyin, lang: 5 },
  ];
  assert.deepEqual(readEngineState({ inputs: [...bad, { ...pinyin, extra: 1 }, { ...pinyin, name: '第二个' }], update: null }), { inputs: [pinyin], update: null });
  assert.deepEqual(readEngineState({ inputs: [pinyin], update: { ...RESULT, input: 'pinyin', extra: 1 } }), { inputs: [pinyin], update: { ...RESULT, input: 'pinyin' } });
  assert.deepEqual(readEngineState({ inputs: [pinyin], update: RESULT })?.update, null);
  assert.deepEqual(readEngineState({ inputs: [pinyin], update: { ...RESULT, input: 'Bad Id' } })?.update, null);
});

test('外接输入引擎的结果收窄：各项类型和范围均正确时才采用，格式错误的候选被舍弃', () => {
  assert.deepEqual(readEngineResult({ ...RESULT, extra: 1 }), RESULT);
  assert.deepEqual(readEngineResult({ ...RESULT, next: null, candidates: [{ index: 0, text: '你' }, { index: -1, text: 'x' }, { index: 1, text: '' }, { index: 2 }, 'x'] })?.candidates, [{ index: 0, text: '你' }]);
  const wrong: Record<string, unknown>[] = [
    { revision: -1 }, { revision: 1.5 }, { revision: '1' }, { handled: 1 }, { composition: 5 }, { compositionCaret: 3 }, { compositionCaret: -1 },
    { candidates: 'x' }, { candidates: Array.from({ length: 201 }, (_, index) => ({ index, text: 'x' })) }, { next: -1 }, { next: 'x' }, { next: undefined }, { commit: null },
  ];
  for (const patch of wrong) assert.equal(readEngineResult({ ...RESULT, ...patch }), null, JSON.stringify(patch));
  for (const raw of [null, undefined, 5, 'x', []]) assert.equal(readEngineResult(raw), null);
});

test('续取到的一段候选的收窄：候选是列表、位置是非负整数或 null 才用；续取位置未前进时视为已取完', () => {
  const raw = { items: [{ index: 4, text: '泥' }, { index: 'x', text: '坏' }], next: 4 };
  assert.deepEqual(readSlice(raw, 3), { items: [{ index: 4, text: '泥' }], next: 4 });
  assert.deepEqual(readSlice(raw, 4), { items: [{ index: 4, text: '泥' }], next: null });
  assert.deepEqual(readSlice({ items: [], next: null }, 3), { items: [], next: null });
  for (const wrong of [null, undefined, 'x', {}, { items: [] }, { items: 'x', next: null }, { items: [], next: -1 }, { items: [], next: 1.5 }]) assert.equal(readSlice(wrong, 3), null);
  assert.equal(readSlice({ items: Array.from({ length: 201 }, (_, index) => ({ index, text: 'x' })), next: null }, 3), null);
});
