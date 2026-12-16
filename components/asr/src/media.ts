// 语音输入(媒体页部分)：按主进程部分的指示打开或关闭麦克风，采集的 PCM 帧发送给主进程部分；加载完成时通知主进程部分。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { micCapture } from '../../_shared/media/mic.ts';
import { MIC, MIC_ERROR, PCM, READY } from './channels.ts';

export default {
  name: 'yanuo.asr',
  apply(ctx: PageContext) {
    micCapture(ctx, { mic: MIC, pcm: PCM, error: MIC_ERROR });
    ctx.bus.send(READY);
  },
};
