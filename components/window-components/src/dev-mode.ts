// 开发者模式一行，由宿主保存；设置组件启用时显示在设置页「常规」，否则显示在本组件的详情里(DevModeSection.vue)。

import { store } from '@konkon-lab/foxpanel-window';
import type { WindowSettingRow } from '@konkon-lab/foxpanel-sdk';
import { textFrom } from '../../_shared/window/i18n.ts';
import { saveComponents } from '../../_shared/window/save-components.ts';
import own from './locales.ts';

export const devModeRow: WindowSettingRow = {
  def: { type: 'toggle', key: 'devMode', label: textFrom(own, 'cp.devMode'), description: textFrom(own, 'cp.devModeHint'), default: false },
  get: () => store.settings.components.devMode,
  set: v => saveComponents({ kind: 'devMode', on: v === true }),
};
