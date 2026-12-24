// 翻译服务的约定(平台的能力约定，任何功能均可使用)：远程服务 translator，由负责翻译的组件实现。
// 实现的组件清单写 provides: { "translator": {} }，主进程代码里用 ctx.relay.serve 登记并发布状态(发布后视为可用)；
// 使用方调用全程序选用的翻译服务，目标语言、提示词和译文的缓存由使用方负责；预装的使用方是翻译组件和截图翻译组件。宿主仅转发，不检查内容。
// 仅接受主进程组件的调用(调用者的 where 是 process)：面板页面、媒体页面、画布页面发的，实现应返回失败。

// 远程服务 translator 的状态：发布即表示翻译服务可用
export interface TranslatorState {
  prompt: boolean;   // true = translate 的提示词会被采用；false = 该翻译服务忽略提示词
}

// 远程服务 translator 能调的方法
export interface TranslatorCalls {
  // 把一段文字翻译成 target，返回译文。target 是规范写法的 BCP 47 语言标签(预装的翻译组件给的是 ja、en、zh-Hans、zh-Hant、ko、yue、fr、de、es、ru 之一)；
  // 源语言由实现自行识别。prompt 是调用方给的附加要求(纯文字)，空串 = 没有；状态的 prompt 为假的实现不看它。
  // 出错、不会这个目标语言时调用失败。须在 10 秒内返回，调用方最多等待 12 秒；返回非空文字以外的结果也视为失败
  translate(text: string, target: string, prompt: string): string;
}

declare module '../src/shared/public/services.ts' {
  interface RemoteMap {
    translator: { state: TranslatorState; calls: TranslatorCalls };
  }
}
