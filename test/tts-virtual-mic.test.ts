import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller } from '@konkon-lab/foxpanel-sdk';
import { PCM, PLAY } from '../components/tts/src/channels.ts';
import ttsPlugin from '../components/tts/src/main.ts';
import { LEAD_MS, micFeed } from '../components/tts/src/mic-feed.ts';
import { loadMain } from './component-context.ts';
import { fakeClock } from './fake-clock.ts';
import { fakeRemote } from './remote-helpers.ts';
import { ServedRelay } from './served-relay.ts';

const CALLER: Caller = { component: 'yanuo.ime', where: 'process' };
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

interface Mic {
  index: number;
  name: string;
  ready: boolean;
  capturing: boolean | null;
}

const mic = (ready: boolean, index = 0): Mic => ({ index, name: 'CABLE Output', ready, capturing: null });

// 在测试上下文里加载语音合成组件的主进程部分(设置 output 为 virtualMic，选用 a.tts)：合成服务可用与否用 synth 给，
// 虚拟麦克风的状态用 mics 给(按宿主的方式调用回调)；对虚拟麦克风的调用记在 mic 里(一块采样只记字节数)，begin 的结果由 accept 给；
// 媒体页部分发来的消息用 pcm 送；组件对 output 的登记数是 open，发送用 send
async function mount(t: TestContext, mics?: Mic[]) {
  const { remote, set } = fakeRemote();
  const relay = new ServedRelay('yanuo.tts');
  const micWatchers = new Set<(state: { mics: Mic[] }) => void>();
  const pcmListeners: ((data: unknown) => void)[] = [];
  let state: { mics: Mic[] } | null = mics ? { mics } : null;
  const m = {
    bus: [] as unknown[],                    // 发到播放频道的
    logs: [] as string[],
    mic: [] as unknown[][],
    accept: (_clip: number): boolean | Promise<boolean> => true,
    get open() { return relay.open.length; },
    synth: (on: boolean): void => { if (on) set('a.tts', {}); else set(null); },
    mics: (next: Mic[]): void => {
      state = { mics: next };
      for (const fn of [...micWatchers]) fn(state);
    },
    send: (spoken: string): boolean => {
      if (relay.open.length === 0) return false;
      void relay.call('output', CALLER, 'send', { text: 'x', spoken, notify: true });
      return true;
    },
    pcm: (data: unknown): void => { for (const fn of pcmListeners) fn(data); },
  };
  const { unload } = await loadMain(t, ttsPlugin, {
    id: 'yanuo.tts',
    config: { provider: 'a.tts', output: 'virtualMic' },
    bus: {
      send: (channel, data) => {
        assert.equal(channel, PLAY);
        m.bus.push(data);
      },
      on: (channel, fn) => {
        assert.equal(channel, PCM);
        pcmListeners.push(fn);
        return () => undefined;
      },
    },
    relay: {
      use: () => Object.assign(remote, {
        call: (_method: string, text: string) => Promise.resolve({ audio: new Uint8Array([text.length]), mime: 'audio/wav' }),
      }),
      serve: relay.serve,
    },
    virtualMic: {
      get state() { return state; },
      watch: fn => {
        micWatchers.add(fn);
        return () => { micWatchers.delete(fn); };
      },
      begin: (clip, to) => {
        m.mic.push(['begin', clip, to]);
        return Promise.resolve(m.accept(clip));
      },
      audio: (clip, pcm) => { m.mic.push(['audio', clip, pcm.length]); },
      end: clip => { m.mic.push(['end', clip]); },
      cancel: clip => { m.mic.push(['cancel', clip]); },
    },
    log: text => { m.logs.push(text); },
  }, { owned: relay.owned });
  return Object.assign(m, { unload });
}

// 日志里去掉合成耗时的那几行
const plain = (logs: string[]): string[] => logs.filter(l => !/ synthesized /.test(l));

test('语音合成送进虚拟麦克风：合成服务可用且编号 0 的虚拟麦克风能送声音时才登记，不能送时撤销并记一行，能送了重新登记', async t => {
  const tts = await mount(t);
  // 核心尚未告知虚拟麦克风的状态：不登记，不记虚拟麦克风的日志
  tts.synth(true);
  assert.deepEqual([tts.open, tts.logs], [0, ['using a.tts']]);
  // 没有虚拟麦克风、编号 0 的不能送、能送的不是编号 0：都不登记，只记一行
  tts.mics([]);
  tts.mics([mic(false)]);
  tts.mics([mic(false), mic(true, 1)]);
  assert.deepEqual([tts.open, tts.send('hi'), tts.logs], [0, false, ['using a.tts', 'virtual microphone is not ready']]);

  tts.mics([mic(true)]);
  tts.mics([mic(true)]);
  assert.deepEqual([tts.open, tts.logs.length], [1, 2]);
  tts.mics([mic(false)]);
  assert.deepEqual([tts.open, tts.logs.at(-1), tts.logs.length], [0, 'virtual microphone is not ready', 3]);
  tts.mics([mic(true)]);
  assert.deepEqual([tts.open, tts.logs.length], [1, 3]);

  // 合成服务不可用时撤销，之后虚拟麦克风的变化不登记；合成服务恢复时按虚拟麦克风当时的情况登记
  tts.synth(false);
  tts.mics([mic(false)]);
  tts.mics([mic(true)]);
  assert.deepEqual([tts.open, tts.logs.slice(3)], [0, ['a.tts stopped']]);
  tts.synth(true);
  assert.equal(tts.open, 1);
});

test('语音合成送进虚拟麦克风：加载时虚拟麦克风已能送声音则合成服务可用时立即登记', async t => {
  const tts = await mount(t, [mic(true)]);
  assert.equal(tts.open, 0);
  tts.synth(true);
  assert.deepEqual([tts.open, tts.logs], [1, ['using a.tts']]);
});

test('语音合成送进虚拟麦克风：句子从 1 编号交给媒体页部分；第一块到时开始一段，各块按序送进编号 0 的虚拟麦克风，最后一块之后结束', async t => {
  const tts = await mount(t, [mic(true)]);
  tts.synth(true);
  tts.send('one');
  tts.send('three');
  await settle();
  assert.deepEqual(tts.bus, [
    { seq: 1, audio: new Uint8Array([3]), mime: 'audio/wav' },
    { seq: 2, audio: new Uint8Array([5]), mime: 'audio/wav' },
  ]);
  assert.deepEqual(tts.mic, []);

  // begin 的结果到之前后面的块已经到了：仍按序送
  let accept: (ok: boolean) => void = () => undefined;
  tts.accept = () => new Promise<boolean>(resolve => { accept = resolve; });
  tts.pcm({ seq: 1, index: 0, last: false, pcm: new Uint8Array(48000) });
  tts.pcm({ seq: 1, index: 1, last: true, pcm: new Uint8Array(10).buffer });
  await settle();
  assert.deepEqual(tts.mic, [['begin', 1, 0]]);
  accept(true);
  tts.accept = () => true;
  tts.pcm({ seq: 2, index: 0, last: true, pcm: new Uint8Array(2) });
  await settle();
  assert.deepEqual(tts.mic, [
    ['begin', 1, 0], ['audio', 1, 48000], ['audio', 1, 10], ['end', 1],
    ['begin', 2, 0], ['audio', 2, 2], ['end', 2],
  ]);
  // 送完的句子之后到的块不处理
  tts.pcm({ seq: 1, index: 2, last: true, pcm: new Uint8Array(2) });
  await settle();
  assert.equal(tts.mic.length, 7);
  assert.deepEqual(plain(tts.logs), ['using a.tts']);
});

test('语音合成送进虚拟麦克风：虚拟麦克风没收下的句子记一行，余下的块不送，也不改在播放设备上播；后面的句子照常', async t => {
  const tts = await mount(t, [mic(true)]);
  tts.synth(true);
  tts.send('a');
  tts.send('b');
  await settle();
  tts.accept = clip => clip !== 1;
  tts.pcm({ seq: 1, index: 0, last: false, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 1, index: 1, last: true, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 2, index: 0, last: true, pcm: new Uint8Array(4) });
  await settle();
  assert.deepEqual(tts.mic, [['begin', 1, 0], ['begin', 2, 0], ['audio', 2, 4], ['end', 2]]);
  assert.deepEqual(plain(tts.logs), ['using a.tts', 'sentence 1 dropped: the virtual microphone did not take it']);
  assert.equal(tts.bus.length, 2);
});

test('语音合成送进虚拟麦克风：解码失败的句子不送；没在等的编号、格式不对的消息不处理', async t => {
  const tts = await mount(t, [mic(true)]);
  tts.synth(true);
  tts.send('a');
  await settle();
  const chunk = { seq: 1, index: 0, last: true, pcm: new Uint8Array(4) };
  for (const bad of [undefined, null, 'pcm', new Uint8Array(4), { ...chunk, seq: 2 }, { ...chunk, seq: 0 }, { ...chunk, seq: 1.5 }, { ...chunk, seq: '1' }]) tts.pcm(bad);
  await settle();
  assert.deepEqual(tts.mic, []);
  tts.pcm({ seq: 1, failed: true });
  tts.pcm(chunk);
  await settle();
  assert.deepEqual([tts.mic, plain(tts.logs)], [[], ['using a.tts']]);
});

test('语音合成送进虚拟麦克风：块的序号对不上或采样不合格时这一句作废并记一行，已开始的那一段取消', async t => {
  const tts = await mount(t, [mic(true)]);
  tts.synth(true);
  for (const text of ['a', 'b', 'c', 'd', 'e', 'f']) tts.send(text);
  await settle();
  // 第 1 句：序号跳了，已开始的一段取消，后面的块不处理
  tts.pcm({ seq: 1, index: 0, last: false, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 1, index: 2, last: false, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 1, index: 1, last: true, pcm: new Uint8Array(4) });
  // 第 2 到 6 句：第一块不是序号 0、last 不是布尔值、字节数是奇数、超过一块的上限、不是二进制数据
  tts.pcm({ seq: 2, index: 1, last: true, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 3, index: 0, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 4, index: 0, last: true, pcm: new Uint8Array(3) });
  tts.pcm({ seq: 5, index: 0, last: true, pcm: new Uint8Array(48002) });
  tts.pcm({ seq: 6, index: 0, last: true, pcm: [0, 0] });
  await settle();
  assert.deepEqual(tts.mic, [['begin', 1, 0], ['audio', 1, 4], ['cancel', 1]]);
  assert.deepEqual(plain(tts.logs), [
    'using a.tts',
    'sentence 1 dropped: chunks out of order',
    'sentence 2 dropped: chunks out of order',
    'sentence 3 dropped: not PCM',
    'sentence 4 dropped: not PCM',
    'sentence 5 dropped: not PCM',
    'sentence 6 dropped: not PCM',
  ]);
});

test('语音合成送进虚拟麦克风：后一句的块到时，前面收不齐的句子不等：已开始的那一段结束并记一行，后一句照常送', async t => {
  const tts = await mount(t, [mic(true)]);
  tts.synth(true);
  for (const text of ['a', 'b', 'c', 'd', 'e']) tts.send(text);
  await settle();
  // 第 1 句只到了第 0 块，第 2 句整句到了
  tts.pcm({ seq: 1, index: 0, last: false, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 2, index: 0, last: false, pcm: new Uint8Array(6) });
  tts.pcm({ seq: 2, index: 1, last: true, pcm: new Uint8Array(2) });
  await settle();
  assert.deepEqual(tts.mic, [
    ['begin', 1, 0], ['audio', 1, 4], ['end', 1],
    ['begin', 2, 0], ['audio', 2, 6], ['audio', 2, 2], ['end', 2],
  ]);
  // 第 1 句迟到的块不处理
  tts.pcm({ seq: 1, index: 1, last: true, pcm: new Uint8Array(4) });
  await settle();
  assert.equal(tts.mic.length, 7);
  // 第 3 句一块都没到、第 4 句到了一块：第 5 句解码失败的消息到时都不等
  tts.pcm({ seq: 4, index: 0, last: false, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 5, failed: true });
  await settle();
  assert.deepEqual(tts.mic.slice(7), [['begin', 4, 0], ['audio', 4, 4], ['end', 4]]);
  assert.deepEqual(plain(tts.logs), [
    'using a.tts',
    'sentence 1 ended early: the rest of it did not arrive',
    'sentence 3 dropped: no samples arrived',
    'sentence 4 ended early: the rest of it did not arrive',
  ]);
});

test('语音合成送进虚拟麦克风：组件卸载后，等待虚拟麦克风答复的一段和排队中的块均不送入，登记撤销，不记日志', async t => {
  const tts = await mount(t, [mic(true)]);
  tts.synth(true);
  tts.send('one');
  await settle();
  let accept: (ok: boolean) => void = () => undefined;
  tts.accept = () => new Promise<boolean>(resolve => { accept = resolve; });
  tts.pcm({ seq: 1, index: 0, last: false, pcm: new Uint8Array(4) });
  tts.pcm({ seq: 1, index: 1, last: true, pcm: new Uint8Array(4) });
  await settle();
  const logged = tts.logs.length;
  await tts.unload();
  accept(true);
  tts.pcm({ seq: 1, index: 2, last: true, pcm: new Uint8Array(4) });
  await settle();
  assert.deepEqual([tts.mic, tts.open, tts.logs.length], [[['begin', 1, 0]], 0, logged]);
});

const CHUNK_MS = 500;   // 48000 字节的一块的时长(毫秒)

// 送采样的那一层连接到假的虚拟麦克风，时间由 elapse 推进；每次 audio 记录交出之前超前实际时间的毫秒数(leads)
function paced(t: TestContext) {
  const clock = fakeClock(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = {
    calls: [] as unknown[][],
    leads: [] as number[],
    logs: [] as string[],
    // 时间经过 ms 毫秒：每次推进一块的时长，到时的块均处理完再继续
    elapse: async (ms: number): Promise<void> => {
      for (let left = ms; left > 0; left -= CHUNK_MS) {
        const step = Math.min(left, CHUNK_MS);
        clock.now += step;
        t.mock.timers.tick(step);
        await settle();
      }
    },
  };
  let first: number | null = null;   // 第一块交出的时刻
  let handed = 0;                    // 交出的声音的时长(毫秒)
  const feed = micFeed({
    begin: clip => {
      p.calls.push(['begin', clip]);
      return Promise.resolve(true);
    },
    audio: (clip, pcm) => {
      first ??= clock.now;
      p.leads.push(handed - (clock.now - first));
      handed += pcm.length / 48000 * CHUNK_MS;
      p.calls.push(['audio', clip, pcm.length]);
    },
    end: clip => { p.calls.push(['end', clip]); },
    cancel: clip => { p.calls.push(['cancel', clip]); },
  }, text => { p.logs.push(text); });
  return { p, feed };
}

test('语音合成送进虚拟麦克风：一次到齐的 300 块(150 秒)按序全部交出，交出的声音比实际时间超前不超过上限；放完之后到的块立即交出', async t => {
  const { p, feed } = paced(t);
  const CHUNKS = 300;
  feed.expect(1);
  for (let index = 0; index < CHUNKS; index++) feed.receive({ seq: 1, index, last: index === CHUNKS - 1, pcm: new Uint8Array(48000) });
  // 块排着等交出的句子不受等待句数上限的影响
  for (let seq = 2; seq <= 40; seq++) feed.expect(seq);
  await settle();
  // 前 299 块(149.5 秒)的超前量降到上限时交出最后一块
  await p.elapse(149_500 - LEAD_MS - CHUNK_MS);
  assert.equal(p.leads.length, CHUNKS - 1);
  await p.elapse(CHUNK_MS);
  assert.deepEqual(p.calls, [['begin', 1], ...Array.from({ length: CHUNKS }, () => ['audio', 1, 48000]), ['end', 1]]);
  assert.equal(Math.max(...p.leads), LEAD_MS);
  assert.deepEqual(p.logs, []);

  // 交出的声音按实际时间放完之后：下一句不等
  await p.elapse(2 * LEAD_MS);
  for (let index = 0; index < 20; index++) feed.receive({ seq: 40, index, last: index === 19, pcm: new Uint8Array(48000) });
  await settle();
  assert.deepEqual([p.calls.length, p.calls.at(-1)], [CHUNKS + 2 + 22, ['end', 40]]);
  // 一条消息都没发回的句子只留最近 32 句(第 9 到 40 句)；第 40 句的块到时第 9 到 39 句不等了，各记一行
  assert.deepEqual([p.logs.length, p.logs[0], p.logs.at(-1)], [31, 'sentence 9 dropped: no samples arrived', 'sentence 39 dropped: no samples arrived']);
});

test('语音合成送进虚拟麦克风：虚拟麦克风不能送声音时在等的句子作废并记一行，排着的块不交出也不等；之后的句子照常，节拍从头算', async t => {
  const { p, feed } = paced(t);
  feed.expect(1);
  feed.expect(2);
  for (let index = 0; index < 60; index++) feed.receive({ seq: 1, index, last: index === 59, pcm: new Uint8Array(48000) });
  feed.lost();
  await settle();
  assert.deepEqual([p.calls, p.logs], [[], ['2 sentence(s) dropped: the virtual microphone stopped']]);
  feed.lost();
  assert.equal(p.logs.length, 1, '没有在等的句子时不记');
  feed.expect(3);
  for (let index = 0; index < 2; index++) feed.receive({ seq: 3, index, last: index === 1, pcm: new Uint8Array(48000) });
  await settle();
  assert.deepEqual(p.calls, [['begin', 3], ['audio', 3, 48000], ['audio', 3, 48000], ['end', 3]]);
});

test('语音合成送进虚拟麦克风：关掉之后排着的块不交出，之后到的消息不处理', async t => {
  const { p, feed } = paced(t);
  feed.expect(1);
  for (let index = 0; index < 60; index++) feed.receive({ seq: 1, index, last: index === 59, pcm: new Uint8Array(48000) });
  feed.close();
  feed.receive({ seq: 1, index: 60, last: true, pcm: new Uint8Array(2) });
  await settle();
  await p.elapse(2 * LEAD_MS);
  assert.deepEqual(p.calls, []);
});
