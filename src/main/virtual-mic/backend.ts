// 虚拟麦克风的后端：一种驱动在核心中的一半。查询各支麦克风在系统中的情况、连接和断开其声音缓冲、
// 恢复录音音量、安装和卸载驱动。核心(virtual-mic.ts)仅经此接口使用驱动，续写(feed.ts)仅读写已连接的缓冲。
// 后端分两类：
// 一类的驱动与核心共用声音缓冲，后端读取设备节点的状态：可给出 nodriver、restart、problem，capturing 为布尔值，可有多支麦克风，可提供重新安装，
// 驱动的版本(BackendMic.driver)和安装失败的错误码(InstallOutcome 的 code)由此类给出；
// 另一类经播放端点写入声音，缓冲由后端自建：可给出 playbackoff，capturing 为 null。
// disabled、running 两类均可给出。absent、reconnecting 由核心填写：前者用于系统中不存在编号 0 的一支时，后者用于 service 出错后、
// 下一次查询之前。cable.ts 属于后一类，驱动的版本恒为空串，错误码恒为 0。

import type { VirtualMicDevice, VirtualMicDriver, VirtualMicEndpoint, VirtualMicSetupAction, VirtualMicSetupStep } from '../../shared/public/fox.ts';
import type { Memory } from './layout.ts';

// 一次安装或卸载的结果：done 已完成，reboot 为真时重启计算机后才生效；cancelled 系统确认窗口中未选择「是」；
// failed 发生错误：step 是失败的步骤(start 由核心填写，后端不给出)，code 是错误码(无符号 32 位)，无错误码时为 0
export type InstallOutcome =
  | { kind: 'done'; reboot: boolean }
  | { kind: 'cancelled' }
  | { kind: 'failed'; step: VirtualMicSetupStep; error: string; code: number };

// 一支麦克风在系统中的情况
export interface BackendMic {
  index: number;                         // 编号：0 … MAX_MICS - 1
  name: string;                          // 录音设备当前显示的名称
  device: VirtualMicDevice;
  driver: string;                        // 驱动的版本；无法读取时为空串
  endpoint: VirtualMicEndpoint | null;   // 录音端点；系统中尚不存在、或本次无法读取时为 null
}

export interface MicBackend {
  readonly driver: VirtualMicDriver | null;   // 所用的驱动；无驱动可用时为 null
  // 缓冲头部的 capturing 是否真实表示「有程序在录」。为假时给组件和主窗口的 capturing 为 null，
  // 后端在缓冲可被取走的期间使头部的 capturing 保持为 1(为 0 时续写会丢弃排队的声音)
  readonly readsCapture: boolean;
  // 第 index 支的录音设备默认显示的名称：系统中不存在该支时核心使用它
  name(index: number): string;
  // 系统中存在设备的各支(每个编号至多一项)。无法查询设备时抛出；仅录音端点无法读取时仍返回，endpoint 为 null
  scan(): BackendMic[];
  // 连接第 index 支的声音缓冲；驱动尚未就绪时为 null，其他原因无法连接时抛出。
  // 返回的内存按 layout.ts 的布局附带头部，驱动写的一半(固定字段、sequence、capturing、packetSamples、dryCount、readCount)由后端或驱动维护。
  // 每次返回内存之后核心均调用一次 close(核心不使用它时也调用)；close 之后可再次 open，返回同一块或另一块内存
  open(index: number): Memory | null;
  // 断开第 index 支：此后核心不再读写 open 返回的内存
  close(index: number): void;
  // 第 index 支已连接期间，核心每次续写之后调用一次(now 是单调时钟，毫秒)：后端自行从缓冲中取采样时在此处取。
  // 出错时抛出：核心随即断开该支，下一次查询时 scan 仍给出 running 则重新 open
  service(index: number, now: number): void;
  // 第 index 支的录音音量恢复为 0 dB 并取消静音；无在用的录音端点时为 false，出错时抛出
  resetGain(index: number): boolean;
  // 以管理员身份安装或重新安装驱动，等待其结束。不提供该操作时给出 step 为 unsupported 的失败
  install(action: VirtualMicSetupAction): Promise<InstallOutcome>;
  // 以管理员身份卸载驱动，等待其结束；不区分驱动由谁安装。不提供该操作时给出 step 为 unsupported 的失败。
  // 仅供程序以卸载驱动的命令行开关启动时使用，核心不调用
  uninstall(): Promise<InstallOutcome>;
}
