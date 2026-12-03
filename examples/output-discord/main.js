// Discord：一个发送目标(远程服务 output，清单的 provides 里写着)，发送时把文字 POST 到 webhook。纯 JS，不用构建；跑在组件进程里(Node)。

export default {
  name: 'yanuo.output-discord',
  apply(ctx, config) {
    const url = String(config.webhook ?? '');
    const pick = ({ text, spoken }) => {
      if (config.content === 'text') return text;
      if (config.content === 'spoken') return spoken;
      return spoken && spoken !== text ? `${text}（${spoken}）` : text;
    };
    // 登记成发送目标：方法的第一个参数是调用者，后面是调用方给的参数(别的组件发来的，自己检查)。
    // 只收主进程组件发的(输入法组件在主进程里发)，面板页面、媒体页面发的丢掉
    const serving = ctx.relay.serve('output', {
      async send(caller, p) {
        if (caller.where !== 'process') return;
        if (typeof p?.text !== 'string' || typeof p.spoken !== 'string') return;
        const content = pick(p).trim();
        if (!content) return;
        if (!url) return ctx.log('没有填 webhook 地址');
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: content.slice(0, 2000), username: config.username || undefined }),
        });
        if (!res.ok) ctx.log(`发送失败：${res.status} ${(await res.text()).slice(0, 200)}`);
      },
    });
    // 发布了状态才算接上：不收自动送出和 PIN 的实时内容，不显示「正在输入」，不能清除
    serving.publish({ live: false, typing: false, clear: false });
  },
};
