// 显示方共用的面板布局：各面板是否打开、常显、锁定、宽度、附着在哪、抬手才显示、位置，以及总开关收起的面板组和全局锁。
// 全是纯函数，不碰时间和存储；布局是不可变的值，每个操作返回新的布局，无变化时返回原对象。
// 显示方的选项、同时显示的上限、两个快捷位是显示方自己的设置(DisplaySettings)，不在布局里，用到这些设置的操作各自以参数接收。
// 出错停用的面板和原因也记在布局里(不存盘)：视为已关闭，再打开、总开关显示面板(或没有面板可显示、可收起时按总开关)、
// 显示方重新连接时清除原因并重试。
// 显示方把布局、面板目录和设置合成远程服务 panels 的状态(PanelsState)发布出去，将 storedOf 返回的数据保存到组件数据。

import type { ControllerKind, DisplayOptions, PanelAnchor, PanelInfo, PanelPatch, PanelsState, PanelView, Text } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../util.ts';

export const DISPLAY_LIMIT = 8;        // 同时显示的面板数上限的默认值(块)
export const DISPLAY_LIMIT_MIN = 4;    // 上限能调到的最小值(块)
export const DISPLAY_LIMIT_MAX = 12;   // 上限能调到的最大值(块)
const METERS_GRAIN = 1000;             // 宽度取整到毫米：一米分成这么多格
export const PAGE_LINGER_MS = 60_000;  // 面板未显示超过此时长(毫秒)且清单未声明 keep 时，显示方关闭其页面
export const HAND_METERS = 0.3;        // 面板变成附着在手上时，宽度超过此值(米)的缩小至此值(不小于清单的最小宽度)
export const HAND_GRAB_DELAY = 0.4;    // 附着在手上的面板的抓取延迟(秒)，不受显示方选项影响

// 面板能附着的对象：world = 留在空间里，head = 头显，left / right = 左手 / 右手的手柄
export const ANCHORS = ['world', 'head', 'left', 'right'] as const satisfies readonly PanelAnchor[];
export const isAnchor = (v: unknown): v is PanelAnchor => (ANCHORS as readonly unknown[]).includes(v);

// 附着在手上
export const isHand = (anchor: PanelAnchor): anchor is 'left' | 'right' => anchor === 'left' || anchor === 'right';

// 抓取延迟能选的值(秒)、恢复时的摆放能选的值
const GRAB_DELAYS = [0, 0.15, 0.4] as const;
const RECENTERS = ['never', 'away', 'always'] as const;

// 面板 id 的格式(和组件 id 一样)
const PANEL_ID = /^[a-z0-9-]+\.[a-z0-9-]+$/;
export const isPanelId = (v: unknown): v is string => typeof v === 'string' && PANEL_ID.test(v);

// 3×4 仿射矩阵(行主序：前 3 列是 X/Y/Z 轴，第 4 列是位置)
export type Pose = [number, number, number, number, number, number, number, number, number, number, number, number];

// ---------- 显示方的设置 ----------

// 显示方的设置里和布局有关的部分
export interface DisplaySettings {
  options: DisplayOptions;
  limit: number;                                    // 同时显示的上限(块)
  quick: readonly [string | null, string | null];   // 1 号、2 号快捷位指向的面板 id；null = 空位
}

// 显示方的选项的默认值
export const DEFAULT_OPTIONS: DisplayOptions = { blockInput: true, grabDelay: 0.15, stretch: true, snap: true, recenter: 'away' };

// 没写设置时的值：两个快捷位都是空位(显示方的快捷位默认指向哪块面板写在它的清单里)
export const DEFAULT_SETTINGS: DisplaySettings = { options: DEFAULT_OPTIONS, limit: DISPLAY_LIMIT, quick: [null, null] };

// 同时显示的上限：取整并夹在能调的范围里；不是有限数时为 undefined
function readLimit(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.min(DISPLAY_LIMIT_MAX, Math.max(DISPLAY_LIMIT_MIN, Math.round(raw)));
}

// 一个快捷位的设置：合格的面板 id；别的值(空串、不合格的 id、不是字符串)是空位
const readQuick = (raw: unknown): string | null => (isPanelId(raw) ? raw : null);

// 显示方组件的设置(ctx.config) → DisplaySettings，无效项使用默认值；识别以下键：
// blockInput、stretch、snap(布尔)，grabDelay(0 / 0.15 / 0.4，数字或写成字符串)，recenter(never / away / always)，
// limit(数字)，quick1、quick2(面板 id，别的值 = 空位)
export function readSettings(raw: unknown): DisplaySettings {
  const config = isObject(raw) ? raw : {};
  const flag = (key: 'blockInput' | 'stretch' | 'snap'): boolean => {
    const v = config[key];
    return typeof v === 'boolean' ? v : DEFAULT_OPTIONS[key];
  };
  const delay = config['grabDelay'];
  return {
    options: {
      blockInput: flag('blockInput'),
      grabDelay: GRAB_DELAYS.find(v => v === delay || String(v) === delay) ?? DEFAULT_OPTIONS.grabDelay,
      stretch: flag('stretch'),
      snap: flag('snap'),
      recenter: RECENTERS.find(v => v === config['recenter']) ?? DEFAULT_OPTIONS.recenter,
    },
    limit: readLimit(config['limit']) ?? DISPLAY_LIMIT,
    quick: [readQuick(config['quick1']), readQuick(config['quick2'])],
  };
}

// ---------- 布局 ----------

// 一块面板在布局里的记录(存盘)
export interface PanelRecord {
  open: boolean;          // 已打开：用户希望其显示(包括被总开关收起的)
  pinned: boolean;        // 常显：总开关不收起它
  locked: boolean;        // 锁定：不能抓、不能缩放
  meters: number | null;  // 宽度(米)；null = 清单的默认宽度
  anchor: PanelAnchor;    // 附着在哪
  glance: boolean;        // 抬手才显示：附着在手上时只在正面朝向眼睛时显示；附着在别处时不起作用
  // anchor 是 world 时是显示方的面板空间里的姿态，否则是相对附着的设备的变换；
  // null = 尚未放置：world 面板显示时按清单的 spawn 置于用户前方，附着的放在那个设备的默认位置
  pose: Pose | null;
}

export interface Layout {
  stowed: boolean;                       // 总开关收起着(不存盘，每次启动为真)：此时新进入目录的面板加入收起组；为假时 stash 为空。
                                         // 开关单个面板后收起组为空时，不再视为收起状态
  stash: string[];                       // 收起的那一组(不存盘)：已打开但被总开关隐藏的面板，都在目录里
  present: string[];                     // 面板目录里的面板 id，按目录的顺序(不存盘)
  locked: boolean;                       // 全局锁：所有面板都不能抓、不能缩放
  panels: Record<string, PanelRecord>;   // 面板 id → 记录；面板不在目录里时记录留着
  errors: Record<string, string>;        // 出错停用的面板 id → 原因(不存盘)，都在目录里；视为已关闭，记录中的 open 保持不变
}

// 存盘的那一份
export interface StoredLayout {
  locked: boolean;
  panels: Record<string, PanelRecord>;
}

// 存盘的记录里坏的项用的值：打开着，没摆过，留在空间里
const BLANK_RECORD: PanelRecord = { open: true, pinned: false, locked: false, meters: null, anchor: 'world', glance: false, pose: null };

// 首次出现的面板的记录：打开着，没摆过，附着在哪、抬手才显示按清单设置；附着在手上的默认锁定
const newRecord = (info: PanelInfo): PanelRecord => ({ ...BLANK_RECORD, locked: isHand(info.anchor), anchor: info.anchor, glance: info.glance });

// 一块面板都没有的布局；stowed = 一开始总开关收起着没有
export const emptyLayout = (stowed: boolean): Layout => ({ stowed, stash: [], present: [], locked: false, panels: {}, errors: {} });

// 宽度(米)，取整到毫米；不是有限的正数时为 undefined
export function readMeters(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
  return Math.round(raw * METERS_GRAIN) / METERS_GRAIN;
}

// 矩阵：12 个有限数，否则 null
function readPose(raw: unknown): Pose | null {
  if (!Array.isArray(raw) || raw.length !== 12) return null;
  const items: unknown[] = raw;
  const numbers = items.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return numbers.length === 12 ? (numbers as Pose) : null;
}

// 一块面板存盘的记录：坏的项用 BLANK_RECORD 里的值
function readRecord(raw: Record<string, unknown>): PanelRecord {
  const flag = (key: 'open' | 'pinned' | 'locked' | 'glance'): boolean => {
    const v = raw[key];
    return typeof v === 'boolean' ? v : BLANK_RECORD[key];
  };
  const anchor = raw['anchor'];
  return {
    open: flag('open'), pinned: flag('pinned'), locked: flag('locked'), meters: readMeters(raw['meters']) ?? null,
    anchor: isAnchor(anchor) ? anchor : BLANK_RECORD.anchor, glance: flag('glance'), pose: readPose(raw['pose']),
  };
}

// 存盘读回的布局：坏的项用默认值，id 不合法或非对象的记录予以忽略；无法读取时返回空布局。
// 总开关处于收起状态、目录尚未提供：收到面板目录后(withCatalog)，打开着的非常显面板进收起的那一组
export function readLayout(raw: unknown): Layout {
  const layout = emptyLayout(true);
  if (!isObject(raw)) return layout;
  for (const [id, value] of Object.entries(isObject(raw['panels']) ? raw['panels'] : {})) {
    if (isPanelId(id) && isObject(value)) layout.panels[id] = readRecord(value);
  }
  layout.locked = raw['locked'] === true;
  return layout;
}

// 布局里存盘的那一份
export const storedOf = (layout: Layout): StoredLayout => ({ locked: layout.locked, panels: layout.panels });

// ---------- 查 ----------

// 一块面板的记录；没有时为 undefined
export const recordOf = (layout: Layout, id: string): PanelRecord | undefined => (Object.hasOwn(layout.panels, id) ? layout.panels[id] : undefined);

// 一块面板出错停用的原因；没有时为 undefined
export const errorOf = (layout: Layout, id: string): string | undefined => (Object.hasOwn(layout.errors, id) ? layout.errors[id] : undefined);

// 打开着：在目录里、用户要它出现(被总开关收起着的也算)、没有出错停用
export const isOpen = (layout: Layout, id: string): boolean => (
  layout.present.includes(id) && recordOf(layout, id)?.open === true && errorOf(layout, id) === undefined
);

// 打开着、没被总开关收起
const standing = (layout: Layout, id: string): boolean => isOpen(layout, id) && !layout.stash.includes(id);

// 当前应显示的面板 id，按目录的顺序：打开着、没被总开关收起的；超过上限时优先保留快捷位指向的面板，其余按顺序截取
export function shownSet(layout: Layout, settings: DisplaySettings): string[] {
  const up = layout.present.filter(id => standing(layout, id));
  if (up.length <= settings.limit) return up;
  const quick = up.filter(id => settings.quick.includes(id));
  const rest = up.filter(id => !quick.includes(id)).slice(0, Math.max(0, settings.limit - quick.length));
  return up.filter(id => quick.includes(id) || rest.includes(id));
}

// 一块面板的实际宽度(米)：布局中记录的宽度(未记录时为清单的默认宽度)夹在清单的最小和最大之间
export function metersOf(layout: Layout, info: PanelInfo): number {
  return Math.min(info.maxMeters, Math.max(info.minMeters, recordOf(layout, info.id)?.meters ?? info.meters));
}

// 面板可抓取、可缩放：全局锁和面板锁均未启用
export const movable = (layout: Layout, id: string): boolean => !layout.locked && recordOf(layout, id)?.locked === false;

// 这块面板附着在哪；没有记录时算留在空间里
export const anchorOf = (layout: Layout, id: string): PanelAnchor => recordOf(layout, id)?.anchor ?? 'world';

// 这块面板抬手才显示：附着在手上、记录里的 glance 为真
export function glances(layout: Layout, id: string): boolean {
  const record = recordOf(layout, id);
  return record !== undefined && isHand(record.anchor) && record.glance;
}

// 这块面板的抓取延迟(秒)：附着在手上的固定 HAND_GRAB_DELAY，别的照显示方的选项
export const grabDelayOf = (layout: Layout, options: DisplayOptions, id: string): number => (
  isHand(anchorOf(layout, id)) ? HAND_GRAB_DELAY : options.grabDelay
);

// ---------- 目录变化 ----------

// 面板目录中平常显示的面板：不含手柄输入面板(清单声明了 panel.pieces 的)，后者仅在手柄输入期间显示，不进入布局
export const plainPanels = (list: readonly PanelInfo[]): PanelInfo[] => list.filter(p => p.pieces.length === 0);

// 面板目录变了。新进入目录的面板(上一版目录中不存在)：首次出现的新增记录并视为打开，附着在哪、抬手才显示取清单的值，
// 清单写附着在手上的锁着；有记录的照记录；
// 总开关收起着时，打开着的非常显面板放进收起的那一组。
// 不在目录里的面板：保留记录(位置、大小、常显、锁)，从收起组中移除，清除错误，记为打开——它的组件再打开时面板重新出现
export function withCatalog(layout: Layout, list: readonly PanelInfo[]): Layout {
  const ids = list.map(p => p.id);
  let changed = ids.length !== layout.present.length || ids.some((id, i) => id !== layout.present[i]);
  const panels = { ...layout.panels };
  for (const [id, record] of Object.entries(panels)) {
    if (record.open || ids.includes(id)) continue;
    panels[id] = { ...record, open: true };
    changed = true;
  }
  if (!changed) return layout;
  const errors = Object.keys(layout.errors).every(id => ids.includes(id))
    ? layout.errors : Object.fromEntries(Object.entries(layout.errors).filter(([id]) => ids.includes(id)));
  const stash = layout.stash.filter(id => ids.includes(id));
  for (const info of list) {
    const id = info.id;
    if (layout.present.includes(id)) continue;
    const record = (Object.hasOwn(panels, id) ? panels[id] : undefined) ?? newRecord(info);
    panels[id] = record;
    if (layout.stowed && record.open && !record.pinned) stash.push(id);
  }
  return { ...layout, present: ids, stash, panels, errors };
}

// 从 errors 中移除指定面板；不存在时返回原对象
const cleared = (errors: Layout['errors'], id: string): Layout['errors'] => (
  Object.hasOwn(errors, id) ? Object.fromEntries(Object.entries(errors).filter(([key]) => key !== id)) : errors
);

// 组件卸载完成：删除该面板的记录，以及其在目录、收起组中的条目和错误
export function dropPanel(layout: Layout, id: string): Layout {
  if (!recordOf(layout, id) && !layout.present.includes(id)) return layout;
  return {
    ...layout,
    present: layout.present.filter(x => x !== id),
    stash: layout.stash.filter(x => x !== id),
    panels: Object.fromEntries(Object.entries(layout.panels).filter(([key]) => key !== id)),
    errors: cleared(layout.errors, id),
  };
}

// ---------- 打开和收起 ----------

// 换掉一块面板的记录
const withRecord = (layout: Layout, id: string, record: PanelRecord): Layout => ({ ...layout, panels: { ...layout.panels, [id]: record } });

// 将面板从收起组中移除(不在组中时无影响)；收起组为空时不再视为收起状态
function unstash(layout: Layout, id: string): Layout {
  const stash = layout.stash.filter(x => x !== id);
  return { ...layout, stash, stowed: layout.stowed && stash.length > 0 };
}

// 打开或关掉一块面板(不动别的)；不在目录里的面板不变。
// 打开：总开关收起着时这一块单独显示(从收起组中移除，收起组为空时退出收起状态)，出错停用的清除原因并重试；
// 显示着的已到上限时不变，快捷位指向的面板除外。关闭：保留位置和大小，总开关收起着没有不变
export function setOpen(layout: Layout, settings: DisplaySettings, id: string, on: boolean): Layout {
  const record = recordOf(layout, id);
  if (!record || !layout.present.includes(id)) return layout;
  const errors = cleared(layout.errors, id);
  const panels = record.open === on ? layout.panels : { ...layout.panels, [id]: { ...record, open: on } };
  if (!on) {
    if (panels === layout.panels && errors === layout.errors) return layout;
    return { ...layout, stash: layout.stash.filter(x => x !== id), panels, errors };
  }
  if (standing(layout, id)) return layout;
  if (!settings.quick.includes(id) && shownSet(layout, settings).length >= settings.limit) return layout;
  return { ...unstash(layout, id), panels, errors };
}

// 目录中已关闭的面板(通过面板收起按钮、快捷位键或 open(id, false) 关闭的)，按目录的顺序
const shut = (layout: Layout): string[] => layout.present.filter(id => recordOf(layout, id)?.open === false);

// 总开关：存在隐藏面板 → 全部显示；否则把打开着的非常显面板整组收起；两种情况均不存在时出错停用的面板清掉原因重试，无面板时不变。
// 藏着 = 被它收起着的那一组不是空的，或者目录里有关着的面板(有没有快捷位指向它都算)。
// 全部显示 = 恢复那一组(不算收起着)，关着的面板都打开，出错停用的面板清掉原因重试；打开着的多过上限时显示哪几块照 shownSet。
// 出错停用的面板不视为隐藏(是否关闭以记录中的 open 为准，出错停用的记录里还是打开着)
export function toggleAll(layout: Layout): Layout {
  const closed = shut(layout);
  if (layout.stash.length || closed.length) {
    const panels = closed.length ? { ...layout.panels } : layout.panels;
    for (const id of closed) {
      const record = panels[id];
      if (record) panels[id] = { ...record, open: true };
    }
    return { ...layout, stowed: false, stash: [], panels, errors: retryAll(layout).errors };
  }
  const group = layout.present.filter(id => standing(layout, id) && recordOf(layout, id)?.pinned === false);
  return group.length ? { ...layout, stowed: true, stash: group } : retryAll(layout);
}

// 显示方断开时：视为总开关收起，打开着、没被收起的非常显面板并进收起的那一组，重新连接后按总开关恢复；
// 断开期间进目录的面板也进那一组
export function stowAll(layout: Layout): Layout {
  const group = layout.present.filter(id => standing(layout, id) && recordOf(layout, id)?.pinned === false);
  if (!group.length) return layout.stowed ? layout : { ...layout, stowed: true };
  return { ...layout, stowed: true, stash: layout.present.filter(id => layout.stash.includes(id) || group.includes(id)) };
}

// 面板出错停用：视为关闭并记录原因；从收起组中移除，记录不动。不在目录里的面板不变
export function failPanel(layout: Layout, id: string, reason: string): Layout {
  if (!layout.present.includes(id) || errorOf(layout, id) === reason) return layout;
  return { ...layout, stash: layout.stash.filter(x => x !== id), errors: { ...layout.errors, [id]: reason } };
}

// 清除所有出错停用面板的原因并重试(显示方重新连接时)；无此类面板时返回原对象
export function retryAll(layout: Layout): Layout {
  return Object.keys(layout.errors).length ? { ...layout, errors: {} } : layout;
}

// 快捷位键：切换快捷位指向的面板(不影响其他面板)：正在显示则关闭，否则打开(不受显示上限限制)；空位或该面板不在目录中时不变
export function quickKey(layout: Layout, settings: DisplaySettings, slot: 1 | 2): Layout {
  const id = settings.quick[slot - 1];
  if (id === null || id === undefined) return layout;
  return setOpen(layout, settings, id, !shownSet(layout, settings).includes(id));
}

// ---------- 单块的设置、位置 ----------

// 改一块面板的常显、锁定、宽度、附着在哪、抬手才显示，只改给了的项；不在目录里的面板不变。
// 宽度取整到毫米、夹在这块面板清单的最小和最大之间(不是有限的正数时不改)；设为常显的面板从收起的那一组里拿掉。
// 附着在哪变了：清除位置(显示方按附着对象的默认位置放，固定于空间的置于用户前方)；改为附着在手上时启用抬手显示并锁定，
// 比 HAND_METERS 宽的缩到 HAND_METERS(不小于清单的最小宽度)——同一次修改中显式指定的抬手显示、锁定、宽度以指定值为准
export function setPanel(layout: Layout, list: readonly PanelInfo[], id: string, patch: PanelPatch): Layout {
  const record = recordOf(layout, id);
  const info = list.find(p => p.id === id);
  if (!record || !info || !layout.present.includes(id)) return layout;
  const meters = readMeters(patch.meters);
  const anchor = isAnchor(patch.anchor) ? patch.anchor : record.anchor;
  const moved = anchor !== record.anchor;
  const toHand = moved && isHand(anchor);
  const narrow = toHand && metersOf(layout, info) > HAND_METERS ? Math.max(HAND_METERS, info.minMeters) : record.meters;
  const next: PanelRecord = {
    ...record,
    pinned: patch.pinned ?? record.pinned,
    locked: patch.locked ?? (toHand || record.locked),
    meters: meters === undefined ? narrow : Math.min(info.maxMeters, Math.max(info.minMeters, meters)),
    anchor,
    glance: patch.glance ?? (toHand || record.glance),
    pose: moved ? null : record.pose,
  };
  const same = next.pinned === record.pinned && next.locked === record.locked && next.meters === record.meters && next.glance === record.glance;
  if (same && !moved) return layout;
  return withRecord(next.pinned && layout.stash.includes(id) ? unstash(layout, id) : layout, id, next);
}

// 全局锁
export const lockAll = (layout: Layout, on: boolean): Layout => (layout.locked === on ? layout : { ...layout, locked: on });

// 清除其中固定于空间的面板的位置：没有位置的面板由显示方按清单的 spawn 置于用户前方；附着的面板保持不变
function forget(layout: Layout, ids: readonly string[]): Layout {
  const placed = ids.filter(id => anchorOf(layout, id) === 'world' && recordOf(layout, id)?.pose != null);
  if (!placed.length) return layout;
  const panels = { ...layout.panels };
  for (const id of placed) {
    const record = panels[id];
    if (record) panels[id] = { ...record, pose: null };
  }
  return { ...layout, panels };
}

// 全部到面前：清除所有显示中面板的位置，附着在头显或手上的除外
export const summonAll = (layout: Layout, settings: DisplaySettings): Layout => forget(layout, shownSet(layout, settings));

// 一块面板到面前：打开该面板(已达显示上限无法打开时不变)并清除其位置；附着在头显或手上的仍打开，位置保持不变
export function summon(layout: Layout, settings: DisplaySettings, id: string): Layout {
  const opened = setOpen(layout, settings, id, true);
  return standing(opened, id) ? forget(opened, [id]) : layout;
}

// 回到清单的默认值：附着位置、抬手显示按清单恢复，锁定按清单的附着对象设置(附着在手上的锁定，其余不锁定)，宽度用清单的默认宽度，
// 位置忘掉(显示时按清单的 spawn 或附着对象的默认位置放)；常显、打开没有不动。不在目录里的面板不变
export function reset(layout: Layout, list: readonly PanelInfo[], id: string): Layout {
  const record = recordOf(layout, id);
  const info = list.find(p => p.id === id);
  if (!record || !info || !layout.present.includes(id)) return layout;
  const locked = isHand(info.anchor);
  if (record.pose === null && record.meters === null && record.anchor === info.anchor && record.glance === info.glance && record.locked === locked) return layout;
  return withRecord(layout, id, { ...record, pose: null, meters: null, locked, anchor: info.anchor, glance: info.glance });
}

// 记录面板的放置位置(显示方在放置完成、松开抓取时调用)：留在空间里的记显示方的面板空间里的姿态，附着的记相对附着的设备的变换；没有记录的面板不变
export function place(layout: Layout, id: string, pose: Pose): Layout {
  const record = recordOf(layout, id);
  if (!record || (record.pose && record.pose.every((v, i) => v === pose[i]))) return layout;
  return withRecord(layout, id, { ...record, pose: [...pose] });
}

// ---------- 发布的状态 ----------

// 显示方的状态：布局、面板目录、设置之外的部分
export interface DisplayStatus {
  display: Text;                        // 名称
  connected: boolean;
  hidden: readonly string[];            // 应显示而这一刻没在显示的面板 id：附着的设备不在，抬手才显示的没朝向眼睛，或等待头显姿态有效后摆放
  controller: ControllerKind | null;    // 已连接手柄的种类；没有手柄时为 null
  pad: string | null;                   // 正处于手柄输入的手柄输入面板的 id；未进入手柄输入时为 null
  headset: string;                      // 头显型号；未连接或未知时为空串，状态里省略该项
}

// 布局加面板目录加设置 → 远程服务 panels 的状态，按目录的顺序一块一项。
// open = 打开着(被总开关收起着的也算，出错停用的不算)，visible = 当前正在显示(显示方未连接时均不显示，status.hidden 里的不在显示)
export function viewOf(layout: Layout, list: readonly PanelInfo[], settings: DisplaySettings, status: DisplayStatus): PanelsState {
  const shown = new Set(status.connected ? shownSet(layout, settings).filter(id => !status.hidden.includes(id)) : []);
  const panels = list.map((p): PanelView => {
    const record = recordOf(layout, p.id);
    const error = errorOf(layout, p.id);
    return {
      id: p.id, name: p.name, ...(p.icon ? { icon: p.icon } : {}),
      open: isOpen(layout, p.id), visible: shown.has(p.id),
      pinned: record?.pinned === true, locked: record?.locked === true,
      anchor: record?.anchor ?? p.anchor, glance: record?.glance ?? p.glance,
      meters: metersOf(layout, p), minMeters: p.minMeters, maxMeters: p.maxMeters,
      quick: settings.quick[0] === p.id ? 1 : settings.quick[1] === p.id ? 2 : 0,
      ...(error ? { error } : {}),
    };
  });
  return {
    ...(status.headset ? { headset: status.headset } : {}),
    display: status.display, connected: status.connected, stowed: layout.stash.length > 0,
    locked: layout.locked, limit: settings.limit, options: settings.options, panels, controller: status.controller, pad: status.pad,
  };
}
