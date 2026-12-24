// 应用信息和主进程组件的通用请求：程序版本、界面语言、已安装的组件合成 AppInfo，发生变化时推送给全部组件进程；
// 组件请求的启停组件、读写系统剪贴板，分别交由组件管理或系统处理。

import type { ComponentHosts } from './components/hosts.ts';
import type { PartHost } from './components/part.ts';
import type { Log } from './logs.ts';
import type { KindOf, Received } from '../shared/host-protocol.ts';
import { isProviderOf, wantsOf } from '../shared/manifest.ts';
import type { Locale } from '../shared/public/base.ts';
import type { AppInfo } from '../shared/public/main.ts';
import { errorText } from '../shared/util.ts';

// 这里用到的组件进程接口：全部进程，以及发出请求的进程
type Hosts = Pick<ComponentHosts, 'broadcast'>;
type Asker = Pick<PartHost, 'reply' | 'runs'>;

export interface AppBridgeDeps {
  hosts(): Hosts;
  version: string;                         // 程序版本
  packaged: boolean;                       // 是安装包里的程序
  runtime: AppInfo['runtime'];             // 启动耗时、首选显卡的厂商编号
  locale(): Locale;                        // 界面语言
  components(): AppInfo['components'];     // 装着的全部组件，按组件顺序
  setOn(id: string, on: boolean): void;    // 开关一个组件：只动这一个，它依赖的组件的开关不动
  clipboard: { readText(): Promise<string>; writeText(text: string): Promise<void> };   // 系统剪贴板
  log: Log;
}

export class AppBridge {
  private readonly deps: AppBridgeDeps;
  private sig = '';   // 上次推给组件进程的 AppInfo(JSON)

  constructor(deps: AppBridgeDeps) {
    this.deps = deps;
  }

  // 当前的应用信息
  info(): AppInfo {
    const { version, packaged, runtime } = this.deps;
    return { version, packaged, runtime, locale: this.deps.locale(), components: this.deps.components() };
  }

  // 组件或界面语言变化时向全部组件进程推送应用信息(内容未变化时不推送)
  refresh(): void {
    const info = this.info();
    const sig = JSON.stringify(info);
    if (sig === this.sig) return;
    this.sig = sig;
    this.deps.hosts().broadcast({ t: 'info', info });
  }

  // asker 能不能开关 target：asker 在发请求的进程里，target 的清单 provides 里有 asker 用到的服务名(wantsOf)。
  // 其他组件的启停由组件管理(主窗口)负责；页面能经远程服务让提供方发这个请求，所以在这里限制
  private switches(asker: string, target: string, host: Asker): boolean {
    if (!host.runs(asker)) return false;
    const all = this.deps.components();
    const mine = all.find(c => c.id === asker)?.manifest;
    const other = all.find(c => c.id === target)?.manifest;
    return mine !== undefined && other !== undefined && wantsOf(mine).some(name => isProviderOf(other, name));
  }

  // 组件进程发来的请求；带 req 的用 host.reply 回
  message(m: Received<KindOf<'app'>>, host: Asker): void {
    switch (m.t) {
      case 'setOn': {
        const target = m['id'];
        if (typeof target === 'string' && this.switches(m.component, target, host)) this.deps.setOn(target, m['on'] === true);
        return;
      }
      case 'clipRead':
        // 无法读取时回空串，原因记日志
        this.deps.clipboard.readText().then(t => host.reply(m.req, t), (e: unknown) => {
          this.deps.log(`cannot read the clipboard: ${errorText(e)}`, 'warn');
          host.reply(m.req, '');
        });
        return;
      case 'clipWrite': {
        const text = m['text'];
        if (typeof text !== 'string') return;
        this.deps.clipboard.writeText(text).catch((e: unknown) => this.deps.log(`cannot write the clipboard: ${errorText(e)}`, 'warn'));
        return;
      }
      default: m satisfies never;
    }
  }
}
