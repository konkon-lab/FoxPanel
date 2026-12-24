// 主窗口状态：设置、组件列表、更新、版本、数据文件夹、状态栏数据、运行日志；数据来自主进程。

import { markRaw, reactive } from 'vue';
import { ownNameIn } from '../shared/names.ts';
import { plainApi } from '../shared/util.ts';
import type { Locale, LogEntry } from '../shared/public/base.ts';
import type { ComponentList } from '../shared/public/components.ts';
import type { Settings, SysStats, UpdateState } from '../shared/public/fox.ts';
import { DEFAULT_APP, DEFAULT_MARKET, LOG_KEEP } from '../shared/types.ts';

// 主窗口里组件和宿主用的 window.fox：参数先转成普通数据，响应式的值也能直接传
export const fox = plainApi(window.fox);

interface Store {
  ready: boolean;
  settings: Settings;
  comps: ComponentList;   // 组件管理的列表
  update: UpdateState;
  version: string;
  dataDir: string;
  stats: SysStats;      // 状态栏：CPU、内存、组件上报的项
  logs: LogEntry[];     // 运行日志，旧的在前
}

export const store = reactive<Store>({
  ready: false,
  settings: { language: 'system', components: { order: [], off: [], config: {}, chosen: {}, dev: [], devMode: false, groups: [], folded: [], names: {}, market: DEFAULT_MARKET }, app: DEFAULT_APP, panels: { dark: false } },
  comps: { rows: [], packs: [], unusable: [], devMode: false, host: 'idle' },
  update: { state: 'idle' },
  version: '',
  dataDir: '',
  stats: { cpu: 0, mem: 0, items: [], vrStopped: false },
  logs: [],
});

// 读主进程的初始数据并订阅变化。每一项取得初值后立即登记监听，两者之间不等待别的请求，期间推来的变化不会遗漏
export async function initStore(): Promise<void> {
  const init = await fox.init();
  store.settings = init.settings;
  fox.onSettings(s => { store.settings = s; });
  store.version = init.version;
  store.dataDir = init.dataDir;
  fox.onStats(s => { store.stats = s; });
  // 日志行写入后不再修改：标记为非响应式，仅列表本身为响应式
  store.logs = (await fox.logList()).map(l => markRaw(l));
  // 收到的新日志行可能已在初始列表中：按 id 仅接收更新的行
  fox.onLog(lines => {
    const last = store.logs.at(-1)?.id ?? 0;
    store.logs.push(...lines.filter(l => l.id > last).map(l => markRaw(l)));
    if (store.logs.length > LOG_KEEP) store.logs.splice(0, store.logs.length - LOG_KEEP);
  });
  store.comps = await fox.compList();
  fox.onCompList(list => { store.comps = list; });
  store.update = await fox.updateState();
  fox.onUpdate(u => { store.update = u; });
  store.ready = true;
}

// 组件的名字：重命名过的优先，否则是清单里按界面语言的名字；没有这个组件时显示 id
export const componentName = (id: string, locale: Locale): string => {
  const row = store.comps.rows.find(r => r.id === id);
  return row ? ownNameIn(row, { rows: store.comps.rows, packs: store.comps.packs, names: store.settings.components.names, locale }) : id;
};
