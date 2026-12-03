// 语音合成(媒体页部分)：主进程部分发来的音频按顺序播放到播放设备；开着本地监听且设备不同时，同时在监听设备上播放。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { errorText, isObject } from '../../_shared/util.ts';
import { PLAY } from './channels.ts';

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

export default {
  name: 'yanuo.tts',
  apply(ctx: PageContext) {
    const out = String(ctx.config['outputDevice'] ?? '');
    const monitor = ctx.config['monitor'] === true;
    const monitorDevice = String(ctx.config['monitorDevice'] ?? '');
    let queue = Promise.resolve();   // 播放排队，一次一句

    async function play(bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<void> {
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      try {
        const runs = [playOn(url, out)];
        if (monitor && monitorDevice !== out) runs.push(playOn(url, monitorDevice));
        await Promise.all(runs);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    // 收到的一段收窄后排队播放；不是 { audio: Uint8Array, mime: 字符串 } 的不播，记一行警告
    ctx.bus.on(PLAY, data => {
      const audio = isObject(data) ? data['audio'] : undefined;
      const mime = isObject(data) ? data['mime'] : undefined;
      if (!(audio instanceof Uint8Array) || typeof mime !== 'string') return ctx.log('play skipped: not audio', 'warn');
      const bytes = new Uint8Array(audio);
      queue = queue.then(() => play(bytes, mime)).catch((e: unknown) => ctx.log(`play failed: ${errorText(e)}`, 'error'));
    });
  },
};
