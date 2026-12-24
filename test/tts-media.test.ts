import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PLAY } from '../components/tts/src/channels.ts';
import ttsMedia from '../components/tts/src/media.ts';
import { configOf } from './component-config.ts';
import { mountMedia } from './media-page.ts';

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 加载媒体页部分；play 从总线送来一段音频
async function mount(t: TestContext, config: Record<string, unknown>) {
  const page = await mountMedia(t, ttsMedia, { config: configOf('components/tts', config) });
  return Object.assign(page, { play: (bytes: number[], mime = 'audio/mpeg'): void => page.deliver(PLAY, { audio: new Uint8Array(bytes), mime }) });
}

test('语音合成的媒体页部分：收到的音频按类型包成一段，在播放设备上播；一句播放完毕后再播放下一句，播放完毕后释放地址', async t => {
  const m = await mount(t, { outputDevice: 'cable', monitor: false, monitorDevice: 'headset' });
  m.play([1, 2, 3]);
  m.play([4], 'audio/wav');
  await settle();
  assert.deepEqual(m.audios.map(a => [a.sink, a.playing]), [['cable', true]]);
  assert.deepEqual(await m.audios[0]!.content(), [[1, 2, 3], 'audio/mpeg']);

  m.audios[0]!.end();
  await settle();
  assert.equal(await m.audios[0]!.content(), null);
  assert.deepEqual(m.audios.map(a => [a.sink, a.playing]), [['cable', false], ['cable', true]]);
  assert.deepEqual(await m.audios[1]!.content(), [[4], 'audio/wav']);
  m.audios[1]!.end();
  await settle();
  assert.deepEqual([m.playing, m.logs, m.sent], [[], [], []]);
});

test('语音合成的媒体页部分：开着本地监听且设备不同时两边同时播，两路均播放完毕才视为该句结束；设备相同或未设置播放设备时仅在一个设备上播放', async t => {
  const both = await mount(t, { outputDevice: 'cable', monitor: true, monitorDevice: 'headset' });
  both.play([1]);
  both.play([2]);
  await settle();
  assert.deepEqual(both.playing.map(a => a.sink), ['cable', 'headset']);
  assert.equal(both.audios[0]!.url, both.audios[1]!.url);
  both.audios[0]!.end();
  await settle();
  assert.equal(both.audios.length, 2);
  both.audios[1]!.end();
  await settle();
  assert.deepEqual(both.audios.map(a => a.sink), ['cable', 'headset', 'cable', 'headset']);

  const same = await mount(t, { outputDevice: 'cable', monitor: true, monitorDevice: 'cable' });
  same.play([1]);
  await settle();
  assert.deepEqual(same.audios.map(a => a.sink), ['cable']);

  // 都没填：系统默认设备，不设播放设备
  const plain = await mount(t, {});
  plain.play([1]);
  await settle();
  assert.deepEqual(plain.audios.map(a => [a.sink, a.playing]), [['', true]]);
});

test('语音合成的媒体页部分：不是音频的不播，记一行警告；无法播放时记录错误并释放地址，后面的照常播', async t => {
  const m = await mount(t, { outputDevice: '', monitor: false });
  for (const bad of [undefined, null, 'mp3', new Uint8Array(2), { audio: new ArrayBuffer(2), mime: 'audio/wav' }, { audio: 'mp3', mime: 'audio/mpeg' }, { audio: new Uint8Array(2) }]) m.deliver(PLAY, bad);
  await settle();
  assert.equal(m.audios.length, 0);
  assert.deepEqual(m.logs, Array.from({ length: 7 }, () => 'warn play skipped: not audio'));

  m.logs.length = 0;
  m.refuse = true;
  m.play([1]);
  await settle();
  m.refuse = false;
  m.play([2]);
  await settle();
  assert.equal(await m.audios[0]!.content(), null);
  m.audios[1]!.fail();
  m.play([3]);
  await settle();
  assert.deepEqual(m.logs, ['error play failed: NotAllowedError', 'error play failed: audio cannot be played']);
  assert.deepEqual(m.audios.map(a => a.playing), [false, false, true]);
  assert.deepEqual(await m.audios[2]!.content(), [[3], 'audio/mpeg']);
});
