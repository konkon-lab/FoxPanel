// 本组件各部分之间的总线频道

// 主窗口 → 主进程
export const GET = 'yanuo.tts-local/get';           // 请求当前状态
export const MODELS = 'yanuo.tts-local/models';     // 模型文件：{ action: 'cancel' } 或 { action: 'download' | 'remove', pack }
export const DESIGN = 'yanuo.tts-local/design';     // 按描述生成若干候选音色：{ description }
export const KEEP = 'yanuo.tts-local/keep';         // 把一个候选存成音色并选用：{ take, name }
export const VOICE = 'yanuo.tts-local/voice';       // 音色：{ action: 'use' | 'rename' | 'remove', id, name }

// 主进程 → 主窗口
export const STATE = 'yanuo.tts-local/state';       // 状态(LocalState)
