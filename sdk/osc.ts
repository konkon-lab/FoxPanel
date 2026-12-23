// OSC 的约定：主进程组件的服务 osc，由预装的 OSC 组件提供，要 inject。订阅 VRChat 发来的地址、发往 VRChat。

export type OscArg = number | boolean | string;
// 发送时写明类型的数字：float 编成 float32，int 编成 int32；不写明的数字整数编成 int32、其余编成 float32
export interface OscNumber { type: 'float' | 'int'; value: number }
export type OscSendArg = OscArg | OscNumber;
export interface OscService {
  on(address: string, fn: (...args: OscArg[]) => void): () => void;   // 返回取消函数
  send(address: string, args: OscSendArg[]): void;
}

declare module '../src/shared/public/main.ts' {
  interface MainServices {
    osc: OscService;   // 要 inject
  }
}
