// 语音合成(媒体页部分)：合成好的 mp3 按顺序播放到播放设备和监听设备。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { speaker } from '../../_shared/media/speaker.ts';
import { PLAY } from './channels.ts';

export default {
  name: 'yanuo.tts-bailian',
  apply(ctx: PageContext) {
    speaker(ctx, PLAY, 'audio/mpeg');
  },
};
