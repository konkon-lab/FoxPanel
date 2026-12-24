// 组件市场的数据：列表用 npm 官方的搜索接口(镜像大多不支持搜索)，包信息和版本从设置里的仓库读。结果短时缓存。

import { isPackageName, isPackName, KEYWORD, parsePackSummary, parseSummary, sdkOf } from '../../shared/market.ts';
import type { MarketItem, MarketPack, MarketPackage, MarketSummary, MarketVersion, UnusableReason } from '../../shared/public/components.ts';
import { isObject } from '../../shared/util.ts';
import { compareVersions } from '../../shared/version.ts';
import { checkSdk } from './sdk-range.ts';

// npm 官方仓库；开发时可以用环境变量 FOXPANEL_NPM 指到本机的测试仓库
const NPM = process.env['FOXPANEL_NPM'] ?? 'https://registry.npmjs.org';
const SEARCH = `${NPM}/-/v1/search`;
const SEARCH_SIZE = 250;         // 一次最多列这么多个包
const CACHE_MS = 10 * 60_000;    // 市场列表缓存这么久(毫秒)
const TIMEOUT_MS = 15_000;       // 一次请求最长等这么久(毫秒)
const PARALLEL = 8;              // 同时读几个包的信息
const AGE_MS = 86_400_000;       // 发布满这么久的版本才装(毫秒；和 yarn 的 npmMinimalAgeGate 默认值一样，1 天)

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// 取一个地址的 JSON；状态码不是 2xx 或超时时抛出异常
async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}：${url}`);
  return r.json();
}

// 包里有什么：组件包是一个组件的摘要；组合包是包的内容，component 取主组件的摘要、没有主组件时取第一个组件的
interface Content {
  component: MarketSummary;
  pack?: MarketPack;
}

// 包 name 的 package.json 里 foxpanel 字段写的内容；不合格时为 null
function contentOf(name: string, foxpanel: unknown): Content | null {
  if (!isPackName(name)) {
    const component = parseSummary(foxpanel);
    return component ? { component } : null;
  }
  const summary = parsePackSummary(foxpanel);
  const main = summary?.pack.main ?? null;
  const component = summary?.components.find(c => c.id === main) ?? summary?.components[0];
  if (!summary || !component) return null;
  const { name: title, description } = summary.pack;
  return { component, pack: { name: title, ...(description === undefined ? {} : { description }), main, components: summary.components } };
}

// 包的一个版本：许可证、包里有什么，和不能用于当前程序的原因(能用时为 null)
type Release = { license: string } & ({ reason: null; content: Content } | { reason: UnusableReason; content: Content | null });

// 由 package.json 的内容 pkg 判断包 name 的一个版本能否用于程序版本 app；pkg 不是对象时为 null。
// 先看适用的程序版本，再看 foxpanel 字段，次序与读包文件夹(loadPackage)相同
function releaseOf(name: string, pkg: unknown, app: string): Release | null {
  if (!isObject(pkg)) return null;
  const license = str(pkg['license']);
  const content = contentOf(name, pkg['foxpanel']);
  const range = checkSdk(sdkOf(pkg), app);
  if (!range.ok) return { license, content, reason: range.reason };
  return content ? { license, content, reason: null } : { license, content, reason: { kind: 'invalid', errors: ['package.json 没有合格的 foxpanel 字段'] } };
}

// 仓库里包的地址：作用域包的 / 要转义
const packageUrl = (registry: string, name: string): string => `${registry.replace(/\/+$/, '')}/${name.replace('/', '%2f')}`;

// 一个包在仓库里的信息
interface Doc {
  release(version: string): Release | null;      // 一个版本；仓库里没有时为 null
  versions: MarketVersion[];                     // 发布满一天、没有弃用的版本，新的在前
  best: string | null;                           // 默认的版本：latest 标签的，它不适用时是最新的适用版本，都不适用时仍是 latest 的；没有版本时为 null
  date(version: string): string;                 // 一个版本的发布时间；没有时为空字符串
  readyAt(version: string): string | undefined;  // 发布不满一天的版本能装的时间(ISO，没有发布时间时为空字符串)；满一天时为 undefined
  readme: string;
}

export class Market {
  private readonly registry: () => string;
  private readonly app: string;           // 程序版本
  private readonly now: () => number;     // 当前时间(毫秒)
  private list: { at: number; items: MarketItem[] } | null = null;

  constructor(registry: () => string, app: string, now: () => number) {
    this.registry = registry;
    this.app = app;
    this.now = now;
  }

  // 市场里的全部组件(按下载量排)；refresh = 不用缓存
  async search(refresh = false): Promise<MarketItem[]> {
    if (!refresh && this.list && this.now() - this.list.at < CACHE_MS) return this.list.items;
    const raw = await getJson(`${SEARCH}?text=${encodeURIComponent(`keywords:${KEYWORD}`)}&size=${SEARCH_SIZE}`);
    const objects = isObject(raw) && Array.isArray(raw['objects']) ? raw['objects'] : [];
    const found = objects.flatMap(o => {
      const p = isObject(o) && isObject(o['package']) ? o['package'] : null;
      if (!p || !isPackageName(p['name'])) return [];
      const downloads = isObject(o) && isObject(o['downloads']) && typeof o['downloads']['monthly'] === 'number' ? o['downloads']['monthly'] : 0;
      const publisher = isObject(p['publisher']) ? str(p['publisher']['username']) : '';
      const links = isObject(p['links']) ? p['links'] : {};
      return [{ name: str(p['name']), version: str(p['version']), description: str(p['description']), date: str(p['date']), publisher, downloads, repository: str(links['repository']) }];
    });
    const items: MarketItem[] = [];
    for (let i = 0; i < found.length; i += PARALLEL) {
      const batch = await Promise.all(found.slice(i, i + PARALLEL).map(f => this.item(f).catch(() => null)));
      for (const b of batch) if (b) items.push(b);
    }
    items.sort((a, b) => b.downloads - a.downloads);
    this.list = { at: this.now(), items };
    return items;
  }

  // 搜索到的一个包 f 在列表里的一项：读最新版的 package.json(搜索结果里没有 foxpanel 字段)，它不适用于当前程序时改取较早的适用版本。
  // 没有适用的版本、或读不到各版本时为最新版，带原因；最新版没有合格的 foxpanel 字段时为 null，不列
  private async item(f: Omit<MarketItem, 'component' | 'pack' | 'reason'>): Promise<MarketItem | null> {
    const latest = releaseOf(f.name, await getJson(`${packageUrl(NPM, f.name)}/${f.version}`), this.app);
    if (latest?.reason) {
      const doc = await this.read(NPM, f.name).catch(() => null);
      const best = doc?.best ?? null;
      const earlier = doc && best !== null ? doc.release(best) : null;
      if (doc && best !== null && earlier?.reason === null) return { ...f, version: best, date: doc.date(best), ...earlier.content, reason: null };
    }
    return latest?.content ? { ...f, ...latest.content, reason: latest.reason } : null;
  }

  // 从仓库 registry 读一个包的信息
  private async read(registry: string, name: string): Promise<Doc> {
    const doc = await getJson(packageUrl(registry, name));
    if (!isObject(doc) || !isObject(doc['versions'])) throw new Error(`仓库里没有 ${name}`);
    const { versions: all, 'dist-tags': tags } = doc;
    const times = isObject(doc['time']) ? doc['time'] : {};
    const date = (v: string): string => str(times[v]);
    // 发布不满一天的版本 yarn 不装(npmMinimalAgeGate 默认值)；没有发布时间的也算
    const fresh = (v: string): boolean => !(this.now() - Date.parse(date(v)) >= AGE_MS);
    const release = (v: string): Release | null => releaseOf(name, all[v], this.app);
    const versions = Object.entries(all).filter(([v, pkg]) => isObject(pkg) && !pkg['deprecated'] && !fresh(v))
      .map(([version]): MarketVersion => ({ version, reason: release(version)?.reason ?? null })).sort((a, b) => compareVersions(b.version, a.version));
    const latest = isObject(tags) ? tags['latest'] : undefined;
    const first = versions.find(v => v.version === latest) ?? versions[0];
    const best = first?.reason ? versions.find(v => !v.reason) ?? first : first;
    const readyAt = (v: string): string | undefined => {
      if (!fresh(v)) return undefined;
      const at = Date.parse(date(v));
      return Number.isFinite(at) ? new Date(at + AGE_MS).toISOString() : '';
    };
    return { release, versions, best: best?.version ?? null, date, readyAt, readme: str(doc['readme']) };
  }

  // 一个包的信息：能装的各版本，和指定版本(没有指定时是默认的版本，见 Doc.best)的摘要、许可证、README、能否用于当前程序
  async info(name: string, version?: string): Promise<MarketPackage> {
    if (!isPackageName(name)) throw new Error(`不是组件包：${name}`);
    const doc = await this.read(this.registry(), name);
    const pick = version ?? doc.best;
    const release = pick === null ? null : doc.release(pick);
    if (pick === null || !release) throw new Error(version ? `${name} 不存在版本 ${version}` : `${name} 没有可用的版本`);
    const { content, reason, license } = release;
    const readyAt = doc.readyAt(pick);
    return {
      name, version: pick, reason, versions: doc.versions, component: content?.component ?? null, ...(content?.pack ? { pack: content.pack } : {}),
      license, readme: doc.readme, ...(readyAt === undefined ? {} : { readyAt }),
    };
  }
}
