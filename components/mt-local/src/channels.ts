// 本组件各部分之间的总线频道；状态(LocalState)经 ctx.state 发布

// 主窗口 → 主进程
export const MODELS = 'yanuo.mt-local/models';   // 模型文件：{ action: 'download' | 'cancel' | 'remove' }
