import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { PCM, PLAY } from '../components/tts/src/channels.ts';
import ttsMedia from '../components/tts/src/media.ts';

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 假的 Audio：记下地址和设的播放设备，播完由测试触发
class FakeAudio {
  static all: FakeAudio[] = [];
  readonly url: string;
  sink = '';
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeAudio.all.push(this);
  }

  setSinkId(id: string): Promise<void> {
    this.sink = id;
    return Promise.resolve();
  }

  play(): Promise<void> {
    return Promise.resolve();
  }
}

// 假的解码结果：采样数和各采样的值(48 kHz)
interface Decoded {
  length: number;
  samples: Float32Array;
}

// 解码的假结果：音频的第一个字节是 0 时解不了；别的按 sounds 里登记的给，没登记的是第一个字节那么多个值为 0.5 的采样。
// 解码中的各次记在 pending 里，由测试放行(hold 为真时)
const FakeDecoder = {
  sounds: new Map<number, Decoded>(),
  hold: false,
  pending: [] as (() => void)[],
  decoded: [] as number[],   // 各次解码的第一个字节，按开始的先后
};

// 页面里不该建的 AudioContext：建了就算失败
class NoAudioContext {
  constructor() {
    assert.fail('解码不建 AudioContext');
  }
}

// 假的 OfflineAudioContext：记下声道数、长度、采样率；解码照 FakeDecoder，渲染出来的是接上的那段的采样(补零或截到长度)
class FakeOffline {
  static made: [number, number, number][] = [];
  readonly destination = {};
  private readonly length: number;
  private source: { buffer: Decoded | null; started: boolean; to: unknown } | null = null;

  constructor(channels: number, length: number, rate: number) {
    FakeOffline.made.push([channels, length, rate]);
    this.length = length;
  }

  async decodeAudioData(data: ArrayBuffer): Promise<Decoded> {
    const first = new Uint8Array(data)[0] ?? 0;
    FakeDecoder.decoded.push(first);
    if (FakeDecoder.hold) await new Promise<void>(resolve => { FakeDecoder.pending.push(resolve); });
    if (first === 0) throw new Error('unknown format');
    return FakeDecoder.sounds.get(first) ?? { length: first, samples: new Float32Array(first).fill(0.5) };
  }

  createBufferSource() {
    const source = { buffer: null as Decoded | null, started: false, to: undefined as unknown, connect(to: unknown) { source.to = to; }, start() { source.started = true; } };
    this.source = source;
    return source;
  }

  startRendering() {
    const out = new Float32Array(this.length);
    const s = this.source;
    if (s?.buffer && s.started && s.to === this.destination) out.set(s.buffer.samples.subarray(0, this.length));
    return Promise.resolve({ getChannelData: (channel: number) => (channel === 0 ? out : assert.fail('只有一个声道')) });
  }
}

const GLOBALS = { Audio: FakeAudio, AudioContext: NoAudioContext, OfflineAudioContext: FakeOffline };

// 媒体页部分(设置 output 为 virtualMic)接在假的上下文上，Audio、AudioContext、OfflineAudioContext 换成假的(测试结束时还原)，建 AudioContext 算失败；
// deliver 像总线那样送来一条 PLAY，发回主进程部分的记在 sent 里
function mount(t: TestContext, config: Record<string, unknown>) {
  FakeAudio.all = [];
  FakeDecoder.sounds = new Map();
  FakeDecoder.hold = false;
  FakeDecoder.pending = [];
  FakeDecoder.decoded = [];
  FakeOffline.made = [];
  for (const [name, value] of Object.entries(GLOBALS)) {
    const real = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
      if (real) Object.defineProperty(globalThis, name, real);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const listeners: ((data: unknown) => void)[] = [];
  const m = {
    logs: [] as string[],
    sent: [] as Record<string, unknown>[],
    deliver: (data: unknown): void => { for (const fn of listeners) fn(data); },
    // 发回的各块：[句子编号, 序号, 是不是最后一块, 字节数]
    chunks: (): unknown[][] => m.sent.map(c => [c['seq'], c['index'], c['last'], (c['pcm'] as Uint8Array).length]),
  };
  ttsMedia.apply({
    config: { output: 'virtualMic', ...config },
    bus: {
      on: (channel: string, fn: (data: unknown) => void) => {
        assert.equal(channel, PLAY);
        listeners.push(fn);
        return () => undefined;
      },
      send: (channel: string, data: Record<string, unknown>) => {
        assert.equal(channel, PCM);
        m.sent.push(data);
      },
    },
    log: (text: string) => { m.logs.push(text); },
  } as unknown as PageContext);
  return m;
}

test('语音合成的媒体页部分送进虚拟麦克风：每句解码成 48 kHz 单声道，量化成 16 位小端，按序切成不超过 48000 字节的块发回', async t => {
  const m = mount(t, { outputDevice: 'speakers', monitor: false, monitorDevice: 'headset' });
  // 1.2 秒：57600 个采样，分成 48000、48000、19200 字节三块
  FakeDecoder.sounds.set(1, { length: 57600, samples: new Float32Array(57600) });
  // 刚好 0.5 秒：一块，是最后一块
  FakeDecoder.sounds.set(2, { length: 24000, samples: new Float32Array(24000) });
  FakeDecoder.sounds.set(3, { length: 6, samples: new Float32Array([0, 1, -1, 0.5, 2, -2]) });
  m.deliver({ seq: 7, audio: new Uint8Array([1, 9]), mime: 'audio/mpeg' });
  m.deliver({ seq: 8, audio: new Uint8Array([2]), mime: 'audio/wav' });
  m.deliver({ seq: 9, audio: new Uint8Array([3]), mime: 'audio/wav' });
  await settle();
  assert.deepEqual(m.chunks(), [[7, 0, false, 48000], [7, 1, false, 48000], [7, 2, true, 19200], [8, 0, true, 48000], [9, 0, true, 12]]);
  // 每句两个离线的上下文：解码的(1 个采样长)和混成单声道的，都是 48 kHz 单声道
  assert.deepEqual(FakeOffline.made, [[1, 1, 48000], [1, 57600, 48000], [1, 1, 48000], [1, 24000, 48000], [1, 1, 48000], [1, 6, 48000]]);
  const last = m.sent.at(-1)?.['pcm'];
  assert.ok(last instanceof Uint8Array);
  // 超出范围的截到边上；低字节在前
  assert.deepEqual([...last], [0, 0, 0xff, 0x7f, 0x00, 0x80, 0x00, 0x40, 0xff, 0x7f, 0x00, 0x80]);
  // 不在播放设备上播，没开本地监听时哪里都不播
  assert.deepEqual([FakeAudio.all.length, m.logs], [0, []]);
});

test('语音合成的媒体页部分送进虚拟麦克风：一句解码完才解码下一句，各句的块不交错', async t => {
  const m = mount(t, { monitor: false });
  FakeDecoder.hold = true;
  m.deliver({ seq: 1, audio: new Uint8Array([4]), mime: 'audio/wav' });
  m.deliver({ seq: 2, audio: new Uint8Array([2]), mime: 'audio/wav' });
  await settle();
  assert.deepEqual([FakeDecoder.decoded, m.sent], [[4], []]);
  FakeDecoder.pending.shift()?.();
  await settle();
  assert.deepEqual([FakeDecoder.decoded, m.chunks()], [[4, 2], [[1, 0, true, 8]]]);
  FakeDecoder.pending.shift()?.();
  await settle();
  assert.deepEqual(m.chunks(), [[1, 0, true, 8], [2, 0, true, 4]]);
});

test('语音合成的媒体页部分送进虚拟麦克风：开着本地监听时在监听设备上播，和播放设备相同时也播；监听一次一句，不挡住后面句子的块', async t => {
  const m = mount(t, { outputDevice: 'headset', monitor: true, monitorDevice: 'headset' });
  m.deliver({ seq: 1, audio: new Uint8Array([2, 7]), mime: 'audio/mpeg' });
  m.deliver({ seq: 2, audio: new Uint8Array([4]), mime: 'audio/wav' });
  await settle();
  assert.deepEqual(m.chunks(), [[1, 0, true, 4], [2, 0, true, 8]]);
  assert.deepEqual(FakeAudio.all.map(a => a.sink), ['headset']);
  const first = FakeAudio.all[0]!;
  const blob = resolveObjectURL(first.url) ?? assert.fail('地址已经放掉了');
  assert.deepEqual([[...new Uint8Array(await blob.arrayBuffer())], blob.type], [[2, 7], 'audio/mpeg']);
  first.onended?.();
  await settle();
  assert.equal(resolveObjectURL(first.url), undefined);
  assert.deepEqual(FakeAudio.all.map(a => a.sink), ['headset', 'headset']);

  // 监听设备上播不了：记一行，后面的句子照常
  FakeAudio.all[1]!.onerror?.();
  m.deliver({ seq: 3, audio: new Uint8Array([2]), mime: 'audio/wav' });
  await settle();
  assert.deepEqual([FakeAudio.all.length, m.logs, m.chunks().length], [3, ['play failed: audio cannot be played'], 3]);
});

test('语音合成的媒体页部分送进虚拟麦克风：解不了或没有声音的句子告诉主进程部分、记一行、不监听；没有句子编号或不是音频的不处理', async t => {
  const m = mount(t, { monitor: true, monitorDevice: 'headset' });
  FakeDecoder.sounds.set(5, { length: 0, samples: new Float32Array(0) });
  m.deliver({ seq: 1, audio: new Uint8Array([0]), mime: 'audio/mpeg' });
  m.deliver({ seq: 2, audio: new Uint8Array([5]), mime: 'audio/mpeg' });
  m.deliver({ seq: 3, audio: new Uint8Array([2]), mime: 'audio/mpeg' });
  await settle();
  assert.deepEqual(m.sent.slice(0, 2), [{ seq: 1, failed: true }, { seq: 2, failed: true }]);
  assert.deepEqual(m.sent.splice(0, 2).length, 2);
  assert.deepEqual(m.chunks(), [[3, 0, true, 4]]);
  assert.deepEqual(m.logs, ['decode failed: unknown format', 'decode failed: audio is empty']);
  assert.equal(FakeAudio.all.length, 1);

  m.logs.length = 0;
  m.sent.length = 0;
  for (const seq of [undefined, 0, -1, 1.5, '4']) m.deliver({ seq, audio: new Uint8Array([2]), mime: 'audio/mpeg' });
  m.deliver({ seq: 4, audio: 'mp3', mime: 'audio/mpeg' });
  await settle();
  assert.deepEqual(m.sent, []);
  assert.deepEqual(m.logs, [...Array.from({ length: 5 }, () => 'play skipped: no sentence number'), 'play skipped: not audio']);
});
