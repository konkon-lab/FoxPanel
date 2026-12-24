// SteamVR 组件(独立进程)：经 ctx.xr 用 VR 运行时，把面板目录里打开着的面板各显示成一块悬浮层，处理手柄
// (扳机点击、握把抓住移动、双手缩放、总开关键、两个快捷位键)；提供远程服务 panels。状态栏上报「STEAMVR」和显示着的面板数。
// 长按左摇杆进入手柄输入，显示设置中选定的手柄输入面板(清单声明了 panel.pieces 的面板，不属于平常显示的面板)。
// 远程服务 panels 的登记生效时才取用运行时；待命时(其他显示方优先)不取用、不打开面板页面，状态栏显示为未连接。
// 布局(每块面板打开没有、常显、锁定、宽度、附着在哪、抬手才显示、位置，加全局锁)存在组件数据的 layout 键里；显示方的选项、
// 同时显示的上限、两个快捷位对应的面板、面板是否随游玩空间移动、求交的两种备选方式、纹理提交方式、附着面板随设备移动的方式均为组件设置。
// 动作和默认绑定在组件文件夹的 vr/ 里(由运行时读取)，指针圆点的图像是组件文件夹里的 pointer.png。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MainContext, PanelFeed, PanelInfo, Text } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { readLayout, readSettings, type Layout } from '../../_shared/panels/layout.ts';
import { errorText, isObject } from '../../_shared/util.ts';
import { Control, LAYOUT_KEY } from './control.ts';
import { filterPose } from './geometry.ts';
import { PadView } from './pad-view.ts';
import { decodePng } from './png.ts';
import { Session, type HitSettings } from './session.ts';
import { Stage } from './stage.ts';

// 显示方的名字(远程服务 panels 的状态里的 display)
const NAME: Text = 'SteamVR';
const STATUS_LABEL = 'STEAMVR';                   // 状态栏上的名字
const REMOVED = 'core/component-removed';         // 核心 → 各组件：一个组件卸载完了，数据是它的 id
const POINTER_FILE = 'pointer.png';               // 指针圆点的图像(在组件文件夹里)

// 同一进程中组件停用时保留的布局(含被总开关收起的一组)：设置变更导致组件重新加载时沿用，无需再次按总开关键
export interface Carry {
  layout: Layout | null;
}
const CARRY: Carry = { layout: null };

// 组件的设置里求交的两条退路：hitCheck(布尔，默认关)、hitTest(js / native，默认 js)
export function readHit(raw: unknown): HitSettings {
  const config = isObject(raw) ? raw : {};
  return { check: config['hitCheck'] === true, native: config['hitTest'] === 'native' };
}

// 组件设置中纹理提交给 SteamVR 的方式：textureSubmit 为 always(每个显示帧提交，默认)或 changed(画面变化时提交)；返回是否每帧提交
export const readEveryFrame = (raw: unknown): boolean => !(isObject(raw) && raw['textureSubmit'] === 'changed');

// 组件设置中附着面板随设备移动的方式：attach 为 native(由运行时贴在设备上，默认)或 js(每帧自行计算位置)；返回是否由运行时贴
export const readAttach = (raw: unknown): boolean => !(isObject(raw) && raw['attach'] === 'js');

// 组件设置中固定于空间的面板是否随游玩空间移动：followSpace 为布尔值，默认跟随，仅显式设为 false 时不跟随
export const readFollow = (raw: unknown): boolean => !(isObject(raw) && raw['followSpace'] === false);

// 组件设置中的手柄输入面板：padPanel 为面板 id，其他值表示不使用手柄输入
export const readPadPanel = (raw: unknown): string => (isObject(raw) && typeof raw['padPanel'] === 'string' ? raw['padPanel'] : '');

// 面板目录中 id 对应的手柄输入面板(清单须声明 panel.pieces)；不存在时为 null
export const padPanelOf = (list: readonly PanelInfo[], id: string): PanelInfo | null => list.find(p => p.id === id && p.pieces.length > 0) ?? null;

// 面板目录中平常显示的面板：不含手柄输入面板，后者仅在手柄输入期间显示
export const plainPanels = (list: readonly PanelInfo[]): PanelInfo[] => list.filter(p => p.pieces.length === 0);

// 指针圆点的图像：读 PNG 文件 file 并解码。读取或解码失败时记录一条错误日志并返回 null
export function readPointer(file: string, read: (file: string) => Uint8Array, log: MainContext['log']): Bitmap | null {
  try {
    return decodePng(read(file));
  } catch (e) {
    log(`pointer image failed: ${errorText(e)}`, 'error');
    return null;
  }
}

export interface MountOptions {
  dir?: string;                             // 组件文件夹，不给时是本文件所在的文件夹
  read?: (file: string) => Uint8Array;      // 读一个文件的全部字节，不给时用 fs.readFileSync
  carry?: Carry;                            // 组件停用时布局留在哪，不给时留在这个模块里
}

// 装配：读取布局(或沿用保留的布局)后登记远程服务 panels；登记生效时取用 VR 运行时
export function mount(ctx: MainContext, options: MountOptions = {}): void {
  const dir = options.dir ?? path.dirname(fileURLToPath(import.meta.url));
  const carry = options.carry ?? CARRY;
  const log: MainContext['log'] = (text, level) => ctx.log(text, level);
  const pointer = readPointer(path.join(dir, POINTER_FILE), options.read ?? (file => fs.readFileSync(file)), log);
  // 状态栏：已连接为绿色、未连接为灰色；已连接时名称后显示正在显示的面板数。与上次上报相同时不再上报
  let reported: number | null = null;   // 上次上报的面板数；未连接为 -1，尚未上报为 null
  const report = (connected: boolean, shown: number): void => {
    const count = connected ? shown : -1;
    if (count === reported) return;
    reported = count;
    ctx.status.set(connected ? { led: 'ok', label: STATUS_LABEL, value: String(shown) } : { led: 'idle', label: STATUS_LABEL });
  };
  let stopped = false;
  let control: Control | null = null;
  let session: Session | null = null;

  const begin = (layout: Layout): void => {
    if (stopped) return;
    const board: Control = new Control({
      serve: calls => ctx.relay.serve('panels', calls),
      storage: ctx.storage,
      log,
      display: NAME,
      settings: readSettings(ctx.config),
      list: () => plainPanels(ctx.panels.list),
      connected: () => live.connected,
      controller: () => live.controller,
      pad: () => live.padId,
      bindings: () => live.openBindings(),
      headset: () => live.headset,
      report,
    }, layout);
    const everyFrame = readEveryFrame(ctx.config);
    const open = (id: string): PanelFeed => ctx.panels.open(id, 'frames');
    const stage = new Stage({ board, open, log, everyFrame, native: readAttach(ctx.config) });
    const pad = new PadView({ open, log, everyFrame });
    const padId = readPadPanel(ctx.config);
    const live: Session = new Session({
      xr: ctx.xr, log, stage, board,
      hit: readHit(ctx.config),
      follow: readFollow(ctx.config),
      smooth: filterPose,
      changed: () => board.link(),
      pointer,
      pad,
      padPanel: () => padPanelOf(ctx.panels.list, padId),
    });
    control = board;
    session = live;
    ctx.panels.watch(list => board.catalog(plainPanels(list)));
    ctx.bus.on(REMOVED, id => { if (typeof id === 'string') board.removed(id); });
    // 登记生效：取用运行时，连上后按布局显示；转为待命：放掉运行时，拿掉悬浮层并关闭全部面板页面
    board.watch(active => {
      if (active) return live.start();
      live.stop();
      stage.clear();
      pad.clear();
    });
    board.flush();
    if (board.active) live.start();
  };

  report(false, 0);
  const kept = carry.layout;
  carry.layout = null;
  if (kept) begin(kept);
  else {
    ctx.storage.get(LAYOUT_KEY)
      .catch((e: unknown) => {
        log(`cannot read layout: ${errorText(e)}`, 'warn');
        return null;
      })
      .then(raw => begin(readLayout(raw)))
      .catch((e: unknown) => log(`cannot start: ${errorText(e)}`, 'error'));
  }
  ctx.effect(() => () => {
    stopped = true;
    if (control) carry.layout = control.layout;
    control?.dispose();
    session?.stop();
  });
}

export default {
  name: 'yanuo.steamvr',
  apply: (ctx: MainContext): void => mount(ctx),
};
