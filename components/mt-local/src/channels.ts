// 本组件各部分之间的总线频道

// 主窗口 → 主进程
export const GET = 'yanuo.mt-local/get';         // 请求当前状态
export const MODELS = 'yanuo.mt-local/models';   // 模型文件：{ action: 'download' | 'cancel' | 'remove' }

// 主进程 → 主窗口
export const STATE = 'yanuo.mt-local/state';     // 状态(LocalState)
