// 听写(媒体页部分)：按主进程部分的指示开关麦克风，采到的 PCM 帧发回去。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { micCapture } from '../../_shared/media/mic.ts';
import { MIC, MIC_ERROR, PCM } from './channels.ts';

export default {
  name: 'yanuo.asr-deepseek',
  apply(ctx: PageContext) {
    micCapture(ctx, { mic: MIC, pcm: PCM, error: MIC_ERROR });
  },
};
