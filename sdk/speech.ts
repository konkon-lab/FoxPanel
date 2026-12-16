// 语音合成的约定(预装的语音合成组件定)：远程服务 synthesizer，由做合成的组件实现。
// 实现的组件清单写 provides: ["synthesizer"]，主进程代码里用 ctx.relay.serve 登记并发布状态(发布后视为可用)；
// 语音合成组件调用用户选用的合成服务，播放、播放设备和本地监听由语音合成组件负责。宿主只转发，不看内容。
// 仅接受主进程组件的调用(调用者的 where 是 process)：面板页面、媒体页面发的，实现应返回失败。

// 合成好的一段音频
export interface SynthesizedAudio {
  audio: Uint8Array;   // 整段音频文件的内容
  mime: string;        // 音频的类型，如 audio/mpeg、audio/wav
}

// 远程服务 synthesizer 的状态：没有内容，发布即表示合成服务可用
export type SynthesizerState = Record<string, never>;

// 远程服务 synthesizer 能调的方法
export interface SynthesizerCalls {
  // 把一句文字合成音频；出错时调用失败。语音合成组件最多等 45 秒，返回的不是 { audio: Uint8Array, mime: 字符串 } 时这一句不播放
  synthesize(text: string): SynthesizedAudio;
}
