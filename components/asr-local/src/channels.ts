// 本组件各部分之间的总线频道；状态(LocalState)经 ctx.state 发布

// 主窗口 → 主进程
export const MODELS = 'yanuo.asr-local/models';   // 对模型文件的操作(_shared/pack-state.ts 的 ModelsOp)
