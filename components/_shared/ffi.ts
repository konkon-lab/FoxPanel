// koffi 的公共部分：源文件是核心的 src/native/ffi.ts，主进程、VR 运行时和组件用同一份，构建时各自内联。
// 仅供组件的主进程代码导入：此文件按名称导入 koffi，组件的工作线程只能按地址加载(worker-koffi.ts)，构建和测试均不接受。
// 工作线程里的绑定因此自行写出指针的字节数，自行持有库句柄。

export * from '../../src/native/ffi.ts';
