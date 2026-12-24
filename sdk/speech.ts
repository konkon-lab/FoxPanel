// 合成服务的约定(平台的能力约定，任何功能均可使用)：远程服务 synthesizer，由负责合成的组件实现。
// 实现的组件清单写 provides: { "synthesizer": {} }，主进程代码里用 ctx.relay.serve 登记并发布状态(发布后视为可用)；
// 使用方调用全程序选用的合成服务，播放、播放设备和本地监听由使用方负责；预装的使用方是语音合成组件。宿主仅转发，不检查内容。
// 仅接受主进程组件的调用(调用者的 where 是 process)：面板页面、媒体页面、画布页面发的，实现应返回失败。

// 合成好的一段音频
export interface SynthesizedAudio {
  audio: Uint8Array;   // 整段音频文件的内容
  mime: string;        // 音频的类型，如 audio/mpeg、audio/wav
}

// 远程服务 synthesizer 的状态：没有内容，发布即表示合成服务可用
export type SynthesizerState = Record<string, never>;

// 远程服务 synthesizer 能调的方法
export interface SynthesizerCalls {
  // 将一句文字合成为音频；出错时调用失败。预装的语音合成组件最多等待 45 秒，返回值不是 { audio: Uint8Array, mime: 字符串 } 时该句不播放
  synthesize(text: string): SynthesizedAudio;
}

declare module '../src/shared/public/services.ts' {
  interface RemoteMap {
    synthesizer: { state: SynthesizerState; calls: SynthesizerCalls };
  }
}
