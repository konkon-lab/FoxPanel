// 语音合成的约定(预装的语音合成组件 yanuo.tts 定)：远程服务 synthesizer，由做合成的组件实现。
// 实现的组件清单写 provides: ["synthesizer"]，主进程代码里用 ctx.relay.serve 登记并发布状态(发布了才算接上)；
// 语音合成组件按用户选的那一家来调，播放、播放设备和本地监听归它。宿主只转发，不看内容。
// 只收主进程组件发的调用(调用者的 where 是 process)：面板页面、媒体页面发的，实现要按失败回。

// 合成好的一段音频
export interface SynthesizedAudio {
  audio: Uint8Array;   // 整段音频文件的内容
  mime: string;        // 音频的类型，如 audio/mpeg、audio/wav
}

// 远程服务 synthesizer 的状态：没有内容，发布了就表示合成接上了
export type SynthesizerState = Record<string, never>;

// 远程服务 synthesizer 能调的方法
export interface SynthesizerCalls {
  // 把一句文字合成音频；出错时调用失败。语音合成组件最多等 45 秒，返回的不是 { audio: Uint8Array, mime: 字符串 } 时这一句不播放
  synthesize(text: string): SynthesizedAudio;
}
