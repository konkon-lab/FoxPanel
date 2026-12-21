// 语音合成(媒体页部分)：主进程部分发来的音频按顺序播放到播放设备；开着本地监听且设备不同时，同时在监听设备上播放。
// 设置 output 为 virtualMic 时不在播放设备上播放：每句解码为送入虚拟麦克风的采样，分块发回主进程部分；启用本地监听时在监听设备上播放。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { errorText, isObject } from '../../_shared/util.ts';
import { MIC_CHUNK_BYTES, MIC_SAMPLE_RATE, PCM, PLAY, outputOf } from './channels.ts';

// 播放一段音频到指定设备(空 = 系统默认)，播完后返回；播不了时抛出
async function playOn(url: string, sinkId: string): Promise<void> {
  const audio = new Audio(url);
  if (sinkId) await audio.setSinkId(sinkId);
  await new Promise<void>((resolve, reject) => {
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error('audio cannot be played'));
    audio.play().catch(reject);
  });
}

// 一段音频同时播放到多个设备，全部播放完毕后返回
async function play(bytes: Uint8Array<ArrayBuffer>, mime: string, sinks: readonly string[]): Promise<void> {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  try {
    await Promise.all(sinks.map(sink => playOn(url, sink)));
  } finally {
    URL.revokeObjectURL(url);
  }
}

// 一段音频解码为 MIC_SAMPLE_RATE 的单声道采样(-1 到 1)；无法解码或无声音时抛出。
// 解码使用离线上下文，采样率即 MIC_SAMPLE_RATE，不占用播放设备；各声道由离线渲染混合为一个
async function decode(bytes: Uint8Array<ArrayBuffer>): Promise<Float32Array> {
  const decoded = await new OfflineAudioContext(1, 1, MIC_SAMPLE_RATE).decodeAudioData(bytes.slice().buffer);
  const length = decoded.length;
  if (length < 1) throw new Error('audio is empty');
  const offline = new OfflineAudioContext(1, length, MIC_SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

// 采样量化为 16 位小端 PCM，超出 -1 到 1 的截断至边界
function pcm16(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, i) => {
    const s = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  });
  return new Uint8Array(view.buffer);
}

export default {
  name: 'yanuo.tts',
  apply(ctx: PageContext) {
    const toMic = outputOf(ctx.config) === 'virtualMic';
    const out = String(ctx.config['outputDevice'] ?? '');
    const monitor = ctx.config['monitor'] === true;
    const monitorDevice = String(ctx.config['monitorDevice'] ?? '');
    let queue = Promise.resolve();   // 播放队列，一次一句；送入虚拟麦克风时为解码队列
    let heard = Promise.resolve();   // 送入虚拟麦克风时监听设备上的播放队列，一次一句

    // 在播放设备上播放一句；启用本地监听且设备不同时在监听设备上同时播放
    const toDevice = (bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<void> =>
      play(bytes, mime, monitor && monitorDevice !== out ? [out, monitorDevice] : [out]);

    // 一句解码后按序分块发给主进程部分，各块不超过 MIC_CHUNK_BYTES；无法解码时通知主进程部分该句无采样。
    // 解码成功且启用本地监听时该句排入监听设备的播放队列
    async function toVirtualMic(seq: number, bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<void> {
      let pcm: Uint8Array<ArrayBuffer>;
      try {
        pcm = pcm16(await decode(bytes));
      } catch (e) {
        ctx.bus.send(PCM, { seq, failed: true });
        return ctx.log(`decode failed: ${errorText(e)}`, 'error');
      }
      if (monitor) heard = heard.then(() => play(bytes, mime, [monitorDevice])).catch((e: unknown) => ctx.log(`play failed: ${errorText(e)}`, 'error'));
      for (let at = 0, index = 0; at < pcm.length; at += MIC_CHUNK_BYTES, index++) {
        ctx.bus.send(PCM, { seq, index, last: at + MIC_CHUNK_BYTES >= pcm.length, pcm: pcm.slice(at, at + MIC_CHUNK_BYTES) });
      }
    }

    // 收到的一段收窄后排队；不是 { audio: Uint8Array, mime: 字符串 } 的不播放，记一行警告；送入虚拟麦克风时还须有句子编号 seq(正整数)
    ctx.bus.on(PLAY, data => {
      const audio = isObject(data) ? data['audio'] : undefined;
      const mime = isObject(data) ? data['mime'] : undefined;
      if (!(audio instanceof Uint8Array) || typeof mime !== 'string') return ctx.log('play skipped: not audio', 'warn');
      const bytes = new Uint8Array(audio);
      if (!toMic) {
        queue = queue.then(() => toDevice(bytes, mime)).catch((e: unknown) => ctx.log(`play failed: ${errorText(e)}`, 'error'));
        return;
      }
      const seq = isObject(data) ? data['seq'] : undefined;
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) return ctx.log('play skipped: no sentence number', 'warn');
      queue = queue.then(() => toVirtualMic(seq, bytes, mime)).catch((e: unknown) => ctx.log(`play failed: ${errorText(e)}`, 'error'));
    });
  },
};
