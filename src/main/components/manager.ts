// 组件管理：组件目录 + 预装组件(preinstalled.ts) + secret + 开发文件夹监视 + 从 npm 装组件(yarn.ts、market.ts)，处理主窗口的组件 IPC。
// 改动保存后发布：新列表推给主窗口，随后通知宿主(面板页面、画布页面、媒体页面、远程服务、VR 运行时的动作声明、应用信息、组件进程随之更新)。
// 只有磁盘上要读的组件会变的操作(安装、卸载、npm、开发文件夹的增减和改动、开发者模式开关)重新扫描组件目录。

import fs from 'node:fs';
import path from 'node:path';
import { Active, kept, mismatchLog, singleOf, withoutEvery } from './active.ts';
import { isSession, loadPackage, readPackage, unusableOf } from './package.ts';
import * as plans from './plans.ts';
import { componentRows, unusableRow } from './rows.ts';
import { ComponentStore } from './store.ts';
import { preinstalledPackages, installPreinstalled } from './preinstalled.ts';
import { ComponentProject } from './project.ts';
import { reasonLog } from './sdk-range.ts';
import { applyPatch, dependencyOwner, openDependencies, packedGroups, parsePatch, secretKey, withIds, withoutComponents, type SecretDef } from './settings.ts';
import type { HostsComponent } from './hosts.ts';
import { Yarn, type YarnFork } from './yarn.ts';
import { ZipComponents } from './zip.ts';
import { componentsOf, Market } from './market.ts';
import { idsIn, sameTree } from '../../shared/groups.ts';
import { isPackageName, isPackName } from '../../shared/market.ts';
import { SecretStore, type Cipher } from './secrets.ts';
import { ComponentStorage } from './storage.ts';
import type {
  ComponentList, ComponentPatch, ComponentPreview, ComponentSettings, HostStatus, InstallResult, MarketBlock, MarketPackage, NpmOp, UnusablePackage, UnusableReason,
} from '../../shared/public/components.ts';
import type { CodeComponent, SecretReveal, VerifyError } from '../../shared/public/fox.ts';
import type { Manifest } from '../../shared/public/manifest.ts';
import type { Clock } from '../clock.ts';
import { POLICY, type Ipc } from '../ipc.ts';
import { isProviderOf } from '../../shared/manifest.ts';
import { BUS_COMPONENT_REMOVED, DEFAULT_MARKET, IPC } from '../../shared/types.ts';
import type { Log } from '../logs.ts';
import { errorText, isObject } from '../../shared/util.ts';

export const RELOAD_MS = 300;   // 开发文件夹改动后等这么久再重载(毫秒；合并连续的保存)
const MARKET = 'market';        // 市场组件提供的服务名；组件来源和安装脚本两项设置只在市场组件的详情里能改

// 安装或卸载读磁盘之前的情况：候选恰为一个的选用记录(Active.sole)，是否装着市场组件
interface Before {
  sole: ReadonlyMap<string, string>;
  market: boolean;
}

// 打开对话框的选项：标题、选文件还是选文件夹、文件类型
export interface PickOptions {
  title: string;
  properties: ('openFile' | 'openDirectory')[];
  filters?: { name: string; extensions: string[] }[];
}

// 打开对话框的结果
export interface Picked {
  canceled: boolean;
  filePaths: string[];
}

export interface ManagerDeps {
  userData: string;
  preinstalled: string;                   // 预装组件(构建产物)
  packs: string;                          // 预装的组合包(构建产物)
  workspace: boolean;                     // 从源码运行：预装组件不装进组件项目，直接读构建产物
  extra: readonly string[];               // 只在这次运行加载的组件文件夹(开发用的显示方)
  yarn: string;                           // 自带的 yarn.cjs
  fork: YarnFork;                         // 起子进程运行 yarn.cjs
  cipher: Cipher;                         // secret 的加密和解密(系统凭据)
  version: string;                       // 程序版本；包能否使用按它判断
  get(): ComponentSettings;
  save(s: ComponentSettings): void;       // 保存设置
  changed(): void;                        // 组件或设置变了：各页面、远程服务、VR 运行时的动作声明、应用信息、组件进程需随之更新
  bus(channel: string, data: unknown): void;   // 核心的通知发到组件总线(组件进程、各页面)
  // 组件进程：状态、加载出错的组件
  host(): { status: HostStatus; errors: ReadonlyMap<string, string>; restart(): void };
  send(channel: string, data: unknown): void;           // 发给主窗口；主窗口不在时不发
  pickPaths(options: PickOptions): Promise<Picked>;     // 系统的打开对话框(以主窗口为父窗口)
  openPath(folder: string): Promise<unknown>;           // 在资源管理器里打开一个文件夹
  verifyUser(reason: string): Promise<VerifyError | null>;   // 系统的安全验证：通过为 null，否则为原因
  pageErrors(): ReadonlyMap<string, string>;    // 面板页面出错的组件：组件 id → 原因(列表里显示在这个组件上)
  clock: Clock;                                 // 重载的延迟、列表推送的合并、yarn 的运行时限、市场的缓存和发布时间
  log: Log;
}

const fail = (e: unknown): { ok: false; error: string } => ({ ok: false, error: errorText(e) });

// 安装的包不能使用
class UnusableError extends Error {
  readonly unusable: UnusablePackage;

  constructor(unusable: UnusablePackage) {
    super('package cannot be used');
    this.unusable = unusable;
  }
}

// 执行一个操作：成功时 { ok: true }；包不能使用时 { ok: false, unusable }，其他异常转成 { ok: false, error }
async function attempt(run: () => void | Promise<void>): Promise<InstallResult> {
  try {
    await run();
    return { ok: true };
  } catch (e) {
    return e instanceof UnusableError ? { ok: false, unusable: e.unusable } : fail(e);
  }
}

// 仓库里不能使用的一个包：名称和各组件的 id 取自包的内容，没有合格的内容时名称为包名
function unusableNpm({ name, version, content }: MarketPackage, reason: UnusableReason): UnusablePackage {
  if (!content) return { name, version, ids: [], reason };
  return { name: content.kind === 'pack' ? content.pack.name : content.component.name, version, ids: componentsOf(content).map(c => c.id), reason };
}

// npm 包 at(包名@版本)里的组件 ids 已由别的来源安装时抛出的异常
const duplicated = (at: string, ids: readonly string[]): Error => new Error(`${at} 里的 ${ids.join('、')} 和已安装的组件重复`);

// 不能安装仓库里的一个版本 pkg 时抛出的异常
function refusal(pkg: MarketPackage & { blocked: MarketBlock }): Error {
  const { blocked } = pkg;
  const at = `${pkg.name}@${pkg.version}`;
  switch (blocked.kind) {
    case 'duplicate': return duplicated(at, blocked.ids);
    case 'unusable': return new UnusableError(unusableNpm(pkg, blocked.reason));
    case 'fresh': return new Error(blocked.until === null
      ? `仓库没有给出 ${at} 的发布时间，无法确认已发布满一天，不能安装`
      : `${at} 发布未满一天，${new Date(blocked.until).toLocaleString()} 之后方可安装`);
  }
}

// 安装失败的原因在日志里的写法
const failureLog = (r: Exclude<InstallResult, { ok: true }>): string => ('error' in r ? r.error : `cannot be used: ${reasonLog(r.unusable.reason)}`);

// 收窄页面发来的 npm 操作(IPC 参数)；格式无效时为 null
function parseNpmOp(raw: unknown): NpmOp | null {
  if (!isObject(raw)) return null;
  const { op, name, version } = raw;
  if (typeof name !== 'string') return null;
  if (op === 'add' && typeof version === 'string') return { op, name, version };
  return op === 'remove' ? { op, name } : null;
}

export class ComponentManager {
  readonly project: ComponentProject;
  readonly store: ComponentStore;
  readonly secrets: SecretStore;
  readonly storage: ComponentStorage;
  readonly market: Market;
  private readonly yarn: Yarn;
  private readonly deps: ManagerDeps;
  private readonly zip: ZipComponents;
  private watchers: fs.FSWatcher[] = [];
  private cancelReload: (() => void) | null = null;   // 取消已排定的一次重载
  private cancelList: (() => void) | null = null;     // 取消已排定的一次「向主窗口推送列表」
  private windowSignature = '';   // 上次给主窗口的页面组件计划
  private readonly sessionReasons = new Map<string, string>();   // 只在这次运行加载的组件 id → 上次判断时不加载的原因，加载时为空串

  constructor(deps: ManagerDeps) {
    this.deps = deps;
    this.project = new ComponentProject(path.join(deps.userData, 'components'), deps.log);
    this.store = new ComponentStore({
      version: deps.version, project: this.project, preinstalled: deps.preinstalled, packs: deps.packs, workspace: deps.workspace, extra: deps.extra, log: deps.log,
    });
    this.zip = new ZipComponents(this.project.dir, this.store, deps.version, deps.log);
    this.storage = new ComponentStorage(path.join(deps.userData, 'component-data'), deps.log);
    this.yarn = new Yarn({
      project: this.project, yarn: deps.yarn, log: deps.log, fork: deps.fork,
      registry: () => deps.get().market.registry, scripts: () => deps.get().market.scripts,
      trusted: () => preinstalledPackages(this.project, deps.log),
      setTimer: deps.clock.setTimer,
    });
    this.market = new Market(() => deps.get().market.registry, deps.version, deps.clock.now);
    this.secrets = new SecretStore(path.join(deps.userData, 'secrets.json'), deps.cipher, deps.log);
  }

  // 预装组件装进组件项目(从源码运行时不装，直接读构建产物)，扫描，开始监视开发文件夹；
  // 首次启动时(分组树为空)取预装列表的分组树，此后新装上的预装组件未列入分组树的排在顶层最后
  start(): void {
    const ids = this.store.preinstalledIds();
    // 上次安装 npm 包或替换文件夹时中断的，恢复为此前的内容后再查看装着什么
    this.yarn.recover();
    this.zip.discard();
    // 这次新装上的预装组件，包括卸载过的；从源码运行时不装
    const installed = this.deps.workspace ? [] : installPreinstalled({
      version: this.deps.version, bundled: this.deps.preinstalled, packs: this.deps.packs, ids, project: this.project, log: this.deps.log,
    });
    this.yarn.prepare();
    this.read();
    const s = this.deps.get();
    // 新出现的组件：这次新装上的；从源码运行时是分组树未列出的预装组件，组合包里不在预装列表里的排在后面
    const listed = new Set(idsIn(s.groups));
    const built = this.store.all.filter(c => c.source.kind === 'built').map(c => c.manifest.id);
    const added = (this.deps.workspace ? [...new Set([...ids, ...built])].filter(id => !listed.has(id)) : installed).filter(id => this.store.get(id));
    // 其中清单声明 enabled: false 的默认停用
    const off = added.filter(id => this.store.get(id)?.manifest.enabled === false);
    // 登记选用项时，改动之前的样子是这次新出现的组件均未启用
    const before = new Active(this.store.loaded, { ...s, off: [...s.off, ...added] }).sole();
    const groups = withIds(s.groups.length ? s.groups : this.store.preinstalledGroups(), added);
    this.save(before, !added.length && sameTree(groups, s.groups) ? s : { ...s, groups, off: [...s.off, ...off.filter(id => !s.off.includes(id))] });
    this.logSession();
    this.watch();
    // secret 解密完，列表里才有预览
    void this.secrets.warm().then(() => this.pushList());
  }

  stop(): void {
    this.unwatch();
    this.cancelReload?.();
    this.cancelList?.();
  }

  // 按现在的组件和设置做出的判定，每次取用均重新计算；一次操作要用几项结果时由调用方持有一份
  get active(): Active {
    return new Active(this.store.loaded, this.deps.get());
  }

  // 主窗口要加载的页面组件
  windowComponents(): CodeComponent[] {
    return plans.windowComponents(this.active);
  }

  list(): ComponentList {
    const host = this.deps.host();
    // 组件进程一侧各项每读一次都从各进程汇总一遍，这里各读一次
    const errors = host.errors;
    const pageErrors = this.deps.pageErrors();
    const rows = componentRows(this.active, (id, key) => this.secrets.has(id, key), (id, key) => this.secrets.hint(id, key));
    for (const r of rows) {
      const error = errors.get(r.id) ?? pageErrors.get(r.id);
      if (error !== undefined) r.error = error;
    }
    return { rows, packs: [...this.store.packs], unusable: this.store.unusable.map(unusableRow), host: host.status };
  }

  // 重新扫描，规整设置，重新监视
  private rescan(): void {
    const before = this.active.sole();
    this.read();
    this.save(before, this.deps.get());
    this.watch();
  }

  // 读磁盘上的组件(开发文件夹只在开发者模式下读)；不动设置
  private read(): void {
    const s = this.deps.get();
    this.store.scan(s.devMode ? s.dev : [], this.project.dependencies());
  }

  // 保存组件设置，各处改动均经由此处：移除全部提供者都用的服务名的选用记录；
  // before 是改动设置或重新读磁盘之前 active.sole() 给的，改动让其中的键候选多出来时，将此前唯一的组件登记为选用项；
  // 装着的组件均列入分组树(未列出的按 id 排在顶层最后)，组合包的组件排列在领头组件之后。next 就是现在的设置、又无需规整时不保存
  private save(before: ReadonlyMap<string, string>, next: ComponentSettings): void {
    const { all, loaded, packs } = this.store;
    const chosen = kept(loaded, before, withoutEvery(loaded, next));
    const groups = packedGroups(withIds(chosen.groups, all.map(c => c.manifest.id).sort()), packs);
    const s = groups === chosen.groups ? chosen : { ...chosen, groups };
    if (s !== this.deps.get()) this.deps.save(s);
  }

  // 开发者模式打开时监视各开发文件夹，关闭时停止监视
  private watch(): void {
    this.unwatch();
    const s = this.deps.get();
    if (!s.devMode) return;
    for (const dir of s.dev) {
      try {
        this.watchers.push(fs.watch(dir, { recursive: true }, () => this.devChanged()));
      } catch (e) {
        this.deps.log(`cannot watch ${dir}: ${errorText(e)}`, 'warn');
      }
    }
  }

  private unwatch(): void {
    for (const w of this.watchers) w.close();
    this.watchers = [];
  }

  private devChanged(): void {
    this.cancelReload?.();
    this.cancelReload = this.deps.clock.setTimer(() => {
      this.deps.log('dev folder changed, reloading');
      this.refresh();
    }, RELOAD_MS);
  }

  // 组件进程的状态、面板页面出错的组件变了：列表推给主窗口；推送之前的多次变化合成一次
  hostChanged(): void {
    this.cancelList ??= this.deps.clock.setTimer(() => this.pushList(), 0);
  }

  // 向主窗口推送列表(已排队的推送不再另行执行)
  private pushList(): void {
    this.cancelList?.();
    this.cancelList = null;
    this.deps.send(IPC.compListEvent, this.list());
  }

  // 主进程组件要加载的列表：自己的设置和 requires 的服务交出的设置中均附带解密后的 secret(同一个 secret 只解密一次)
  async mainComponents(): Promise<HostsComponent[]> {
    const decrypted = new Map<string, Promise<string>>();
    const secret = (at: [string, string]): Promise<string> => {
      const k = at.join('/');
      let v = decrypted.get(k);
      if (!v) decrypted.set(k, v = this.secrets.get(...at));
      return v;
    };
    const fill = async (part: plans.SettingsPart): Promise<Record<string, unknown>> => {
      const out = { ...part.config };
      for (const { key, at } of part.secrets) out[key] = await secret(at);
      return out;
    };
    return Promise.all(plans.mainComponents(this.active).map(async c => {
      const exposed: Record<string, Record<string, unknown>> = {};
      for (const [name, part] of Object.entries(c.exposed)) exposed[name] = await fill(part);
      return { id: c.id, file: c.file, mtime: c.mtime, group: c.group, requires: c.requires, config: await fill(c), exposed };
    }));
  }

  // 应用一个改动(主进程组件请求启停组件时经由此处)：仅修改改动中指定的组件；不合格时抛出异常
  apply(patch: ComponentPatch): void {
    this.commit(patch, applyPatch(this.deps.get(), patch, this.store.all));
  }

  // 主窗口发来的改动：打开、选用一个组件，或保存了它的 provider 设置项时，同一次保存里把它依赖的组件里关着的打开
  // (见 openDependencies)；不合格时抛出异常
  private change(patch: ComponentPatch): void {
    const s = applyPatch(this.deps.get(), patch, this.store.all);
    const owner = dependencyOwner(patch, this.store.all);
    this.commit(patch, owner === null ? s : openDependencies(s, owner, this.store.loaded));
  }

  // 保存主窗口发来的一个改动。失败时设置不变，写一行警告(改动针对一个组件时记在该组件名下)：不显示原因的页面只有这一处记录
  private async set(raw: unknown): Promise<InstallResult> {
    const id = isObject(raw) && typeof raw['id'] === 'string' ? raw['id'] : '';
    const r = await attempt(() => this.change(parsePatch(raw)));
    if (!r.ok) this.deps.log(`settings not saved: ${failureLog(r)}`, 'warn', id);
    return r;
  }

  // 保存一个改动得到的设置并发布
  private commit(patch: ComponentPatch, s: ComponentSettings): void {
    this.save(this.active.sole(), s);
    // 开发者模式的开关决定读不读开发文件夹；别的改动不影响磁盘上要读哪些组件
    if (patch.kind === 'devMode') this.rescan();
    this.publish();
  }

  // 只在这次运行加载的组件没有组件行：因服务版本不符不加载时写一行日志，原因不变时不重复写
  private logSession(): void {
    const { active } = this;
    for (const { manifest: { id } } of active.loaded.filter(isSession)) {
      const reason = active.mismatches(id).map(mismatchLog).join('; ');
      if (reason === (this.sessionReasons.get(id) ?? '')) continue;
      this.sessionReasons.set(id, reason);
      if (reason) this.deps.log(`not loaded: ${reason}`, 'warn', id);
    }
  }

  // 发布组件和设置的最新状态：列表推给主窗口，主窗口的页面组件变了另外通知，再通知宿主
  private publish(): void {
    this.logSession();
    this.pushList();
    const plan = this.windowComponents();
    const sig = JSON.stringify(plan);
    if (sig !== this.windowSignature) {
      this.windowSignature = sig;
      this.deps.send(IPC.windowPlanEvent, plan);
    }
    this.deps.changed();
  }

  // 磁盘上要读的组件变了：重新扫描并发布
  private refresh(): void {
    this.rescan();
    this.publish();
  }

  // 执行一个修改磁盘的操作，随后重新读磁盘；设置由调用方按结果保存(见 settle)。
  // 失败时磁盘可能已被部分修改：重新扫描并发布，异常仍抛出
  private async onDisk<T>(run: () => T | Promise<T>): Promise<T> {
    try {
      const out = await run();
      this.read();
      return out;
    } catch (e) {
      this.refresh();
      throw e;
    }
  }

  // 装着市场组件
  private hasMarket(): boolean {
    return this.store.all.some(c => isProviderOf(c.manifest, MARKET));
  }

  private sample(): Before {
    return { sole: this.active.sole(), market: this.hasMarket() };
  }

  // 安装或卸载组件(已重新读过磁盘)之后，保存一次、发布一次。before 是读磁盘之前 sample 给的，按最终的设置登记选用项；
  // added 为已安装的组件：其中新安装的(fresh)只能开一个的类别或清单写了不开的默认停用；
  // gone 为已卸载的组件：删除其设置、secret、数据和选用它们的记录，经总线通知各组件；
  // 市场组件已卸载时，组件来源和安装脚本恢复默认
  private settle(before: Before, added: readonly Manifest[], fresh: (id: string) => boolean, gone: readonly string[] = []): void {
    for (const id of gone) {
      this.secrets.removeAll(id);
      this.storage.removeAll(id);
    }
    const s = withoutComponents(this.deps.get(), gone);
    const held = added.filter(m => fresh(m.id) && (!m.enabled || singleOf(this.store.loaded, m) !== null)).map(m => m.id);
    const off = [...s.off, ...held.filter(id => !s.off.includes(id))];
    this.save(before.sole, { ...s, off, market: before.market && !this.hasMarket() ? DEFAULT_MARKET : s.market });
    this.publish();
    for (const id of gone) this.deps.bus(BUS_COMPONENT_REMOVED, id);
  }

  // 卸载组件 ids(已重新读过磁盘)后的清理(见 settle)；同 id 的另一份还装着时，不论能否使用，设置和数据留给它
  private forget(before: Before, ids: readonly string[]): void {
    this.settle(before, [], () => false, ids.filter(id => !this.store.has(id)));
  }

  // 取消登记一个开发文件夹(不删文件夹)
  private dropDev(dir: string): void {
    const s = this.deps.get();
    this.save(this.active.sole(), { ...s, dev: s.dev.filter(d => d !== dir) });
    this.refresh();
  }

  // 从 npm 装上(或换版本)、卸载一个组件包或组合包
  private async npm(op: NpmOp): Promise<void> {
    if (!isPackageName(op.name)) throw new Error(`不是组件包：${op.name}`);
    await (op.op === 'add' ? this.npmAdd(op.name, op.version) : this.npmRemove(op.name));
  }

  // 仓库里一个包的信息，含能否安装：与已安装的组件重复的在这里补充，其余由 Market 给出。市场页和安装均以它为准
  private async npmInfo(name: string, version?: string): Promise<MarketPackage> {
    const info = await this.market.info(name, version);
    const ids = info.content ? this.store.duplicates(name, componentsOf(info.content).map(c => c.id)) : [];
    return ids.length ? { ...info, blocked: { kind: 'duplicate', ids } } : info;
  }

  // 装之前按仓库里的包信息检查，安装后按包内清单复核；复核不合格时恢复到安装之前(见 Yarn.add)，设置不变。
  // 换版本后包里没有了的组件按卸载清理
  private async npmAdd(name: string, version: string): Promise<void> {
    const info = await this.npmInfo(name, version);
    if (info.blocked) throw refusal(info);
    const { content } = info;
    const wants = componentsOf(content).map(c => c.id);
    const fresh = new Set(wants.filter(id => !this.store.has(id)));
    const had = this.store.packageIds(name);
    const before = this.sample();
    const manifests = await this.onDisk(() => this.yarn.add(name, info.version, () => this.installed(name, info.version, wants)));
    this.deps.log(`installed ${name}@${info.version}`, 'info', (content.kind === 'pack' ? content.pack.main : null) ?? wants[0]);
    this.settle(before, manifests, id => fresh.has(id), had.filter(id => !this.store.has(id)));
  }

  // 复核刚装上的 npm 包，返回包里各组件的清单：文件夹里是所选的版本，能使用，内容和包信息写的一致(组合包由包名区分，组件 id 为 wants)，
  // 与其他来源的组件不重复；不合格时抛出异常。读包文件夹本身：正在用的同 id 组件可能来自构建产物或开发文件夹
  private installed(name: string, version: string, wants: readonly string[]): Manifest[] {
    const dir = this.project.folderOf(name);
    const placed = readPackage(dir)?.version;
    if (placed !== version) throw new Error(`${name} 安装后的版本是 ${placed ?? '未知'}，不是所选的 ${version}`);
    const loaded = loadPackage(dir, this.deps.version);
    if (!loaded.ok) throw new UnusableError(unusableOf(loaded, name));
    if ((loaded.pack !== null) !== isPackName(name)) throw new Error(`${name} 的包名与包内容不一致：只有组合包(foxpanel-pack-)带 pack.json`);
    const manifests = loaded.items.map(c => c.manifest);
    const got = manifests.map(m => m.id);
    if (got.length !== wants.length || got.some(id => !wants.includes(id))) {
      throw new Error(`包里组件的 id ${got.join('、')} 和 package.json 写的 ${wants.join('、')} 不一致`);
    }
    const ids = this.store.duplicates(name, got);
    if (ids.length) throw duplicated(`${name}@${version}`, ids);
    return manifests;
  }

  // 卸载包(不运行 yarn、不联网)，包内组件一并卸载，不能使用的包也相同
  private async npmRemove(name: string): Promise<void> {
    const ids = this.store.packageIds(name);
    const before = this.sample();
    await this.onDisk(() => this.yarn.drop(name));
    this.deps.log(`uninstalled ${name}`, 'info', ids[0]);
    this.forget(before, ids);
  }

  // 选择组件 zip，解压并检查，确认后安装
  private async pick(): Promise<ComponentPreview> {
    const r = await this.deps.pickPaths({ title: '安装组件', filters: [{ name: '组件', extensions: ['zip'] }], properties: ['openFile'] });
    const file = r.filePaths[0];
    if (r.canceled || !file) return { ok: false, cancelled: true };
    const preview = this.zip.stage(file);
    if (preview.ok) this.deps.log(`unpacked ${preview.manifest.id} ${preview.manifest.version} (${file})`);
    else if (!('cancelled' in preview)) this.deps.log(`cannot install ${file}: ${failureLog(preview)}`, 'warn');
    return preview;
  }

  // 安装已选择的 zip；confirm 为 false 时放弃
  private async confirmInstall(confirm: boolean): Promise<void> {
    if (!confirm) return this.zip.discard();
    const id = this.zip.stagedId;
    const fresh = id === null || !this.store.has(id);
    const before = this.sample();
    const m = await this.onDisk(() => this.zip.install());
    this.deps.log(`installed ${m.version}`, 'info', m.id);
    this.settle(before, [m], () => fresh);
  }

  // 按来源卸载：npm 包卸包(组合包里的组件连同整个包)；开发文件夹只取消登记(组合包里的组件取消登记整个包)；
  // 从源码运行时直接读取的预装组件无法卸载；其余删组件目录里的文件夹，没有该文件夹时报错
  private async remove(id: string): Promise<void> {
    const source = this.store.get(id)?.source;
    switch (source?.kind) {
      case 'built': throw new Error('从源码运行时，随程序附带的组件不能卸载');
      case 'npm': return this.npm({ op: 'remove', name: source.name });
      case 'dev':
        this.dropDev(source.root);
        this.deps.log(`removed dev folder ${source.root}`, 'info', id);
        return;
      default: {
        const before = this.sample();
        await this.onDisk(() => this.zip.remove(id));
        this.deps.log('uninstalled', 'info', id);
        this.forget(before, [id]);
      }
    }
  }

  // 按来源移除一个不能使用的包文件夹：卸载 npm 包，取消登记开发文件夹，删除组件目录里的文件夹；清理与卸载相同。
  // 同一文件夹经几个来源读取时，取优先级最高的来源
  private async removeUnusable(folder: string): Promise<void> {
    const found = this.store.unusable.findLast(u => u.folder === folder);
    if (!found) throw new Error('文件夹不存在');
    const { source, ids } = found;
    switch (source.kind) {
      case 'npm': return this.npm({ op: 'remove', name: source.name });
      case 'dev': return this.dropDev(source.root);
      default: {
        const before = this.sample();
        await this.onDisk(() => this.zip.removeUnusable(folder));
        this.deps.log('uninstalled', 'info', ids[0] ?? path.basename(folder));
        this.forget(before, ids);
      }
    }
  }

  // 清单里的一个 secret 设置项；没有这个组件或这一项不是 secret 时为 undefined
  private secretDef(id: string, key: string): SecretDef | undefined {
    const d = this.store.get(id)?.manifest.settings.find(x => x.key === key);
    return d?.type === 'secret' ? d : undefined;
  }

  // 保存一个 secret；空字符串 = 清除。设置项在加密之后查：加密期间组件可能已被卸载
  private async setSecret(id: string, key: string, value: string): Promise<void> {
    const sealed = await this.secrets.seal(value);
    const def = this.secretDef(id, key);
    if (!def) throw new Error('设置项不存在');
    this.secrets.set(...secretKey(id, def), sealed);
    // 日志里写成分开的词：apiKey → api key
    const words = key.replace(/([A-Z])/g, ' $1').toLowerCase();
    this.deps.log(`${words} ${value ? 'updated' : 'cleared'}`, 'info', id);
    this.publish();
  }

  // 显示 secret 明文：需通过 Windows 安全验证
  private async revealSecret(id: string, key: string): Promise<SecretReveal> {
    const def = this.secretDef(id, key);
    if (!def || !this.secrets.has(...secretKey(id, def))) return { ok: false, error: 'noKey' };
    const denied = await this.deps.verifyUser('显示 API Key');
    if (denied) return { ok: false, error: denied };
    return { ok: true, value: await this.secrets.get(...secretKey(id, def)) };
  }

  // 选一个文件夹按开发中的组件加载：能加载的才登记到 dev
  private async addDevFolder(): Promise<void> {
    const picked = await this.deps.pickPaths({ title: '从文件夹加载组件', properties: ['openDirectory'] });
    const dir = picked.filePaths[0];
    if (picked.canceled || !dir) return;
    const r = loadPackage(dir, this.deps.version);
    if (!r.ok) throw new UnusableError(unusableOf(r, path.basename(dir)));
    const s = this.deps.get();
    this.save(this.active.sole(), { ...s, dev: s.dev.includes(dir) ? s.dev : [...s.dev, dir] });
    this.refresh();
    this.deps.log(`loading dev folder ${dir}`, 'info', r.items[0].manifest.id);
  }

  // 在资源管理器里打开一个文件夹；只打开登记过的组件文件夹
  private async openFolder(folder: string): Promise<void> {
    const known = this.store.all.some(c => c.dir === folder) || this.store.unusable.some(u => u.folder === folder);
    if (known) await this.deps.openPath(folder);
  }

  // 各通道经 ipc 注册(调用权限见 POLICY)：参数收窄后交给上面的方法
  registerIpc(ipc: Ipc): void {
    const badArgs = fail('参数无效');
    ipc.handle(IPC.compList, POLICY.compList, (): ComponentList => this.list());
    ipc.handle(IPC.windowPlan, POLICY.windowPlan, (): CodeComponent[] => {
      const plan = this.windowComponents();
      this.windowSignature = JSON.stringify(plan);
      return plan;
    });
    ipc.handle(IPC.compPick, POLICY.compPick, (): Promise<ComponentPreview> => this.pick());
    ipc.handle(IPC.compInstall, POLICY.compInstall, (_e, confirm) => attempt(() => this.confirmInstall(confirm === true)));
    ipc.handle(IPC.compRemove, POLICY.compRemove, (_e, id) => (typeof id === 'string' ? attempt(() => this.remove(id)) : badArgs));
    ipc.handle(IPC.compRemoveUnusable, POLICY.compRemoveUnusable, (_e, folder) => (typeof folder === 'string' ? attempt(() => this.removeUnusable(folder)) : badArgs));
    ipc.handle(IPC.compSet, POLICY.compSet, (_e, patch) => this.set(patch));
    ipc.handle(IPC.compSecret, POLICY.compSecret, (_e, id, key, value) => (
      typeof id === 'string' && typeof key === 'string' && typeof value === 'string' ? attempt(() => this.setSecret(id, key, value)) : badArgs
    ));
    ipc.handle(IPC.compSecretReveal, POLICY.compSecretReveal, async (_e, id, key): Promise<SecretReveal> => (
      typeof id === 'string' && typeof key === 'string' ? this.revealSecret(id, key) : { ok: false, error: 'failed' }
    ));
    ipc.handle(IPC.compDevAdd, POLICY.compDevAdd, () => attempt(() => this.addDevFolder()));
    ipc.handle(IPC.compHostRestart, POLICY.compHostRestart, () => this.deps.host().restart());
    ipc.handle(IPC.compNpm, POLICY.compNpm, async (_e, raw): Promise<InstallResult> => {
      const op = parseNpmOp(raw);
      if (!op) return badArgs;
      const r = await attempt(() => this.npm(op));
      if (!r.ok) this.deps.log(`${op.name}: ${failureLog(r)}`, 'warn', 'market');
      return r;
    });
    ipc.handle(IPC.marketSearch, POLICY.marketSearch, (_e, refresh) => (
      this.market.search(refresh === true).then(items => ({ ok: true as const, items }), fail)
    ));
    ipc.handle(IPC.marketInfo, POLICY.marketInfo, (_e, name, version) => {
      if (typeof name !== 'string' || (version !== undefined && typeof version !== 'string')) return badArgs;
      return this.npmInfo(name, version).then(pkg => ({ ok: true as const, pkg }), fail);
    });
    ipc.handle(IPC.storageCall, POLICY.storageCall, (_e, id, call) => {
      if (typeof id !== 'string') throw new Error('参数无效');
      return this.storage.call(id, call);
    });
    ipc.handle(IPC.compOpenFolder, POLICY.compOpenFolder, (_e, folder) => (typeof folder === 'string' ? this.openFolder(folder) : undefined));
  }
}
