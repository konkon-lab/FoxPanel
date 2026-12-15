// 本地的合成服务的媒体页部分：试听片段，收到新片段或停止指令时中止当前播放，播放完毕或失败时通知主进程部分。Audio 用假的。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { AUDIO, PLAYED } from '../components/tts-local/src/channels.ts';
import media from '../components/tts-local/src/media.ts';

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 假的 Audio：记下地址和在不在放，放完、放不了由测试触发
class FakeAudio {
  static all: FakeAudio[] = [];
  static refuse = false;   // 为真时 play() 被拒绝
  readonly url: string;
  playing = false;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeAudio.all.push(this);
  }

  play(): Promise<void> {
    if (FakeAudio.refuse) return Promise.reject(new Error('NotAllowedError'));
    this.playing = true;
    return Promise.resolve();
  }

  pause(): void { this.playing = false; }
}

// 媒体页部分接在假的上下文上，Audio 替换为模拟实现(测试结束时还原)；deliver 按总线方式送入待播放音频，played 为上报空闲的次数
function mount(t: TestContext) {
  FakeAudio.all = [];
  FakeAudio.refuse = false;
  Object.defineProperty(globalThis, 'Audio', { value: FakeAudio, configurable: true, writable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, 'Audio'); });
  let listener: (data: unknown) => void = () => assert.fail('没人听');
  const m = {
    played: 0, reported: [] as unknown[], logs: [] as string[],
    deliver: (data: unknown): void => { listener(data); },
    play: (serial: number, bytes: number[]): void => { listener({ serial, wav: new Uint8Array(bytes) }); },
  };
  media.apply({
    bus: {
      on: (channel: string, fn: (data: unknown) => void) => {
        assert.equal(channel, AUDIO);
        listener = fn;
        return () => undefined;
      },
      send: (channel: string, data: unknown) => {
        assert.equal(channel, PLAYED);
        m.played++;
        m.reported.push(data);
      },
    },
    log: (text: string) => { m.logs.push(text); },
  } as unknown as PageContext);
  return m;
}

test('试听：加载完成时上报一次空闲(null)；片段播放完毕时上报其序号并释放地址', async t => {
  const m = mount(t);
  assert.deepEqual(m.reported, [null]);
  m.play(7, [1, 2]);
  const [a] = FakeAudio.all;
  assert.ok(a?.playing);
  const blob = resolveObjectURL(a.url) ?? assert.fail('地址已经放掉了');
  assert.deepEqual([[...new Uint8Array(await blob.arrayBuffer())], blob.type], [[1, 2], 'audio/wav']);
  a.onended?.();
  assert.deepEqual([m.reported, resolveObjectURL(a.url), m.logs], [[null, 7], undefined, []]);
});

test('试听：收到新片段或停止指令时中止当前播放，且不再上报其播放完毕；不带序号、不是 WAV 字节的不放', t => {
  const m = mount(t);
  m.play(1, [1]);
  m.play(2, [2]);
  const [a, b] = FakeAudio.all;
  assert.deepEqual([a?.playing, b?.playing], [false, true]);
  a?.onended?.();
  m.deliver(null);
  b?.onended?.();
  assert.deepEqual([b?.playing, m.played, FakeAudio.all.length], [false, 1, 2]);
  for (const bad of [new Uint8Array([1]), { wav: new Uint8Array([1]) }, { serial: 3, wav: 'x' }, 3]) m.deliver(bad);
  assert.equal(FakeAudio.all.length, 2);
});

test('试听：无法播放时记录日志，并上报该片段的序号', async t => {
  const m = mount(t);
  FakeAudio.refuse = true;
  m.play(4, [1]);
  await settle();
  assert.deepEqual([m.reported, m.logs], [[null, 4], ['cannot play the voice: NotAllowedError']]);
  FakeAudio.refuse = false;
  m.play(5, [1]);
  FakeAudio.all.at(-1)?.onerror?.();
  assert.deepEqual([m.reported, m.logs.at(-1)], [[null, 4, 5], 'cannot play the voice: not playable']);
});
