// 媒体页面(隐藏窗口)：清单声明了 media 入口的组件的媒体页面代码在此运行，用来播放音频、打开麦克风；没有插槽。
// 组件的上下文里有 id、config、storage、bus、log、relay。要加载的组件或它们的设置变了时宿主让整页重载。

import { Context } from 'cordis';
import { fox, loadPlugin } from './services.ts';
import { importPlugin } from '../shared/component-services.ts';

const plan = await fox.plan();
if (plan.kind !== 'media') throw new Error('这一页不是媒体页面');
const root = new Context();
// 一个组件加载失败(已记进运行日志)不影响后面的
for (const c of plan.components) await loadPlugin(root, c, () => importPlugin(c.url)).catch(() => undefined);
