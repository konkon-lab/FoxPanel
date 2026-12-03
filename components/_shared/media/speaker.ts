// 媒体页面里的播放(语音合成组件的媒体页部分用)：主进程部分发来的音频按顺序播放到播放设备；开着本地监听且设备不同时，同时在监听设备上播放。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../util.ts';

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

// 听 channel 上发来的整段音频(Uint8Array，格式是 mime)，照设置 outputDevice、monitor、monitorDevice 播放
export function speaker(ctx: PageContext, channel: string, mime: string): void {
  const out = String(ctx.config['outputDevice'] ?? '');
  const monitor = ctx.config['monitor'] === true;
  const monitorDevice = String(ctx.config['monitorDevice'] ?? '');
  let queue = Promise.resolve();   // 播放排队，一次一句

  async function play(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    try {
      const runs = [playOn(url, out)];
      if (monitor && monitorDevice !== out) runs.push(playOn(url, monitorDevice));
      await Promise.all(runs);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  ctx.bus.on(channel, data => {
    if (!(data instanceof Uint8Array) && !(data instanceof ArrayBuffer)) return;
    const bytes = new Uint8Array(data);
    queue = queue.then(() => play(bytes)).catch((e: unknown) => ctx.log(`play failed: ${errorText(e)}`, 'error'));
  });
}
