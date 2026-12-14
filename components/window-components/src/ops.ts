// 组件页各处操作共用的出错提示：最近一次操作的错误(浮在右栏上方)，和把操作结果记到它上面的包装。

import { ref } from 'vue';
import { fox } from '@konkon-lab/foxpanel-window';
import type { ComponentPatch, ComponentResult, ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { packLead } from '../../_shared/window/packs.ts';

// 最近一次操作的错误，空 = 没有
export const lastError = ref('');

// 等一个操作做完：开始时清掉上一次的错误，出错时记到 lastError；返回是否成功
export async function run(op: Promise<ComponentResult>): Promise<boolean> {
  lastError.value = '';
  const r = await op;
  if (!r.ok) lastError.value = r.error;
  return r.ok;
}

// 改组件设置
export const patch = (p: ComponentPatch): Promise<boolean> => run(fox.compSet(p));

// 列表里组件的开关：同类里只用一个的组件只能选用，别的开或关
export function setOn(r: Pick<ComponentRow, 'id' | 'single'>, on: boolean): void {
  if (r.single !== undefined) {
    if (on) void patch({ kind: 'use', id: r.id });
    return;
  }
  void patch({ kind: 'on', id: r.id, on });
}

// 列表里组件的开关显示的值：同类里只用一个的看是不是正在用的那个
export const isOn = (r: Pick<ComponentRow, 'single' | 'active' | 'on'>): boolean => (r.single !== undefined ? r.active : r.on);

// 卸载整个组合包(对领头的组件发卸载)；返回是否成功
export function removePack(p: PackInfo): Promise<boolean> {
  const lead = packLead(p);
  return lead === undefined ? Promise.resolve(false) : run(fox.compRemove(lead));
}
