// 本组件各部分之间的总线频道

// 主窗口 → 主进程
export const GET = 'yanuo.tts-local/get';           // 请求当前状态
export const MODELS = 'yanuo.tts-local/models';     // 模型文件：{ action: 'cancel' } 或 { action: 'download' | 'remove', pack }
export const VOICE = 'yanuo.tts-local/voice';       // 音色：{ action: 'use' | 'rename' | 'remove', id, name }

// 主进程 → 主窗口
export const STATE = 'yanuo.tts-local/state';       // 状态(LocalState)
