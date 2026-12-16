// 设置组件提供的 settings 服务(设置组件启用时可用)：已登记的配置项在设置页修改，组件页不显示
import { shallowRef } from 'vue';
import type { SettingDef, WindowSettingsService } from '@konkon-lab/foxpanel-sdk';

export const settingsService = shallowRef<WindowSettingsService | null>(null);

export const inSettings = (owner: string, def: SettingDef): boolean => settingsService.value?.edits(owner, def) ?? false;
