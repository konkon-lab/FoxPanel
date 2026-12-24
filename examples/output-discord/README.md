# Discord

发送目标：发送时把文字发到 Discord 频道。安装后默认停用，在主窗口「组件 → Discord」中填写 webhook 地址后启用。

- 在 Discord 频道设置 → 整合 → Webhook 里新建一个，复制地址。地址用系统凭据加密保存。
- 「发送内容」：原文（译文）/ 仅原文 / 仅译文(开了翻译组件时才有译文)。
- 只在按发送时发，自动送出和 PIN 不发(状态里 `live` 是 `false`)。

`main.js` 是纯 JS，不用构建，运行于组件进程(Node)：清单写 `provides: { "output": {} }`，用 `ctx.relay.serve('output', …)` 登记并发布状态，仅接受主进程组件发起的调用(`caller.where` 是 `process` 的，页面发来的调用予以忽略)，`fetch` 发请求，出错用 `ctx.log` 写日志。见 [SDK](../../docs/sdk.md#输入法组件规定的三个接口)。
