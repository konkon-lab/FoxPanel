// 设置页可显示的配置项类型：开关、选择、数字、文字。其他类型在组件页编辑，设置页显示「在组件页设置」。
import type { SettingDef } from '@konkon-lab/foxpanel-sdk';

const DRAWN: readonly SettingDef['type'][] = ['toggle', 'select', 'number', 'text'];

export const isDrawable = (def: SettingDef): boolean => DRAWN.includes(def.type);
