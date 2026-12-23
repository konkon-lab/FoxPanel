// 快捷设置卡：组件在清单 contributes.dashboard 里声明，卡片上是它自己的几个设置项。

import type { ComponentRow, DashboardCard, SettingDef } from '@konkon-lab/foxpanel-sdk';
import { isObject, isText } from '../../_shared/util.ts';

// 声明里没写的项补上默认值
export type SettingCard = Required<Omit<DashboardCard, 'toggle'>> & Pick<DashboardCard, 'toggle'>;

// 校验声明，keys 应为该组件的设置项；不合格时为 null
export function readCard(raw: unknown, settings: readonly SettingDef[]): SettingCard | null {
  if (!isObject(raw)) return null;
  const { title, keys, area = 'left', order = 0, toggle, link = false, grow = false } = raw;
  const isKey = (key: unknown): key is string => settings.some(d => d.key === key);
  if (!isText(title) || !Array.isArray(keys) || !keys.every(isKey)) return null;
  if ((area !== 'left' && area !== 'right') || typeof order !== 'number' || !Number.isFinite(order)) return null;
  if ((toggle !== undefined && !isText(toggle)) || typeof link !== 'boolean' || typeof grow !== 'boolean') return null;
  return { title, keys, area, order, link, grow, ...(toggle === undefined ? {} : { toggle }) };
}

const cardOf = (row: ComponentRow): SettingCard | null => readCard(row.contributes?.['dashboard'], row.settings);

// 各组件的卡片，组件停用时也有
export const settingCards = (rows: readonly ComponentRow[]): { row: ComponentRow; card: SettingCard }[] =>
  rows.flatMap(row => {
    const card = cardOf(row);
    return card ? [{ row, card }] : [];
  });

// 声明不合格的组件 id
export const invalidCards = (rows: readonly ComponentRow[]): string[] =>
  rows.filter(row => row.contributes?.['dashboard'] !== undefined && !cardOf(row)).map(row => row.id);
