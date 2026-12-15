// 本组件登记的远程服务是否被使用：登记生效，且有启用的组件在清单 uses、requires 中声明了该服务。

import type { MainContext, Serving } from '@konkon-lab/foxpanel-sdk';

type Registration = Pick<Serving<never>, 'active' | 'watch'>;

export function isUsed(ctx: MainContext, serving: Registration, service: string): boolean {
  return serving.active
    && ctx.app.info.components.some(c => c.active && [...c.manifest.uses ?? [], ...c.manifest.requires ?? []].includes(service));
}

// 服务在未使用与已使用之间切换时回调；登记时已被使用的亦回调一次
export function followUsed(ctx: MainContext, serving: Registration, service: string, changed: (used: boolean) => void): void {
  let used = false;
  const follow = (): void => {
    const now = isUsed(ctx, serving, service);
    if (now === used) return;
    used = now;
    changed(now);
  };
  serving.watch(follow);
  ctx.app.watch(follow);
  follow();
}
