// 画布页面宿主：主进程组件自己开的离屏页面，一页只加载开它的组件包里的一个入口。向宿主取这一页的计划和外观，
// 建 Cordis 根上下文(全局服务只有 i18n)，入口的上下文里有 id、config、storage、bus、log、relay、slot(整页的根元素，透明底)。
// 计划(入口文件、组件的设置)变了由宿主让整页重载；深色和界面语言变了只换外观，不重载。

import { Context } from 'cordis';
import { followLook, i18nService, look } from './look.ts';
import { fox, loadPlugin } from './services.ts';
import { slotService } from './slot.ts';
import { importPlugin } from '../shared/component-services.ts';
import './style.css';

const rootEl = document.getElementById('root')!;

// 回调不返回值：返回值需跨越 preload 隔离边界，响应式对象无法传递
fox.onLook(next => { Object.assign(look, next); });
followLook(document.documentElement, [rootEl]);

Object.assign(look, await fox.look());
const plan = await fox.plan();
if (plan.kind !== 'canvas') throw new Error('这一页不是画布页面');
const root = new Context();
root.provide('i18n', i18nService);
// 加载失败已记进运行日志
const { component } = plan;
await loadPlugin(root, component, () => importPlugin(component.url), { slot: slotService(rootEl) }).catch(() => undefined);
