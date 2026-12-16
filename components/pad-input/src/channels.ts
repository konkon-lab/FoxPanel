// 手柄输入组件使用的总线频道
export const GET = 'yanuo.pad-input/get';             // 主窗口 → 主进程：请求显示方的当前状态
export const STATE = 'yanuo.pad-input/state';         // 主进程 → 主窗口：显示方的状态(HostState)
export const SHOWN = 'yanuo.pad-input/shown';         // 面板页面 → 主进程：手柄输入面板是否正在显示
export const ASK = 'yanuo.pad-input/ask';             // 主进程 → 面板页面：请求再发一次 SHOWN
export const BINDINGS ='yanuo.pad-input/bindings';   // 主窗口 → 主进程：打开手柄按键绑定界面
