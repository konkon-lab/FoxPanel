// 语音合成组件的主进程部分和媒体页部分之间的总线频道
export const PLAY = 'yanuo.tts/play';   // 主进程 → 媒体页：一段合成完成的音频({ audio, mime }；输出到虚拟麦克风时附带句子编号 seq)
// 媒体页 → 主进程：一句解码所得的一块采样({ seq, index, last, pcm })，解码失败时为 { seq, failed: true }
export const PCM = 'yanuo.tts/pcm';

// 送入虚拟麦克风的采样：单声道 16 位小端 PCM
export const MIC_SAMPLE_RATE = 48000;   // 采样率(Hz)
export const MIC_CHUNK_BYTES = 48000;   // 单块的最大字节数(0.5 秒)

// 设置 output 的值：播放到播放设备，或送入虚拟麦克风；其他值按播放设备处理
export type Output = 'device' | 'virtualMic';
export const outputOf = (config: Readonly<Record<string, unknown>>): Output => (config['output'] === 'virtualMic' ? 'virtualMic' : 'device');
