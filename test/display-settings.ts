// 测试用的显示方设置：SteamVR 组件清单的默认值；两个快捷位由测试指定，不给时为空位。
import type { DisplaySettings } from '../components/_shared/panels/layout.ts';
import { readSettings } from '../components/steamvr/src/settings.ts';
import { configOf } from './component-config.ts';

export const displaySettings = (quick1 = '', quick2 = ''): DisplaySettings =>
  readSettings(configOf('components/steamvr', { quick1, quick2 })).display;
