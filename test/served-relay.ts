// 测试用的 ctx.relay.serve：登记表是组件进程的 ServedTable(src/component-host/served.ts)，登记后未生效，生效与待命由测试推动。
// 记录登记、发布的状态和注销；发往组件的调用由测试发起
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller, MainContext, MainServices, Serving } from '@konkon-lab/foxpanel-sdk';
import { Owned } from '../src/component-host/owned.ts';
import { ServedTable, type Users } from '../src/component-host/served.ts';
import { loadMain, type Impl, type Parts } from './component-context.ts';

export class ServedRelay {
  readonly owned = new Owned();                 // 组件占用的资源，卸载时释放：登记随之注销
  readonly open: string[] = [];                 // 已登记且未注销的服务名，按登记的先后
  readonly published: [string, unknown][] = []; // 发布的状态：服务名、内容
  closed = 0;                                   // 注销的次数
  private readonly component: string;
  private readonly table: ServedTable;

  // info 是应用信息中各组件在用的服务，决定登记是否被用着
  constructor(component: string, info: () => Users = () => ({ components: [] })) {
    this.component = component;
    this.table = new ServedTable(info, (_id, _what, fn) => { fn(); });
  }

  readonly serve = (name: string, impl: Impl): Serving<unknown> => this.table.serve(name, this.component, impl, this.owned, {
    open: () => { if (!this.open.includes(name)) this.open.push(name); },
    publish: state => { this.published.push([name, state]); },
    close: () => {
      this.open.splice(this.open.indexOf(name), 1);
      this.closed++;
    },
  });

  // 宿主告知 name 的登记生效(on 为假：转为待命)
  activate(name: string, on = true): void {
    assert.ok(this.open.includes(name), `没有登记 ${name}`);
    this.table.setActive(name, this.component, on);
  }

  // 应用信息变化后重新计算各登记是否被用着
  infoChanged(): void {
    this.table.infoChanged();
  }

  // 宿主转来的一次调用：没有登记、实现中没有该方法、方法抛出异常时返回的 promise 失败
  async call(name: string, caller: Caller, method: string, ...args: unknown[]): Promise<unknown> {
    const impl = this.table.impl(name, this.component);
    if (!impl) throw new Error(`没有登记 ${name}`);
    const fn = Object.hasOwn(impl, method) ? impl[method] : undefined;
    if (typeof fn !== 'function') throw new Error(`${name} 不存在方法 ${method}`);
    return await Reflect.apply(fn, impl, [caller, ...args]) as unknown;
  }
}

// 加载一个仅以 serve 登记远程服务的组件，返回它的登记；parts 为它用到的其他服务
export async function loadServing(t: TestContext, serve: (ctx: MainContext) => unknown, parts: Parts<MainServices> = {}): Promise<ServedRelay> {
  const relay = new ServedRelay('yanuo.test');
  await loadMain(t, { apply: ctx => { serve(ctx); } }, { relay: { serve: relay.serve }, ...parts }, { owned: relay.owned });
  return relay;
}
