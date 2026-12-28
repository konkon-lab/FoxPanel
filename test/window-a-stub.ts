// 测试用的 @konkon-lab/foxpanel-window(window-a-*.test.ts、core-setting-fields.test.ts 导入它，下面的模块钩子让组件的代码也用它)：响应式的假 store，fox.compSet 只把改动记下来，t 返回注册过的文案，没有注册的键原样返回。
import { registerHooks } from 'node:module';
import { defineComponent, h, reactive, ref } from 'vue';
import { shapeOf, textOf } from '../src/shared/manifest.ts';
import { isVisible } from '../src/shared/schema.ts';
import { defineMessages } from '../src/shared/messages.ts';
import { DEFAULT_MARKET } from '../src/shared/types.ts';
import { compareVersions } from '../src/shared/version.ts';
import type { Locale, Messages } from '../src/shared/public/base.ts';
import type { SecretReveal } from '../src/shared/public/fox.ts';
import type { SettingDef } from '../src/shared/public/manifest.ts';
import type {
  ComponentPatch, ComponentResult, ComponentRow, GroupItem, InstallResult, MarketItem, MarketPackage, NpmOp, PackInfo, UnusableInstalled,
} from '../src/shared/public/components.ts';

export { createTable } from '../src/renderer/table.ts';
export { compareVersions, defineMessages, isVisible, shapeOf, textOf };

export const locale = ref<Locale>('zh-Hans');
// 注册过的文案(define 填)；没有注册的键由 t 原样返回
const messages: Partial<Record<Locale, Readonly<Record<string, string>>>> = {};
export const define = (bundle: Messages): void => { Object.assign(messages, bundle); };
export const t = (key: string, params: Readonly<Record<string, string | number>> = {}): string =>
  messages[locale.value]?.[key]?.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? '')) ?? key;

export const store = reactive({
  version: '0.5.0',
  comps: { rows: [] as ComponentRow[], packs: [] as PackInfo[], unusable: [] as UnusableInstalled[], host: 'idle' },
  settings: { components: {
    devMode: false, groups: [] as GroupItem[], folded: [] as string[], names: {} as Record<string, string>, market: { ...DEFAULT_MARKET },
  } },
});
// 主窗口的页面登记表：没有页面
export const windows = reactive({ pages: [] as { id: string; owner: string }[] });

// 当前页面和页面里的位置；beforeNavigate 登记了离开检查时，openPage 由它决定是否跳转
export const nav = reactive({ page: '', at: null as string | null });
type LeaveCheck = (next: { page: string; at: string | null }, proceed: () => void) => void;
let leaveCheck: LeaveCheck | undefined;
export function openPage(page: string, at: string | null = null): void {
  const proceed = (): void => { Object.assign(nav, { page, at }); };
  if (leaveCheck) leaveCheck({ page, at }, proceed);
  else proceed();
}
export function beforeNavigate(check: LeaveCheck): () => void {
  leaveCheck = check;
  return () => { if (leaveCheck === check) leaveCheck = undefined; };
}

// fox.compSet 收到的改动、fox.compRemove 收到的组件 id、fox.compRemoveUnusable 收到的文件夹、fox.compNpm 收到的操作，和它们下一次的答复
export const patches: ComponentPatch[] = [];
export const removed: string[] = [];
export const removedFolders: string[] = [];
export const npmOps: NpmOp[] = [];
export const reply: { next: ComponentResult | Promise<ComponentResult> } = { next: { ok: true } };
// 市场的包：搜索列出的各项，和 fox.marketInfo 对一个包的一个版本的答复(没有给出时答复没有这个包)
export const market = {
  items: [] as MarketItem[],
  info: undefined as ((name: string, version?: string) => MarketPackage | Promise<MarketPackage>) | undefined,
};
// 查看密钥明文(fox.compSecretReveal)的下一次答复
export const verified: { next: SecretReveal } = { next: { ok: false, error: 'canceled' } };
// 打开过的数据文件夹里的路径(fox.openDataDir)，空串 = 数据文件夹
export const openedDirs: string[] = [];
export const fox = {
  compSet(patch: ComponentPatch): Promise<ComponentResult> {
    patches.push(patch);
    return Promise.resolve(reply.next);
  },
  compRemove(id: string): Promise<ComponentResult> {
    removed.push(id);
    return Promise.resolve(reply.next);
  },
  compRemoveUnusable(folder: string): Promise<ComponentResult> {
    removedFolders.push(folder);
    return Promise.resolve(reply.next);
  },
  compNpm(op: NpmOp): Promise<InstallResult> {
    npmOps.push(op);
    return Promise.resolve(reply.next);
  },
  marketSearch: (): Promise<{ ok: true; items: MarketItem[] }> => Promise.resolve({ ok: true, items: market.items }),
  marketInfo: async (name: string, version?: string): Promise<{ ok: true; pkg: MarketPackage } | { ok: false; error: string }> =>
    (market.info ? { ok: true, pkg: await market.info(name, version) } : { ok: false, error: 'not found' }),
  compSecretReveal: (): Promise<SecretReveal> => Promise.resolve(verified.next),
  openDataDir(rel?: string): Promise<void> {
    openedDirs.push(rel ?? '');
    return Promise.resolve();
  },
};

// 改一项设置：和宿主的一样交给 fox.compSet
export function setConfig(id: string, key: string, value: unknown): void {
  void fox.compSet({ kind: 'configs', id, values: { [key]: value } });
}
// 设置项控件：画成一个 setting-control 节点，属性是设置的键、值和发 update 的处理函数
export const SettingControl = defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs }) => () => h('setting-control', { field: (attrs['def'] as SettingDef).key, value: attrs['value'], onUpdate: attrs['onUpdate'] }),
});

// 宿主的设置项控件(src/renderer/controls/)从这两个文件取 store、fox、locale、t
const HOST_MODULES = ['/src/renderer/store.ts', '/src/renderer/i18n/index.ts'];

// 之后加载的模块里的 @konkon-lab/foxpanel-window 都解析到这个文件：测试文件静态导入它，组件的代码用 import() 加载；
// 宿主的设置项控件导入的 store.ts、i18n 也解析到这个文件
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@konkon-lab/foxpanel-window') return { url: import.meta.url, shortCircuit: true };
    const resolved = nextResolve(specifier, context);
    if (context.parentURL?.includes('/src/renderer/controls/') && HOST_MODULES.some(m => resolved.url.endsWith(m))) return { url: import.meta.url, shortCircuit: true };
    return resolved;
  },
});
