import test from 'node:test';
import assert from 'node:assert/strict';
import type { PanelInfo } from '@konkon-lab/foxpanel-sdk';
import {
  anchorOf, ANCHORS, DEFAULT_OPTIONS, DEFAULT_SETTINGS, DISPLAY_LIMIT, dropPanel, emptyLayout, errorOf, failPanel, glances, grabDelayOf, HAND_GRAB_DELAY, HAND_METERS,
  isAnchor, isHand, isOpen, lockAll, metersOf, movable, place, quickKey, readLayout, readSettings, reset, retryAll, setOpen, setPanel, shownSet, storedOf, stowAll, summon,
  summonAll, toggleAll, viewOf, withCatalog, type DisplaySettings, type DisplayStatus, type Layout, type PanelRecord, type Pose,
} from '../components/_shared/panels/layout.ts';

// 面板目录的一项
const panel = (id: string, patch: Partial<PanelInfo> = {}): PanelInfo => ({
  id, name: id, width: 480, height: 200, scale: 1, fps: 30, meters: 0.5, minMeters: 0.1, maxMeters: 2,
  anchor: 'world', spawn: 'front', glance: false, keep: false, pieces: [], ...patch,
});

const KB = panel('a.kb', { keep: true, meters: 0.8, minMeters: 0.4, maxMeters: 1.6, spawn: 'low' });
const CLOCK = panel('a.clock');
const NOTES = panel('a.notes');
const LIST = [KB, CLOCK, NOTES];
const ALL = ['a.kb', 'a.clock', 'a.notes'];

// 设置：上限 8，1 号快捷位指向 a.kb，2 号指向 a.clock
const SET: DisplaySettings = { ...DEFAULT_SETTINGS, quick: ['a.kb', 'a.clock'] };
// 第一次见到的面板的记录
const FRESH: PanelRecord = { open: true, pinned: false, locked: false, meters: null, anchor: 'world', glance: false, pose: null };
const POSE: Pose = [1, 0, 0, 0.1, 0, 1, 0, 1.3, 0, 0, 1, -0.6];
const OTHER: Pose = [0, 0, 1, -0.4, 0, 1, 0, 1.5, -1, 0, 0, -0.5];

// 已连接的显示方，未进入手柄输入
const LINKED: DisplayStatus = { display: 'x', connected: true, hidden: [], controller: null, pad: null, headset: '' };

const shown = (layout: Layout): string[] => shownSet(layout, SET);
// 目录为 LIST、总开关未处于收起状态的布局
const start = (): Layout => withCatalog(emptyLayout(false), LIST);

test('面板进入目录：首次出现的视为打开；有记录的按记录；目录未变时返回原布局', () => {
  const layout = start();
  assert.deepEqual(layout, { stowed: false, stash: [], present: ALL, locked: false, panels: { 'a.kb': FRESH, 'a.clock': FRESH, 'a.notes': FRESH }, errors: {} });
  assert.deepEqual(shown(layout), ALL);
  assert.equal(withCatalog(layout, LIST), layout);
  // 清单的值变了、面板和顺序没变：还是同一份
  assert.equal(withCatalog(layout, [KB, panel('a.clock', { meters: 1 }), NOTES]), layout);
  // 顺序变化：显示的面板按目录顺序排列
  assert.deepEqual(shown(withCatalog(layout, [NOTES, KB, CLOCK])), ['a.notes', 'a.kb', 'a.clock']);
  // 已关闭的面板保留在目录中：目录再次变化(新增其他面板)时不重新打开
  const closed = setOpen(layout, SET, 'a.clock', false);
  const more = withCatalog(closed, [...LIST, panel('a.wrist')]);
  assert.deepEqual([shown(more), more.panels['a.clock']?.open, more.panels['a.wrist']], [['a.kb', 'a.notes', 'a.wrist'], false, FRESH]);
});

test('总开关处于收起状态时，新进入目录的面板加入收起组，恢复时才显示；常显面板直接显示，已关闭的不加入', () => {
  const layout = withCatalog(emptyLayout(true), [KB, CLOCK]);
  assert.deepEqual([layout.stowed, layout.stash, shown(layout)], [true, ['a.kb', 'a.clock'], []]);
  // 此后进入目录的面板同样加入收起组
  const more = withCatalog(layout, LIST);
  assert.deepEqual([more.stowed, more.stash, shown(more)], [true, ALL, []]);
  const restored = toggleAll(more);
  assert.deepEqual([restored.stowed, restored.stash, shown(restored)], [false, [], ALL]);
  // 存过的布局
  const saved = readLayout({ panels: { 'a.kb': { open: true, pinned: true }, 'a.clock': { open: false }, 'a.notes': { open: true } } });
  const back = withCatalog(saved, LIST);
  assert.deepEqual([back.stowed, back.stash, shown(back)], [true, ['a.notes'], ['a.kb']]);
  // 目录为空：收起组为空，仍处于收起状态
  const none = withCatalog(emptyLayout(true), []);
  assert.deepEqual([none.stowed, none.stash, none.present], [true, [], []]);
});

test('面板不在目录中：保留位置、大小、常显、锁的记录，不显示，开关和修改均不作用于它；重新进入目录时视为打开，即使此前曾关闭', () => {
  const sized = place(setPanel(start(), LIST, 'a.clock', { meters: 0.7, locked: true }), 'a.clock', POSE);
  const hidden = setOpen(sized, SET, 'a.clock', false);   // 面板用自己的收起按钮收起
  const gone = withCatalog(hidden, [KB, NOTES]);
  assert.deepEqual([gone.present, shown(gone)], [['a.kb', 'a.notes'], ['a.kb', 'a.notes']]);
  assert.deepEqual(gone.panels['a.clock'], { ...FRESH, locked: true, meters: 0.7, pose: POSE });
  assert.equal(setOpen(gone, SET, 'a.clock', false), gone);
  assert.equal(setOpen(gone, SET, 'a.clock', true), gone);
  assert.equal(setPanel(gone, LIST, 'a.clock', { pinned: true }), gone);
  assert.equal(reset(gone, LIST, 'a.clock'), gone);
  assert.equal(summon(gone, SET, 'a.clock'), gone);
  assert.equal(quickKey(gone, SET, 2), gone);
  const back = withCatalog(gone, LIST);
  assert.deepEqual(shown(back), ALL);
  assert.deepEqual(back.panels['a.clock'], { ...FRESH, locked: true, meters: 0.7, pose: POSE });
  // 离开目录时处于打开状态的，重新进入后仍为打开
  assert.deepEqual(shown(withCatalog(withCatalog(sized, [CLOCK]), LIST)), ALL);
});

test('总开关收起时面板离开目录：从收起组中移除，收起组为空时仍保持收起；重新进入目录时加入收起组', () => {
  const stowed = withCatalog(emptyLayout(true), [KB]);
  const gone = withCatalog(stowed, []);
  assert.deepEqual([gone.stowed, gone.stash, gone.present], [true, [], []]);
  assert.equal(toggleAll(gone), gone);
  const back = withCatalog(gone, [KB, CLOCK]);
  assert.deepEqual([back.stowed, back.stash, shown(back)], [true, ['a.kb', 'a.clock'], []]);
  // 总开关没收起着时离开再回来：直接显示
  const again = withCatalog(withCatalog(toggleAll(back), [CLOCK]), [KB, CLOCK]);
  assert.deepEqual([again.stowed, again.stash, shown(again)], [false, [], ['a.kb', 'a.clock']]);
  // 读取存档时已关闭、本次启动时不在目录中的面板：此后进入目录时视为打开，大小保留
  const saved = withCatalog(readLayout({ panels: { 'a.clock': { open: false, meters: 0.9 } } }), [KB]);
  assert.equal(saved.panels['a.clock']?.open, true);
  const later = withCatalog(saved, [KB, CLOCK]);
  assert.deepEqual([later.stash, later.panels['a.clock']], [['a.kb', 'a.clock'], { ...FRESH, meters: 0.9 }]);
});

test('组件卸载完成：删除该面板的记录，包括目录和收起组中的条目；重新安装后视为首次出现的面板', () => {
  const layout = place(withCatalog(emptyLayout(true), LIST), 'a.clock', POSE);
  const dropped = dropPanel(layout, 'a.clock');
  assert.deepEqual(dropped, { stowed: true, stash: ['a.kb', 'a.notes'], present: ['a.kb', 'a.notes'], locked: false, panels: { 'a.kb': FRESH, 'a.notes': FRESH }, errors: {} });
  assert.equal(dropPanel(dropped, 'a.clock'), dropped);
  assert.equal(dropPanel(layout, 'a.none'), layout);
  const again = withCatalog(dropped, LIST);
  assert.deepEqual([again.panels['a.clock'], again.stash], [FRESH, ['a.kb', 'a.notes', 'a.clock']]);
  // 不在目录里的面板的记录也删
  const away = withCatalog(layout, [KB]);
  assert.deepEqual(Object.keys(dropPanel(away, 'a.clock').panels), ['a.kb', 'a.notes']);
});

test('打开和关闭单个面板：不影响其他面板，保留位置和大小；面板不存在或操作无变化时返回原布局', () => {
  const layout = place(start(), 'a.clock', POSE);
  const closed = setOpen(layout, SET, 'a.clock', false);
  assert.deepEqual([shown(closed), closed.panels['a.clock']], [['a.kb', 'a.notes'], { ...FRESH, open: false, pose: POSE }]);
  assert.equal(layout.panels['a.clock']?.open, true);
  const opened = setOpen(closed, SET, 'a.clock', true);
  assert.deepEqual([shown(opened), opened.panels['a.clock']], [ALL, { ...FRESH, pose: POSE }]);
  assert.equal(setOpen(layout, SET, 'a.none', true), layout);
  assert.equal(setOpen(layout, SET, 'a.none', false), layout);
  assert.equal(setOpen(layout, SET, 'a.kb', true), layout);
  assert.equal(setOpen(closed, SET, 'a.clock', false), closed);
});

test('总开关：无隐藏面板且有已打开的面板正在显示时整组收起，再次按下时恢复同一组；既无可显示也无可收起的面板时不变', () => {
  const layout = start();
  const stowed = toggleAll(layout);
  assert.deepEqual([stowed.stowed, stowed.stash, shown(stowed)], [true, ALL, []]);
  // 收起不改各块的记录：位置、大小、打开没有都留着
  assert.equal(stowed.panels, layout.panels);
  const restored = toggleAll(stowed);
  assert.deepEqual([restored.stowed, restored.stash, shown(restored)], [false, [], ALL]);
  // 没有关着的面板时恢复也不改各块的记录
  assert.equal(restored.panels, layout.panels);
  // 目录是空的：不变
  for (const empty of [emptyLayout(false), emptyLayout(true)]) assert.equal(toggleAll(empty), empty);
});

test('总开关：目录中存在已关闭的面板即视为有隐藏面板，无论是否有快捷位指向——首次按下全部显示，再次按下才整组收起', () => {
  const NOTES_BACK: PanelRecord = { ...FRESH, meters: 0.7, pose: POSE };
  const sized = place(setPanel(start(), LIST, 'a.notes', { meters: 0.7 }), 'a.notes', POSE);
  // 仅关闭一块、其余仍在显示：该面板恢复显示(位置、大小保持关闭前的值)，其余不变，不视为收起
  const one = setOpen(sized, SET, 'a.notes', false);
  assert.deepEqual([shown(one), one.panels['a.notes']?.open], [['a.kb', 'a.clock'], false]);
  const back = toggleAll(one);
  assert.deepEqual(back, { stowed: false, stash: [], present: ALL, locked: false, panels: { 'a.kb': FRESH, 'a.clock': FRESH, 'a.notes': NOTES_BACK }, errors: {} });
  assert.deepEqual(shown(back), ALL);
  assert.equal(one.panels['a.notes']?.open, false);   // 传入的布局保持不变
  // 再按：三块整组收起；第三下恢复
  const again = toggleAll(back);
  assert.deepEqual([again.stowed, again.stash, shown(again)], [true, ALL, []]);
  assert.deepEqual(shown(toggleAll(again)), ALL);

  // 关闭的是唯一一块：按一次即恢复显示
  const alone = setOpen(withCatalog(emptyLayout(false), [NOTES]), SET, 'a.notes', false);
  assert.deepEqual([shown(alone), shown(toggleAll(alone)), toggleAll(alone).panels['a.notes']], [[], ['a.notes'], FRESH]);

  // 已关闭且有快捷位指向(a.kb 为 1 号)：同样视为隐藏——其他面板显示时它恢复显示、其余不变，再次按下时三块整组收起
  const keyed = setOpen(start(), SET, 'a.kb', false);
  assert.deepEqual([shown(keyed), keyed.panels['a.kb']?.open], [['a.clock', 'a.notes'], false]);
  const unkeyed = toggleAll(keyed);
  assert.deepEqual(unkeyed, { stowed: false, stash: [], present: ALL, locked: false, panels: { 'a.kb': FRESH, 'a.clock': FRESH, 'a.notes': FRESH }, errors: {} });
  assert.deepEqual([shown(unkeyed), toggleAll(unkeyed).stash], [ALL, ALL]);
  // 目录里只有它一块
  const lone = setOpen(withCatalog(emptyLayout(false), [KB]), SET, 'a.kb', false);
  assert.deepEqual([shown(lone), shown(toggleAll(lone)), toggleAll(lone).stowed], [[], ['a.kb'], false]);
  // 目录中的面板均有快捷位指向且均已关闭：全部恢复显示
  const pair = withCatalog(emptyLayout(false), [KB, CLOCK]);
  const none = setOpen(setOpen(pair, SET, 'a.kb', false), SET, 'a.clock', false);
  assert.deepEqual([shown(none), shown(toggleAll(none))], [[], ['a.kb', 'a.clock']]);
  // 关着两块，一块有快捷位指向、一块没有：都打开
  const both = setOpen(setOpen(start(), SET, 'a.clock', false), SET, 'a.notes', false);
  const opened = toggleAll(both);
  assert.deepEqual([shown(both), shown(opened), ALL.map(id => opened.panels[id]?.open)], [['a.kb'], ALL, [true, true, true]]);

  // 常显面板被关闭：同样恢复显示，仍为常显
  const pinned = setOpen(setPanel(start(), LIST, 'a.notes', { pinned: true }), SET, 'a.notes', false);
  const repinned = toggleAll(pinned);
  assert.deepEqual([shown(repinned), repinned.stowed, repinned.panels['a.notes']], [ALL, false, { ...FRESH, pinned: true }]);
  assert.deepEqual([toggleAll(repinned).stash, shown(toggleAll(repinned))], [['a.kb', 'a.clock'], ['a.notes']]);

  // 总开关收起期间又关闭一块：按下后收起组恢复，已关闭的面板一并恢复显示
  const group = toggleAll(start());
  const less = setOpen(group, SET, 'a.notes', false);
  assert.deepEqual([less.stowed, less.stash, shown(less)], [true, ['a.kb', 'a.clock'], []]);
  const full = toggleAll(less);
  assert.deepEqual([full.stowed, full.stash, shown(full), full.panels['a.notes']?.open], [false, [], ALL, true]);
  // 收起组中的面板均被关闭(仍视为收起)：按下后三块已关闭的面板全部恢复显示
  const emptied = setOpen(setOpen(less, SET, 'a.kb', false), SET, 'a.clock', false);
  assert.deepEqual([emptied.stowed, emptied.stash, shown(emptied)], [true, [], []]);
  const rest = toggleAll(emptied);
  assert.deepEqual([rest.stowed, rest.stash, shown(rest)], [false, [], ALL]);

  // 目录外面板的关闭记录不视为隐藏：正在显示的面板正常整组收起，该记录保持不变
  const away = withCatalog(emptyLayout(false), [KB]);
  const stray: Layout = { ...away, panels: { ...away.panels, 'a.notes': { ...FRESH, open: false } } };
  const hidden = toggleAll(stray);
  assert.deepEqual([hidden.stash, hidden.panels['a.notes']?.open], [['a.kb'], false]);
});

test('总开关和同时显示的上限：已关闭的面板打开后，按目录顺序和上限决定显示哪几块；位于上限之后的视为已打开但未显示，再次按下时整组收起', () => {
  const four: DisplaySettings = { ...DEFAULT_SETTINGS, limit: 4 };
  const ids = ['a.p1', 'a.p2', 'a.p3', 'a.p4', 'a.p5', 'a.p6'];
  const list = ids.map(id => panel(id));
  const layout = withCatalog(emptyLayout(false), list);
  // 关闭靠前的一块，后续面板递补；按总开关后该面板恢复显示，递补的面板退出显示(仍视为打开)
  const early = setOpen(layout, four, 'a.p2', false);
  assert.deepEqual(shownSet(early, four), ['a.p1', 'a.p3', 'a.p4', 'a.p5']);
  const first = toggleAll(early);
  assert.deepEqual([shownSet(first, four), isOpen(first, 'a.p2'), isOpen(first, 'a.p5'), first.stowed], [['a.p1', 'a.p2', 'a.p3', 'a.p4'], true, true, false]);
  // 关掉排在上限之后的一块：按总开关它算打开着，显示着的还是前四块；再按六块整组收起
  const late = setOpen(layout, four, 'a.p6', false);
  const opened = toggleAll(late);
  assert.deepEqual([shownSet(opened, four), opened.panels['a.p6']?.open, opened.stash], [['a.p1', 'a.p2', 'a.p3', 'a.p4'], true, []]);
  assert.deepEqual([toggleAll(opened).stash, shownSet(toggleAll(opened), four)], [ids, []]);
  // 已关闭的面板位于上限之后且有快捷位指向：按总开关后打开并占用一个显示名额，第四块退出显示(仍视为打开)
  const keyed: DisplaySettings = { ...four, quick: ['a.p6', null] };
  const off = quickKey(layout, keyed, 1);
  assert.deepEqual([shownSet(off, keyed), off.panels['a.p6']?.open], [['a.p1', 'a.p2', 'a.p3', 'a.p4'], false]);
  const on = toggleAll(off);
  assert.deepEqual([shownSet(on, keyed), isOpen(on, 'a.p4'), isOpen(on, 'a.p5'), on.stowed], [['a.p1', 'a.p2', 'a.p3', 'a.p6'], true, true, false]);
  // 关着的两块都有快捷位指向、排在前面：都打开，占两个位置，其余的取前两块
  const pair: DisplaySettings = { ...four, quick: ['a.p2', 'a.p3'] };
  const less = quickKey(quickKey(layout, pair, 1), pair, 2);
  assert.deepEqual(shownSet(less, pair), ['a.p1', 'a.p4', 'a.p5', 'a.p6']);
  assert.deepEqual(shownSet(toggleAll(less), pair), ['a.p1', 'a.p2', 'a.p3', 'a.p4']);
});

test('显示方断开：视为总开关收起，正在显示的非常显面板加入收起组，常显及已关闭的不变；已收起的仍在收起组中，按总开关时一并恢复', () => {
  const layout = setPanel(setOpen(start(), SET, 'a.clock', false), LIST, 'a.notes', { pinned: true });
  const stowed = stowAll(layout);
  assert.deepEqual([stowed.stowed, stowed.stash, shown(stowed)], [true, ['a.kb'], ['a.notes']]);
  assert.equal(stowed.panels, layout.panels);
  assert.equal(stowAll(stowed), stowed);                    // 无可收起的面板：不变
  // 总开关收起期间单独打开一块：断开时将其并入收起组，顺序依目录
  const mixed = setOpen(toggleAll(start()), SET, 'a.clock', true);
  assert.deepEqual([mixed.stash, shown(mixed)], [['a.kb', 'a.notes'], ['a.clock']]);
  const all = stowAll(mixed);
  assert.deepEqual([all.stowed, all.stash, shown(all)], [true, ALL, []]);
  assert.deepEqual(shown(toggleAll(all)), ALL);
  const empty = emptyLayout(true);
  assert.equal(stowAll(empty), empty);
  // 断开时无面板显示(键盘已关闭)：同样视为收起，断开期间进入目录的面板加入收起组，重新连接后须按总开关才显示；
  // 已关闭的键盘一并恢复显示
  const none = stowAll(setOpen(withCatalog(emptyLayout(false), [KB]), SET, 'a.kb', false));
  assert.deepEqual([none.stowed, none.stash], [true, []]);
  const later = withCatalog(none, [KB, CLOCK]);
  assert.deepEqual([later.stash, shown(later), shown(toggleAll(later))], [['a.clock'], [], ['a.kb', 'a.clock']]);
});

test('显示方断开并重新连接后按总开关：收起组恢复，断开前关闭的面板一并恢复显示，有快捷位指向的同样如此', () => {
  // 断开之前关掉了 a.notes(没有快捷位)和 a.kb(1 号快捷位)，只剩 a.clock 显示着
  const before = setOpen(setOpen(start(), SET, 'a.notes', false), SET, 'a.kb', false);
  const cut = stowAll(before);
  assert.deepEqual([cut.stowed, cut.stash, shown(cut)], [true, ['a.clock'], []]);
  const linked = toggleAll(retryAll(cut));
  assert.deepEqual([linked.stowed, linked.stash, shown(linked)], [false, [], ALL]);
  assert.deepEqual(ALL.map(id => linked.panels[id]?.open), [true, true, true]);
  // 目录中仅有一块且断开前已关闭(断开后收起组为空)：按总开关后恢复显示，不视为收起
  for (const info of [NOTES, KB]) {
    const only = stowAll(setOpen(withCatalog(emptyLayout(false), [info]), SET, info.id, false));
    assert.deepEqual([only.stowed, only.stash], [true, []]);
    const again = toggleAll(only);
    assert.deepEqual([again.stowed, again.stash, shown(again)], [false, [], [info.id]]);
  }
});

test('常显的面板总开关不收起它；被收起着的面板设成常显就显示出来', () => {
  const layout = setPanel(start(), LIST, 'a.clock', { pinned: true });
  const stowed = toggleAll(layout);
  assert.deepEqual([stowed.stowed, stowed.stash, shown(stowed)], [true, ['a.kb', 'a.notes'], ['a.clock']]);
  assert.deepEqual(shown(toggleAll(stowed)), ALL);
  // 仅常显面板在显示、另两块已关闭：按总开关后两块恢复显示，不视为收起
  const only = setOpen(setOpen(layout, SET, 'a.kb', false), SET, 'a.notes', false);
  assert.deepEqual([shown(only), shown(toggleAll(only)), toggleAll(only).stowed], [['a.clock'], ALL, false]);
  // 目录里只有常显的面板：总开关不变
  const solo = setPanel(withCatalog(emptyLayout(false), [CLOCK]), [CLOCK], 'a.clock', { pinned: true });
  assert.deepEqual(shown(solo), ['a.clock']);
  assert.equal(toggleAll(solo), solo);
  // 收起组中的面板设为常显：显示并移出收起组；收起组为空时不再视为收起
  const pinned = setPanel(stowed, LIST, 'a.kb', { pinned: true });
  assert.deepEqual([pinned.stowed, pinned.stash, shown(pinned)], [true, ['a.notes'], ['a.kb', 'a.clock']]);
  const last = setPanel(pinned, LIST, 'a.notes', { pinned: true });
  assert.deepEqual([last.stowed, last.stash, shown(last)], [false, [], ALL]);
  // 取消常显：保持显示，收起组不变；恢复后受总开关控制
  const unpinned = setPanel(stowed, LIST, 'a.clock', { pinned: false });
  assert.deepEqual([unpinned.stash, shown(unpinned)], [['a.kb', 'a.notes'], ['a.clock']]);
  assert.deepEqual(toggleAll(toggleAll(unpinned)).stash, ALL);
});

test('总开关收起时开关单块面板：打开的面板单独显示；若其在收起组中则移出，打开后收起组为空时不视为收起，关闭不改变收起状态', () => {
  // a.kb、a.notes 被收起着，a.clock 在收起之后关掉(不在那一组里)
  const stowed = setOpen(toggleAll(start()), SET, 'a.clock', false);
  assert.deepEqual([stowed.stowed, stowed.stash, shown(stowed)], [true, ['a.kb', 'a.notes'], []]);
  // 打开收起组外的一块：该面板显示，收起组保持收起；恢复时收起组恢复显示，单独打开的面板保持显示
  const extra = setOpen(stowed, SET, 'a.clock', true);
  assert.deepEqual([extra.stowed, extra.stash, shown(extra)], [true, ['a.kb', 'a.notes'], ['a.clock']]);
  assert.deepEqual(shown(toggleAll(extra)), ALL);
  // 打开组里的一块：它显示，不在组里了
  const one = setOpen(stowed, SET, 'a.kb', true);
  assert.deepEqual([one.stowed, one.stash, shown(one)], [true, ['a.notes'], ['a.kb']]);
  // 关闭收起组中的一块：将其移出收起组；按总开关显示时，已关闭的两块与收起组一并恢复显示
  const dropped = setOpen(stowed, SET, 'a.notes', false);
  assert.deepEqual([dropped.stowed, dropped.stash, shown(toggleAll(dropped))], [true, ['a.kb'], ALL]);
  // 关闭收起组中最后一块：仍视为收起，此后进入目录的面板加入收起组
  const empty = setOpen(dropped, SET, 'a.kb', false);
  assert.deepEqual([empty.stowed, empty.stash, shown(empty)], [true, [], []]);
  const joined = withCatalog(empty, [...LIST, panel('a.wrist')]);
  assert.deepEqual([joined.stash, shown(joined)], [['a.wrist'], []]);
  // 面板所属组件关闭后重新打开(页面关闭的消息早于目录到达：关闭 → 离开目录 → 重新进入目录)：面板回到收起组中，不自行显示
  const gone = withCatalog(setOpen(toggleAll(withCatalog(emptyLayout(false), [KB])), SET, 'a.kb', false), []);
  assert.deepEqual([gone.stowed, gone.stash, gone.panels['a.kb']?.open], [true, [], true]);
  const back = withCatalog(gone, [KB, CLOCK]);
  assert.deepEqual([back.stash, shown(back), shown(toggleAll(back))], [['a.kb', 'a.clock'], [], ['a.kb', 'a.clock']]);
  // 启动时收起组为空(存档中的面板已关闭)：打开后不视为收起，再按总开关将其收起；未打开时直接按总开关同样恢复显示
  const boot = withCatalog(readLayout({ panels: { 'a.kb': { open: false } } }), [KB]);
  assert.deepEqual([boot.stowed, boot.stash, shown(boot)], [true, [], []]);
  assert.deepEqual([toggleAll(boot).stowed, shown(toggleAll(boot))], [false, ['a.kb']]);
  const first = setOpen(boot, SET, 'a.kb', true);
  assert.deepEqual([first.stowed, shown(first), toggleAll(first).stash], [false, ['a.kb'], ['a.kb']]);
});

test('快捷位键：切换该快捷位所指面板的开关，不影响其他面板；空位或面板不在目录中时不变', () => {
  const layout = start();
  const off = quickKey(layout, SET, 1);
  assert.deepEqual([shown(off), off.panels['a.kb']?.open], [['a.clock', 'a.notes'], false]);
  assert.deepEqual(shown(quickKey(off, SET, 1)), ALL);
  // 用快捷位键关闭的面板，按总开关显示面板时恢复显示，其余不变，不视为收起
  assert.deepEqual([shown(toggleAll(off)), toggleAll(off).stowed, toggleAll(off).panels['a.kb']?.open], [ALL, false, true]);
  assert.deepEqual(shown(quickKey(layout, SET, 2)), ['a.kb', 'a.notes']);
  // 空位
  const blank: DisplaySettings = { ...SET, quick: ['a.kb', null] };
  assert.equal(quickKey(layout, blank, 2), layout);
  assert.equal(quickKey(layout, { ...SET, quick: [null, null] }, 1), layout);
  // 指向的面板没有、不在目录里
  assert.equal(quickKey(layout, { ...SET, quick: ['a.none', null] }, 1), layout);
  const away = withCatalog(layout, [CLOCK, NOTES]);
  assert.equal(quickKey(away, SET, 1), away);
  // 总开关收起时：该面板单独显示；再次按下将其关闭，收起组不变，按总开关恢复时与收起组一并恢复显示
  const stowed = toggleAll(layout);
  const alone = quickKey(stowed, SET, 1);
  assert.deepEqual([alone.stash, shown(alone)], [['a.clock', 'a.notes'], ['a.kb']]);
  const hidden = quickKey(alone, SET, 1);
  assert.deepEqual([hidden.stash, shown(hidden), hidden.panels['a.kb']?.open], [['a.clock', 'a.notes'], [], false]);
  assert.deepEqual([shown(toggleAll(hidden)), toggleAll(hidden).stowed], [ALL, false]);
});

test('同时显示的上限：已打开的面板超过上限时仅显示目录中靠前的；显示数量达到上限时再次打开不生效，关闭一块后由后续面板递补；快捷位所指面板占用显示名额', () => {
  const four: DisplaySettings = { ...SET, limit: 4 };
  const ids = ['a.p1', 'a.p2', 'a.p3', 'a.p4', 'a.p5', 'a.p6'];
  const list = ids.map(id => panel(id));
  const layout = withCatalog(emptyLayout(false), list);
  assert.deepEqual(shownSet(layout, four), ['a.p1', 'a.p2', 'a.p3', 'a.p4']);
  // 均视为已打开，后两块未显示
  const state = viewOf(layout, list, four, LINKED);
  assert.deepEqual([state.limit, state.panels.map(p => `${p.open} ${p.visible}`)], [4, ['true true', 'true true', 'true true', 'true true', 'true false', 'true false']]);
  // 关闭靠前的一块：后续面板递补
  const closed = setOpen(layout, four, 'a.p2', false);
  assert.deepEqual(shownSet(closed, four), ['a.p1', 'a.p3', 'a.p4', 'a.p5']);
  // 到上限时再开、到面前都不生效
  assert.equal(setOpen(closed, four, 'a.p2', true), closed);
  assert.equal(summon(closed, four, 'a.p2'), closed);
  // 快捷位所指面板在达到上限时仍可打开：占用一个名额，排在最后的面板退出显示(仍视为打开)
  const two: DisplaySettings = { ...four, quick: ['a.p2', null] };
  const opened = quickKey(closed, two, 1);
  assert.deepEqual([shownSet(opened, two), isOpen(opened, 'a.p5')], [['a.p1', 'a.p2', 'a.p3', 'a.p4'], true]);
  assert.deepEqual(shownSet(summon(closed, two, 'a.p2'), two), ['a.p1', 'a.p2', 'a.p3', 'a.p4']);
  // 快捷位指向排在上限之后的面板：它显示着，按快捷位键关掉它、再按打开
  const six: DisplaySettings = { ...four, quick: ['a.p6', 'a.p5'] };
  assert.deepEqual(shownSet(layout, six), ['a.p1', 'a.p2', 'a.p5', 'a.p6']);
  const off = quickKey(layout, six, 1);
  assert.deepEqual([shownSet(off, six), off.panels['a.p6']?.open], [['a.p1', 'a.p2', 'a.p3', 'a.p5'], false]);
  assert.deepEqual(shownSet(quickKey(off, six, 1), six), ['a.p1', 'a.p2', 'a.p5', 'a.p6']);
  // 总开关恢复一组时，通过快捷位单独打开的面板保持显示
  const kept = quickKey(toggleAll(layout), six, 1);
  assert.deepEqual([shownSet(kept, six), shownSet(toggleAll(kept), six)], [['a.p6'], ['a.p1', 'a.p2', 'a.p5', 'a.p6']]);
  // 上限充足时可以打开
  assert.deepEqual(shownSet(setOpen(closed, SET, 'a.p2', true), SET), ids);
  // 总开关把排在上限之后的也一起收起；恢复后还是只显示前四块
  const stowed = toggleAll(layout);
  assert.deepEqual([stowed.stash, shownSet(stowed, four)], [ids, []]);
  assert.deepEqual(shownSet(toggleAll(stowed), four), ['a.p1', 'a.p2', 'a.p3', 'a.p4']);
  // 总开关收起时仅显示常显面板
  const pinned = toggleAll(setPanel(layout, list, 'a.p5', { pinned: true }));
  assert.deepEqual(shownSet(pinned, four), ['a.p5']);
  assert.deepEqual([DISPLAY_LIMIT, DEFAULT_SETTINGS.limit], [8, 8]);
});

test('出错停用：视为关闭并附原因，记录中的 open 和存档内容不变；再次打开、快捷位键、移至面前、总开关显示面板、重新连接时清除原因并重试', () => {
  const layout = start();
  const failed = failPanel(layout, 'a.kb', 'overlay did not show');
  assert.deepEqual([errorOf(failed, 'a.kb'), isOpen(failed, 'a.kb'), shown(failed), failed.panels['a.kb']?.open], ['overlay did not show', false, ['a.clock', 'a.notes'], true]);
  assert.equal(failed.panels, layout.panels);
  assert.deepEqual(storedOf(failed), storedOf(layout));
  assert.equal(failPanel(failed, 'a.kb', 'overlay did not show'), failed);
  assert.equal(failPanel(layout, 'a.none', 'x'), layout);                 // 不记录目录外的面板
  const view = viewOf(failed, LIST, SET, LINKED).panels[0];
  assert.deepEqual([view?.open, view?.visible, view?.error], [false, false, 'overlay did not show']);
  // 出错的不占同时显示的名额
  const tight: DisplaySettings = { ...SET, limit: 4, quick: [null, null] };
  const five = withCatalog(emptyLayout(false), ['a.p1', 'a.p2', 'a.p3', 'a.p4', 'a.p5'].map(id => panel(id)));
  assert.deepEqual(shownSet(failPanel(five, 'a.p1', 'x'), tight), ['a.p2', 'a.p3', 'a.p4', 'a.p5']);
  // 再次打开、快捷位键、移至面前：清除原因，记录对象不变
  for (const retried of [setOpen(failed, SET, 'a.kb', true), quickKey(failed, SET, 1), summon(failed, SET, 'a.kb')]) {
    assert.deepEqual([retried.errors, shown(retried), retried.panels], [{}, ALL, layout.panels]);
  }
  // 关闭出错的面板：清除原因，面板处于关闭状态
  const closed = setOpen(failed, SET, 'a.kb', false);
  assert.deepEqual([closed.errors, closed.panels['a.kb']?.open], [{}, false]);
  // 总开关：出错停用的面板不视为隐藏(记录中为打开)——有其他面板显示时正常收起(出错的不加入收起组，原因和记录不变)，恢复时重试
  const stowed = toggleAll(failed);
  assert.deepEqual([stowed.stowed, stowed.stash, errorOf(stowed, 'a.kb'), stowed.panels], [true, ['a.clock', 'a.notes'], 'overlay did not show', failed.panels]);
  const restored = toggleAll(stowed);
  assert.deepEqual([restored.errors, shown(restored)], [{}, ALL]);
  // 总开关：没有面板可收起、只有出错的：重试
  const only = failPanel(withCatalog(emptyLayout(false), [KB]), 'a.kb', 'x');
  assert.deepEqual([shown(only), shown(toggleAll(only))], [[], ['a.kb']]);
  // 存在出错停用的面板且有用收起按钮关闭的面板时：按总开关，已关闭的打开、出错的重试，正在显示的不变
  const shut = setOpen(failed, SET, 'a.notes', false);
  assert.deepEqual([shown(shut), errorOf(shut, 'a.kb')], [['a.clock'], 'overlay did not show']);
  const both = toggleAll(shut);
  assert.deepEqual([both.errors, both.stowed, both.stash, shown(both), both.panels['a.notes']?.open], [{}, false, [], ALL, true]);
  // 已关闭的面板又记录了出错原因：仍视为关闭(隐藏)，按总开关时打开并重试，正在显示的两块不变
  const dead = failPanel(setOpen(layout, SET, 'a.notes', false), 'a.notes', 'page failed');
  assert.deepEqual([dead.panels['a.notes']?.open, errorOf(dead, 'a.notes'), shown(dead)], [false, 'page failed', ['a.kb', 'a.clock']]);
  const revived = toggleAll(dead);
  assert.deepEqual([revived.stowed, revived.stash, revived.errors, shown(revived), revived.panels['a.notes']?.open], [false, [], {}, ALL, true]);
  // 总开关收起的面板出错：从收起组中移除，仍视为收起
  const hidden = failPanel(toggleAll(layout), 'a.clock', 'x');
  assert.deepEqual([hidden.stowed, hidden.stash], [true, ['a.kb', 'a.notes']]);
  // 重新连接：全部重试；无出错面板时返回原布局
  assert.deepEqual([retryAll(failed).errors, shown(retryAll(failed))], [{}, ALL]);
  assert.equal(retryAll(layout), layout);
  // 面板离开目录、组件卸载完：出过的错不留
  assert.deepEqual(withCatalog(failed, [CLOCK, NOTES]).errors, {});
  assert.deepEqual(dropPanel(failed, 'a.kb').errors, {});
  assert.equal(withCatalog(failed, [NOTES, KB, CLOCK]).errors, failed.errors);
});

test('修改单块面板：常显、锁定、宽度仅修改提供的项；宽度取整到毫米，并限制在该面板清单的最小值和最大值之间', () => {
  const layout = start();
  assert.equal(metersOf(layout, KB), 0.8);
  const wide = setPanel(layout, LIST, 'a.kb', { meters: 1.23456 });
  assert.deepEqual([wide.panels['a.kb'], metersOf(wide, KB)], [{ ...FRESH, meters: 1.235 }, 1.235]);
  assert.equal(layout.panels['a.kb']?.meters, null);
  // a.kb 的范围是 0.4–1.6 米，a.clock 是 0.1–2 米
  assert.equal(setPanel(layout, LIST, 'a.kb', { meters: 5 }).panels['a.kb']?.meters, 1.6);
  assert.equal(setPanel(layout, LIST, 'a.kb', { meters: 0.05 }).panels['a.kb']?.meters, 0.4);
  assert.equal(setPanel(layout, LIST, 'a.clock', { meters: 5 }).panels['a.clock']?.meters, 2);
  assert.equal(setPanel(layout, LIST, 'a.clock', { meters: 0.05 }).panels['a.clock']?.meters, 0.1);
  // 清单的范围变化：实际宽度随之限制在新范围内
  assert.equal(metersOf(wide, { ...KB, maxMeters: 1 }), 1);
  assert.equal(metersOf(wide, { ...KB, minMeters: 1.4 }), 1.4);
  assert.equal(metersOf(layout, panel('a.none', { meters: 0.3 })), 0.3);
  // 不是有限的正数：不改
  for (const meters of [NaN, Infinity, -Infinity, 0, -1]) assert.equal(setPanel(wide, LIST, 'a.kb', { meters }), wide, String(meters));
  const both = setPanel(wide, LIST, 'a.kb', { pinned: true, locked: true });
  assert.deepEqual(both.panels['a.kb'], { ...FRESH, pinned: true, locked: true, meters: 1.235 });
  assert.deepEqual(setPanel(both, LIST, 'a.kb', { locked: false }).panels['a.kb'], { ...FRESH, pinned: true, meters: 1.235 });
  // 没变化、空的改动、没有这块面板、目录的清单里没有它
  assert.equal(setPanel(both, LIST, 'a.kb', { pinned: true, meters: 1.2351 }), both);
  assert.equal(setPanel(both, LIST, 'a.kb', {}), both);
  assert.equal(setPanel(both, LIST, 'a.none', { pinned: true }), both);
  assert.equal(setPanel(both, [CLOCK], 'a.kb', { pinned: false }), both);
});

test('锁：单块锁和全局锁均未锁定的面板才可抓取和缩放；锁定状态下仍可开关和收起', () => {
  const layout = setPanel(start(), LIST, 'a.clock', { locked: true });
  assert.deepEqual(['a.kb', 'a.clock', 'a.none'].map(id => movable(layout, id)), [true, false, false]);
  const all = lockAll(layout, true);
  assert.deepEqual([all.locked, movable(all, 'a.kb'), movable(all, 'a.clock')], [true, false, false]);
  assert.equal(lockAll(all, true), all);
  assert.equal(lockAll(layout, false), layout);
  // 解除全局锁：单块面板的锁保持不变
  const free = lockAll(all, false);
  assert.deepEqual([free.locked, movable(free, 'a.kb'), movable(free, 'a.clock')], [false, true, false]);
  assert.deepEqual(shown(toggleAll(all)), []);
  assert.deepEqual(shown(setOpen(all, SET, 'a.clock', false)), ['a.kb', 'a.notes']);
});

test('记录位置、移至面前、重置：移至面前时清除位置(已关闭的面板同时打开)，重置时宽度一并恢复为清单默认值', () => {
  const placed = place(place(start(), 'a.kb', POSE), 'a.clock', OTHER);
  assert.deepEqual(ALL.map(id => placed.panels[id]?.pose), [POSE, OTHER, null]);
  assert.notEqual(placed.panels['a.kb']?.pose, POSE);
  assert.equal(place(placed, 'a.kb', [...POSE]), placed);
  assert.equal(place(placed, 'a.none', POSE), placed);
  // 一块到面前
  const one = summon(placed, SET, 'a.kb');
  assert.deepEqual(ALL.map(id => one.panels[id]?.pose), [null, OTHER, null]);
  assert.equal(summon(one, SET, 'a.kb'), one);
  assert.equal(summon(placed, SET, 'a.none'), placed);
  // 已关闭的面板：打开并清除位置
  const called = summon(setOpen(placed, SET, 'a.clock', false), SET, 'a.clock');
  assert.deepEqual([shown(called), called.panels['a.clock']], [ALL, FRESH]);
  // 被总开关收起着的：单独显示出来
  const stowed = toggleAll(placed);
  const alone = summon(stowed, SET, 'a.clock');
  assert.deepEqual([alone.stash, shown(alone), alone.panels['a.clock']?.pose], [['a.kb', 'a.notes'], ['a.clock'], null]);
  // 全部移至面前：正在显示的均清除位置，未显示的不变
  const all = summonAll(setOpen(placed, SET, 'a.clock', false), SET);
  assert.deepEqual(ALL.map(id => all.panels[id]?.pose), [null, OTHER, null]);
  assert.equal(summonAll(all, SET), all);
  assert.equal(summonAll(stowed, SET), stowed);
  // 重置：清除位置和宽度，常显和开关状态不变
  const sized = setPanel(placed, LIST, 'a.kb', { meters: 1.2, pinned: true });
  const back = reset(sized, LIST, 'a.kb');
  assert.deepEqual([back.panels['a.kb'], metersOf(back, KB)], [{ ...FRESH, pinned: true }, 0.8]);
  assert.equal(reset(back, LIST, 'a.kb'), back);
  assert.equal(reset(back, LIST, 'a.none'), back);
  // 只改过宽度、只摆过位置的也重置
  assert.deepEqual(reset(setPanel(start(), LIST, 'a.kb', { meters: 1 }), LIST, 'a.kb').panels['a.kb'], FRESH);
  assert.deepEqual(reset(placed, LIST, 'a.clock').panels['a.clock'], FRESH);
  // 目录的清单里没有它：不变
  assert.equal(reset(placed, [KB], 'a.clock'), placed);
});

test('读取存档：无效项使用默认值，矩阵须为 12 个有限数，id 不合格或非对象的记录舍弃；无法读取时为空布局', () => {
  for (const raw of [undefined, null, 5, 'x', [], [{ panels: {} }], {}, { locked: 'yes', panels: [] }, { panels: 'a.kb' }]) {
    assert.deepEqual(readLayout(raw), emptyLayout(true), JSON.stringify(raw));
  }
  const read = readLayout({
    locked: true, stowed: false, stash: ['a.kb'], present: ['a.kb'], extra: 1,
    panels: {
      'a.kb': { open: false, pinned: true, locked: true, meters: 1.2, anchor: 'left', glance: true, pose: POSE, extra: 1 },
      'a.bad': { open: 'no', pinned: 1, locked: null, meters: '1', anchor: 'foot', glance: 'yes', pose: 'here' },
      'a.head': { anchor: 'head', glance: 1 },
      'a.right': { anchor: 'right', glance: true },
      'a.case': { anchor: 'Left', glance: null },
      'a.listed': { anchor: ['left'], glance: [true] },
      'a.empty': {},
      'a.short': { pose: POSE.slice(0, 11) },
      'a.long': { pose: [...POSE, 0] },
      'a.nan': { pose: [...POSE.slice(0, 11), NaN], meters: NaN },
      'a.inf': { pose: [Infinity, ...POSE.slice(1)], meters: -0.5 },
      'a.text': { pose: [...POSE.slice(0, 11), '0'], meters: 0 },
      'a.round': { meters: 0.123456 },
      'nodot': { open: true }, 'A.Upper': {}, 'a.b.c': {}, '': {},
      'a.null': null, 'a.list': [], 'a.num': 5,
    },
  });
  assert.deepEqual(read, {
    stowed: true, stash: [], present: [], locked: true, errors: {},
    panels: {
      'a.kb': { open: false, pinned: true, locked: true, meters: 1.2, anchor: 'left', glance: true, pose: POSE },
      'a.head': { ...FRESH, anchor: 'head' }, 'a.right': { ...FRESH, anchor: 'right', glance: true }, 'a.case': FRESH, 'a.listed': FRESH,
      'a.bad': FRESH, 'a.empty': FRESH, 'a.short': FRESH, 'a.long': FRESH, 'a.nan': FRESH, 'a.inf': FRESH, 'a.text': FRESH,
      'a.round': { ...FRESH, meters: 0.123 },
    },
  });
  assert.notEqual(read.panels['a.kb']?.pose, POSE);
});

test('存档内容仅包含全局锁和各面板的记录，读取后记录相同；每次启动时总开关处于收起状态，目录到达前不显示任何面板', () => {
  const layout = lockAll(place(setPanel(setOpen(start(), SET, 'a.notes', false), LIST, 'a.kb', { meters: 1.1, pinned: true }), 'a.clock', POSE), true);
  const stored: unknown = JSON.parse(JSON.stringify(storedOf(layout)));
  assert.deepEqual(stored, {
    locked: true,
    panels: {
      'a.kb': { open: true, pinned: true, locked: false, meters: 1.1, anchor: 'world', glance: false, pose: null },
      'a.clock': { open: true, pinned: false, locked: false, meters: null, anchor: 'world', glance: false, pose: POSE },
      'a.notes': { open: false, pinned: false, locked: false, meters: null, anchor: 'world', glance: false, pose: null },
    },
  });
  // 收起状态下的存档相同：a.notes 打开后按总开关，两块非常显面板被收起，存档内容与收起前一致
  const whole = setOpen(layout, SET, 'a.notes', true);
  const stowed = toggleAll(whole);
  assert.deepEqual([stowed.stowed, stowed.stash], [true, ['a.clock', 'a.notes']]);
  assert.deepEqual(storedOf(stowed), storedOf(whole));
  const again = readLayout(stored);
  assert.deepEqual(again, { stowed: true, stash: [], present: [], locked: true, panels: layout.panels, errors: {} });
  assert.deepEqual(shown(again), []);
  // 目录到达后：已打开的非常显面板加入收起组，常显面板直接显示，已关闭的保持关闭
  const ready = withCatalog(again, LIST);
  assert.deepEqual([ready.stash, shown(ready), ready.panels['a.notes']?.open], [['a.clock'], ['a.kb'], false]);
  // 按总开关：收起组恢复，上次关闭的 a.notes 同时打开
  assert.deepEqual(shown(toggleAll(ready)), ALL);
});

test('显示方的设置：无效项使用默认值；上限取整并限制在 4–12；抓取延迟接受数字及字符串形式的数字；快捷位不是合格的面板 id 时为空位', () => {
  assert.deepEqual(DEFAULT_SETTINGS, {
    options: { blockInput: true, grabDelay: 0.15, stretch: true, snap: true, recenter: 'away' }, limit: 8, quick: [null, null],
  });
  assert.equal(DEFAULT_SETTINGS.options, DEFAULT_OPTIONS);
  for (const raw of [undefined, null, 5, 'x', [], {}]) assert.deepEqual(readSettings(raw), DEFAULT_SETTINGS, JSON.stringify(raw));
  assert.deepEqual(
    readSettings({ blockInput: false, grabDelay: '0.4', stretch: false, snap: false, recenter: 'always', limit: 10, quick1: 'a.clock', quick2: 'a.kb', other: 1 }),
    { options: { blockInput: false, grabDelay: 0.4, stretch: false, snap: false, recenter: 'always' }, limit: 10, quick: ['a.clock', 'a.kb'] },
  );
  assert.deepEqual(readSettings({ blockInput: 'no', stretch: 0, snap: null }).options, DEFAULT_OPTIONS);
  const delay = (grabDelay: unknown): number => readSettings({ grabDelay }).options.grabDelay;
  assert.deepEqual([0, '0', 0.15, '0.15', 0.4, '0.4', 0.2, '0.2', '', null, true].map(delay), [0, 0, 0.15, 0.15, 0.4, 0.4, 0.15, 0.15, 0.15, 0.15, 0.15]);
  const recenter = (value: unknown): string => readSettings({ recenter: value }).options.recenter;
  assert.deepEqual(['never', 'away', 'always', 'sometimes', 1, null].map(recenter), ['never', 'away', 'always', 'away', 'away', 'away']);
  const limit = (value: unknown): number => readSettings({ limit: value }).limit;
  assert.deepEqual([4, 12, 3, 0, -1, 13, 100, 6.4, 6.5, '6', NaN, Infinity, null].map(limit), [4, 12, 4, 4, 4, 12, 12, 6, 7, 8, 8, 8, 8]);
  // 快捷位：空串、不合格的 id、不是字符串的都是空位
  assert.deepEqual(readSettings({ quick1: '', quick2: '' }).quick, [null, null]);
  assert.deepEqual(readSettings({ quick1: 'Bad Id', quick2: 'a.kb' }).quick, [null, 'a.kb']);
  assert.deepEqual(readSettings({ quick1: 5, quick2: 5 }).quick, [null, null]);
});

test('发布的状态：按目录顺序每块面板一项，含实际宽度、清单的范围、快捷位；open 包含被总开关收起的面板，visible 表示当前是否正在显示；出错的附原因', () => {
  const list = [...LIST, panel('a.wrist', { icon: 'fox://component/a.wrist/icon.svg' })];
  let layout = withCatalog(emptyLayout(false), list);
  layout = setPanel(layout, list, 'a.kb', { meters: 1.2, locked: true });
  layout = setPanel(layout, list, 'a.clock', { pinned: true });
  layout = lockAll(toggleAll(failPanel(layout, 'a.wrist', 'page process gone')), true);
  const settings: DisplaySettings = { options: { ...DEFAULT_OPTIONS, snap: false }, limit: 6, quick: ['a.kb', 'a.clock'] };
  const state = viewOf(layout, list, settings, { ...LINKED, display: { en: 'Desktop' } });
  assert.deepEqual(state, {
    display: { en: 'Desktop' }, connected: true, stowed: true, locked: true, limit: 6,
    options: { blockInput: true, grabDelay: 0.15, stretch: true, snap: false, recenter: 'away' },
    panels: [
      { id: 'a.kb', name: 'a.kb', open: true, visible: false, pinned: false, locked: true, anchor: 'world', glance: false, meters: 1.2, minMeters: 0.4, maxMeters: 1.6, quick: 1 },
      { id: 'a.clock', name: 'a.clock', open: true, visible: true, pinned: true, locked: false, anchor: 'world', glance: false, meters: 0.5, minMeters: 0.1, maxMeters: 2, quick: 2 },
      { id: 'a.notes', name: 'a.notes', open: true, visible: false, pinned: false, locked: false, anchor: 'world', glance: false, meters: 0.5, minMeters: 0.1, maxMeters: 2, quick: 0 },
      {
        id: 'a.wrist', name: 'a.wrist', icon: 'fox://component/a.wrist/icon.svg', open: false, visible: false, pinned: false, locked: false, anchor: 'world', glance: false,
        meters: 0.5, minMeters: 0.1, maxMeters: 2, quick: 0, error: 'page process gone',
      },
    ],
    controller: null, pad: null,
  });
  // 已连接手柄的种类、正处于手柄输入的面板、头显型号原样发布；型号未知时省略(见上方的状态)
  const typing = viewOf(layout, list, settings, { ...LINKED, controller: 'index', pad: 'a.pad', headset: 'Index' });
  assert.deepEqual([typing.controller, typing.pad, typing.headset], ['index', 'a.pad', 'Index']);
  // 恢复后不视为收起，出错的面板重试
  const restored = viewOf(toggleAll(layout), list, settings, LINKED);
  assert.deepEqual([restored.stowed, restored.panels.map(p => p.visible), restored.panels.map(p => p.error)], [false, [true, true, true, true], [undefined, undefined, undefined, undefined]]);
  // 显示方未连接：已打开的面板同样不视为正在显示
  assert.deepEqual(viewOf(toggleAll(layout), list, settings, { ...LINKED, connected: false }).panels.map(p => `${p.open} ${p.visible}`), [
    'true false', 'true false', 'true false', 'true false',
  ]);
  // 两个快捷位指向同一块：算 1 号
  assert.deepEqual(viewOf(layout, list, { ...settings, quick: ['a.notes', 'a.notes'] }, LINKED).panels.map(p => p.quick), [0, 0, 1, 0]);
  // 目录中存在而布局中无记录的面板：关闭，使用清单的默认宽度
  const partial = viewOf(withCatalog(emptyLayout(false), [KB]), [KB, CLOCK], SET, LINKED);
  assert.deepEqual(partial.panels.map(p => `${p.id} ${p.open} ${p.visible} ${p.meters}`), ['a.kb true true 0.8', 'a.clock false false 0.5']);
});

// 清单声明附着在其他位置的面板：手腕上的小面板(抬手显示)、附着在头显的面板、清单声明无需抬手即显示的右手面板
const WRIST = panel('a.wrist', { anchor: 'left', glance: true, meters: 0.12, minMeters: 0.08, maxMeters: 0.4 });
const HUD = panel('a.hud', { anchor: 'head' });
const PALM = panel('a.palm', { anchor: 'right', glance: false });
const MIXED = [KB, CLOCK, WRIST, HUD, PALM];
const MIXED_IDS = ['a.kb', 'a.clock', 'a.wrist', 'a.hud', 'a.palm'];
const mixed = (): Layout => withCatalog(emptyLayout(false), MIXED);

test('首次进入布局：附着位置和抬手显示取清单的值，清单声明附着在手上的面板默认锁定；有记录的按记录，清单之后修改时不随之变化', () => {
  const layout = mixed();
  assert.deepEqual(layout.panels, {
    'a.kb': FRESH, 'a.clock': FRESH,
    'a.wrist': { ...FRESH, locked: true, anchor: 'left', glance: true },
    'a.hud': { ...FRESH, anchor: 'head' },
    'a.palm': { ...FRESH, locked: true, anchor: 'right' },
  });
  // 清单的值变了：记录不变(同一份布局)
  const edited = [KB, CLOCK, panel('a.wrist'), panel('a.hud', { anchor: 'left', glance: true }), PALM];
  assert.equal(withCatalog(layout, edited), layout);
  // 离开目录再回来：照记录，不重新取清单的值、不重新锁上
  const free = setPanel(layout, MIXED, 'a.wrist', { locked: false, glance: false });
  const back = withCatalog(withCatalog(free, [KB]), edited);
  assert.deepEqual([back.panels['a.wrist'], back.panels['a.hud']], [{ ...FRESH, anchor: 'left' }, { ...FRESH, anchor: 'head' }]);
  // 卸载后重新安装：视为首次出现的面板，取当前清单的值
  const again = withCatalog(dropPanel(withCatalog(layout, [KB]), 'a.hud'), edited);
  assert.deepEqual(again.panels['a.hud'], { ...FRESH, locked: true, anchor: 'left', glance: true });
  // 存盘读回的记录照存的：清单写附着在手上、存的是留在空间里没锁的，进目录时不改
  const saved = withCatalog(readLayout({ panels: { 'a.wrist': { open: true, locked: false, anchor: 'world', glance: false, pose: POSE } } }), MIXED);
  assert.deepEqual(saved.panels['a.wrist'], { ...FRESH, pose: POSE });
  // 存盘里没有 anchor、glance 的记录：留在空间里、不抬手才显示，别的项照存的
  const old = withCatalog(readLayout({ panels: { 'a.wrist': { open: true, pinned: true, locked: true, meters: 0.2, pose: POSE } } }), MIXED);
  assert.deepEqual(old.panels['a.wrist'], { ...FRESH, pinned: true, locked: true, meters: 0.2, pose: POSE });
});

test('附着的查询：附着在哪(没有记录算留在空间里)；抬手才显示只在附着在手上且 glance 为真时算；附着在手上的抓取延迟固定 0.4 秒', () => {
  const layout = setPanel(mixed(), MIXED, 'a.hud', { glance: true });
  const ids = [...MIXED_IDS, 'a.none'];
  assert.deepEqual(ids.map(id => anchorOf(layout, id)), ['world', 'world', 'left', 'head', 'right', 'world']);
  assert.deepEqual(ids.map(id => glances(layout, id)), [false, false, true, false, false, false]);
  // 留在空间里的面板记录里 glance 为真也不算
  const world = setPanel(layout, MIXED, 'a.kb', { glance: true });
  assert.deepEqual([world.panels['a.kb']?.glance, glances(world, 'a.kb')], [true, false]);
  assert.equal(glances(setPanel(layout, MIXED, 'a.palm', { glance: true }), 'a.palm'), true);
  assert.equal(HAND_GRAB_DELAY, 0.4);
  for (const grabDelay of [0, 0.15, 0.4] as const) {
    const options = { ...DEFAULT_OPTIONS, grabDelay };
    assert.deepEqual(ids.map(id => grabDelayOf(layout, options, id)), [grabDelay, grabDelay, 0.4, grabDelay, 0.4, grabDelay]);
  }
  assert.deepEqual([...ANCHORS], ['world', 'head', 'left', 'right']);
  assert.deepEqual(ANCHORS.map(isHand), [false, false, true, true]);
  assert.deepEqual(['world', 'head', 'left', 'right', 'Left', 'hand', '', 0, null, undefined, ['left']].map(isAnchor), [true, true, true, true, false, false, false, false, false, false, false]);
});

test('修改附着位置：清除位置；改为附着在手上时启用抬手显示并锁定，宽度超过 0.3 米的缩小至 0.3 米(不小于清单的最小宽度)；改为其他附着位置时仅清除位置', () => {
  const layout = place(place(mixed(), 'a.kb', POSE), 'a.clock', OTHER);
  assert.equal(HAND_METERS, 0.3);
  // a.clock：默认 0.5 米，范围 0.1–2 米，缩到 0.3 米
  const left = setPanel(layout, MIXED, 'a.clock', { anchor: 'left' });
  assert.deepEqual(left.panels['a.clock'], { ...FRESH, locked: true, meters: 0.3, anchor: 'left', glance: true });
  assert.deepEqual(layout.panels['a.clock'], { ...FRESH, pose: OTHER });
  // a.kb：最小 0.4 米，缩到 0.4 米
  const kb = setPanel(layout, MIXED, 'a.kb', { anchor: 'right' });
  assert.deepEqual([kb.panels['a.kb'], metersOf(kb, KB)], [{ ...FRESH, locked: true, meters: 0.4, anchor: 'right', glance: true }, 0.4]);
  // 调整过宽度的同样如此；原宽度不超过 0.3 米的不变(未调整过的仍沿用清单默认宽度)
  const sized = (meters: number): number | null | undefined => (
    setPanel(setPanel(layout, MIXED, 'a.clock', { meters }), MIXED, 'a.clock', { anchor: 'left' }).panels['a.clock']?.meters
  );
  assert.deepEqual([1.5, 0.301, 0.3, 0.25].map(sized), [0.3, 0.3, 0.3, 0.25]);
  const small = [panel('a.small', { meters: 0.2 })];
  assert.equal(setPanel(withCatalog(emptyLayout(false), small), small, 'a.small', { anchor: 'left' }).panels['a.small']?.meters, null);
  // 同一次改动里给了的抬手才显示、锁定、宽度照给的
  const explicit = setPanel(layout, MIXED, 'a.clock', { anchor: 'left', glance: false, locked: false, meters: 0.6 });
  assert.deepEqual(explicit.panels['a.clock'], { ...FRESH, meters: 0.6, anchor: 'left' });
  // 从一只手换到另一只手：也算变成附着在手上
  const freed = place(setPanel(left, MIXED, 'a.clock', { glance: false, locked: false, meters: 0.5 }), 'a.clock', POSE);
  assert.deepEqual(setPanel(freed, MIXED, 'a.clock', { anchor: 'right' }).panels['a.clock'], { ...FRESH, locked: true, meters: 0.3, anchor: 'right', glance: true });
  // 改为附着在头显或留在空间中：仅清除位置，抬手显示、锁定、宽度均不变
  const placedLeft = place(left, 'a.clock', POSE);
  assert.deepEqual(setPanel(placedLeft, MIXED, 'a.clock', { anchor: 'head' }).panels['a.clock'], { ...FRESH, locked: true, meters: 0.3, anchor: 'head', glance: true });
  assert.deepEqual(setPanel(placedLeft, MIXED, 'a.clock', { anchor: 'world' }).panels['a.clock'], { ...FRESH, locked: true, meters: 0.3, anchor: 'world', glance: true });
  assert.deepEqual(setPanel(layout, MIXED, 'a.kb', { anchor: 'head' }).panels['a.kb'], { ...FRESH, anchor: 'head' });
  // anchor 与记录相同：保留位置，无其他修改时返回原布局
  assert.equal(setPanel(placedLeft, MIXED, 'a.clock', { anchor: 'left' }), placedLeft);
  assert.equal(setPanel(layout, MIXED, 'a.kb', { anchor: 'world' }), layout);
  assert.deepEqual(setPanel(placedLeft, MIXED, 'a.clock', { anchor: 'left', pinned: true }).panels['a.clock']?.pose, POSE);
  // 无法识别的 anchor 不修改
  assert.equal(setPanel(layout, MIXED, 'a.kb', { anchor: 'foot' as never }), layout);
  // 仅修改抬手显示：其他项不变，无变化时返回原布局
  const plain = setPanel(placedLeft, MIXED, 'a.clock', { glance: false });
  assert.deepEqual(plain.panels['a.clock'], { ...FRESH, locked: true, meters: 0.3, anchor: 'left', pose: POSE });
  assert.equal(setPanel(plain, MIXED, 'a.clock', { glance: false }), plain);
  // 总开关收起的面板修改附着位置：仍保持收起；总开关、常显、上限、快捷位对附着面板同样适用
  const stowed = toggleAll(layout);
  assert.deepEqual(stowed.stash, MIXED_IDS);
  const moved = setPanel(stowed, MIXED, 'a.clock', { anchor: 'left' });
  assert.deepEqual([moved.stash, shown(moved)], [MIXED_IDS, []]);
  assert.deepEqual(shown(toggleAll(setPanel(layout, MIXED, 'a.wrist', { pinned: true }))), ['a.wrist']);
  const tight: DisplaySettings = { ...SET, limit: 4, quick: [null, 'a.palm'] };
  assert.deepEqual(shownSet(layout, tight), ['a.kb', 'a.clock', 'a.wrist', 'a.palm']);
  assert.deepEqual(shownSet(quickKey(layout, tight, 2), tight), ['a.kb', 'a.clock', 'a.wrist', 'a.hud']);
});

test('重置附着面板：恢复清单的附着对象、抬手显示和默认宽度，清除位置，锁定状态依清单的附着对象；常显和开关状态不变', () => {
  const layout = mixed();
  // 清单写在左手腕上的面板被挪到空间里、调宽、解锁
  const moved = place(setPanel(layout, MIXED, 'a.wrist', { anchor: 'world', glance: false, locked: false, meters: 0.3, pinned: true }), 'a.wrist', POSE);
  assert.deepEqual(moved.panels['a.wrist'], { ...FRESH, pinned: true, meters: 0.3, pose: POSE });
  const back = reset(moved, MIXED, 'a.wrist');
  assert.deepEqual([back.panels['a.wrist'], metersOf(back, WRIST)], [{ ...FRESH, pinned: true, locked: true, anchor: 'left', glance: true }, 0.12]);
  assert.equal(reset(back, MIXED, 'a.wrist'), back);
  // 清单声明留在空间中的面板被附着到手上：重置后回到空间中，解除修改附着时附加的锁
  const hung = place(setPanel(layout, MIXED, 'a.clock', { anchor: 'right' }), 'a.clock', OTHER);
  assert.deepEqual(reset(hung, MIXED, 'a.clock').panels['a.clock'], FRESH);
  // 只有锁和清单的附着对象不一样：也重置
  assert.deepEqual(reset(setPanel(layout, MIXED, 'a.wrist', { locked: false }), MIXED, 'a.wrist').panels['a.wrist'], layout.panels['a.wrist']);
  assert.deepEqual(reset(setPanel(layout, MIXED, 'a.kb', { locked: true }), MIXED, 'a.kb').panels['a.kb'], layout.panels['a.kb']);
  // 只有抬手才显示和清单不一样、只有附着对象不一样：也重置
  assert.deepEqual(reset(setPanel(layout, MIXED, 'a.wrist', { glance: false }), MIXED, 'a.wrist').panels['a.wrist'], layout.panels['a.wrist']);
  assert.deepEqual(reset(setPanel(layout, MIXED, 'a.hud', { anchor: 'world' }), MIXED, 'a.hud').panels['a.hud'], layout.panels['a.hud']);
  // 附着面板移动过位置(相对设备的变换)：重置时清除
  assert.deepEqual(reset(place(layout, 'a.hud', POSE), MIXED, 'a.hud').panels['a.hud'], layout.panels['a.hud']);
  // 已为清单的值：返回原布局；清单之后修改：以当前清单为准
  assert.equal(reset(layout, MIXED, 'a.wrist'), layout);
  assert.deepEqual(reset(layout, [KB, CLOCK, panel('a.wrist', { anchor: 'head' })], 'a.wrist').panels['a.wrist'], { ...FRESH, anchor: 'head' });
});

test('移至面前不影响附着面板：留在空间中的面板清除位置，附着在头显或手上的保留位置；指定一块附着面板时同样打开', () => {
  let layout = mixed();
  for (const id of MIXED_IDS) layout = place(layout, id, id === 'a.clock' ? OTHER : POSE);
  // 全部到面前
  const all = summonAll(layout, SET);
  assert.deepEqual(MIXED_IDS.map(id => all.panels[id]?.pose), [null, null, POSE, POSE, POSE]);
  // 没有需要调整的空间面板：返回原布局
  assert.equal(summonAll(all, SET), all);
  // 指定附着面板：正在显示的不变
  for (const id of ['a.wrist', 'a.hud', 'a.palm']) assert.equal(summon(layout, SET, id), layout, id);
  // 关着的附着面板：打开，位置留着
  const opened = summon(setOpen(layout, SET, 'a.wrist', false), SET, 'a.wrist');
  assert.deepEqual([shown(opened), opened.panels['a.wrist']], [MIXED_IDS, { ...FRESH, locked: true, anchor: 'left', glance: true, pose: POSE }]);
  // 被总开关收起着的附着面板：单独显示出来，位置留着
  const alone = summon(toggleAll(layout), SET, 'a.hud');
  assert.deepEqual([shown(alone), alone.panels['a.hud']?.pose], [['a.hud'], POSE]);
  // 留在空间中的面板附着到头显后同样不变；移回空间后，移至面前恢复正常
  const hung = place(setPanel(layout, MIXED, 'a.kb', { anchor: 'head' }), 'a.kb', OTHER);
  assert.equal(summon(hung, SET, 'a.kb'), hung);
  assert.deepEqual(summonAll(hung, SET).panels['a.kb']?.pose, OTHER);
  const home = place(setPanel(hung, MIXED, 'a.kb', { anchor: 'world' }), 'a.kb', POSE);
  assert.equal(summon(home, SET, 'a.kb').panels['a.kb']?.pose, null);
});

test('发布的状态：包含附着位置和抬手显示(依记录而非清单)；显示方报告当前未显示的面板 visible 为假，open 不变', () => {
  const layout = setPanel(setPanel(mixed(), MIXED, 'a.hud', { anchor: 'world' }), MIXED, 'a.clock', { anchor: 'right' });
  const state = viewOf(layout, MIXED, SET, LINKED);
  assert.deepEqual(state.panels.map(p => [p.id, p.anchor, p.glance, p.locked, p.meters, p.visible]), [
    ['a.kb', 'world', false, false, 0.8, true], ['a.clock', 'right', true, true, 0.3, true], ['a.wrist', 'left', true, true, 0.12, true],
    ['a.hud', 'world', false, false, 0.5, true], ['a.palm', 'right', false, true, 0.5, true],
  ]);
  // 附着设备不可用或未抬手的面板：未显示，仍视为打开
  const away = viewOf(layout, MIXED, SET, { ...LINKED, hidden: ['a.wrist', 'a.clock', 'a.none'] });
  assert.deepEqual(away.panels.map(p => `${p.open} ${p.visible}`), ['true true', 'true false', 'true false', 'true true', 'true true']);
  assert.deepEqual(viewOf(layout, MIXED, SET, { ...LINKED, hidden: [] }), state);
  // 未连接时均不显示
  assert.deepEqual(viewOf(layout, MIXED, SET, { ...LINKED, connected: false, hidden: ['a.wrist'] }).panels.map(p => p.visible), [false, false, false, false, false]);
  // 目录里有、布局没见过的面板：照清单的值
  const partial = viewOf(withCatalog(emptyLayout(false), [KB]), [KB, WRIST], SET, LINKED).panels[1];
  assert.deepEqual([partial?.open, partial?.anchor, partial?.glance, partial?.locked], [false, 'left', true, false]);
});
