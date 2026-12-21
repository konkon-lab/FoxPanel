// 组件进程转来的虚拟麦克风调用交给核心的以下方法(宿主端 components/host.ts 使用)。参数未收窄，由实现收窄。
export interface VirtualMicPort {
  begin(component: string, clip: unknown, mic: unknown): boolean;   // 已接受时为 true
  audio(component: string, clip: unknown, pcm: unknown): void;
  end(component: string, clip: unknown): void;
  cancel(component: string, clip: unknown): void;
  forget(component: string): void;   // 该组件已卸载、重新加载或进程已退出：其排队的声音均丢弃
}
