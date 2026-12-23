// 用量声明：记用量的组件在清单 contributes.usage 里写的币种和各用量的单位名。

import type { ComponentRow, Text, UsageDecl } from '@konkon-lab/foxpanel-sdk';
import { isObject, isText } from '../../_shared/util.ts';

const CURRENCY = /^[A-Z]{3}$/;            // 币种代码
const UNIT = /^[A-Za-z][A-Za-z0-9_]*$/;   // 用量名

const isUnits = (v: unknown): v is Record<string, Text> => isObject(v) && Object.entries(v).every(([key, name]) => UNIT.test(key) && isText(name));

// 校验声明，不合格时为 null
export function readUsage(raw: unknown): UsageDecl | null {
  if (!isObject(raw)) return null;
  const { currency, units } = raw;
  return typeof currency === 'string' && CURRENCY.test(currency) && isUnits(units) ? { currency, units } : null;
}

// 一个组件的声明；没写或不合格时为 null
export const declOf = (row: ComponentRow | undefined): UsageDecl | null => readUsage(row?.contributes?.['usage']);

// 声明不合格的组件 id
export const invalidDecls = (rows: readonly ComponentRow[]): string[] =>
  rows.filter(row => row.contributes?.['usage'] !== undefined && !declOf(row)).map(row => row.id);
