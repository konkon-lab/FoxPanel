// 0.4 的配置文件：界面语言和应用设置保存在设置组件的配置里，组件来源和安装脚本保存在市场组件的配置里，开发者模式保存在组件管理的配置里，
// 组件加载时再交给核心，因此退出前最后改的值可能只在组件的配置里。读取时把这些值移到核心保存它们的位置，以组件配置里的为准。

import { isObject } from '../shared/util.ts';

// 移走的设置项：组件 id，和它配置里的键
type Moved = readonly [id: string, keys: readonly string[]];
const LANGUAGE: Moved = ['yanuo.window-settings', ['language']];
const APP: Moved = ['yanuo.window-settings', ['closeAction', 'admin', 'theme', 'zoom', 'autoCheck', 'autoDownload', 'prerelease']];
const MARKET: Moved = ['yanuo.window-market', ['registry', 'scripts']];
const DEV_MODE: Moved = ['yanuo.window-components', ['devMode']];

const objectOf = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {});

// 配置文件里 settings 的内容 → 这些值移到核心的位置之后的内容，各项的格式由读取方检查；组件配置里没有这些项时内容不变
export function fromV04(raw: unknown): unknown {
  if (!isObject(raw) || !isObject(raw['components']) || !isObject(raw['components']['config'])) return raw;
  const { components } = raw;
  const config = { ...raw['components']['config'] };
  // 从一个组件的配置里取出这几项，其余各项保留
  const take = ([id, keys]: Moved): Record<string, unknown> => {
    const saved = config[id];
    if (!isObject(saved)) return {};
    const entries = Object.entries(saved);
    const rest = entries.filter(([key]) => !keys.includes(key));
    if (rest.length) config[id] = Object.fromEntries(rest);
    else delete config[id];
    return Object.fromEntries(entries.filter(([key]) => keys.includes(key)));
  };
  return {
    ...raw, ...take(LANGUAGE),
    app: { ...objectOf(raw['app']), ...take(APP) },
    components: { ...components, ...take(DEV_MODE), market: { ...objectOf(components['market']), ...take(MARKET) }, config },
  };
}
