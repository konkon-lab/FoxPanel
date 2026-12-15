// 本组件各部分之间的总线频道

// 主窗口 → 主进程
export const GET = 'yanuo.tts-local/get';           // 请求当前状态
export const MODELS = 'yanuo.tts-local/models';     // 模型文件：{ action: 'cancel' } 或 { action: 'download' | 'remove', pack }
export const DESIGN = 'yanuo.tts-local/design';     // 按描述生成若干候选音色：{ description }
export const KEEP = 'yanuo.tts-local/keep';         // 把一个候选存成音色并选用：{ take, name }
export const VOICE = 'yanuo.tts-local/voice';       // 音色：{ action: 'use' | 'rename' | 'remove', id, name }
export const PLAY = 'yanuo.tts-local/play';         // 试听：{ voice: id } 或 { take: 序号 }；null = 停下

// 主进程 → 主窗口
export const STATE = 'yanuo.tts-local/state';       // 状态(LocalState)

// 主进程 ↔ 媒体页
export const AUDIO = 'yanuo.tts-local/audio';       // 主进程 → 媒体页：待播放的片段 { serial: 片段序号, wav: WAV 数据(Uint8Array) }；null = 停止播放
export const PLAYED = 'yanuo.tts-local/played';     // 媒体页 → 主进程：该序号的片段已播放完毕或无法播放；null = 页面已加载完成，当前无播放
