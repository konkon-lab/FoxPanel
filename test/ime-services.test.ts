import test from 'node:test';
import assert from 'node:assert/strict';
import type { Caller } from '@konkon-lab/foxpanel-sdk';
import { PROCESS_ONLY, processOnly } from '../components/_shared/caller.ts';
import { serveDictation, serveOutput, serveTranslation } from '../components/_shared/ime-services.ts';
import { serveSynthesizer } from '../components/_shared/speech.ts';
import { loadServing } from './served-relay.ts';

const CALLER: Caller = { component: 'yanuo.ime', where: 'process' };
const TTS: Caller = { component: 'yanuo.tts', where: 'process' };   // 调用合成服务的是语音合成组件
// 不是主进程组件的调用者：键盘面板的页面、媒体页面
const PAGES: Caller[] = [{ component: 'yanuo.shell-classic', where: 'panel' }, { component: '', where: 'media' }];

test('发送目标：登记成 output，状态里是它能做的事；收到的语句经收窄后交给实现，格式错误的舍弃', async t => {
  const got: string[] = [];
  const full = await loadServing(t, ctx => serveOutput(ctx, {
    live: true,
    send: p => { got.push(`send ${p.text}|${p.spoken}|${p.notify}`); },
    typing: on => { got.push(`typing ${on}`); },
    clear: () => { got.push('clear'); },
  }));
  assert.deepEqual([full.open, full.published], [['output'], [['output', { live: true, typing: true, clear: true }]]]);
  await full.call('output', CALLER, 'send', { text: 'a', spoken: 'b', notify: true, more: 1 });
  await full.call('output', CALLER, 'send', { text: 'a', spoken: 'b', notify: 'yes' });
  for (const bad of ['a', null, { text: 'a' }, { text: 1, spoken: 'b' }]) await full.call('output', CALLER, 'send', bad);
  await full.call('output', CALLER, 'typing', true);
  await full.call('output', CALLER, 'typing', 'yes');
  await full.call('output', CALLER, 'clear');
  assert.deepEqual(got, ['send a|b|true', 'send a|b|false', 'typing true', 'typing false', 'clear']);

  // 仅支持发送的实现：状态中其余两项为 false，调用时不报错
  const plain = await loadServing(t, ctx => serveOutput(ctx, { send: () => undefined }));
  assert.deepEqual(plain.published, [['output', { live: false, typing: false, clear: false }]]);
  await plain.call('output', CALLER, 'typing', true);
  await plain.call('output', CALLER, 'clear');
});

test('语音输入：登记成 dictation 并发布状态；开始、停止交给实现；登记转为待命时调用 standby，生效时不变', async t => {
  const got: string[] = [];
  const r = await loadServing(t, ctx => serveDictation(ctx, { start: () => { got.push('start'); }, stop: () => { got.push('stop'); }, standby: () => { got.push('standby'); } }));
  assert.deepEqual([r.open, r.published], [['dictation'], [['dictation', {}]]]);
  r.activate('dictation');
  await r.call('dictation', CALLER, 'start');
  await r.call('dictation', CALLER, 'stop');
  assert.deepEqual(got, ['start', 'stop']);
  r.activate('dictation', false);
  assert.deepEqual(got, ['start', 'stop', 'standby']);
  r.activate('dictation');
  r.activate('dictation', false);
  assert.deepEqual(got, ['start', 'stop', 'standby', 'standby']);
});

test('语音输入：未提供 standby 时，登记转为待命时调用 stop；实现为带状态的对象时方法仍可正常调用', async t => {
  const got: string[] = [];
  const r = await loadServing(t, ctx => serveDictation(ctx, { start: () => { got.push('start'); }, stop: () => { got.push('stop'); } }));
  r.activate('dictation');
  await r.call('dictation', CALLER, 'start');
  r.activate('dictation', false);
  assert.deepEqual(got, ['start', 'stop']);

  // 方法里用 this 的实现
  const dictation = {
    log: [] as string[],
    start(): void { this.log.push('start'); },
    stop(): void { this.log.push('stop'); },
    standby(): void { this.log.push('standby'); },
  };
  const own = await loadServing(t, ctx => serveDictation(ctx, dictation));
  own.activate('dictation');
  await own.call('dictation', CALLER, 'start');
  await own.call('dictation', CALLER, 'stop');
  own.activate('dictation', false);
  assert.deepEqual(dictation.log, ['start', 'stop', 'standby']);
});

test('翻译：登记成 translation 并发布状态；文字交给翻译函数，结果和错误原样给调用方；不是文字的调用失败', async t => {
  const r = await loadServing(t, ctx => serveTranslation(ctx, text => (text === 'boom' ? Promise.reject(new Error('no key')) : `<${text}>`)));
  assert.deepEqual([r.open, r.published], [['translation'], [['translation', {}]]]);
  assert.equal(await r.call('translation', CALLER, 'translate', 'hi'), '<hi>');
  await assert.rejects(r.call('translation', CALLER, 'translate', 'boom'), /no key/);
  await assert.rejects(r.call('translation', CALLER, 'translate', 5), /参数无效/);
});

test('合成服务：登记成 synthesizer 并发布状态；文字交给合成函数，结果原样给调用方；不是文字的调用失败', async t => {
  const audio = { audio: new Uint8Array([1, 2]), mime: 'audio/mpeg' };
  const r = await loadServing(t, ctx => serveSynthesizer(ctx, text => (text === 'boom' ? Promise.reject(new Error('no key')) : Promise.resolve(audio))));
  assert.deepEqual([r.open, r.published], [['synthesizer'], [['synthesizer', {}]]]);
  assert.equal(await r.call('synthesizer', TTS, 'synthesize', 'hi'), audio);
  await assert.rejects(r.call('synthesizer', TTS, 'synthesize', 'boom'), /no key/);
  await assert.rejects(r.call('synthesizer', TTS, 'synthesize', 5), /参数无效/);
});

test('仅接受主进程组件调用的实现：每个方法均加上判断，主进程组件的调用去掉调用者后转交；面板、画布、媒体页面的调用按给定方式忽略或抛出异常', () => {
  const got: unknown[][] = [];
  const methods = {
    first: (...args: unknown[]) => { got.push(['first', ...args]); return 1; },
    second: (...args: unknown[]) => { got.push(['second', ...args]); return 2; },
  };
  const ignoring = processOnly(methods, 'ignore');
  const refusing = processOnly(methods, 'refuse');
  // 画布页面不算主进程组件，即使组件 id 和主进程组件相同
  for (const page of [...PAGES, { ...CALLER, where: 'canvas' } satisfies Caller]) {
    for (const name of ['first', 'second'] as const) {
      assert.equal(ignoring[name](page, 'x'), undefined);
      assert.throws(() => refusing[name](page, 'x'), { message: PROCESS_ONLY });
    }
  }
  assert.deepEqual(got, []);
  assert.deepEqual([ignoring.first(CALLER, 'x', 5), refusing.second(CALLER)], [1, 2]);
  assert.deepEqual(got, [['first', 'x', 5], ['second']]);
});

test('四个接口的提供侧仅接受主进程组件的调用：页面发出的发送、「正在输入」、清除、开始、停止不执行，翻译和合成返回失败', async t => {
  const got: string[] = [];
  const note = (what: string) => (): void => { got.push(what); };
  const r = await loadServing(t, ctx => {
    serveOutput(ctx, { send: note('send'), typing: note('typing'), clear: note('clear') });
    serveDictation(ctx, { start: note('start'), stop: note('stop') });
    serveTranslation(ctx, text => { got.push('translate'); return text; });
    serveSynthesizer(ctx, () => { got.push('synthesize'); return Promise.resolve({ audio: new Uint8Array(1), mime: 'audio/wav' }); });
  });

  for (const page of PAGES) {
    assert.equal(await r.call('output', page, 'send', { text: 'a', spoken: 'a', notify: true }), undefined);
    assert.equal(await r.call('output', page, 'typing', true), undefined);
    assert.equal(await r.call('output', page, 'clear'), undefined);
    assert.equal(await r.call('dictation', page, 'start'), undefined);
    assert.equal(await r.call('dictation', page, 'stop'), undefined);
    await assert.rejects(r.call('translation', page, 'translate', 'hi'), /仅接受主进程组件的调用/);
    await assert.rejects(r.call('synthesizer', page, 'synthesize', 'hi'), /仅接受主进程组件的调用/);
  }
  assert.deepEqual(got, []);

  // 同样的调用由主进程组件发出时正常执行
  await r.call('output', CALLER, 'send', { text: 'a', spoken: 'a', notify: true });
  await r.call('dictation', CALLER, 'start');
  await r.call('translation', CALLER, 'translate', 'hi');
  await r.call('synthesizer', TTS, 'synthesize', 'hi');
  assert.deepEqual(got, ['send', 'start', 'translate', 'synthesize']);
});
