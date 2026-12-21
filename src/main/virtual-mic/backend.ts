// 虚拟麦克风的后端：一种驱动在核心里的那一半。查各支麦克风在系统里的情况、接上和断开它们的声音缓冲、
// 恢复录音音量、安装驱动。核心(virtual-mic.ts)只经这个接口用驱动，续写(feed.ts)只读写接上的缓冲。

import type { VirtualMicDevice, VirtualMicEndpoint, VirtualMicSetupAction } from '../../shared/types.ts';
import type { Memory } from './layout.ts';

// 一次安装的结果：done 装好了，reboot 为真时重启计算机后才生效；cancelled 系统确认窗口里没选「是」；
// failed 出错：step 是失败的那一步，code 是错误码(无符号 32 位)，没有时为 0
export type InstallOutcome =
  | { kind: 'done'; reboot: boolean }
  | { kind: 'cancelled' }
  | { kind: 'failed'; step: string; error: string; code: number };

// 一支麦克风在系统里的情况
export interface BackendMic {
  index: number;                         // 编号：0 … MAX_MICS - 1
  name: string;                          // 录音设备此刻显示的名字
  device: VirtualMicDevice;
  problem: number;                       // 设备的问题码；没有时为 0
  driver: string;                        // 驱动的版本；读不到时为空串
  endpoint: VirtualMicEndpoint | null;   // 录音端点；系统里还没有、或这次读不了时为 null
}

export interface MicBackend {
  readonly included: boolean;       // 程序带着驱动的安装包
  // 缓冲头部的 capturing 是不是真的「有程序在录」。为假时给组件和主窗口的 capturing 是 null，
  // 后端在缓冲能被取走的期间让头部的 capturing 一直为 1(为 0 时续写会丢掉排着的声音)
  readonly readsCapture: boolean;
  // 第 index 支的录音设备默认显示的名字：系统里没有这一支时核心用它
  name(index: number): string;
  // 系统里有设备的各支(每个编号至多一项)。设备查不了时抛出；只是录音端点读不了时照常给出，endpoint 为 null
  scan(): BackendMic[];
  // 接上第 index 支的声音缓冲；驱动还没准备好时为 null，别的原因接不上时抛出。
  // 给出的内存按 layout.ts 的布局带着头部，驱动写的那一半(固定字段、sequence、capturing、packetSamples、dryCount、readCount)由后端或驱动维护。
  // 每次给出内存之后核心都调一次 close(核心不接它时也调)；close 之后可以再 open，给出同一块或另一块内存
  open(index: number): Memory | null;
  // 断开第 index 支：之后核心不再读写 open 给出的那块内存
  close(index: number): void;
  // 第 index 支的录音音量恢复为 0 dB 并取消静音；没有在用的录音端点时为 false，出错时抛出
  resetGain(index: number): boolean;
  // 以管理员身份安装或重新安装驱动，等它结束
  install(action: VirtualMicSetupAction): Promise<InstallOutcome>;
}
