// 远程服务的通道：一个主进程组件登记成某个名字的提供方，发布一份状态、接收调用；别的组件进程和页面订阅状态、发调用。
// 使用方有两种用法：仅使用生效的提供方(同名提供者中被选用者，由 deps.serving 确定)，或订阅全部提供方、指定组件发调用(只有组件进程能这样用)。
// 核心不检查状态和参数的内容，仅负责确定生效的提供方、订阅方及调用来源；每个登记生效没有也告诉提供方自己。

import { POLICY, type Ipc } from './ipc.ts';
import { plainSize } from './payload.ts';
import { usesRemote, type Senders } from './senders.ts';
import type { RelayProvider, RelayRequest, ToProcess } from '../shared/host-protocol.ts';
import { IPC, type Caller, type Log } from '../shared/types.ts';

export const CALL_MS = 15_000;       // 等待结果的调用的默认超时(毫秒)；调用指定的等待时间短于此值时按此值计算
export const CALL_MAX_MS = 60_000;   // 等结果的调用最长等这么久(毫秒)
export const ARGS_MAX = 64 * 1024;   // 一次调用的参数存成 JSON 的大小上限(字节；二进制缓冲按字节数加上)
const WARN_MS = 10_000;              // 同一个来源的同一句警告最少隔这么久写一行(毫秒)
const LATE_KEEP = 256;               // 超时调用记录的数量上限(用于提供方延迟返回结果时写警告)

// 这里用到的组件进程接口
export interface RelayHost {
  post(m: ToProcess): void;
  reply(req: number, value: unknown, error?: string): void;   // 回这个进程带 req 的请求；error 有值时返回失败
  runs(id: string): boolean;                                  // 这个进程里有这个组件
}

export interface RelayDeps {
  providers(name: string): readonly string[];                 // 在用的组件里清单 provides 有这个名字的，按组件顺序
  serving(name: string): string | undefined;                  // 这个名字生效的提供者(组件 id)；没有时为 undefined
  senders: Senders;                                           // 各页面可访问的远程服务
  // 把状态和生效提供方的组件 id(没有时 null)发给一个页面(webContents 的 id)
  toPage(id: number, name: string, state: unknown, provider: string | null): void;
  changed(): void;                                            // 登记了的提供方、生效的提供方、有没有人订阅变了(待命的登记可能跟着变)
  log: Log;
  now?(): number;   // 当前时间(毫秒)，警告的限频用；不给时用系统时钟
}

// 一个登记了的提供方：所在的进程、组件 id、它最近发布的状态(没发布过为 null)、已通知其的生效状态(未通知过为 null)
interface Provider {
  host: RelayHost;
  component: string;
  state: unknown;
  told: boolean | null;
}

// 一次调用的结果交给它；error 有值时是失败
type Done = (value: unknown, error?: string) => void;

// 一次调用的内容，都还没收窄：to = 指定的提供方(组件 id)，wait = 等结果等多久(毫秒)
interface CallAsk {
  name: unknown;
  to?: unknown;
  method: unknown;
  args: unknown;
  wait?: unknown;
}

// 等提供方回结果的一次调用：name 是服务名，direct = 指定了提供方、发起的进程订阅着全部提供方，
// from 是发起的组件进程(页面和核心发的为 null)
interface Pending {
  name: string;
  provider: Provider;
  direct: boolean;
  from: RelayHost | null;
  timer: NodeJS.Timeout;
  done: Done;
}

// 超时了的一次调用：提供方所在的进程和组件 id、服务名、方法名
interface Late {
  host: RelayHost;
  component: string;
  name: string;
  method: string;
}

// 方法名的格式：字母、数字、下划线、$，不以数字开头，最长 64 个字符
const METHOD = /^[A-Za-z_$][\w$]{0,63}$/;

// 等结果的调用等多久(毫秒)：wait 是有限的正数时夹在 CALL_MS 和 CALL_MAX_MS 之间，别的都是 CALL_MS
function waitMs(wait: unknown): number {
  if (typeof wait !== 'number' || !Number.isFinite(wait) || wait <= 0) return CALL_MS;
  return Math.min(Math.max(wait, CALL_MS), CALL_MAX_MS);
}

export class ServiceRelay {
  private readonly deps: RelayDeps;
  private readonly registered = new Map<string, Provider[]>();        // 服务名 → 已登记的提供方(含生效的和待命的)
  private readonly serving = new Map<string, Provider>();             // 服务名 → 生效的提供方
  private readonly hostUsers = new Map<string, Set<RelayHost>>();     // 服务名 → 订阅了状态的组件进程
  private readonly pageUsers = new Map<string, Set<number>>();        // 服务名 → 订阅了状态的页面(webContents 的 id)
  private readonly everyUsers = new Map<string, Set<RelayHost>>();    // 服务名 → 订阅了全部提供方的组件进程
  private readonly listed = new Map<string, string>();                // 服务名 → 最近一份全部提供方的名单(组件 id，JSON)
  private readonly inUse = new Set<string>();                         // 最近一次数的时候，有人订阅着状态的服务名
  private readonly missed = new Map<string, Set<number>>();           // 服务名 → 无权访问该服务期间未收到状态的页面
  private readonly pending = new Map<number, Pending>();              // 请求号 → 等结果的调用
  private readonly late = new Map<number, Late>();                    // 请求号 → 超时了的调用，按超时的先后
  private readonly warned = new Map<string, number>();                // 警告的内容 → 上次写它的时间
  private nextReq = 0;

  constructor(deps: RelayDeps) {
    this.deps = deps;
  }

  // name 的状态；没有生效的提供方、或它还没发布过时为 null
  state(name: string): unknown {
    return this.serving.get(name)?.state ?? null;
  }

  // name 生效的提供方的组件 id；没有时为 null
  private provider(name: string): string | null {
    return this.serving.get(name)?.component ?? null;
  }

  // 组件变了(开关、顺序、装卸)：每个名字重新认生效的提供方，有人订阅着状态的名字重新数
  sync(): void {
    let moved = false;
    for (const name of [...this.registered.keys()]) moved = this.settle(name) || moved;
    moved = this.recount() || moved;
    if (moved) this.deps.changed();
  }

  // 页面的登记变了(页面关了、它够得着的远程服务换了)：有人订阅着状态的名字重新数
  pagesChanged(): void {
    if (this.recount()) this.deps.changed();
  }

  // 认 name 生效的提供方：登记了的里面，组件为 deps.serving 指定者；其未登记时该服务无提供方。
  // 无法送达提供方的待结果调用返回失败；状态或生效的提供方变了就发给订阅方；各个登记生效没有告诉它所在的进程；
  // 全部提供方的名单(组件 id)变了、或 relist 为真时，名单发给订阅了全部提供方的进程。
  // 返回生效的提供方或名单变了没有
  private settle(name: string, relist = false): boolean {
    const first = this.deps.serving(name);
    const old = this.serving.get(name);
    const next = this.registered.get(name)?.find(p => p.component === first);
    if (next) this.serving.set(name, next);
    else this.serving.delete(name);
    this.drop(name);
    if ((next?.state ?? null) !== (old?.state ?? null) || next?.component !== old?.component) this.broadcast(name);
    this.announce(name);
    const ids = JSON.stringify(this.every(name).map(p => p.component));
    const reordered = ids !== (this.listed.get(name) ?? '[]');
    if (reordered || relist) this.list(name);
    return next !== old || reordered;
  }

  // name 的全部提供方：登记了的、组件还在同名提供者里的，按组件顺序
  private every(name: string): Provider[] {
    const registered = this.registered.get(name) ?? [];
    return this.deps.providers(name).flatMap(id => registered.filter(p => p.component === id));
  }

  // name 的待结果调用中无法送达提供方的返回失败。未指定提供方的：其提供方须仍处于生效状态；
  // 已指定提供方的：该登记须仍在全部提供方中，且发起进程须仍订阅全部提供方
  private drop(name: string): void {
    const every = this.every(name);
    const serving = this.serving.get(name);
    const subscribed = this.everyUsers.get(name);
    for (const [req, p] of [...this.pending]) {
      if (p.name !== name) continue;
      const served = p.direct ? every.includes(p.provider) : p.provider === serving;
      if (served && (!p.direct || (p.from !== null && subscribed?.has(p.from) === true))) continue;
      this.pending.delete(req);
      clearTimeout(p.timer);
      p.done(null, served ? `没有订阅 ${name} 的全部提供方` : `提供 ${name} 的组件已停止`);
    }
  }

  // name 的每个登记生效没有，和上次告诉它的不一样时发给它所在的进程(只发给那一个进程)；
  // 转为待命的通知先于转为生效的通知发送
  private announce(name: string): void {
    const serving = this.serving.get(name);
    const changed = (this.registered.get(name) ?? []).filter(p => p.told !== (p === serving));
    for (const p of [...changed.filter(p => p !== serving), ...changed.filter(p => p === serving)]) {
      p.told = p === serving;
      p.host.post({ t: 'rvActive', name, component: p.component, on: p.told });
    }
  }

  // 有组件进程或页面用 use 订阅着 name 的状态(页面须仍处于登记状态且有权访问该服务)。
  // 只数实际的订阅，不看清单、不数 every；和提供方把手上的 Serving.used(组件进程按清单 uses、requires 算)不是一回事
  private subscribed(name: string): boolean {
    if (this.hostUsers.get(name)?.size) return true;
    for (const id of this.pageUsers.get(name) ?? []) {
      const info = this.deps.senders.get(id);
      if (info && usesRemote(info, name)) return true;
    }
    return false;
  }

  // 重新数哪些名字有人订阅着状态：清除已关闭页面的订阅；仍已登记但当前无权访问该服务的页面保留订阅，但不计入。
  // 无权访问期间未收到状态的页面恢复访问后，重新发送当前状态。返回统计结果是否与上次不同
  private recount(): boolean {
    let moved = false;
    for (const name of new Set([...this.hostUsers.keys(), ...this.pageUsers.keys(), ...this.inUse])) {
      const pages = this.pageUsers.get(name);
      const missed = this.missed.get(name);
      for (const id of [...pages ?? []]) {
        const info = this.deps.senders.get(id);
        if (!info) {
          pages?.delete(id);
          missed?.delete(id);
        } else if (missed?.has(id) && usesRemote(info, name)) {
          missed.delete(id);
          this.deps.toPage(id, name, this.state(name), this.provider(name));
        }
      }
      const subscribed = this.subscribed(name);
      if (subscribed === this.inUse.has(name)) continue;
      if (subscribed) this.inUse.add(name);
      else this.inUse.delete(name);
      moved = true;
    }
    return moved;
  }

  // 待命的登记：组件 id → 服务名。一个登记算待命：它在全部提供方里、没生效，这个名字有别的登记在生效，
  // 并且有组件进程或页面订阅着这个名字的状态。只被订阅全部提供方的名字、没有登记在生效的名字，都没有待命的
  standby(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const name of this.registered.keys()) {
      const serving = this.serving.get(name);
      if (!serving || !this.subscribed(name)) continue;
      for (const p of this.every(name)) if (p !== serving) out.set(p.component, [...out.get(p.component) ?? [], name]);
    }
    return out;
  }

  // name 的全部提供方和各自的状态(没发布过、发布的是 undefined 的为 null)
  private provided(name: string): RelayProvider[] {
    return this.every(name).map(p => ({ component: p.component, state: p.state ?? null }));
  }

  // name 的全部提供方和各自的状态发给订阅了全部提供方的进程
  private list(name: string): void {
    const list = this.provided(name);
    if (list.length) this.listed.set(name, JSON.stringify(list.map(p => p.component)));
    else this.listed.delete(name);
    for (const host of this.everyUsers.get(name) ?? []) host.post({ t: 'rvList', name, list });
  }

  // name 的状态和生效的提供方发给订阅了的组件进程和页面。页面关了的订阅清掉；
  // 仍已登记但当前无权访问的页面不发送，保留订阅并记录其遗漏(恢复访问时重新发送当前状态)
  private broadcast(name: string): void {
    const state = this.state(name);
    const provider = this.provider(name);
    for (const host of this.hostUsers.get(name) ?? []) host.post({ t: 'rvState', name, state, provider });
    const pages = this.pageUsers.get(name);
    const missed = this.missed.get(name) ?? new Set<number>();
    for (const id of [...pages ?? []]) {
      const info = this.deps.senders.get(id);
      if (!info) pages?.delete(id);
      if (info && usesRemote(info, name)) this.deps.toPage(id, name, state, provider);
      if (info && !usesRemote(info, name)) missed.add(id);
      else missed.delete(id);
    }
    if (missed.size) this.missed.set(name, missed);
    else this.missed.delete(name);
  }

  // 写一行警告；同样的内容 WARN_MS 内只写一次
  private warn(text: string, source: string): void {
    const now = (this.deps.now ?? Date.now)();
    const key = `${source} ${text}`;
    const last = this.warned.get(key);
    if (last !== undefined && now - last < WARN_MS) return;
    this.warned.set(key, now);
    this.deps.log(text, 'warn', source);
  }

  // 登记提供方：组件要在这个进程里、开着、清单 provides 里有这个名字，否则不登记并写警告。
  // 不是该服务生效的提供者时进入待命；登记完成后通知其生效状态一次。
  // 该组件对该服务已有登记时以新登记替换(状态重置为 null)，并重新发送全部提供方名单
  private serve(component: string, name: string, host: RelayHost): void {
    const all = this.deps.providers(name);
    if (!host.runs(component) || !all.includes(component)) {
      this.deps.log(`cannot serve ${name}: the component is off or does not list it in provides`, 'warn', component);
      return;
    }
    const had = this.registered.get(name) ?? [];
    const others = had.filter(p => p.component !== component);
    this.registered.set(name, [...others, { host, component, state: null, told: null }]);
    this.settle(name, others.length < had.length);
    this.deps.changed();
  }

  // host 这个进程里 component 对 name 的登记；没有时为 undefined
  private find(component: string, name: string, host: RelayHost): Provider | undefined {
    return this.registered.get(name)?.find(p => p.component === component && p.host === host);
  }

  // 撤销一项登记；等待其返回结果的调用返回失败
  private close(component: string, name: string, host: RelayHost): void {
    const gone = this.find(component, name, host);
    if (!gone) return;
    const rest = this.registered.get(name)?.filter(p => p !== gone) ?? [];
    if (rest.length) this.registered.set(name, rest);
    else this.registered.delete(name);
    this.settle(name);
    this.deps.changed();
  }

  // 提供方发布状态：记下来；它是生效的那个时发给订阅方，它在全部提供方里时名单发给订阅了全部提供方的进程
  private publish(component: string, name: string, state: unknown, host: RelayHost): void {
    const p = this.find(component, name, host);
    if (!p) return;
    p.state = state;
    if (this.serving.get(name) === p) this.broadcast(name);
    if (this.everyUsers.get(name)?.size && this.every(name).includes(p)) this.list(name);
  }

  // 组件进程订阅 / 退订 name 的状态；订阅时把当前的状态和生效的提供方发给它
  private use(name: string, on: boolean, host: RelayHost): void {
    if (on) {
      const users = this.hostUsers.get(name) ?? new Set();
      this.hostUsers.set(name, users.add(host));
      host.post({ t: 'rvState', name, state: this.state(name), provider: this.provider(name) });
    } else {
      this.hostUsers.get(name)?.delete(host);
    }
    if (this.recount()) this.deps.changed();
  }

  // 组件进程订阅 / 退订 name 的全部提供方；订阅时把当前的名单发给它，退订时，其发出的指定提供方且仍在等待结果的调用返回失败
  private useEvery(name: string, on: boolean, host: RelayHost): void {
    const users = this.everyUsers.get(name) ?? new Set();
    const before = users.size > 0;
    if (on) {
      this.everyUsers.set(name, users.add(host));
      host.post({ t: 'rvList', name, list: this.provided(name) });
    } else {
      users.delete(host);
      if (!users.size) this.everyUsers.delete(name);
      this.drop(name);
    }
    if (users.size > 0 !== before) this.deps.changed();
  }

  // 将一次调用转交 name 的某个提供方，并附带调用者。to 没写时交给生效的那个；写了时交给这个组件的登记：
  // 发起的进程 from 订阅着这个名字的全部提供方时，可送达全部提供方；未订阅时(页面和核心发起的 from 为 null)仅可送达生效的提供方。
  // done 不为 null 时等结果：方法名不合格、没有提供方、参数过大或算不出大小、交不到提供方了、等够了时间(见 waitMs)还没回，都按失败回；
  // 为 null 时不等待结果，按到达顺序转交提供方，无法送达时丢弃
  private call(ask: CallAsk, caller: Caller, from: RelayHost | null, done: Done | null): void {
    const { name, to, method, args } = ask;
    if (typeof name !== 'string' || typeof method !== 'string' || !Array.isArray(args)) return void done?.(null, '参数无效');
    if (to !== undefined && typeof to !== 'string') return void done?.(null, '参数无效');
    if (!METHOD.test(method)) {
      this.warn(`call to ${name} refused: bad method name`, caller.component);
      return void done?.(null, '参数无效');
    }
    const serving = this.serving.get(name);
    const direct = to !== undefined && from !== null && this.everyUsers.get(name)?.has(from) === true;
    const provider = direct ? this.every(name).find(p => p.component === to) : (to === undefined || to === serving?.component ? serving : undefined);
    if (!provider) return void done?.(null, `没有提供 ${name} 的组件`);
    const list = args as unknown[];
    const size = plainSize(list);
    if (size === null) {
      this.warn(`call to ${name} refused: arguments hold something other than plain data`, caller.component);
      return void done?.(null, '参数里有普通数据以外的值');
    }
    if (size > ARGS_MAX) {
      this.warn(`call to ${name} refused: arguments are over ${ARGS_MAX / 1024} KB`, caller.component);
      return void done?.(null, `参数超过 ${ARGS_MAX / 1024} KB`);
    }
    const invoke = { t: 'rvInvoke' as const, name, component: provider.component, method, args: list, caller };
    if (!done) return provider.host.post(invoke);
    const req = ++this.nextReq;
    const timer = setTimeout(() => {
      this.pending.delete(req);
      this.expire(req, { host: provider.host, component: provider.component, name, method });
      done(null, `调用 ${name}.${method} 超时`);
    }, waitMs(ask.wait));
    this.pending.set(req, { name, provider, direct, from, timer, done });
    provider.host.post({ ...invoke, req });
  }

  // 记录一次超时调用；超过 LATE_KEEP 条时删除最早的记录
  private expire(req: number, late: Late): void {
    this.late.set(req, late);
    if (this.late.size <= LATE_KEEP) return;
    const oldest = this.late.keys().next().value;
    if (oldest !== undefined) this.late.delete(oldest);
  }

  // 提供方回了一次调用的结果；非目标进程返回的结果忽略；超时后到达的结果丢弃，并写一行警告(来源为提供方)
  private result(req: number, value: unknown, error: unknown, host: RelayHost): void {
    const late = this.late.get(req);
    if (late?.host === host) {
      this.late.delete(req);
      return this.warn(`result of ${late.name}.${late.method} dropped: it arrived after the call timed out`, late.component);
    }
    const p = this.pending.get(req);
    if (!p || p.provider.host !== host) return;
    this.pending.delete(req);
    clearTimeout(p.timer);
    if (typeof error === 'string') p.done(null, error);
    else p.done(value);
  }

  // 组件进程发来的消息
  message(m: RelayRequest, host: RelayHost): void {
    switch (m.t) {
      case 'rvServe':
        if (typeof m.component === 'string' && typeof m.name === 'string') this.serve(m.component, m.name, host);
        return;
      case 'rvClose': return this.close(m.component, m.name, host);
      case 'rvState': return this.publish(m.component, m.name, m.state, host);
      case 'rvUse':
        if (typeof m.name === 'string') this.use(m.name, m.on === true, host);
        return;
      case 'rvEvery':
        if (typeof m.name === 'string') this.useEvery(m.name, m.on === true, host);
        return;
      case 'rvCall': {
        const req = m.req;
        const done = typeof req === 'number' ? (value: unknown, error?: string): void => host.reply(req, value, error) : null;
        if (typeof m.component !== 'string' || !host.runs(m.component)) return void done?.(null, '参数无效');
        return this.call(m, { component: m.component, where: 'process' }, host, done);
      }
      case 'rvResult': return this.result(m.req, m.value, m.error, host);
    }
  }

  // 核心替一个页面发的不等结果的调用(面板页面请显示方收起自己)；无法送达时丢弃
  tell(name: string, method: string, args: unknown[], caller: Caller): void {
    this.call({ name, method, args }, caller, null, null);
  }

  // 组件进程停止或退出时：清除其发出的待结果调用(不返回结果)，清除其订阅和登记；它是生效的提供方的名字，状态变 null；
  // 无法送达其登记的调用返回失败
  hostGone(host: RelayHost): void {
    for (const [req, p] of [...this.pending]) {
      if (p.from !== host) continue;
      this.pending.delete(req);
      clearTimeout(p.timer);
    }
    for (const [req, late] of [...this.late]) if (late.host === host) this.late.delete(req);
    let touched = false;
    for (const users of [this.hostUsers, this.everyUsers]) {
      for (const [name, hosts] of [...users]) {
        if (!hosts.delete(host)) continue;
        if (!hosts.size) users.delete(name);
        touched = true;
      }
    }
    for (const [name, list] of [...this.registered]) {
      const rest = list.filter(p => p.host !== host);
      if (rest.length === list.length) continue;
      if (rest.length) this.registered.set(name, rest);
      else this.registered.delete(name);
      this.settle(name);
      touched = true;
    }
    const recounted = this.recount();
    if (touched || recounted) this.deps.changed();
  }

  // 页面订阅 / 退订 name 的状态；订阅时把当前的状态和生效的提供方发给它
  private pageUse(id: number, name: string, on: boolean): void {
    if (on) {
      const users = this.pageUsers.get(name) ?? new Set();
      this.pageUsers.set(name, users.add(id));
      this.deps.toPage(id, name, this.state(name), this.provider(name));
    } else {
      this.pageUsers.get(name)?.delete(id);
    }
    this.missed.get(name)?.delete(id);
    if (this.recount()) this.deps.changed();
  }

  // 页面一侧的通道经 ipc 注册(谁能调见 POLICY)；服务名不在这一页够得着的远程服务里的调用，到这里之前已经被拒。
  // 页面发的调用只交给生效的提供方，等结果的按 CALL_MS 等
  registerIpc(ipc: Ipc): void {
    ipc.handle(IPC.relayUse, POLICY.relayUse, (e, name, on) => {
      if (typeof name === 'string') this.pageUse(e.sender.id, name, on === true);
    });
    ipc.handle(IPC.relayCall, POLICY.relayCall, (e, name, method, args, wait) => {
      const info = this.deps.senders.get(e.sender.id);
      if (!info || info.kind === 'window') throw new Error('参数无效');
      // 面板页面的调用附带面板 id，画布页面附带打开它的组件 id；媒体页面无法区分具体组件，不附带
      const caller: Caller = info.kind === 'panel' ? { component: info.panel, where: 'panel' }
        : info.kind === 'canvas' ? { component: info.component, where: 'canvas' }
        : { component: '', where: 'media' };
      const ask: CallAsk = { name, method, args };
      if (wait !== true) return this.call(ask, caller, null, null);
      return new Promise((resolve, reject) => {
        this.call(ask, caller, null, (value, error) => (error === undefined ? resolve(value) : reject(new Error(error))));
      });
    });
  }
}
