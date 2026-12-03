// 语音合成组件的主进程部分和媒体页部分之间的总线频道
export const PLAY = 'yanuo.tts/play';   // 主进程 → 媒体页：一段合成好的音频({ audio, mime })
