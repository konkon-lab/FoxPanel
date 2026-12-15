// 翻译的约定(预装的翻译组件定)：远程服务 translator，由做翻译的组件实现。
// 实现的组件清单写 provides: ["translator"]，主进程代码里用 ctx.relay.serve 登记并发布状态(发布了才算接上)；
// 翻译组件按用户选的那一家来调，目标语言、最近译文的缓存归它；别的组件用生效的那一家。宿主只转发，不看内容。
// 只收主进程组件发的调用(调用者的 where 是 process)：面板页面、媒体页面发的，实现要按失败回。

// 远程服务 translator 的状态：发布了就表示翻译接上了
export interface TranslatorState {
  prompt: boolean;   // true = translate 的提示词会用上；false = 这一家不看提示词，给了也和没给一样
}

// 远程服务 translator 能调的方法
export interface TranslatorCalls {
  // 把一段文字翻译成 target，返回译文。target 是规范写法的 BCP 47 语言标签(预装的翻译组件给的是 ja、en、zh-Hans、zh-Hant、ko、yue、fr、de、es、ru 之一)；
  // 源语言由实现自己认。prompt 是调用方给的附加要求(纯文字)，空串 = 没有；状态的 prompt 为假的实现不看它。
  // 出错、不会这个目标语言时调用失败。要在 10 秒内回来，调用方等 12 秒；返回的不是非空文字也按失败算
  translate(text: string, target: string, prompt: string): string;
}
