// 组件的 ctx.virtualMic：state 是宿主推送的最新状态；开始一段、发送采样、结束、取消原样转发给宿主，参数由宿主收窄。

import type { VirtualMicService } from '@konkon-lab/foxpanel-sdk';
import type { VirtualMicState } from '../shared/types.ts';
import type { Link } from './link.ts';
import type { Owned } from './owned.ts';

// 组件提交的一块采样 → 仅含该段字节的 Uint8Array(原样传递视图会将整个底层缓冲区一并传给宿主)；
// 非二进制数据、底层缓冲区已转移(detached)时为 null
export function pcmBytes(data: unknown): Uint8Array | null {
  try {
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    if (data instanceof ArrayBuffer) return new Uint8Array(data).slice();
  } catch {
    return null;
  }
  return null;
}

export interface MicPart {
  serviceFor(id: string, owner: Owned): VirtualMicService;   // 一个组件的 ctx.virtualMic；owner 记录卸载时需释放的资源
  receive(state: VirtualMicState): void;                     // 宿主推来的状态
}

export function micPart({ post, ask, guard }: Link): MicPart {
  let state: VirtualMicState | null = null;   // 宿主推来的状态(第一条 vmState 到之前为 null)
  const listeners = new Set<{ id: string; fn: (state: VirtualMicState) => void }>();   // 状态变化时调用的回调，id 为登记该回调的组件
  return {
    // 调用过 begin 的组件卸载时发送 vmForget：它排在该组件此前发出的消息之后、重新加载的实例发出的消息之前到达宿主，
    // 宿主据此丢弃其排队中的声音。卸载后上述调用不再发出，begin 返回 false
    serviceFor(id, owner) {
      let live = true;
      let used = false;   // 已调用过 begin
      owner.add(() => {
        live = false;
        if (used) post({ t: 'vmForget', component: id });
      });
      return {
        get state() { return state; },
        watch(fn) {
          const mine = { id, fn };
          listeners.add(mine);
          return owner.add(() => listeners.delete(mine));
        },
        // 宿主的回复不是 true(含返回错误)、回复在卸载后才到达的均视为未接受
        begin(clip, mic) {
          if (!live) return Promise.resolve(false);
          used = true;
          return ask(req => ({ t: 'vmBegin', component: id, req, clip, mic })).then(ok => ok === true && live, () => false);
        },
        audio(clip, pcm) {
          if (!live) return;
          const bytes = pcmBytes(pcm);
          if (bytes) post({ t: 'vmAudio', component: id, clip, pcm: bytes });
        },
        end: clip => { if (live) post({ t: 'vmEnd', component: id, clip }); },
        cancel: clip => { if (live) post({ t: 'vmCancel', component: id, clip }); },
      };
    },
    receive(next) {
      state = next;
      for (const l of [...listeners]) guard(l.id, 'virtual mic', () => l.fn(next));
    },
  };
}
