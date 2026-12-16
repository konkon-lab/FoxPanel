import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import micPlugin from '../components/asr/src/media.ts';
import { MIC, MIC_ERROR, PCM, READY } from '../components/asr/src/channels.ts';

// 假的麦克风和音频接口：记下打开过的设备流和音频上下文，getUserMedia 由测试放行
interface Media {
  streams: { stopped: boolean }[];
  audios: { closed: boolean; sampleRate: number; frame?: (pcm: ArrayBuffer) => void }[];
  constraints: unknown[];
  grant(): Promise<void>;   // 放行最早一次等待中的 getUserMedia，返回时队列中的开关操作均已完成
  failWorklet: boolean;     // 音频线程代码加载失败
}

// 等待队列中的开关操作全部完成
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

function fakeMedia(t: TestContext): Media {
  const waiting: (() => void)[] = [];
  const grant = async (): Promise<void> => {
    await settle();
    waiting.shift()?.();
    await settle();
  };
  const media: Media = { streams: [], audios: [], constraints: [], grant, failWorklet: false };

  class FakeAudioContext {
    readonly record: Media['audios'][number];
    readonly audioWorklet = { addModule: (): Promise<void> => (media.failWorklet ? Promise.reject(new Error('worklet failed')) : Promise.resolve()) };
    constructor(options: { sampleRate: number }) {
      this.record = { closed: false, sampleRate: options.sampleRate };
      media.audios.push(this.record);
    }

    createMediaStreamSource(): { connect(): void } {
      return { connect: () => undefined };
    }

    close(): Promise<void> {
      this.record.closed = true;
      return Promise.resolve();
    }
  }
  class FakeWorkletNode {
    readonly port: { onmessage: ((e: { data: ArrayBuffer }) => void) | null } = { onmessage: null };
    constructor(audio: FakeAudioContext) {
      audio.record.frame = pcm => this.port.onmessage?.({ data: pcm });
    }
  }
  const getUserMedia = (constraints: unknown): Promise<unknown> => new Promise(resolve => {
    media.constraints.push(constraints);
    waiting.push(() => {
      const stream = { stopped: false };
      media.streams.push(stream);
      resolve({ getTracks: () => [{ stop: () => { stream.stopped = true; } }] });
    });
  });

  const real = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), AudioContext: globalThis.AudioContext, AudioWorkletNode: globalThis.AudioWorkletNode };
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { getUserMedia } }, configurable: true });
  globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
  globalThis.AudioWorkletNode = FakeWorkletNode as unknown as typeof AudioWorkletNode;
  t.after(() => {
    if (real.navigator) Object.defineProperty(globalThis, 'navigator', real.navigator);
    globalThis.AudioContext = real.AudioContext;
    globalThis.AudioWorkletNode = real.AudioWorkletNode;
  });
  return media;
}

// 语音输入组件的媒体页部分挂载于模拟上下文：mic 模拟主进程部分向麦克风开关频道发送消息(也可发送不合约定的值)；
// 加载时往总线发的记在 loaded 里，之后发的记在 bus 里
function mountMic(config: Record<string, unknown> = {}): { mic(on: unknown): void; loaded: [string, unknown][]; bus: [string, unknown][]; logs: string[]; dispose(): void } {
  const listeners: [string, (data: unknown) => void][] = [];
  const bus: [string, unknown][] = [];
  const logs: string[] = [];
  const disposers: (() => void)[] = [];
  const ctx = {
    config,
    bus: {
      send: (channel: string, data?: unknown) => { bus.push([channel, data]); },
      on: (channel: string, fn: (data: unknown) => void) => { listeners.push([channel, fn]); return () => undefined; },
    },
    log: (text: string) => { logs.push(text); },
    effect: (fn: () => () => void) => { disposers.push(fn()); },
  };
  micPlugin.apply(ctx as unknown as PageContext);
  return {
    mic: on => { for (const [c, fn] of listeners) if (c === MIC) fn(on); },
    loaded: bus.splice(0),
    bus,
    logs,
    dispose: () => { for (const d of disposers) d(); },
  };
}

test('语音输入的总线频道都在本组件名下', () => {
  assert.deepEqual([micPlugin.name, MIC, PCM, MIC_ERROR, READY], ['yanuo.asr', 'yanuo.asr/mic', 'yanuo.asr/pcm', 'yanuo.asr/error', 'yanuo.asr/ready']);
});

test('媒体页部分加载好时往主进程报一次，不开麦克风', async t => {
  const media = fakeMedia(t);
  const page = mountMic();
  await settle();
  assert.deepEqual([page.loaded, page.bus, media.constraints], [[[READY, undefined]], [], []]);
});

test('麦克风：仅 true 时开启，其他值(数字、文字、对象)均视为关闭', async t => {
  const media = fakeMedia(t);
  const page = mountMic();
  for (const loose of [1, 'yes', 'true', 'smoke-direct', {}, [true], null, undefined]) page.mic(loose);
  await settle();
  assert.deepEqual([media.constraints, page.bus, page.logs], [[], [], []]);

  // 开启状态下收到的其他值同样视为关闭
  page.mic(true);
  await media.grant();
  assert.deepEqual(media.streams, [{ stopped: false }]);
  page.mic('yes');
  await settle();
  assert.deepEqual([media.streams, media.audios.map(a => a.closed)], [[{ stopped: true }], [true]]);
});

test('麦克风：按 16 kHz 单声道打开，采到的帧发回主进程；关掉时停设备、关音频上下文', async t => {
  const media = fakeMedia(t);
  const page = mountMic({ micDevice: 'usb-mic' });
  page.mic(true);
  await media.grant();
  assert.deepEqual(media.constraints, [{ audio: { deviceId: { exact: 'usb-mic' }, channelCount: 1, echoCancellation: true, noiseSuppression: true } }]);
  assert.deepEqual(media.audios.map(a => [a.sampleRate, a.closed]), [[16000, false]]);
  const pcm = new ArrayBuffer(3200);
  media.audios[0]!.frame?.(pcm);
  assert.deepEqual(page.bus, [[PCM, pcm]]);

  page.mic(true);
  await settle();
  assert.equal(media.constraints.length, 1);

  page.mic(false);
  await settle();
  assert.deepEqual([media.streams[0]!.stopped, media.audios[0]!.closed], [true, true]);
  assert.deepEqual(page.logs, []);
});

test('麦克风：开启尚未完成时关闭，完成后麦克风处于关闭状态；组件卸载时同理', async t => {
  const media = fakeMedia(t);
  const page = mountMic();
  page.mic(true);
  page.mic(false);
  assert.equal(media.streams.length, 0);
  await media.grant();
  assert.deepEqual(media.constraints, [{ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }]);
  assert.deepEqual(media.streams, [{ stopped: true }]);
  assert.deepEqual(media.audios.map(a => a.closed), [true]);

  page.mic(true);
  page.mic(false);
  page.mic(true);
  await media.grant();
  await media.grant();
  assert.deepEqual(media.streams, [{ stopped: true }, { stopped: true }, { stopped: false }]);

  page.mic(false);
  page.mic(true);
  page.dispose();
  await settle();
  await media.grant();
  assert.equal(media.streams.length, 4);
  assert.ok(media.streams.every(s => s.stopped));
  assert.ok(media.audios.every(a => a.closed));
  assert.deepEqual(page.bus, []);
});

test('麦克风：取得设备后出错时停止设备、关闭音频上下文并报告主进程；此后仍可正常打开', async t => {
  const media = fakeMedia(t);
  const page = mountMic();
  media.failWorklet = true;
  page.mic(true);
  await media.grant();
  assert.deepEqual(page.bus, [[MIC_ERROR, 'worklet failed']]);
  assert.deepEqual(media.streams, [{ stopped: true }]);
  assert.deepEqual(media.audios.map(a => a.closed), [true]);

  media.failWorklet = false;
  page.mic(true);
  await media.grant();
  assert.deepEqual(media.streams.map(s => s.stopped), [true, false]);
  assert.equal(page.bus.length, 1);
});
