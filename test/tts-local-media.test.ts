// 本地的合成服务的媒体页部分：试听片段，收到新片段或停止指令时中止当前播放，播放完毕或失败时通知主进程部分。Audio 用假的。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIO, PLAYED } from '../components/tts-local/src/channels.ts';
import media from '../components/tts-local/src/media.ts';
import { mountMedia } from './media-page.ts';

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 加载媒体页部分；play 从总线送来一个片段，reported 是上报的各次播放完毕
async function mount(t: TestContext) {
  const page = await mountMedia(t, media);
  return Object.assign(page, {
    play: (serial: number, bytes: number[]): void => page.deliver(AUDIO, { serial, wav: new Uint8Array(bytes) }),
    reported: (): unknown[] => page.sent.map(([channel, data]) => {
      assert.equal(channel, PLAYED);
      return data;
    }),
  });
}

test('试听：加载完成时上报一次空闲(null)；片段播放完毕时上报其序号并释放地址', async t => {
  const m = await mount(t);
  assert.deepEqual(m.reported(), [null]);
  m.play(7, [1, 2]);
  const [a] = m.playing;
  assert.ok(a);
  assert.deepEqual(await a.content(), [[1, 2], 'audio/wav']);
  a.end();
  assert.deepEqual([m.reported(), await a.content(), m.logs], [[null, 7], null, []]);
});

test('试听：收到新片段或停止指令时中止当前播放，且不再上报其播放完毕；不带序号、不是 WAV 字节的不放', async t => {
  const m = await mount(t);
  m.play(1, [1]);
  m.play(2, [2]);
  const [a, b] = m.audios;
  assert.deepEqual([a?.playing, b?.playing], [false, true]);
  a?.end();
  m.deliver(AUDIO, null);
  assert.equal(b?.playing, false);
  b.end();
  assert.deepEqual([m.reported(), m.audios.length], [[null], 2]);
  for (const bad of [new Uint8Array([1]), { wav: new Uint8Array([1]) }, { serial: 3, wav: 'x' }, 3]) m.deliver(AUDIO, bad);
  assert.equal(m.audios.length, 2);
});

test('试听：无法播放时记录日志，并上报该片段的序号', async t => {
  const m = await mount(t);
  m.refuse = true;
  m.play(4, [1]);
  await settle();
  assert.deepEqual([m.reported(), m.logs], [[null, 4], ['error cannot play the voice: NotAllowedError']]);
  m.refuse = false;
  m.play(5, [1]);
  m.audios.at(-1)?.fail();
  assert.deepEqual([m.reported(), m.logs.at(-1)], [[null, 4, 5], 'error cannot play the voice: not playable']);
});
