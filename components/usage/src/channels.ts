// 用量组件用的总线频道。账本不经 ctx.state 发布：组件的状态超过 256 KB 时被丢弃，最多 400 天的账本可能超过该上限
export const BOOK = 'yanuo.usage/book';              // 主进程 → 主窗口：整本账
export const GET = 'yanuo.usage/get';                // 主窗口 → 主进程：请求账本
export const REMOVED = 'core/component-removed';     // 核心 → 各组件：一个组件卸载完了，数据是它的 id
