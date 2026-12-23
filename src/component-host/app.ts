// 组件的 ctx.app：宿主推来的应用信息，对应用的操作(启停一个组件，可启停的范围由宿主决定；系统剪贴板)。

import type { AppService } from '@konkon-lab/foxpanel-sdk';
import type { AppInfo } from '../shared/host-protocol.ts';
import type { Link } from './link.ts';
import type { Owned } from './owned.ts';

export interface AppPart {
  readonly info: AppInfo;                              // 当前的应用信息(第一条 info 到之前是空的)
  serviceFor(id: string, owner: Owned): AppService;    // 一个组件的 ctx.app；owner 记录卸载时需释放的资源
  // 应用信息变化分两步：set 记录新的一份，notify 调用各组件登记的回调。入口在两步之间让远程服务按新的一份重算
  set(info: AppInfo): void;
  notify(): void;
}

export function appPart({ post, ask, guard }: Link): AppPart {
  let info: AppInfo = { version: '', packaged: false, locale: 'zh-Hans', components: [] };
  const listeners = new Set<{ id: string; fn: (info: AppInfo) => void }>();   // 应用信息变化时调用的回调，id 为登记该回调的组件
  return {
    get info() { return info; },
    serviceFor: (id, owner) => ({
      get info() { return info; },
      watch(fn) {
        const mine = { id, fn };
        listeners.add(mine);
        return owner.add(() => listeners.delete(mine));
      },
      setOn: (target, on) => post({ t: 'setOn', component: id, id: String(target), on: on === true }),
      clipboard: {
        read: () => ask(req => ({ t: 'clipRead', req })) as Promise<string>,
        write: text => post({ t: 'clipWrite', text: String(text) }),
      },
    }),
    set(next) {
      info = next;
    },
    notify() {
      for (const l of [...listeners]) guard(l.id, 'app info', () => l.fn(info));
    },
  };
}
