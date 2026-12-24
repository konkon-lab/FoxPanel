// 市场组件详情里的两项设置：组件来源和安装脚本，由宿主保存(下载组件时用)。默认值与核心一致(test/app-defaults.test.ts)。

import { store } from '@konkon-lab/foxpanel-window';
import type { Text, WindowSettingRow } from '@konkon-lab/foxpanel-sdk';
import { textFrom } from '../../_shared/window/i18n.ts';
import { saveComponents } from '../../_shared/window/save-components.ts';
import { t } from './i18n.ts';
import own from './locales.ts';

const text = (key: keyof typeof own['zh-Hans']): Text => textFrom(own, key);

// 只改这两项中的一项，另一项保持保存着的值
type Market = typeof store.settings.components.market;
const save = (change: Partial<Market>): Promise<void> =>
  saveComponents({ kind: 'market', market: { ...store.settings.components.market, ...change } });

export const sourceRows: WindowSettingRow[] = [
  {
    def: {
      type: 'select', key: 'registry', label: text('mk.registry'), description: text('mk.registryHint'), default: 'https://registry.npmmirror.com', custom: true,
      options: [{ value: 'https://registry.npmmirror.com', label: text('mk.registryMirror') }, { value: 'https://registry.npmjs.org', label: text('mk.registryNpm') }],
    },
    get: () => store.settings.components.market.registry,
    async set(v) {
      const registry = String(v).trim();
      if (!/^https?:\/\/\S+$/.test(registry)) throw new Error(t('mk.registryInvalid'));
      await save({ registry });
    },
  },
  {
    def: { type: 'toggle', key: 'scripts', label: text('mk.scripts'), description: text('mk.scriptsHint'), default: false },
    get: () => store.settings.components.market.scripts,
    set: v => save({ scripts: v === true }),
  },
];
