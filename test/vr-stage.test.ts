import test from 'node:test';
import assert from 'node:assert/strict';
import type { Caller } from '@konkon-lab/foxpanel-sdk';
import { readLayout, type Layout, type PanelRecord, type StoredLayout } from '../components/_shared/panels/layout.ts';
import { arrange } from '../components/steamvr/src/geometry.ts';
import { position } from '../components/_shared/mat.ts';
import { EVENT_QUIT, ROLE_LEFT } from '../src/xr/native/structs.ts';
import { at, near, shifted, turned } from './poses.ts';
import { CLOCK, connected, DEVICE, HEAD, HUD, info, KB, PROBE, Rig, settingsWith, shown, WRIST } from './vr-helpers.ts';

const EPS = 1e-5;
const WHO: Caller = { component: 'a.other', where: 'process' };
const SECOND = 100;   // 1 秒的帧数：面板出错后暂停重试的时长
// 最近存盘的布局里各块面板打开没有
const storedOpen = (rig: Rig): Record<string, boolean> => {
  const stored = rig.stored.at(-1) as StoredLayout | undefined;
  return Object.fromEntries(Object.entries(stored?.panels ?? {}).map(([id, record]) => [id, record.open]));
};
// 布局：几块常显的面板(连上就显示)
const pinned = (panels: Record<string, Partial<PanelRecord>>): Layout => readLayout({
  locked: false,
  panels: Object.fromEntries(Object.entries(panels).map(([id, patch]) => [id, { open: true, pinned: true, locked: false, meters: null, anchor: 'world', glance: false, pose: null, ...patch }])),
});
// 组件写给运行时的一层；没有时为 undefined
const layerOf = (rig: Rig, key: string): Rig['handle']['desired']['layers'][number] | undefined => rig.handle.desired.layers.find(l => l.key === key);

// ---------- 建和拆 ----------

test('从没显示过的面板不建悬浮层；清单声明 keep 的已打开面板在连接后即打开页面并暂停绘制，未声明的在显示时打开；页面在悬浮层显示后开始绘制', t => {
  const rig = connected(t);
  rig.frame(3);
  assert.deepEqual([rig.opened, rig.page('a.kb').painting, rig.overlay('a.kb'), rig.overlay('a.clock')], [['a.kb'], false, undefined, undefined]);
  rig.tap('toggle');
  assert.deepEqual(rig.opened, ['a.kb', 'a.clock']);
  rig.frame(3);
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible, rig.page('a.kb').painting, rig.page('a.clock').painting], [true, true, true, true]);
  assert.deepEqual([rig.panel('a.kb').backside, rig.panel('a.clock').backside, rig.dot('left').backside, rig.dot('right').backside], [true, true, false, false]);
  assert.deepEqual(rig.handle.desired.layers.map(l => `${l.key} ${l.name ?? ''} ${JSON.stringify(l.source)} ${l.meters} ${l.fullWidth ?? 0} ${l.everyFrame === true}`), [
    'pointer.left FoxPanel pointer left {"image":"pointer"} 0.006 0 false', 'pointer.right FoxPanel pointer right {"image":"pointer"} 0.006 0 false',
    'panel.a.kb FoxPanel a.kb {"panel":"a.kb"} 0.8 1400 true', 'panel.a.clock FoxPanel a.clock {"panel":"a.clock"} 0.3 400 true',
  ]);
  rig.session.stop();
});

test('关着的面板清单写了 keep 也不预先开页面', t => {
  const rig = connected(t, { layout: readLayout({ locked: false, panels: { 'a.kb': { open: false, pinned: false, locked: false, meters: null, anchor: 'world', glance: false, pose: null } } }) });
  rig.frame(3);
  assert.deepEqual(rig.opened, []);
  rig.session.stop();
});

test('每帧最多建一个悬浮层，也最多拆一个', t => {
  const rig = connected(t, { list: [KB, CLOCK, info('a.third', { spawn: 'front' })] });
  rig.press('toggle', 'right', true);
  rig.frame();
  const panels = (): number => rig.handle.desired.layers.filter(l => l.key.startsWith('panel.')).length;
  assert.equal(panels(), 0);                       // 这一帧末尾布局才变
  rig.frame();
  assert.equal(panels(), 1);
  rig.frame();
  assert.equal(panels(), 2);
  rig.frame();
  assert.equal(panels(), 3);
  rig.list = [];
  rig.control.catalog([]);
  rig.frame();
  assert.equal(panels(), 2);
  rig.frame(2);
  assert.equal(panels(), 0);
  rig.session.stop();
});

test('面板的组件关了(页面先报没了，目录后到)：悬浮层隐藏后一帧拆一个，页面关掉', t => {
  const rig = shown(t);
  rig.page('a.clock').report('gone');
  rig.frame(2);
  assert.deepEqual([rig.panel('a.clock').visible, rig.page('a.clock').closed, rig.views()], [false, true, ['a.kb true true', 'a.clock false false']]);
  rig.list = [KB];
  rig.control.catalog([KB]);
  rig.frame(3);
  assert.equal(rig.overlay('a.clock'), undefined);
  assert.equal(rig.panel('a.kb').visible, true);
  rig.session.stop();
});

test('第一次显示按清单的 spawn 放到面前，后放的错开先放的；宽度是清单的默认宽度', t => {
  const rig = shown(t);
  near(rig.panel('a.kb').pose, arrange(HEAD, 'low', []), EPS);
  near(rig.panel('a.clock').pose, arrange(HEAD, 'front', [position(arrange(HEAD, 'low', []))]), EPS);
  near([rig.panel('a.kb').meters, rig.panel('a.clock').meters], [0.8, 0.3], EPS);
  rig.session.stop();
});

test('不显示的面板停画：收起时悬浮层隐藏、页面停画，运行时不再要它的帧；恢复时继续绘制', t => {
  const rig = shown(t);
  rig.tap('toggle');
  rig.frame();
  assert.deepEqual([rig.panel('a.kb').visible, rig.page('a.kb').painting, rig.page('a.clock').painting], [false, false, false]);
  rig.tap('toggle');
  rig.frame();
  assert.deepEqual([rig.panel('a.kb').visible, rig.page('a.kb').painting], [true, true]);
  rig.session.stop();
});

test('收起满 60 秒：未声明 keep 的面板关闭页面并拆掉悬浮层，已声明的保留；再打开时重新开页面，回到上次的位置', t => {
  const rig = shown(t);
  const where = rig.panel('a.clock').pose;
  rig.tap('toggle');
  rig.frame();
  rig.wait(60_000);
  rig.frame(3);
  assert.deepEqual([rig.page('a.clock').closed, rig.overlay('a.clock'), rig.page('a.kb').closed], [true, undefined, false]);
  rig.tap('toggle');
  rig.frame(3);
  assert.deepEqual([rig.opened, rig.panel('a.clock').visible], [['a.kb', 'a.clock', 'a.clock'], true]);
  near(rig.panel('a.clock').pose, where, EPS);
  rig.session.stop();
});

test('显示时的摆放：只拉回不在面前的(默认)、每次重排、不动', t => {
  for (const [recenter, moved] of [['away', true], ['always', true], ['never', false]] as const) {
    const rig = shown(t, { list: [KB], settings: settingsWith({ recenter }) });
    const first = rig.panel().pose;
    rig.tap('toggle');
    rig.setHead(turned(0, 1.6, 0));                 // 转过身去
    rig.tap('toggle');
    rig.frame();
    const now = rig.panel().pose;
    assert.equal(Math.abs((now[11] ?? 0) - (first[11] ?? 0)) > 0.5, moved, recenter);
    rig.session.stop();
    t.mock.restoreAll();
    t.mock.timers.reset();
  }
});

test('显示时头显姿态无效：须摆放的面板隐藏着待命(页面画着，状态里 visible 为假，不记位置)，姿态有效后按头显位置摆放并显示；无须摆放的立即显示', t => {
  const kept = at(0.3, 1.2, -0.7);
  for (const [recenter, pose, waits] of [['never', kept, false], ['never', null, true], ['away', kept, true], ['always', kept, true]] as const) {
    const rig = new Rig(t, { list: [CLOCK], follow: false, settings: settingsWith({ recenter }), layout: pinned({ 'a.clock': { pose } }) });
    rig.prepare = vr => { vr.losePose(0); };         // 头显尚未追踪
    const label = `${recenter} ${pose ? '有位置' : '没有位置'}`;
    rig.session.start();
    rig.frame(4);
    assert.deepEqual([rig.panel('a.clock').visible, rig.page('a.clock').painting, rig.views()], [!waits, true, [`a.clock true ${!waits}`]], label);
    assert.deepEqual([rig.control.layout.panels['a.clock']?.pose, rig.status.at(-1)], [pose, waits ? 'ok 0' : 'ok 1'], label);
    rig.setHead(at(0, 1.5, 0.2));
    rig.frame(3);
    assert.deepEqual([rig.panel('a.clock').visible, rig.views()], [true, ['a.clock true true']], label);
    // 记录的位置仍在面前时(away)位置不变，其余按头显位置重新放置
    near(rig.panel('a.clock').pose, pose && recenter !== 'always' ? pose : arrange(at(0, 1.5, 0.2), 'front', []), EPS);
    rig.session.stop();
    t.mock.restoreAll();
    t.mock.timers.reset();
  }
});

test('等待头显姿态有效的面板被收起：页面停画，姿态有效后不显示；恢复后显示', t => {
  const rig = connected(t, { list: [KB] });
  rig.vr.losePose(0);
  rig.tap('toggle');
  rig.frame(2);
  assert.deepEqual([rig.panel().visible, rig.page().painting, rig.views()], [false, true, ['a.kb true false']]);
  void rig.remote.toggleAll(WHO);
  rig.frame(2);
  rig.setHead(HEAD);
  rig.frame(2);
  assert.deepEqual([rig.panel().visible, rig.page().painting, rig.panels.stowed], [false, false, true]);
  void rig.remote.toggleAll(WHO);
  rig.frame(3);
  assert.equal(rig.panel().visible, true);
  near(rig.panel().pose, arrange(HEAD, 'low', []), EPS);
  rig.session.stop();
});

test('显示着的面板在头显姿态无效期间到面前、从左手换到空间：停留于当前位置，姿态有效后再放到面前', t => {
  const rig = shown(t, { list: [CLOCK] });
  const where = rig.panel('a.clock').pose;
  const moved = turned(0, 1.6, 0);
  rig.setHead(moved);
  rig.vr.losePose(0);
  void rig.remote.summon(WHO);
  rig.frame(3);
  assert.deepEqual([rig.panel('a.clock').visible, rig.views()], [true, ['a.clock true true']]);
  near(rig.panel('a.clock').pose, where, EPS);
  rig.setHead(moved);
  rig.frame(3);
  near(rig.panel('a.clock').pose, arrange(moved, 'front', []), EPS);

  rig.hand('left', LEFT_UP);
  void rig.remote.set(WHO, 'a.clock', { anchor: 'left', glance: false });
  rig.frame(3);
  const held = rig.where('a.clock');
  rig.vr.losePose(0);
  void rig.remote.set(WHO, 'a.clock', { anchor: 'world' });
  rig.frame(3);
  rig.hand('left', shifted(LEFT_UP, 0.3, 0, 0));    // 固定于空间，不随左手移动
  rig.frame(3);
  assert.equal(rig.panel('a.clock').visible, true);
  near(rig.where('a.clock'), held, EPS);
  rig.setHead(HEAD);
  rig.frame(3);
  near(rig.panel('a.clock').pose, arrange(HEAD, 'front', []), EPS);
  rig.session.stop();
});

test('布局中的宽度和位置变化后，悬浮层随之更新：改宽度、重置、到面前', t => {
  const rig = shown(t);
  void rig.remote.set(WHO, 'a.clock', { meters: 0.5 });
  rig.frame(2);
  near([rig.panel('a.clock').meters], [0.5], EPS);
  rig.setHead(turned(0, 1.6, 0));
  void rig.remote.summon(WHO);
  rig.frame(2);
  assert.ok((rig.panel('a.kb').pose[11] ?? 0) > 0, '到面前：转身后面板到了身后那一侧');
  void rig.remote.reset(WHO, 'a.clock');
  rig.frame(2);
  near([rig.panel('a.clock').meters], [0.3], EPS);
  rig.session.stop();
});

test('页面改窄了：新尺寸的帧到了以后悬浮层的实际宽度按纹理的比例变；布局和状态里的宽度不变，组件算的交点按新的实际宽度', t => {
  const rig = shown(t, { list: [KB] });
  rig.page().send(1, 700, 700);
  rig.frame(3);
  near([rig.panel().meters], [0.4], EPS);         // 运行时按 meters × 700 / 1400 设宽度
  assert.equal(rig.panels.panels[0]?.meters, 0.8);
  assert.deepEqual([layerOf(rig, 'panel.a.kb')?.meters, layerOf(rig, 'panel.a.kb')?.fullWidth], [0.8, 1400]);
  rig.aim('right', 'a.kb', 700, 350);              // 指着正中(按清单的宽高算)
  rig.frame();
  assert.equal(rig.page().events.at(-1), 'move 350,350');
  rig.session.stop();
});

test('存着的布局：连上后照它显示——位置和宽度是上次的，不重新放到面前', t => {
  const pose = at(0.3, 1.2, -0.7);
  const rig = connected(t, { list: [KB], layout: pinned({ 'a.kb': { pose, meters: 1 } }) });
  rig.frame(2);
  near(rig.panel().pose, pose, EPS);
  near([rig.panel().meters], [1], EPS);
  rig.session.stop();
});

test('重连后照表重建：断开时拿掉全部悬浮层，页面保留并暂停绘制；再连上按总开关键，面板在新的连接里重新建出来，位置、宽度、页面都和断开之前一样', t => {
  const rig = shown(t);
  const where = rig.panel('a.kb').pose;
  rig.vr.emit(EVENT_QUIT);
  rig.frame();
  assert.deepEqual([rig.page('a.kb').painting, rig.page('a.kb').closed, rig.handle.desired.layers], [false, false, []]);
  rig.wait(PROBE);
  rig.frame(2);
  assert.equal(rig.overlay('a.kb'), undefined);
  rig.tap('toggle');
  rig.frame(3);
  assert.deepEqual([rig.panel('a.kb').visible, rig.pages.length], [true, 2]);
  near(rig.panel('a.kb').pose, where, EPS);
  rig.session.stop();
});

test('重连：常显的面板不用按总开关键，连上就重新建出来', t => {
  const rig = connected(t, { list: [KB], layout: pinned({ 'a.kb': {} }) });
  rig.frame(2);
  assert.equal(rig.panel().visible, true);
  rig.vr.emit(EVENT_QUIT);
  rig.frame();
  rig.wait(PROBE);
  rig.frame(3);
  assert.equal(rig.panel().visible, true);
  rig.session.stop();
});

test('断开满 60 秒(自断开时起计，此前显示的时长不计入)：清单没写 keep 的面板的页面关闭；再连上显示时重新开', t => {
  const rig = shown(t);
  rig.wait(90_000);
  rig.frame();
  rig.backend.up = false;
  rig.vr.emit(EVENT_QUIT);
  rig.frame();
  rig.wait(59_000);
  assert.equal(rig.page('a.clock').closed, false);
  rig.wait(1000);
  rig.wait(1000);
  assert.deepEqual([rig.page('a.clock').closed, rig.page('a.kb').closed], [true, false]);
  rig.backend.up = true;
  rig.wait(PROBE);
  rig.frame();
  rig.tap('toggle');
  rig.frame(3);
  assert.deepEqual([rig.opened, rig.panel('a.clock').visible], [['a.kb', 'a.clock', 'a.clock'], true]);
  rig.session.stop();
});

// ---------- 出错 ----------

test('页面出错：关掉它，该面板记出错一次，暂停 1 秒后重新打开；10 秒里 3 次就停用，状态带原因；总开关键重试', t => {
  const rig = shown(t);
  rig.page('a.clock').report('failed', '页面崩了');
  rig.frame(2);
  assert.deepEqual([rig.page('a.clock').closed, rig.logs.at(-1)], [true, 'warn: panel a.clock: 页面崩了']);
  rig.frame(SECOND);
  assert.equal(rig.opened.filter(id => id === 'a.clock').length, 2);
  rig.page('a.clock').report('failed', '页面崩了');
  rig.frame(SECOND + 1);
  rig.page('a.clock').report('failed', '页面崩了');
  rig.frame(2);
  const view = rig.panels.panels.find(p => p.id === 'a.clock');
  assert.deepEqual([view?.open, view?.error], [false, '页面崩了']);
  assert.equal(storedOpen(rig)['a.clock'] ?? true, true);   // 停用不进存盘
  rig.frame(3);
  assert.equal(rig.overlay('a.clock'), undefined);
  assert.equal(rig.panel('a.kb').visible, true);
  rig.tap('toggle');
  rig.tap('toggle');
  rig.frame(3);
  assert.equal(rig.panel('a.clock').visible, true);
  rig.session.stop();
});

test('页面被其他显示方接管后，该面板视为已关闭，悬浮层隐藏后拆掉，不记错；不自己重开', t => {
  const rig = shown(t);
  rig.page('a.clock').report('gone');
  rig.frame(SECOND * 2);
  assert.deepEqual([rig.overlay('a.clock'), rig.opened.filter(id => id === 'a.clock').length, rig.logs.filter(l => l.startsWith('warn'))], [undefined, 1, []]);
  assert.deepEqual(rig.views(), ['a.kb true true', 'a.clock false false']);
  rig.session.stop();
});

test('同时显示的上限：打开着的多过上限时只显示目录里靠前的', t => {
  const rig = connected(t, { settings: settingsWith({}, { limit: 1 }) });
  rig.tap('toggle');
  rig.frame(3);
  assert.deepEqual([rig.panel('a.kb').visible, rig.overlay('a.clock')], [true, undefined]);
  rig.session.stop();
});

// ---------- 附着的面板 ----------

const WORN = at(0, 0.1, 0);
const LEFT_UP = at(-0.2, 1.2, -0.4);

test('附着在头显上的面板(交给运行时贴)：第一次显示按默认的相对位置放(不记进布局)；头部移动时不用再告诉运行时，求交按头显当前姿态算', t => {
  const rig = connected(t, { list: [HUD], layout: pinned({ 'a.hud': { anchor: 'head' } }) });
  rig.frame(2);
  const o = rig.panel('a.hud');
  assert.deepEqual([o.visible, o.device, rig.control.layout.panels['a.hud']?.pose], [true, 0, null]);
  assert.equal(layerOf(rig, 'panel.a.hud')?.standby, true);
  const told = rig.count('placeOn', o);
  rig.setHead(at(0.5, 1.6, 0));
  rig.frame(3);
  assert.equal(rig.count('placeOn', o), told);
  rig.aim('right', 'a.hud', 200, 100);
  rig.frame();
  assert.equal(rig.page('a.hud').events.at(-1), 'move 200,100');
  rig.session.stop();
});

test('附着的面板自己算位置(attach 选 js)：每帧把设备姿态和相对变换的乘积设成绝对位置，设备没动时不重放；不用相对设备的位置', t => {
  const rig = connected(t, { native: false, list: [HUD], layout: pinned({ 'a.hud': { anchor: 'head', pose: at(0, -0.2, -0.6) } }) });
  rig.frame(2);
  const o = rig.panel('a.hud');
  near(rig.where('a.hud'), at(0, 1.4, -0.6), EPS);
  const placed = rig.count('place', o);
  rig.frame(3);
  assert.equal(rig.count('place', o), placed);
  rig.setHead(at(0.2, 1.6, 0));
  rig.frame(2);
  near(rig.where('a.hud'), at(0.2, 1.4, -0.6), EPS);
  assert.deepEqual([rig.args('placeOn').length, o.device], [0, null]);
  rig.session.stop();
});

test('附着在手上的面板，手柄不在(没开、姿态无效)：悬浮层建好但不显示，页面照常画，状态里 visible 为假；手柄恢复后即显示', t => {
  const rig = new Rig(t, { list: [WRIST], layout: pinned({ 'a.wrist': { anchor: 'left', pose: WORN } }) });
  rig.hand('left', null);
  rig.session.start();
  rig.frame(3);
  assert.deepEqual([rig.panel('a.wrist').visible, rig.page('a.wrist').painting, rig.views()], [false, true, ['a.wrist true false']]);
  rig.hand('left', LEFT_UP);
  rig.frame(2);
  assert.deepEqual([rig.panel('a.wrist').visible, rig.views()], [true, ['a.wrist true true']]);
  rig.vr.setRole(ROLE_LEFT, null);
  rig.frame(2);
  assert.equal(rig.panel('a.wrist').visible, false);
  rig.vr.setRole(ROLE_LEFT, DEVICE.left);
  rig.frame(2);
  assert.equal(rig.panel('a.wrist').visible, true);
  rig.session.stop();
});

test('抬手才显示：面板正面和它到眼睛的方向夹角小于 40° 才显示，大于 50° 才隐藏，介于两者之间时保持原状态；没显示时页面照常画', t => {
  const rig = new Rig(t, { list: [WRIST], layout: pinned({ 'a.wrist': { anchor: 'left', glance: true, pose: WORN } }) });
  const hold = (deg: number): void => rig.hand('left', at(-0.4 * Math.tan(deg * Math.PI / 180), 1.5, -0.4));
  hold(45);
  rig.session.start();
  rig.frame(3);
  assert.deepEqual([rig.panel('a.wrist').visible, rig.page('a.wrist').painting], [false, true]);
  hold(30);
  rig.frame(2);
  assert.equal(rig.panel('a.wrist').visible, true);
  hold(45);
  rig.frame(2);
  assert.equal(rig.panel('a.wrist').visible, true);
  hold(55);
  rig.frame(2);
  assert.equal(rig.panel('a.wrist').visible, false);
  rig.session.stop();
});

test('换附着对象：留在空间里 → 头显 → 左手 → 留在空间里，悬浮层一直显示着；位置回到新对象的默认位置', t => {
  const rig = shown(t, { list: [CLOCK] });
  rig.hand('left', LEFT_UP);
  for (const anchor of ['head', 'left', 'world'] as const) {
    void rig.remote.set(WHO, 'a.clock', { anchor, glance: false });
    rig.frame(3);
    const layer = layerOf(rig, 'panel.a.clock');
    assert.equal(rig.panel('a.clock').visible, true, anchor);
    assert.equal(layer?.place && 'device' in layer.place ? layer.place.device : 'world', anchor);
  }
  rig.session.stop();
});

test('重连：附着的面板在新的连接里重新建、重新贴在设备上；断开时状态中不含隐藏的面板', t => {
  const rig = new Rig(t, { list: [WRIST], layout: pinned({ 'a.wrist': { anchor: 'left', pose: WORN } }) });
  rig.hand('left', LEFT_UP);
  rig.session.start();
  rig.frame(3);
  rig.vr.emit(EVENT_QUIT);
  rig.frame();
  rig.wait(PROBE);
  rig.frame(3);
  assert.deepEqual([rig.panel('a.wrist').visible, rig.panel('a.wrist').device], [true, DEVICE.left]);
  near(rig.where('a.wrist'), shifted(LEFT_UP, 0, 0.1, 0), EPS);
  rig.session.stop();
});
