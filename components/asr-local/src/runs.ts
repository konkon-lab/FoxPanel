// 工作线程中的消息接收端：同一时间仅进行一次识别，按消息开始、输入音频、结束、取消，结果连同编号返回；
// 一次识别结束或取消处理完成时返回 done。

import type { Engine } from './engine.ts';
import { samplesOf, startFlow, type Flow } from './flow.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

// 返回处理一条消息的函数；编号不属于当前识别的音频、结束、取消消息予以忽略
export function runsOf(engine: Engine, post: (m: FromWorker) => void): (m: ToWorker) => void {
  let current: { run: number; flow: Flow } | null = null;
  return m => {
    if (m.kind === 'begin') {
      if (current) {
        current.flow.cancel();
        post({ kind: 'done', run: current.run });
      }
      const run = m.run;
      current = { run, flow: startFlow(engine, (text, final) => post({ kind: 'text', run, text, final })) };
      return;
    }
    if (!current || current.run !== m.run) return;
    if (m.kind === 'audio') {
      current.flow.audio(samplesOf(m.pcm));
      return;
    }
    const { run, flow } = current;
    current = null;
    if (m.kind === 'end') flow.end();
    else flow.cancel();
    post({ kind: 'done', run });
  };
}
