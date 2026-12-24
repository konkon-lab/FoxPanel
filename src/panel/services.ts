// 面板页面、媒体页面、画布页面共用的组件服务和组件加载：日志、组件自己的数据、总线、远程服务。

import type { Context, Plugin } from 'cordis';
import { createRelay } from './relay.ts';
import { createBus, importPlugin, storageOver, watchWaiting } from '../shared/component-services.ts';
import type { LogLevel } from '../shared/public/base.ts';
import type { StorageService } from '../shared/public/services.ts';
import type { PageApi, PageComponent } from '../shared/types.ts';
import { errorText, plainApi } from '../shared/util.ts';

// 这几种页面的 window.fox 是窄 preload 挂上去的 PageApi；参数先转成普通数据，响应式的值也能直接传
export const fox = plainApi((window as unknown as { fox: PageApi }).fox);

// 组件写日志：进主窗口的运行日志
const logService = (id: string) => (text: string, level?: LogLevel): void => fox.logWrite(id, String(text), level);

// 组件自己的数据：宿主读写 userData/component-data/<id>.json
const storageService = (id: string): StorageService => storageOver(op => fox.storageCall(id, op));

// 总线：页面里的组件之间直接送达，同时经宿主转给组件进程和别的页面；有组件监听的频道向宿主登记，宿主只把登记了的频道送来
const bus = createBus(
  (channel, data) => fox.busSend(channel, data),
  (channel, e) => console.error(`总线 ${channel}：`, e),
  (channel, on) => fox.busListen(channel, on),
);
fox.onBus(bus.deliver);

// 远程服务：这一页的组件共用一份；被宿主拒绝的订阅和调用、状态回调里的异常写到控制台
export const relay = createRelay(fox, (what, e) => console.error(`${what}：`, e));

// 加载一个组件：在带 id / config / storage / bus / log / relay(和 extra)的子上下文里 plugin 它的入口；
// 不给 plugin 时 import 组件的入口取默认导出。插件等待 inject 的服务时不阻塞加载，服务可用后插件自行启动；
// 每个组件从自己加载时起过 WAIT_LOG_MS 仍在等的，写进运行日志。
// 失败时取消它登记的总线监听、写进运行日志并抛出
export async function loadPlugin(root: Context, c: PageComponent, extra: Record<string, unknown> = {}, plugin?: Plugin): Promise<void> {
  const { bus: own, close } = bus.open();
  const ctx = root.extend({ id: c.id, config: c.config, storage: storageService(c.id), bus: own, log: logService(c.id), relay, ...extra });
  try {
    const entry = plugin ?? ('url' in c ? await importPlugin(c.url) : undefined);
    if (!entry) throw new Error('入口没有默认导出');
    const fiber = ctx.plugin(entry, c.config);
    watchWaiting(root, fiber, text => fox.logWrite(c.id, text, 'warn'));
    await fiber;
  } catch (e) {
    console.error(`组件 ${c.id}：`, e);
    fox.logWrite(c.id, `page load failed: ${errorText(e)}`, 'error');
    close();
    throw e;
  }
}
