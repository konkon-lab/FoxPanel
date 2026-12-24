// 测试用的 @konkon-lab/foxpanel-window(window-a-*.test.ts、core-setting-fields.test.ts 导入它，下面的模块钩子让组件的代码也用它)：响应式的假 store，fox.compSet 只把改动记下来，t 原样返回键。
import { registerHooks } from 'node:module';
import { reactive, ref } from 'vue';
import { textOf } from '../src/shared/manifest.ts';
import { defineMessages } from '../src/shared/messages.ts';
import { compareVersions } from '../src/shared/version.ts';
import type { Locale } from '../src/shared/public/base.ts';
import type { ComponentPatch, ComponentResult, ComponentRow, GroupItem, PackInfo } from '../src/shared/public/components.ts';

export { createTable } from '../src/renderer/table.ts';
export { compareVersions, defineMessages, textOf };

export const locale = ref<Locale>('zh-Hans');
export const t = (key: string): string => key;

export const store = reactive({
  comps: { rows: [] as ComponentRow[], packs: [] as PackInfo[], devMode: false },
  settings: { components: { groups: [] as GroupItem[], folded: [] as string[], names: {} as Record<string, string> } },
});

// 当前页面和页面里的位置，没有离开检查
export const nav = reactive({ page: '', at: null as string | null });
export function openPage(page: string, at: string | null = null): void {
  Object.assign(nav, { page, at });
}

// fox.compSet 收到的改动、fox.compRemove 收到的组件 id，和它们下一次的答复
export const patches: ComponentPatch[] = [];
export const removed: string[] = [];
export const reply: { next: ComponentResult } = { next: { ok: true } };
export const fox = {
  compSet(patch: ComponentPatch): Promise<ComponentResult> {
    patches.push(patch);
    return Promise.resolve(reply.next);
  },
  compRemove(id: string): Promise<ComponentResult> {
    removed.push(id);
    return Promise.resolve(reply.next);
  },
};

// 改一项设置：和宿主的一样交给 fox.compSet
export function setConfig(id: string, key: string, value: unknown): void {
  void fox.compSet({ kind: 'configs', id, values: { [key]: value } });
}
// 设置项控件：测试里不画
export const SettingControl = { name: 'SettingControl', render: () => null };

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
