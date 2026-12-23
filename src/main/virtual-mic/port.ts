// 组件的虚拟麦克风调用在组件进程宿主端的部分。

import type { HostPart } from '../components/part.ts';
import type { KindOf } from '../../shared/host-protocol.ts';

// 调用交给核心的以下方法(由 VirtualMic 实现)。参数未收窄，由实现收窄。
export interface VirtualMicPort {
  begin(component: string, clip: unknown, mic: unknown): boolean;   // 已接受时为 true
  audio(component: string, clip: unknown, pcm: unknown): void;
  end(component: string, clip: unknown): void;
  cancel(component: string, clip: unknown): void;
  forget(component: string): void;   // 该组件已卸载、重新加载或进程已退出：其排队的声音均丢弃
}

// 宿主端的部分：仅接受发来的进程正在运行的组件的调用，vmBegin 返回核心给出的结果，不接受的返回 false。
// 组件不再运行或将重新加载时丢弃其声音；vmForget 表示组件已在进程中卸载：重新加载时宿主交出新列表之后、旧实例卸载之前接受的段由它丢弃
export function micHostPart(port: VirtualMicPort): HostPart<KindOf<'virtualMic'>> {
  return {
    message(m, host) {
      if (m.t === 'vmBegin') return host.reply(m.req, host.runs(m.component) && port.begin(m.component, m['clip'], m['mic']));
      if (!host.runs(m.component)) return;
      switch (m.t) {
        case 'vmAudio': return port.audio(m.component, m['clip'], m['pcm']);
        case 'vmEnd': return port.end(m.component, m['clip']);
        case 'vmCancel': return port.cancel(m.component, m['clip']);
        case 'vmForget': return port.forget(m.component);
        default: m satisfies never;
      }
    },
    componentLeft: id => port.forget(id),
  };
}
