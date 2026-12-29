import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller } from '@konkon-lab/foxpanel-sdk';
import { NOT_LISTENING, serveRecognizer, type Hearing, type Listening } from '../components/_shared/recognition.ts';
import { ASR, FRAME_BYTES, mountRecognizer } from './recognizer-helpers.ts';

// 不是主进程组件的调用者：键盘面板的页面、媒体页面
const PAGES: Caller[] = [{ component: 'yanuo.shell-classic', where: 'panel' }, { component: '', where: 'media' }];
const EMPTY = { audio: true, seq: 0, session: 0, text: '', final: false, failed: 0, done: 0 };

// 以 serveRecognizer 登记的组件，实现会记录每次调用：每次 listen 记为 takes 中的一项(交结果用的 hearing、本次收到的 audio / end / cancel)；
// script 在 listen 返回前获得 hearing(第二个参数是第几次 listen，从 1 起)，返回 Listening 时用它的
async function rig(t: TestContext, script?: (hearing: Hearing, nth: number) => Listening | undefined) {
  const takes: { hearing: Hearing; got: string[] }[] = [];
  const r = await mountRecognizer(t, {
    apply(ctx) {
      serveRecognizer(ctx, hearing => {
        const got: string[] = [];
        takes.push({ hearing, got });
        return script?.(hearing, takes.length) ?? {
          audio: pcm => { got.push(`audio ${pcm.byteLength}`); },
          end: () => { got.push('end'); },
          cancel: () => { got.push('cancel'); },
        };
      });
    },
  });
  return Object.assign(r, { takes, take: (nth: number) => takes[nth - 1]! });
}

test('识别服务：登记成 recognizer，先发布一份没有结果、要音频的状态；经过 begin、audio、end 一轮后，音频交给本次识别的实现，结果附带序号和编号发布', async t => {
  const r = await rig(t);
  assert.deepEqual(r.states, [EMPTY]);
  r.audio(7);
  r.end(7);
  assert.equal(r.takes.length, 0);

  r.begin(7);
  assert.equal(r.takes.length, 1);
  r.audio(7);
  // 视图仅取其自身范围；非二进制数据予以丢弃
  r.audio(7, new Uint8Array(new ArrayBuffer(FRAME_BYTES * 3), FRAME_BYTES, 100));
  r.audio(7, 'not audio');
  r.audio(7, [1, 2, 3]);
  // 编号不属于本次识别的予以丢弃
  r.audio(6);
  r.audio(8);
  r.end(8);
  assert.deepEqual(r.take(1).got, [`audio ${FRAME_BYTES}`, 'audio 100']);

  r.take(1).hearing.text('你', false);
  r.take(1).hearing.text('你好。', true);
  r.end(7);
  r.end(7);
  r.audio(7);
  assert.deepEqual(r.take(1).got, [`audio ${FRAME_BYTES}`, 'audio 100', 'end']);
  assert.deepEqual(r.states.slice(1), [
    { audio: true, seq: 1, session: 7, text: '你', final: false, failed: 0, done: 0 },
    { audio: true, seq: 2, session: 7, text: '你好。', final: true, failed: 0, done: 0 },
    // end 没有返回 promise：结果视为已出完，只写一次
    { audio: true, seq: 2, session: 7, text: '你好。', final: true, failed: 0, done: 7 },
  ]);
  assert.deepEqual(r.logs, []);
});

test('识别服务：仅接受主进程组件的调用，页面发出的 begin、audio、end、cancel 均予丢弃；编号不是安全正整数的同样丢弃', async t => {
  const r = await rig(t);
  for (const page of PAGES) r.call('begin', page, 1);
  for (const bad of [0, -1, 1.5, '1', null, undefined, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) r.call('begin', ASR, bad);
  assert.deepEqual([r.takes.length, r.states], [0, [EMPTY]]);

  r.begin(1);
  for (const page of PAGES) {
    r.call('begin', page, 2);
    r.call('audio', page, 1, new ArrayBuffer(FRAME_BYTES));
    r.call('cancel', page, 1);
    r.call('end', page, 1);
  }
  for (const bad of [0, 1.5, '1', '2', null]) {
    r.call('begin', ASR, bad);
    r.call('audio', ASR, bad, new ArrayBuffer(FRAME_BYTES));
    r.call('cancel', ASR, bad);
    r.call('end', ASR, bad);
  }
  // 正在接收音频的识别未被这些 begin 替换
  assert.deepEqual([r.takes.length, r.take(1).got, r.states], [1, [], [EMPTY]]);
  r.audio(1);
  assert.deepEqual(r.take(1).got, [`audio ${FRAME_BYTES}`]);
  // 没被取消：结果照常发布
  r.take(1).hearing.text('好', true);
  assert.deepEqual(r.results(), [[1, 1, '好', true]]);
});

test('识别服务：end 后立即开始下一次识别，前一次的结果仍以其编号发布，按产生先后排列；序号跨次递增', async t => {
  const r = await rig(t);
  r.begin(1);
  r.audio(1);
  r.end(1);
  r.begin(2);
  r.audio(2);
  assert.deepEqual([r.take(1).got, r.take(2).got], [[`audio ${FRAME_BYTES}`, 'end'], [`audio ${FRAME_BYTES}`]]);

  r.take(2).hearing.text('第二次的半句', false);
  r.take(1).hearing.text('第一次', true);
  r.take(2).hearing.text('第二次', true);
  r.end(2);
  r.begin(3);
  r.take(1).hearing.text('第一次的又一段', true);
  r.take(3).hearing.text('第三次', false);
  assert.deepEqual(r.results(), [
    [1, 2, '第二次的半句', false],
    [2, 1, '第一次', true],
    [3, 2, '第二次', true],
    [4, 1, '第一次的又一段', true],
    [5, 3, '第三次', false],
  ]);
  // 等结果的各次没有被取消
  assert.deepEqual([r.take(1).got.includes('cancel'), r.take(2).got.includes('cancel')], [false, false]);
});

test('识别服务：未 end 即开始下一次时，前一次被取消、结果和 failed 均不发布，不提高作废编号的上限', async t => {
  const r = await rig(t);
  r.begin(1);
  r.end(1);
  r.begin(2);
  r.audio(2);
  r.begin(3);
  assert.deepEqual([r.take(1).got, r.take(2).got, r.take(3).got], [['end'], [`audio ${FRAME_BYTES}`, 'cancel'], []]);
  r.audio(2);
  r.end(2);
  r.take(2).hearing.text('第二次', true);
  r.take(2).hearing.failed();
  assert.deepEqual(r.states, [EMPTY, { ...EMPTY, done: 1 }]);
  // 已经 end 的第 1 次不动，照常发布
  r.take(1).hearing.text('第一次', true);
  r.take(3).hearing.text('第三次', true);
  assert.deepEqual(r.results(), [[1, 1, '第一次', true], [2, 3, '第三次', true]]);
  assert.deepEqual(r.take(2).got, [`audio ${FRAME_BYTES}`, 'cancel']);
  assert.equal(r.failed(), 0);
});

test('识别服务：cancel(2) 之后第 1、2 次迟到的结果和 failed 都不发布；收音频的那一次被告知取消，已经 end 的不告知', async t => {
  const r = await rig(t);
  r.begin(1);
  r.end(1);
  r.begin(2);
  r.cancel(2);
  assert.deepEqual([r.take(1).got, r.take(2).got], [['end'], ['cancel']]);
  r.audio(2);
  r.end(2);
  r.take(1).hearing.text('第一次', true);
  r.take(2).hearing.text('第二次', true);
  r.take(1).hearing.failed();
  r.take(2).hearing.failed();
  assert.deepEqual(r.states, [EMPTY, { ...EMPTY, done: 1 }]);
  assert.deepEqual([r.take(1).got, r.take(2).got], [['end'], ['cancel']]);

  // 之后的一次照常
  r.begin(3);
  r.take(3).hearing.text('第三次', true);
  assert.deepEqual(r.results(), [[1, 3, '第三次', true]]);

  // 只取消前面的：cancel(3) 时第 4 次还在收音频，不动它
  r.end(3);
  r.begin(4);
  r.cancel(3);
  r.take(3).hearing.text('第三次迟到的', true);
  r.take(4).hearing.text('第四次', false);
  assert.deepEqual([r.take(4).got, r.results().slice(1)], [[], [[2, 4, '第四次', false]]]);
});

test('识别服务：作废编号的上限只升不降——cancel(2) 之后再 cancel(1)，等结果的第 2 次迟到的结果仍不发布；编号等于上限的那一次 failed() 也不发布', async t => {
  const r = await rig(t);
  r.begin(1);
  r.end(1);
  r.begin(2);
  r.end(2);
  r.cancel(2);
  r.cancel(1);
  r.take(2).hearing.text('第二次迟到的', true);
  r.take(1).hearing.text('第一次迟到的', true);
  // 两次在取消之前已经 end：done 各写过一次
  const ended = [EMPTY, { ...EMPTY, done: 1 }, { ...EMPTY, done: 2 }];
  assert.deepEqual(r.states, ended);
  r.take(2).hearing.failed();
  r.take(2).hearing.text('第二次再迟到的', true);
  r.take(1).hearing.failed();
  assert.deepEqual(r.states, ended);
  // 两次都已经 end：不告知取消
  assert.deepEqual([r.take(1).got, r.take(2).got], [['end'], ['end']]);

  // 隔着一次：cancel(5) 之后 cancel(3)，等结果的第 4 次仍不发布，第 6 次照常
  r.begin(4);
  r.end(4);
  r.begin(5);
  r.cancel(5);
  r.cancel(3);
  r.take(3).hearing.text('第四次迟到的', true);
  r.take(3).hearing.failed();
  assert.deepEqual(r.states, [...ended, { ...EMPTY, done: 4 }]);
  r.begin(6);
  r.take(5).hearing.text('第六次', true);
  assert.deepEqual([r.results(), r.failed()], [[[1, 6, '第六次', true]], 0]);
});

test('识别服务：cancel 的编号大于最近一次 begin 时取为该次编号，之后的 begin 照常；尚未 begin 时 cancel 不提高上限', async t => {
  const r = await rig(t);
  r.cancel(999);
  r.begin(5);
  assert.deepEqual([r.takes.length, r.failed()], [1, 0]);
  r.cancel(Number.MAX_SAFE_INTEGER);
  assert.deepEqual(r.take(1).got, ['cancel']);
  r.take(1).hearing.text('第五次', true);
  r.begin(6);
  r.take(2).hearing.text('第六次', true);
  assert.deepEqual([r.takes.length, r.results(), r.failed(), r.logs], [2, [[1, 6, '第六次', true]], 0, []]);
});

test('识别服务：begin 的编号不大于作废编号的上限时不开始，发布 failed 并记录警告；此时正在接收音频的识别仍被取消', async t => {
  const r = await rig(t);
  r.begin(10);
  r.take(1).hearing.text('十', true);
  r.cancel(10);
  r.begin(10);
  assert.deepEqual([r.takes.length, r.states.at(-1)], [1, { audio: true, seq: 1, session: 10, text: '十', final: true, failed: 10, done: 0 }]);
  r.begin(4);
  assert.deepEqual([r.takes.length, r.failed()], [1, 4]);
  assert.deepEqual(r.logs, [
    'warn begin 10 ignored: sessions up to 10 were cancelled',
    'warn begin 4 ignored: sessions up to 10 were cancelled',
  ]);
  r.audio(4);
  r.end(4);

  r.begin(11);
  r.begin(9);
  assert.deepEqual([r.takes.length, r.take(2).got, r.failed()], [2, ['cancel'], 9]);
  r.take(2).hearing.text('十一', true);
  assert.equal(r.results().length, 1);
  // 没开始的 begin 不算最近一次：cancel 夹到第 11 次
  r.cancel(50);
  r.begin(11);
  assert.deepEqual([r.takes.length, r.failed()], [2, 11]);
  r.begin(12);
  assert.deepEqual([r.takes.length, r.failed()], [3, 11]);
});

test('识别服务：listen 里同步调 failed()——发布 failed，返回的 Listening 不留，之后的 audio、end、cancel 都不交给它', async t => {
  const dead: string[] = [];
  const r = await rig(t, (hearing, nth) => {
    if (nth !== 1) return undefined;
    hearing.failed();
    return { audio: () => { dead.push('audio'); }, end: () => { dead.push('end'); }, cancel: () => { dead.push('cancel'); } };
  });
  r.begin(1);
  assert.deepEqual(r.states, [EMPTY, { ...EMPTY, failed: 1 }]);
  r.audio(1);
  r.end(1);
  r.cancel(1);
  r.take(1).hearing.text('迟到的', true);
  r.take(1).hearing.failed();
  await r.unload();
  assert.deepEqual([dead, r.states.length], [[], 2]);

  // 用现成的空 Listening 也一样；下一次照常
  const idle = await rig(t, (hearing, nth) => {
    if (nth !== 1) return undefined;
    hearing.failed();
    return NOT_LISTENING;
  });
  idle.begin(1);
  idle.begin(2);
  idle.audio(2);
  idle.take(2).hearing.text('第二次', true);
  assert.deepEqual([idle.take(2).got, idle.states.at(-1)], [[`audio ${FRAME_BYTES}`], { audio: true, seq: 1, session: 2, text: '第二次', final: true, failed: 1, done: 0 }]);
});

test('识别服务：收音频途中 failed()——状态里别的字段保持，这一次的音频和结果到此为止，实现不被告知取消；等结果时 failed() 也发布', async t => {
  const r = await rig(t);
  r.begin(1);
  r.take(1).hearing.text('半句', false);
  r.audio(1);
  r.take(1).hearing.failed();
  r.take(1).hearing.failed();
  assert.deepEqual(r.states.slice(1), [
    { audio: true, seq: 1, session: 1, text: '半句', final: false, failed: 0, done: 0 },
    { audio: true, seq: 1, session: 1, text: '半句', final: false, failed: 1, done: 0 },
  ]);
  r.audio(1);
  r.end(1);
  r.cancel(1);
  r.take(1).hearing.text('迟到的', true);
  assert.deepEqual([r.take(1).got, r.states.length], [[`audio ${FRAME_BYTES}`], 3]);

  r.begin(2);
  r.end(2);
  r.take(2).hearing.failed();
  r.take(2).hearing.text('迟到的', true);
  assert.deepEqual(r.states.at(-1), { audio: true, seq: 1, session: 1, text: '半句', final: false, failed: 2, done: 2 });
  assert.equal(r.states.length, 5);
});

test('识别服务：listen 抛出异常视为无法开始——记错误、发布 failed，下一次照常', async t => {
  const r = await rig(t, (_hearing, nth) => {
    if (nth === 1) throw new Error('no model');
    return undefined;
  });
  r.begin(1);
  r.audio(1);
  assert.deepEqual([r.failed(), r.logs], [1, ['error cannot start recognizing: no model']]);
  r.begin(2);
  r.take(2).hearing.text('好', true);
  assert.deepEqual(r.results(), [[1, 2, '好', true]]);
});

test('识别服务：去掉首尾空白后是空的结果不发布，序号不动；有内容的原样发布', async t => {
  const r = await rig(t);
  r.begin(1);
  r.take(1).hearing.text('', false);
  r.take(1).hearing.text('  \n', true);
  r.take(1).hearing.text(' 你好 ', true);
  r.take(1).hearing.text('', true);
  r.take(1).hearing.text('再见', true);
  assert.deepEqual(r.results(), [[1, 1, ' 你好 ', true], [2, 1, '再见', true]]);
});

test('识别服务：登记转为待命时取消正在接收音频的识别，之后的结果不发布；已 end 的照常发布，重新生效后可再次开始', async t => {
  const r = await rig(t);
  r.active(true);
  r.begin(1);
  r.end(1);
  r.begin(2);
  r.audio(2);
  r.active(false);
  assert.deepEqual([r.take(1).got, r.take(2).got], [['end'], [`audio ${FRAME_BYTES}`, 'cancel']]);
  r.audio(2);
  r.end(2);
  r.take(2).hearing.text('迟到的', true);
  r.take(1).hearing.text('说完的', true);
  assert.deepEqual([r.take(2).got.length, r.results()], [2, [[1, 1, '说完的', true]]]);

  r.active(true);
  r.begin(3);
  r.take(3).hearing.text('你好', true);
  assert.deepEqual(r.results().at(-1), [2, 3, '你好', true]);
  assert.deepEqual(r.logs, []);
});

// 每次的 end 均返回 promise 的实现：finish、fail 使第 nth 次的 promise 完成、失败
async function asyncRig(t: TestContext) {
  const works: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const got: string[][] = [];
  const r = await rig(t, (_hearing, nth) => {
    const calls: string[] = [];
    got.push(calls);
    const work = new Promise<void>((resolve, reject) => { works.push({ resolve, reject }); });
    return {
      audio: () => undefined,
      end: () => { calls.push('end'); return work; },
      cancel: () => { calls.push(`cancel ${nth}`); },
    };
  });
  const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
  return Object.assign(r, {
    got,
    finish: (nth: number): Promise<void> => { works[nth - 1]!.resolve(); return settle(); },
    fail: (nth: number, message: string): Promise<void> => { works[nth - 1]!.reject(new Error(message)); return settle(); },
  });
}

test('识别服务：end 返回的 promise 完成之前，取消和组件卸载仍告知该次；完成之后不再告知', async t => {
  const r = await asyncRig(t);
  r.active(true);
  for (const session of [1, 2, 3]) {
    r.begin(session);
    r.end(session);
  }
  // 之后的 begin、登记转为待命不影响等待结果的各次
  r.begin(4);
  r.active(false);
  assert.deepEqual(r.got, [['end'], ['end'], ['end'], ['cancel 4']]);

  await r.finish(1);
  r.cancel(2);
  r.cancel(2);
  assert.deepEqual(r.got, [['end'], ['end', 'cancel 2'], ['end'], ['cancel 4']]);
  r.take(2).hearing.text('取消的一次', true);
  r.take(3).hearing.text('第三次', true);
  assert.deepEqual(r.results(), [[1, 3, '第三次', true]]);

  await r.unload();
  assert.deepEqual(r.got[2], ['end', 'cancel 3']);
  r.take(3).hearing.text('卸载之后的', true);
  assert.equal(r.results().length, 1);
});

test('识别服务：end 返回的 promise 完成时才写 done，结果在它之前发布；取消的和失败的各次不写', async t => {
  const r = await asyncRig(t);
  r.begin(1);
  r.end(1);
  r.take(1).hearing.text('停下之后的一句', true);
  assert.equal(r.states.at(-1)?.done, 0);
  await r.finish(1);
  assert.deepEqual(r.states.at(-1), { audio: true, seq: 1, session: 1, text: '停下之后的一句', final: true, failed: 0, done: 1 });

  r.begin(2);
  r.end(2);
  r.cancel(2);
  await r.finish(2);
  r.begin(3);
  r.end(3);
  await r.fail(3, 'lost');
  assert.deepEqual([r.states.at(-1)?.done, r.failed()], [1, 3]);
});

test('识别服务：end 返回的 promise 失败时记错误并发布 failed；已取消的一次不记', async t => {
  const r = await asyncRig(t);
  r.begin(1);
  r.end(1);
  await r.fail(1, 'connection lost');
  assert.deepEqual([r.failed(), r.logs], [1, ['error cannot finish recognizing: connection lost']]);
  r.begin(2);
  r.end(2);
  r.cancel(2);
  await r.fail(2, 'aborted');
  assert.deepEqual([r.failed(), r.logs.length], [1, 1]);
});

test('识别服务：实现在 end 中自行停止、返回的 promise 随后失败时，仅发布 failed，不另记错误，之后的取消不告知', async t => {
  const got: string[] = [];
  const r = await rig(t, hearing => ({
    audio: () => undefined,
    end: () => {
      hearing.failed();
      return Promise.reject(new Error('stopped'));
    },
    cancel: () => { got.push('cancel'); },
  }));
  r.begin(1);
  r.end(1);
  r.cancel(1);
  await new Promise(resolve => setImmediate(resolve));   // 未处理的失败会使测试进程报错
  assert.deepEqual([r.failed(), r.logs, got], [1, [], []]);
});

test('识别服务：组件卸载时取消正在接收音频的识别；已 end 或未在接收音频的不受影响', async t => {
  const r = await rig(t);
  r.begin(1);
  r.end(1);
  r.begin(2);
  r.audio(2);
  await r.unload();
  assert.deepEqual([r.take(1).got, r.take(2).got], [['end'], [`audio ${FRAME_BYTES}`, 'cancel']]);
  r.take(2).hearing.text('迟到的', true);
  assert.deepEqual(r.states, [EMPTY, { ...EMPTY, done: 1 }]);

  const idle = await rig(t);
  idle.begin(1);
  idle.end(1);
  await idle.unload();
  assert.deepEqual(idle.take(1).got, ['end']);
});
