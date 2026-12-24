// 组件上报给宿主的两项内容：ctx.status(状态栏的一项)、ctx.state(组件自己的状态，宿主转给本组件在主窗口和面板页面里的部分)。

import type { StateService, StatusService } from '../shared/public/main.ts';
import type { Link } from './link.ts';
import type { Owned } from './owned.ts';

export interface StatePart {
  statusFor(id: string, owner: Owned): StatusService;   // 一个组件的 ctx.status；owner 记录卸载时需释放的资源
  stateFor(id: string, owner: Owned): StateService;     // 一个组件的 ctx.state
  unloaded(id: string): void;                           // 组件卸载完(资源释放之后)：发布过状态的发清空
}

export function statePart({ post }: Link): StatePart {
  const stated = new Set<string>();   // 发布过状态的组件
  return {
    // 上报过的组件卸载时移除其状态栏项，之后不再上报
    statusFor(id, owner) {
      let reported = false;
      return {
        set(item) {
          if (owner.released) return;
          post({ t: 'status', component: id, item: item ?? null });
          if (!reported) owner.add(() => post({ t: 'status', component: id, item: null }));
          reported = true;
        },
      };
    },
    // 组件卸载之后不再发布
    stateFor: (id, owner) => ({
      set(value) {
        if (owner.released) return;
        stated.add(id);
        post({ t: 'state', component: id, value: value ?? null });
      },
    }),
    unloaded(id) {
      if (stated.delete(id)) post({ t: 'state', component: id, value: null });
    },
  };
}
