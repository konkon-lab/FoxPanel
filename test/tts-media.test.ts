import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { PLAY } from '../components/tts/src/channels.ts';
import ttsMedia from '../components/tts/src/media.ts';

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 假的 Audio：记下地址和设的播放设备，播完、播不了由测试触发
class FakeAudio {
  static all: FakeAudio[] = [];
  static refuse = false;   // 为真时 play() 被拒绝
  readonly url: string;
  sink = '';
  playing = false;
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
    if (FakeAudio.refuse) return Promise.reject(new Error('NotAllowedError'));
    this.playing = true;
    return Promise.resolve();
  }
}

const REAL_AUDIO = Object.getOwnPropertyDescriptor(globalThis, 'Audio');   // 换成假的之前的 Audio(Node 里没有)

// 媒体页部分接在假的上下文上，Audio 换成假的(测试结束时还原)；deliver 像总线那样送来一条 PLAY
function mount(t: TestContext, config: Record<string, unknown>): { deliver(data: unknown): void; logs: string[] } {
  FakeAudio.all = [];
  FakeAudio.refuse = false;
  Object.defineProperty(globalThis, 'Audio', { value: FakeAudio, configurable: true, writable: true });
  t.after(() => {
    if (REAL_AUDIO) Object.defineProperty(globalThis, 'Audio', REAL_AUDIO);
    else Reflect.deleteProperty(globalThis, 'Audio');
  });
  const listeners: ((data: unknown) => void)[] = [];
  const logs: string[] = [];
  ttsMedia.apply({
    config,
    bus: {
      on: (channel: string, fn: (data: unknown) => void) => {
        assert.equal(channel, PLAY);
        listeners.push(fn);
        return () => undefined;
      },
    },
    log: (text: string) => { logs.push(text); },
  } as unknown as PageContext);
  return { deliver: data => { for (const fn of listeners) fn(data); }, logs };
}

// 一段音频在播放时的内容和类型
async function blobOf(url: string): Promise<[number[], string]> {
  const blob = resolveObjectURL(url) ?? assert.fail(`${url} 已经放掉了`);
  return [[...new Uint8Array(await blob.arrayBuffer())], blob.type];
}

test('语音合成的媒体页部分：收到的音频按类型包成一段，在播放设备上播；一句播放完毕后再播放下一句，播放完毕后释放地址', async t => {
  const m = mount(t, { outputDevice: 'cable', monitor: false, monitorDevice: 'headset' });
  m.deliver({ audio: new Uint8Array([1, 2, 3]), mime: 'audio/mpeg' });
  m.deliver({ audio: new Uint8Array([4]), mime: 'audio/wav' });
  await settle();
  assert.deepEqual(FakeAudio.all.map(a => [a.sink, a.playing]), [['cable', true]]);
  const first = FakeAudio.all[0]!;
  assert.deepEqual(await blobOf(first.url), [[1, 2, 3], 'audio/mpeg']);

  first.onended?.();
  await settle();
  assert.equal(resolveObjectURL(first.url), undefined);
  assert.deepEqual(FakeAudio.all.map(a => [a.sink, a.playing]), [['cable', true], ['cable', true]]);
  assert.deepEqual(await blobOf(FakeAudio.all[1]!.url), [[4], 'audio/wav']);
  FakeAudio.all[1]!.onended?.();
  await settle();
  assert.deepEqual(m.logs, []);
});

test('语音合成的媒体页部分：开着本地监听且设备不同时两边同时播，两路均播放完毕才视为该句结束；设备相同或未设置播放设备时仅在一个设备上播放', async t => {
  const both = mount(t, { outputDevice: 'cable', monitor: true, monitorDevice: 'headset' });
  both.deliver({ audio: new Uint8Array([1]), mime: 'audio/mpeg' });
  both.deliver({ audio: new Uint8Array([2]), mime: 'audio/mpeg' });
  await settle();
  assert.deepEqual(FakeAudio.all.map(a => a.sink), ['cable', 'headset']);
  assert.equal(FakeAudio.all[0]!.url, FakeAudio.all[1]!.url);
  FakeAudio.all[0]!.onended?.();
  await settle();
  assert.equal(FakeAudio.all.length, 2);
  FakeAudio.all[1]!.onended?.();
  await settle();
  assert.deepEqual(FakeAudio.all.map(a => a.sink), ['cable', 'headset', 'cable', 'headset']);

  const same = mount(t, { outputDevice: 'cable', monitor: true, monitorDevice: 'cable' });
  same.deliver({ audio: new Uint8Array([1]), mime: 'audio/mpeg' });
  await settle();
  assert.deepEqual(FakeAudio.all.map(a => a.sink), ['cable']);

  // 都没填：系统默认设备，不设播放设备
  const plain = mount(t, {});
  plain.deliver({ audio: new Uint8Array([1]), mime: 'audio/mpeg' });
  await settle();
  assert.deepEqual(FakeAudio.all.map(a => [a.sink, a.playing]), [['', true]]);
});

test('语音合成的媒体页部分：不是音频的不播，记一行警告；无法播放时记录错误并释放地址，后面的照常播', async t => {
  const m = mount(t, { outputDevice: '', monitor: false });
  for (const bad of [undefined, null, 'mp3', new Uint8Array(2), { audio: new ArrayBuffer(2), mime: 'audio/wav' }, { audio: 'mp3', mime: 'audio/mpeg' }, { audio: new Uint8Array(2) }]) m.deliver(bad);
  await settle();
  assert.equal(FakeAudio.all.length, 0);
  assert.deepEqual(m.logs, Array.from({ length: 7 }, () => 'play skipped: not audio'));

  m.logs.length = 0;
  FakeAudio.refuse = true;
  m.deliver({ audio: new Uint8Array([1]), mime: 'audio/mpeg' });
  await settle();
  FakeAudio.refuse = false;
  m.deliver({ audio: new Uint8Array([2]), mime: 'audio/mpeg' });
  await settle();
  assert.equal(resolveObjectURL(FakeAudio.all[0]!.url), undefined);
  FakeAudio.all[1]!.onerror?.();
  m.deliver({ audio: new Uint8Array([3]), mime: 'audio/mpeg' });
  await settle();
  assert.deepEqual(m.logs, ['play failed: NotAllowedError', 'play failed: audio cannot be played']);
  assert.deepEqual(FakeAudio.all.map(a => a.playing), [false, true, true]);
  assert.deepEqual(await blobOf(FakeAudio.all[2]!.url), [[3], 'audio/mpeg']);
});
