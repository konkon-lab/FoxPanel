import test from 'node:test';
import assert from 'node:assert/strict';
import type { Caller, MainContext } from '@konkon-lab/foxpanel-sdk';
import { serveDictation, serveOutput, serveTranslation } from '../components/_shared/ime-services.ts';
import { serveSynthesizer } from '../components/_shared/speech.ts';

const CALLER: Caller = { component: 'yanuo.ime', where: 'process' };
// 不是主进程组件的调用者：键盘面板的页面、媒体页面
const PAGES: Caller[] = [{ component: 'yanuo.shell-classic', where: 'panel' }, { component: '', where: 'media' }];
type Impl = Record<string, (caller: Caller, ...args: unknown[]) => unknown>;

// 假的 ctx.relay：记下登记的名字、实现和发布的状态；active 给登记的生效没有换个值并叫回调
function fake(): { ctx: MainContext; name: string; impl: Impl; states: unknown[]; active(on: boolean): void } {
  const watchers: ((on: boolean) => void)[] = [];
  const r = {
    name: '',
    impl: {} as Impl,
    states: [] as unknown[],
    active: (on: boolean): void => { for (const fn of watchers) fn(on); },
    ctx: {
      relay: {
        serve: (name: string, impl: Impl) => {
          r.name = name;
          r.impl = impl;
          return {
            active: true,
            watch: (fn: (on: boolean) => void) => { watchers.push(fn); return () => undefined; },
            publish: (state: unknown) => { r.states.push(state); },
            close: () => undefined,
          };
        },
      },
    } as unknown as MainContext,
  };
  return r;
}

test('发送目标：登记成 output，状态里是它能做的事；收到的一句收窄后才交给实现，格式不对的丢掉', () => {
  const full = fake();
  const got: string[] = [];
  serveOutput(full.ctx, {
    live: true,
    send: p => { got.push(`send ${p.text}|${p.spoken}|${p.notify}`); },
    typing: on => { got.push(`typing ${on}`); },
    clear: () => { got.push('clear'); },
  });
  assert.deepEqual([full.name, full.states], ['output', [{ live: true, typing: true, clear: true }]]);
  full.impl['send']?.(CALLER, { text: 'a', spoken: 'b', notify: true, more: 1 });
  full.impl['send']?.(CALLER, { text: 'a', spoken: 'b', notify: 'yes' });
  for (const bad of ['a', null, { text: 'a' }, { text: 1, spoken: 'b' }]) full.impl['send']?.(CALLER, bad);
  full.impl['typing']?.(CALLER, true);
  full.impl['typing']?.(CALLER, 'yes');
  full.impl['clear']?.(CALLER);
  assert.deepEqual(got, ['send a|b|true', 'send a|b|false', 'typing true', 'typing false', 'clear']);

  // 只会发送的：状态里另外两项是 false，调了也不出错
  const plain = fake();
  serveOutput(plain.ctx, { send: () => undefined });
  assert.deepEqual(plain.states, [{ live: false, typing: false, clear: false }]);
  plain.impl['typing']?.(CALLER, true);
  plain.impl['clear']?.(CALLER);
});

test('语音输入：登记成 dictation 并发布状态；开始、停止交给实现；登记变成等着时调 standby，生效时不动', () => {
  const r = fake();
  const got: string[] = [];
  serveDictation(r.ctx, { start: () => { got.push('start'); }, stop: () => { got.push('stop'); }, standby: () => { got.push('standby'); } });
  assert.deepEqual([r.name, r.states], ['dictation', [{}]]);
  r.impl['start']?.(CALLER);
  r.impl['stop']?.(CALLER);
  r.active(true);
  assert.deepEqual(got, ['start', 'stop']);
  r.active(false);
  r.active(false);
  assert.deepEqual(got, ['start', 'stop', 'standby', 'standby']);
});

test('语音输入：没给 standby 的，登记变成等着时调 stop；实现是带状态的对象时方法照样调得到', () => {
  const r = fake();
  const got: string[] = [];
  serveDictation(r.ctx, { start: () => { got.push('start'); }, stop: () => { got.push('stop'); } });
  r.impl['start']?.(CALLER);
  r.active(true);
  r.active(false);
  assert.deepEqual(got, ['start', 'stop']);

  // 方法里用 this 的实现
  const own = fake();
  const dictation = {
    log: [] as string[],
    start(): void { this.log.push('start'); },
    stop(): void { this.log.push('stop'); },
    standby(): void { this.log.push('standby'); },
  };
  serveDictation(own.ctx, dictation);
  own.impl['start']?.(CALLER);
  own.impl['stop']?.(CALLER);
  own.active(false);
  assert.deepEqual(dictation.log, ['start', 'stop', 'standby']);
});

test('翻译：登记成 translation 并发布状态；文字交给翻译函数，结果和错误原样给调用方；不是文字的调用失败', async () => {
  const r = fake();
  serveTranslation(r.ctx, text => (text === 'boom' ? Promise.reject(new Error('no key')) : `<${text}>`));
  assert.deepEqual([r.name, r.states], ['translation', [{}]]);
  assert.equal(await r.impl['translate']?.(CALLER, 'hi'), '<hi>');
  await assert.rejects(async () => r.impl['translate']?.(CALLER, 'boom'), /no key/);
  assert.throws(() => r.impl['translate']?.(CALLER, 5), /参数不对/);
});

test('合成服务：登记成 synthesizer 并发布状态；文字交给合成函数，结果原样给调用方；不是文字的调用失败', async () => {
  const r = fake();
  const audio = { audio: new Uint8Array([1, 2]), mime: 'audio/mpeg' };
  serveSynthesizer(r.ctx, text => (text === 'boom' ? Promise.reject(new Error('no key')) : Promise.resolve(audio)));
  assert.deepEqual([r.name, r.states], ['synthesizer', [{}]]);
  assert.equal(await r.impl['synthesize']?.(CALLER, 'hi'), audio);
  await assert.rejects(async () => r.impl['synthesize']?.(CALLER, 'boom'), /no key/);
  assert.throws(() => r.impl['synthesize']?.(CALLER, 5), /参数不对/);
});

test('四个接口的提供侧只收主进程组件的调用：页面发的发送、「正在输入」、清除、开始、停止不做，翻译和合成按失败回', () => {
  const got: string[] = [];
  const note = (what: string) => (): void => { got.push(what); };
  const output = fake();
  serveOutput(output.ctx, { send: note('send'), typing: note('typing'), clear: note('clear') });
  const dictation = fake();
  serveDictation(dictation.ctx, { start: note('start'), stop: note('stop') });
  const translation = fake();
  serveTranslation(translation.ctx, text => { got.push('translate'); return text; });
  const synthesizer = fake();
  serveSynthesizer(synthesizer.ctx, () => { got.push('synthesize'); return Promise.resolve({ audio: new Uint8Array(1), mime: 'audio/wav' }); });

  for (const page of PAGES) {
    assert.equal(output.impl['send']?.(page, { text: 'a', spoken: 'a', notify: true }), undefined);
    assert.equal(output.impl['typing']?.(page, true), undefined);
    assert.equal(output.impl['clear']?.(page), undefined);
    assert.equal(dictation.impl['start']?.(page), undefined);
    assert.equal(dictation.impl['stop']?.(page), undefined);
    assert.throws(() => translation.impl['translate']?.(page, 'hi'), /只收主进程组件的调用/);
    assert.throws(() => synthesizer.impl['synthesize']?.(page, 'hi'), /只收主进程组件的调用/);
  }
  assert.deepEqual(got, []);

  // 同样的调用由主进程组件发来时照做
  output.impl['send']?.(CALLER, { text: 'a', spoken: 'a', notify: true });
  dictation.impl['start']?.(CALLER);
  translation.impl['translate']?.(CALLER, 'hi');
  void synthesizer.impl['synthesize']?.(CALLER, 'hi');
  assert.deepEqual(got, ['send', 'start', 'translate', 'synthesize']);
});
