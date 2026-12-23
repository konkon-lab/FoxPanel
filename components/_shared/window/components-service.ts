// 组件管理提供的 components 服务，页面按 comps 取用；打包时内联，每个组件各有一份。
import { shallowRef } from 'vue';
import type { WindowComponentsService, WindowContext } from '@konkon-lab/foxpanel-sdk';

// 组件管理没有启用时为 null
export const comps = shallowRef<WindowComponentsService | null>(null);

// 存下服务，ctx 卸载时清空。清单必需 components 的组件在 apply 里调用；写为可选的在 ctx.inject(['components'], …) 的回调里调用
export function holdComponents(ctx: WindowContext): void {
  comps.value = ctx.components;
  ctx.effect(() => () => { comps.value = null; });
}
