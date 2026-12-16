// 远程服务 panels 的调用：参数以 unknown 接收，收窄成命令；命令作用到布局上。各显示方共用。

import type { Caller, PanelInfo, PanelPatch, PanelsCalls, Served } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../util.ts';
import { isAnchor, isPanelId, lockAll, readMeters, reset, setOpen, setPanel, summon, toggleAll, type DisplaySettings, type Layout } from './layout.ts';

// 收窄好的一次调用
export type PanelsCommand =
  | { kind: 'open'; id: string; on: boolean }
  | { kind: 'toggleAll' }
  | { kind: 'summon'; id: string | null }   // null = 全部显示着的
  | { kind: 'reset'; id: string }
  | { kind: 'set'; id: string; patch: PanelPatch }
  | { kind: 'lockAll'; on: boolean }
  | { kind: 'bindings' };

// 面板可修改项中可识别的部分；值无效或无法识别的键均忽略
export function readPatch(raw: unknown): PanelPatch {
  const out: PanelPatch = {};
  if (!isObject(raw)) return out;
  if (typeof raw['pinned'] === 'boolean') out.pinned = raw['pinned'];
  if (typeof raw['locked'] === 'boolean') out.locked = raw['locked'];
  const meters = readMeters(raw['meters']);
  if (meters !== undefined) out.meters = meters;
  if (isAnchor(raw['anchor'])) out.anchor = raw['anchor'];
  if (typeof raw['glance'] === 'boolean') out.glance = raw['glance'];
  return out;
}

// 一次调用收窄成命令：method 是方法名，args 是调用者之后的参数。
// 面板 id 不合格、开关不是布尔、可修改项均无法识别时为 null(不做任何事)
export function parseCall(method: keyof PanelsCalls, args: readonly unknown[]): PanelsCommand | null {
  const [first, second] = args;
  switch (method) {
    case 'open':
      return isPanelId(first) && typeof second === 'boolean' ? { kind: 'open', id: first, on: second } : null;
    case 'toggleAll':
      return { kind: 'toggleAll' };
    case 'summon':
      if (first === undefined || first === null) return { kind: 'summon', id: null };
      return isPanelId(first) ? { kind: 'summon', id: first } : null;
    case 'reset':
      return isPanelId(first) ? { kind: 'reset', id: first } : null;
    case 'set': {
      const patch = readPatch(second);
      return isPanelId(first) && Object.keys(patch).length ? { kind: 'set', id: first, patch } : null;
    }
    case 'lockAll':
      return typeof first === 'boolean' ? { kind: 'lockAll', on: first } : null;
    case 'bindings':
      return { kind: 'bindings' };
  }
}

// 命令作用到布局上：返回新的布局，无变化时返回原对象(打开绑定界面不影响布局)
export function applyCommand(layout: Layout, list: readonly PanelInfo[], settings: DisplaySettings, command: PanelsCommand): Layout {
  switch (command.kind) {
    case 'bindings': return layout;
    case 'open': return setOpen(layout, settings, command.id, command.on);
    case 'toggleAll': return toggleAll(layout);
    case 'summon': return command.id === null ? summon(layout, settings) : summon(layout, settings, command.id);
    case 'reset': return reset(layout, list, command.id);
    case 'set': return setPanel(layout, list, command.id, command.patch);
    case 'lockAll': return lockAll(layout, command.on);
  }
}

// 远程服务 panels 的实现：每个方法把参数收窄成命令，连同宿主填的调用者交给 run；收窄失败的调用不予转交
export function serveCalls(run: (command: PanelsCommand, caller: Caller) => void): Served<PanelsCalls> {
  const on = (method: keyof PanelsCalls) => (caller: Caller, ...args: unknown[]): void => {
    const command = parseCall(method, args);
    if (command) run(command, caller);
  };
  return {
    open: on('open'), toggleAll: on('toggleAll'), summon: on('summon'), reset: on('reset'), set: on('set'), lockAll: on('lockAll'), bindings: on('bindings'),
  };
}
