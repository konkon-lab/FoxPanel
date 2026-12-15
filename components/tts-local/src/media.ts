// 本地的合成服务(媒体页部分)：试听音色。收到带序号的 WAV 时在系统默认播放设备上播放；收到新音频或 null 时停止当前播放。
// 播放结束或无法播放时回报其序号。页面加载完成时回报一次 null：页面重新加载后此前的播放已中断。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { errorText, isObject } from '../../_shared/util.ts';
import { AUDIO, PLAYED } from './channels.ts';

export default {
  name: 'yanuo.tts-local',
  apply(ctx: PageContext) {
    let stop = (): void => undefined;   // 停止当前播放

    ctx.bus.on(AUDIO, data => {
      stop();
      if (!isObject(data) || typeof data['serial'] !== 'number' || !(data['wav'] instanceof Uint8Array)) return;
      const { serial, wav } = data;
      const url = URL.createObjectURL(new Blob([new Uint8Array(wav)], { type: 'audio/wav' }));
      const audio = new Audio(url);
      let on = true;
      stop = () => {
        if (!on) return;
        on = false;
        audio.pause();
        URL.revokeObjectURL(url);
      };
      // 播放结束或失败时通知主进程部分；主动停止的无需通知
      const over = (error?: string): void => {
        if (!on) return;
        stop();
        if (error) ctx.log(`cannot play the voice: ${error}`, 'error');
        ctx.bus.send(PLAYED, serial);
      };
      audio.onended = () => over();
      audio.onerror = () => over('not playable');
      audio.play().catch((e: unknown) => over(errorText(e)));
    });
    ctx.bus.send(PLAYED, null);
  },
};
