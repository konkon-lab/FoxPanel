// 读清单 requires 的服务交出的设置(ctx.exposed)：没交出时抛出，组件加载失败，原因记在运行日志里。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';

// 服务 service 交出的设置项 key(文字)；这个服务一项都没交出、没有这一项、这一项不是文字时抛出
export function exposedText(ctx: Pick<MainContext, 'exposed'>, service: string, key: string): string {
  const part = Object.hasOwn(ctx.exposed, service) ? ctx.exposed[service] : undefined;
  if (!part) throw new Error(`service "${service}" exposes no settings`);
  const value = Object.hasOwn(part, key) ? part[key] : undefined;
  if (typeof value !== 'string') throw new Error(`service "${service}" does not expose "${key}"`);
  return value;
}
