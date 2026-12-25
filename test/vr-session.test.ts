import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller } from '@konkon-lab/foxpanel-sdk';
import { readLayout, recordOf, type Layout, type PanelRecord } from '../components/_shared/panels/layout.ts';
import { dotPose } from '../components/steamvr/src/geometry.ts';
import { axis, position } from '../components/_shared/mat.ts';
import { EVENT_QUIT, ROLE_LEFT } from '../src/xr/native/structs.ts';
import { squareHit } from '../src/xr/sim.ts';
import { at, near, shifted, turned } from './poses.ts';
import {
  BLOCK, CLOCK, COMPONENT, connected, DEVICE, DOT, FAKE_MODEL, HUD, KB, layerKey, LEFT, POINTER, PROBE, Rig, settingsWith, shown, WRIST,
  type RigOptions,
} from './vr-helpers.ts';

// 姿态经运行时的快照(单精度浮点数)传给组件，位置比较到这么准(米)
const EPS = 1e-5;
const WHO: Caller = { component: 'a.other', where: 'process' };
// 抓取延迟选「无」、松手不吸正：按下握把即抓取，松手位置保持不变
const DIRECT = settingsWith({ grabDelay: 0, snap: false });

// 连上并显示出键盘一块面板
const keyboard = (t: TestContext, settings = DIRECT): Rig => shown(t, { list: [KB], settings });

// ---------- 取用和连接 ----------

test('取用：开始时取用运行时(面板空间跟着游玩空间时要锚定空间)，上传圆点的图像，激活主动作集；连上后建两个圆点的悬浮层', t => {
  const rig = new Rig(t);
  rig.session.start();
  assert.deepEqual(rig.bench.acquired, [{ spaces: ['anchored'] }]);
  assert.deepEqual(rig.handle.sent.map(c => (c.kind === 'image' ? `image ${c.name} ${c.width}×${c.height}` : c.kind)), ['image pointer 2×2']);
  assert.deepEqual([rig.handle.desired.layers.length, rig.handle.desired.sets], [0, [{ name: '/actions/main', block: false }]]);
  assert.equal(rig.session.connected, false);
  rig.frame();
  assert.deepEqual([rig.logs, rig.changed, rig.session.connected], [['steamvr connected'], 1, true]);
  assert.deepEqual([rig.panels.connected, rig.status], [true, ['idle', 'ok 0']]);
  assert.deepEqual(rig.handle.desired.layers.map(l => l.key), ['pointer.left', 'pointer.right']);
  rig.frame();
  for (const side of ['left', 'right'] as const) {
    const dot = rig.dot(side);
    assert.deepEqual([dot.key, dot.name, dot.sort, dot.image?.rgba, dot.visible], [DOT[side], `FoxPanel pointer ${side}`, 10, POINTER.rgba, false]);
    near([dot.meters], [0.006], EPS);
  }
  // 总开关收起着：只有清单声明 keep 的键盘开着页面(停画)，面板的悬浮层都没建
  assert.deepEqual([rig.opened, rig.page().painting, rig.overlay('a.kb'), rig.overlay('a.clock')], [['a.kb'], false, undefined, undefined]);
  rig.session.stop();
});

test('取用：面板空间不跟着游玩空间时要站立空间；没有圆点图像时不上传，圆点照样建', t => {
  const rig = new Rig(t, { follow: false, pointer: null });
  rig.session.start();
  rig.frame(2);
  assert.deepEqual(rig.bench.acquired, [{ spaces: ['standing'] }]);
  assert.deepEqual(rig.handle.sent, []);
  assert.deepEqual([rig.dot('left').image, rig.dot('right').image], [null, null]);
  rig.session.stop();
});

test('开始两次只取用一次；停止时放掉，运行时收回悬浮层；再开始重新取用', t => {
  const rig = connected(t, { list: [KB] });
  rig.session.start();
  assert.equal(rig.bench.handles.length, 1);
  rig.tap('toggle');
  rig.frame(3);
  assert.equal(rig.panel().visible, true);
  rig.session.stop();
  assert.deepEqual([rig.handle.released, rig.session.connected, rig.logs.at(-1)], [true, false, 'steamvr disconnected']);
  assert.equal(rig.overlay('a.kb'), undefined);
  assert.deepEqual(rig.bench.runtime.users, []);
  rig.session.stop();                              // 已经停了：不再通知
  assert.equal(rig.changed, 2);
  rig.session.start();
  rig.frame();
  assert.deepEqual([rig.bench.handles.length, rig.session.connected], [2, true]);
  rig.session.stop();
});

test('SteamVR 没在运行：快照是 off，不算连上；运行时连上后第一份快照到了才算', t => {
  const rig = new Rig(t);
  rig.backend.up = false;
  rig.session.start();
  rig.frame(5);
  assert.deepEqual([rig.session.connected, rig.changed, rig.logs], [false, 0, []]);
  rig.backend.up = true;
  rig.wait(PROBE);
  assert.equal(rig.session.connected, false);
  rig.frame();
  assert.deepEqual([rig.session.connected, rig.changed], [true, 1]);
  rig.session.stop();
});

// ---------- 开关键 ----------

test('总开关键：收起着就恢复，有面板显示着就整组收起；两只手都能按，同一帧按下只算一次，按住不放不会反复切换', t => {
  const rig = connected(t);
  rig.press('toggle', 'left', true);
  rig.press('toggle', 'right', true);
  rig.frame(4);
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible], [true, true]);
  rig.frame(5);
  assert.equal(rig.count('show', rig.panel('a.kb')), 1);
  assert.deepEqual([rig.panels.stowed, rig.views()], [false, ['a.kb true true', 'a.clock true true']]);
  rig.press('toggle', 'left', false);
  rig.press('toggle', 'right', false);
  rig.frame();
  rig.tap('toggle', 'left');                       // 左手的总开关键同样有效
  assert.deepEqual([rig.panels.stowed, rig.views()], [true, ['a.kb true false', 'a.clock true false']]);
  rig.frame();
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible], [false, false]);
  rig.tap('toggle', 'right');
  rig.frame();
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible], [true, true]);
  rig.session.stop();
});

test('总开关键：面板以自身收起按钮收起后，按一次恢复该面板、其他面板不变，再按则整组收起', t => {
  const rig = shown(t);
  const clock = { component: 'a.clock', where: 'panel' } as const;
  void rig.remote.open(clock, 'a.clock', false);   // 时钟页面的 ctx.panel.hide()
  rig.frame(2);
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible], [true, false]);
  assert.deepEqual([rig.panels.stowed, rig.views()], [false, ['a.kb true true', 'a.clock false false']]);
  const where = rig.panel('a.clock').pose;
  rig.tap('toggle');
  rig.frame();
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible, rig.panel('a.clock').pose], [true, true, where]);
  assert.deepEqual([rig.panels.stowed, rig.views()], [false, ['a.kb true true', 'a.clock true true']]);
  assert.deepEqual([rig.count('show', rig.panel('a.kb')), rig.count('hide', rig.panel('a.kb')), rig.opened], [1, 0, ['a.kb', 'a.clock']]);
  rig.tap('toggle', 'left');
  rig.frame();
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible], [false, false]);
  assert.deepEqual([rig.panels.stowed, rig.views()], [true, ['a.kb true false', 'a.clock true false']]);
  rig.session.stop();
});

test('快捷位键：切换该快捷位对应面板的开关，不影响其他面板；空位不产生作用', t => {
  const rig = connected(t);
  rig.tap('quick1', 'left');                       // 总开关收起着：键盘单独显示
  rig.frame();
  assert.equal(rig.panel('a.kb').visible, true);
  assert.equal(rig.overlay('a.clock'), undefined);
  assert.deepEqual([rig.panels.stowed, rig.views()], [true, ['a.kb true true', 'a.clock true false']]);
  assert.deepEqual(rig.panels.panels.map(p => p.quick), [1, 0]);
  rig.tap('quick1', 'right');
  rig.frame();
  assert.deepEqual([rig.panel('a.kb').visible, rig.views()], [false, ['a.kb false false', 'a.clock true false']]);
  rig.tap('toggle');                               // 收起的时钟恢复，以快捷位键关闭的键盘一同恢复
  rig.frame(2);
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible], [true, true]);
  rig.tap('quick1');                               // 时钟显示着：只关掉键盘
  assert.deepEqual(rig.views(), ['a.kb false false', 'a.clock true true']);
  const published = rig.published.length;
  rig.tap('quick2');                               // 2 号是空位
  assert.equal(rig.published.length, published);
  rig.session.stop();
});

test('快捷位键：2 号指向一块面板时开关它', t => {
  const rig = connected(t, { settings: settingsWith({}, { quick: ['a.kb', 'a.clock'] }) });
  rig.tap('quick2');
  rig.frame();
  assert.equal(rig.panel('a.clock').visible, true);
  assert.equal(rig.overlay('a.kb'), undefined);
  assert.deepEqual(rig.panels.panels.map(p => p.quick), [1, 2]);
  rig.tap('quick2');
  rig.frame();
  assert.equal(rig.panel('a.clock').visible, false);
  rig.session.stop();
});

// ---------- 指 ----------

test('指：指尖的射线打在面板的正面上，圆点贴在落点上、页面收到移动；两只手指向同一块面板时两个圆点均显示，仅发送最先指向的手的移动事件', t => {
  const rig = keyboard(t);
  const page = rig.page();
  const hand = rig.aim('left', 'a.kb', 350, 210);
  rig.frame();
  assert.deepEqual(page.events, ['move 350,210']);
  rig.frame();
  assert.equal(rig.dot('left').visible, true);
  // 圆点在落点上：手正前方 0.3 米处(手的朝向和面板相同)
  const [x, y, z] = [hand[3] - 0.3 * hand[2], hand[7] - 0.3 * hand[6], hand[11] - 0.3 * hand[10]];
  near(rig.dot('left').pose, dotPose(rig.panel().pose, [x, y, z]), EPS);
  assert.equal(rig.args('intersect').length, 0);   // 求交由组件自行计算，不调用 SteamVR

  rig.aim('right', 'a.kb', 700, 350);
  rig.frame(2);
  assert.deepEqual([...new Set(page.events)], ['move 350,210']);   // 没动的手每帧也发；右手不发
  assert.deepEqual([rig.dot('left').visible, rig.dot('right').visible], [true, true]);
  page.events.length = 0;
  rig.away('left');
  rig.frame();                                     // 左手移开，同一帧内由右手接替
  assert.deepEqual(page.events, ['leave', 'move 700,350']);
  rig.session.stop();
});

test('指：面板收起着、手柄姿态无效、没有设备、指在面板外、从背面指，都不算指着', t => {
  const rig = keyboard(t);
  const page = rig.page();
  const hand = rig.aim('left', 'a.kb', 350, 210);
  rig.frame(2);
  assert.equal(rig.dot('left').visible, true);
  rig.tap('toggle');                               // 收起
  page.events.length = 0;
  rig.frame(3);
  assert.deepEqual([rig.dot('left').visible, page.events], [false, []]);
  rig.tap('toggle');
  rig.frame();
  assert.equal(rig.dot('left').visible, true);

  page.events.length = 0;
  rig.vr.losePose(DEVICE.left);                    // 姿态无效，矩阵还是指着面板的那一份
  rig.frame(2);
  assert.deepEqual([rig.dot('left').visible, page.events], [false, ['leave']]);
  rig.hand('left', hand);
  rig.frame(2);
  assert.equal(rig.dot('left').visible, true);

  rig.vr.setRole(ROLE_LEFT, null);                 // 没有设备
  rig.frame(2);
  assert.equal(rig.dot('left').visible, false);
  rig.vr.setRole(ROLE_LEFT, DEVICE.left);
  rig.frame(2);
  assert.equal(rig.dot('left').visible, true);

  rig.hand('left', shifted(hand, 0, 0.5, 0));      // 面板上方
  rig.frame(2);
  assert.equal(rig.dot('left').visible, false);
  rig.hand('left', turned(0, 1.3, -1));            // 在面板背后朝着它的背面指
  rig.frame(2);
  assert.equal(rig.dot('left').visible, false);
  assert.equal(page.events.at(-1), 'leave');
  rig.session.stop();
});

test('指：模型里没有指尖记一行错误，这只手不算指着；有了指尖记模型名，日志相同时不重复记', t => {
  const rig = new Rig(t, { list: [KB] });
  rig.prepare = vr => { vr.setTip(DEVICE.left, null); };
  rig.session.start();
  rig.frame();
  rig.tap('toggle');
  rig.frame(2);
  rig.aim('left', 'a.kb', 350, 210);
  rig.frame(50);
  const missing = `error: left controller model ${FAKE_MODEL} has no tip, this hand cannot point`;
  assert.deepEqual([rig.page().events, rig.logs], [[], ['steamvr connected', missing]]);
  rig.vr.setTip(DEVICE.left, at(0, 0, 0));
  rig.frame(120);                                  // 运行时隔 1 秒再取指尖
  assert.deepEqual([rig.page().events.at(-1), rig.logs.slice(2)], ['move 350,210', []]);
  // 手柄断开后重新出现：取到了指尖，不记
  rig.vr.setRole(ROLE_LEFT, null);
  rig.frame();
  rig.vr.setRole(ROLE_LEFT, DEVICE.left);
  rig.frame();
  assert.equal(rig.logs.length, 2);
  rig.session.stop();
});

test('指：页面还没报大小、也没有画面时算不出落点；页面交来第一帧以后按纹理的大小算', t => {
  const rig = new Rig(t, { list: [KB] });
  rig.pageSize = { 'a.kb': [0, 0] };
  rig.session.start();
  rig.frame();
  rig.tap('toggle');
  rig.frame(2);
  rig.aim('right', 'a.kb', 700, 350);
  rig.frame(3);
  assert.deepEqual([rig.dot('right').visible, rig.page().events], [false, []]);
  rig.page().send(1, 1400, 700);
  rig.frame(3);
  assert.deepEqual([rig.dot('right').visible, rig.page().events.at(-1)], [true, 'move 700,350']);
  rig.session.stop();
});

test('两块面板前后叠着：指尖的射线只算打在近的那一块上', t => {
  const rig = shown(t, { list: [KB, { ...CLOCK, spawn: 'low', meters: 0.8 }], settings: settingsWith({ recenter: 'never' }) });
  const kb = rig.panel('a.kb').pose;
  const behind = shifted(kb, -0.1 * kb[2], -0.1 * kb[6], -0.1 * kb[10]);
  rig.control.change(layout => ({ ...layout, panels: { ...layout.panels, 'a.clock': { open: true, pinned: false, locked: false, meters: 0.8, anchor: 'world', glance: false, pose: behind } } }));
  rig.frame(2);
  near(rig.panel('a.clock').pose, behind, EPS);
  rig.aim('right', 'a.kb', 700, 350);
  rig.frame(2);
  assert.deepEqual([rig.page('a.kb').events.at(-1), rig.page('a.clock').events], ['move 700,350', []]);
  rig.session.stop();
});

// ---------- 点 ----------

test('点：两只手都能点——交替按扳机，各在自己指着的位置发按下和抬起；没指着时扳机不发事件', t => {
  const rig = keyboard(t);
  const page = rig.page();
  rig.tap('click', 'left');
  assert.deepEqual(page.events, []);
  rig.aim('left', 'a.kb', 350, 210);
  rig.aim('right', 'a.kb', 700, 350);
  rig.frame();
  page.events.length = 0;
  rig.tap('click', 'left');
  rig.tap('click', 'right');
  rig.tap('click', 'left');
  assert.deepEqual(page.events, [
    'move 350,210', 'down 350,210', 'move 350,210 held', 'up 350,210',
    'move 350,210', 'move 700,350', 'down 700,350', 'move 700,350 held', 'up 700,350',
    'move 350,210', 'down 350,210', 'move 350,210 held', 'up 350,210',
  ]);
  rig.session.stop();
});

test('点：按着扳机滑出面板的边缘，落点夹在边上继续发移动，松开时在那里抬起，之后才算移出', t => {
  const rig = keyboard(t);
  const page = rig.page();
  const hand = rig.aim('left', 'a.kb', 350, 210);
  rig.press('click', 'left', true);
  rig.frame(2);
  page.events.length = 0;
  rig.hand('left', shifted(hand, -0.5, 0, 0));     // 向左滑出去
  rig.frame(2);
  assert.deepEqual(page.events, ['move 0,210 held', 'move 0,210 held']);
  assert.equal(rig.dot('left').visible, true);
  // 圆点夹在面板的边上：键盘宽 0.8 米、高 0.4 米，左边离中心 0.4 米
  const o = rig.panel();
  const offset = (along: 0 | 1): number => {
    const from = position(o.pose);
    const to = position(rig.dot('left').pose);
    const dir = axis(o.pose, along);
    return (to[0] - from[0]) * dir[0] + (to[1] - from[1]) * dir[1] + (to[2] - from[2]) * dir[2];
  };
  near([offset(0)], [-0.4], EPS);
  rig.hand('left', shifted(hand, 0, 0.5, 0));      // 向上滑出去：上边离中心 0.2 米
  rig.frame(2);
  near([offset(1)], [0.2], EPS);
  assert.equal(page.events.at(-1), 'move 350,0 held');
  rig.hand('left', shifted(hand, -0.5, 0, 0));
  rig.frame();
  page.events.length = 0;
  rig.press('click', 'left', false);
  rig.frame(3);
  assert.deepEqual(page.events, ['move 0,210 held', 'up 0,210', 'leave']);
  assert.equal(rig.dot('left').visible, false);
  rig.session.stop();
});

test('点：按着扳机时面板被收起，补抬起和移出', t => {
  const rig = keyboard(t);
  const page = rig.page();
  rig.aim('left', 'a.kb', 700, 350);
  rig.press('click', 'left', true);
  rig.frame(2);
  page.events.length = 0;
  rig.press('toggle', 'right', true);
  rig.frame();                                     // 这一帧末尾布局变了
  assert.deepEqual(page.events, ['move 700,350 held']);
  rig.frame();                                     // 面板不再显示
  assert.deepEqual(page.events, ['move 700,350 held', 'up 700,350', 'leave']);
  rig.frame(3);
  assert.equal(page.events.length, 3);
  rig.session.stop();
});

// ---------- 抓和缩放 ----------

test('抓：按下握把时须指向面板才能抓取，面板随该手移动；松开后停留原位，位置在 500 毫秒后存入组件数据', t => {
  const rig = keyboard(t);
  const start = rig.panel().pose;
  rig.tap('grab', 'right');                        // 没指着：抓不起来
  rig.frame(3);
  assert.deepEqual(rig.panel().pose, start);

  const hand = rig.aim('right', 'a.kb', 700, 350);
  rig.frame();
  rig.press('grab', 'right', true);
  rig.frame(2);
  near(rig.panel().pose, start, EPS);              // 手没动，面板不动
  rig.hand('right', shifted(hand, 0.1, 0.05, 0));  // 抓取后无需持续指向面板
  rig.frame(2);
  near(rig.panel().pose, shifted(start, 0.1, 0.05, 0), EPS);   // 面板直接跟着指尖
  rig.wait(1000);
  assert.deepEqual(rig.stored.length, 1);          // 第一次放到面前时存过一次；抓着的时候不存

  rig.press('grab', 'right', false);
  rig.frame(2);
  const rest = rig.panel().pose;
  const places = rig.count('place', rig.panel());
  rig.hand('right', hand);
  rig.frame(5);
  assert.deepEqual([rig.panel().pose, rig.count('place', rig.panel())], [rest, places]);
  rig.wait(500);
  assert.equal(rig.stored.length, 2);
  near((rig.stored[1] as { panels: Record<string, { pose: number[] }> }).panels['a.kb']?.pose ?? [], rest, EPS);
  rig.session.stop();
});

test('抓取延迟：默认须按住 0.15 秒面板才随手移动', t => {
  const rig = keyboard(t, settingsWith({ snap: false }));
  const start = rig.panel().pose;
  const hand = rig.aim('right', 'a.kb', 700, 350);
  rig.frame();
  rig.press('grab', 'right', true);
  rig.frame(5);
  rig.hand('right', shifted(hand, 0.02, 0, 0));
  rig.frame(5);
  assert.deepEqual(rig.panel().pose, start);
  rig.frame(10);                                   // 满 0.15 秒：自当前相对位置起随手移动
  rig.hand('right', shifted(hand, 0.12, 0, 0));
  rig.frame(3);
  near(rig.panel().pose, shifted(start, 0.1, 0, 0), EPS);
  rig.session.stop();
});

test('锁：全局锁定或该面板自身锁定时无法抓取，点击不受影响', t => {
  const rig = keyboard(t);
  const start = rig.panel().pose;
  const hand = rig.aim('right', 'a.kb', 700, 350);
  const drag = (): void => {
    rig.press('grab', 'right', true);
    rig.frame();
    rig.hand('right', shifted(hand, 0.1, 0, 0));
    rig.frame(20);
    rig.press('grab', 'right', false);
    rig.hand('right', hand);
    rig.frame(2);
  };
  void rig.remote.lockAll(WHO, true);
  rig.frame();
  drag();
  assert.deepEqual(rig.panel().pose, start);
  rig.tap('click', 'right');
  assert.deepEqual(rig.page().events.filter(e => !e.startsWith('move')), ['down 700,350', 'up 700,350']);
  void rig.remote.lockAll(WHO, false);
  void rig.remote.set(WHO, 'a.kb', { locked: true });
  rig.frame();
  drag();
  assert.deepEqual(rig.panel().pose, start);
  assert.deepEqual([rig.panels.locked, rig.panels.panels[0]?.locked], [false, true]);
  void rig.remote.set(WHO, 'a.kb', { locked: false });
  rig.frame();
  drag();
  assert.notDeepEqual(rig.panel().pose, start);
  rig.session.stop();
});

// 两只手相距 0.4 米抓住键盘
function stretching(t: TestContext, settings = DIRECT): { rig: Rig; right: ReturnType<Rig['aim']> } {
  const rig = keyboard(t, settings);
  rig.aim('left', 'a.kb', 349, 349);
  const right = rig.aim('right', 'a.kb', 1049, 349);
  rig.frame();
  rig.press('grab', 'left', true);
  rig.press('grab', 'right', true);
  rig.frame();
  return { rig, right };
}

test('缩放：宽度按两手距离的比例变，夹在清单的 0.4–1.6 米；缩放时不存，状态里还是缩放之前的宽度', t => {
  const { rig, right } = stretching(t);
  near([rig.panel().meters], [0.8], EPS);
  rig.hand('right', shifted(right, 0.2, 0, 0));    // 0.6 米
  rig.frame(2);
  near([rig.panel().meters], [1.2], EPS);
  rig.hand('right', shifted(right, 0.8, 0, 0));    // 1.2 米
  rig.frame(2);
  near([rig.panel().meters], [1.6], EPS);
  rig.hand('right', shifted(right, -0.3, 0, 0));   // 0.1 米
  rig.frame(2);
  near([rig.panel().meters], [0.4], EPS);
  rig.wait(1000);
  assert.deepEqual([rig.stored.length, rig.panels.panels[0]?.meters], [1, 0.8]);
  rig.session.stop();
});

test('缩放：松开一只手时宽度取整到厘米记入布局并存盘，仍在抓取的手不使面板跳变，可继续拖动', t => {
  const { rig, right } = stretching(t);
  const start = rig.panel().pose;
  rig.hand('right', shifted(right, 0.1333, 0, 0)); // 0.5333 米
  rig.frame(3);
  near([rig.panel().meters], [1.0666], 1e-4);
  near(rig.panel().pose, start, EPS);
  rig.press('grab', 'left', false);                // 左手松开，右手还抓着
  rig.frame(2);
  near([rig.panel().meters], [1.07], EPS);
  assert.equal(rig.control.layout.panels['a.kb']?.meters, 1.07);
  rig.frame(20);
  near(rig.panel().pose, start, EPS);              // 面板留在原地，不向右手抓起来时的相对位置靠
  assert.equal(rig.panels.panels[0]?.meters, 1.07);
  rig.wait(500);
  assert.equal((rig.stored.at(-1) as { panels: Record<string, { meters: number }> }).panels['a.kb']?.meters, 1.07);
  rig.hand('right', shifted(right, 0.1333, 0.1, 0));   // 右手接着拖
  rig.frame(3);
  near(rig.panel().pose, shifted(start, 0, 0.1, 0), EPS);
  rig.session.stop();
});

test('缩放中 SteamVR 退出：不记宽度，重新连上后宽度是布局里的', t => {
  const { rig, right } = stretching(t);
  rig.hand('right', shifted(right, 0.2, 0, 0));
  rig.frame(2);
  near([rig.panel().meters], [1.2], EPS);
  rig.vr.emit(EVENT_QUIT);
  rig.frame();
  assert.equal(rig.session.connected, false);
  rig.wait(PROBE);
  rig.frame();
  rig.tap('toggle');
  rig.frame(3);
  assert.deepEqual([rig.control.layout.panels['a.kb']?.meters, rig.panels.panels[0]?.meters], [null, 0.8]);
  near([rig.panel().meters], [0.8], EPS);
  rig.session.stop();
});

test('双手各抓取一块面板：各自独立移动', t => {
  const rig = shown(t, { settings: DIRECT });
  const starts = [rig.panel('a.kb').pose, rig.panel('a.clock').pose];
  const left = rig.aim('left', 'a.kb', 700, 350);
  const right = rig.aim('right', 'a.clock', 200, 100);
  rig.frame();
  rig.press('grab', 'left', true);
  rig.press('grab', 'right', true);
  rig.frame();
  rig.hand('left', shifted(left, -0.1, 0, 0));
  rig.hand('right', shifted(right, 0.3, 0.1, 0));
  rig.frame(3);
  near(rig.panel('a.kb').pose, shifted(starts[0] ?? LEFT, -0.1, 0, 0), EPS);
  near(rig.panel('a.clock').pose, shifted(starts[1] ?? LEFT, 0.3, 0.1, 0), EPS);
  rig.session.stop();
});

// ---------- 挡游戏按键 ----------

test('屏蔽游戏按键：该设置开启时，手指向面板、按住扳机滑出面板期间挡住游戏(下一帧起)，其余时候不挡；设置关闭时始终不挡', t => {
  const blocked = (rig: Rig): boolean | undefined => rig.handle.desired.sets.find(s => s.name === '/actions/main')?.block;
  const rig = keyboard(t);
  assert.equal(blocked(rig), false);
  const hand = rig.aim('left', 'a.kb', 350, 210);
  rig.frame();
  assert.equal(blocked(rig), true);
  rig.frame();
  assert.equal(rig.priorities().at(-1), BLOCK);
  rig.away('left');
  rig.frame();
  assert.equal(blocked(rig), false);
  rig.hand('left', hand);
  rig.press('click', 'left', true);
  rig.frame(2);
  rig.hand('left', shifted(hand, 0, 1, 0));
  rig.frame();
  assert.equal(blocked(rig), true);                // 扳机按住滑出去
  rig.press('click', 'left', false);
  rig.frame(2);
  assert.equal(blocked(rig), false);
  rig.session.stop();
  t.mock.restoreAll();
  t.mock.timers.reset();

  const off = keyboard(t, settingsWith({ blockInput: false }));
  off.aim('left', 'a.kb', 350, 210);
  off.press('click', 'left', true);
  off.frame(3);
  assert.deepEqual([...new Set(off.priorities())], [0]);
  off.session.stop();
});

// ---------- 圆点 ----------

test('圆点：指着的状态变了才显示或隐藏，落点不变时不重放', t => {
  const rig = keyboard(t);
  const left = rig.dot('left');
  rig.frame(3);
  assert.deepEqual([rig.count('show', left), rig.count('hide', left), rig.count('place', left)], [0, 0, 0]);
  rig.aim('left', 'a.kb', 350, 210);
  rig.frame(4);
  assert.deepEqual([rig.count('show', left), rig.count('hide', left), rig.count('place', left)], [1, 0, 1]);
  rig.away('left');
  rig.frame(4);
  assert.deepEqual([rig.count('show', left), rig.count('hide', left), rig.count('place', left)], [1, 1, 1]);
  assert.deepEqual([rig.count('show', rig.dot('right')), rig.count('place', rig.dot('right'))], [0, 0]);
  rig.session.stop();
});

// ---------- 画面 ----------

test('画面：页面交来的帧由运行时贴到这块面板的悬浮窗口上；组件不碰帧', t => {
  const rig = shown(t);
  rig.page('a.clock').send(1);
  rig.page('a.kb').send(1);
  rig.frame(3);
  const textures = rig.backend.gpuNow?.objects.filter(o => o.kind === 'texture') ?? [];
  assert.deepEqual(textures.map(o => (o.kind === 'texture' ? `${o.width}×${o.height}` : '')), ['1400×700', '400×200']);
  assert.notEqual(rig.panel('a.kb').texture, null);
  assert.notEqual(rig.panel('a.clock').texture, null);
  assert.deepEqual(rig.handle.desired.layers.filter(l => l.key.startsWith('panel.')).map(l => l.source), [{ panel: 'a.kb' }, { panel: 'a.clock' }]);
  rig.session.stop();
});

// ---------- 求交的两条退路 ----------

test('使用 SteamVR 求交：每只手对每块显示中的留在空间里的面板各问一次，落点按回来的结果算(晚一两帧)', async t => {
  const rig = new Rig(t, { list: [KB], hit: { check: false, native: true } });
  rig.prepare = vr => { vr.hit = (o, source, dir) => { const where = vr.where(o); return where ? squareHit(source, dir, where, o.meters) : null; }; };
  rig.session.start();
  rig.frame();
  rig.tap('toggle');
  rig.frame(2);
  rig.aim('left', 'a.kb', 350, 210);
  const before = rig.args('intersect').length;
  rig.frame();
  await rig.settle();
  assert.equal(rig.args('intersect').length - before, 2);        // 双手各一次；右手指向身后，没打中
  rig.frame();
  await rig.settle();
  rig.frame();
  assert.equal(rig.page().events.at(-1), 'move 350,210');
  // 正方形内、面板矩形外：SteamVR 说打中了，换算成像素后落在面板外，不算
  rig.hand('left', shifted(rig.aim('left', 'a.kb', 350, 0), 0, 0.1, 0));
  for (let i = 0; i < 3; i++) {
    rig.frame();
    await rig.settle();
  }
  rig.frame();
  assert.equal(rig.dot('left').visible, false);
  rig.session.stop();
});

test('核对求交：开启时对所指向的面板另行问一次 SteamVR，落点相差 2 像素以上记录一条日志，每秒最多一条；落点仍用组件算的', async t => {
  const rig = new Rig(t, { list: [KB], hit: { check: true, native: false } });
  let skew = 0;                                    // SteamVR 给的 u 比真的偏多少
  rig.prepare = vr => {
    vr.hit = (o, source, dir) => {
      const where = vr.where(o);
      const hit = where ? squareHit(source, dir, where, o.meters) : null;
      return hit ? { ...hit, u: hit.u + skew } : null;
    };
  };
  rig.session.start();
  rig.frame();
  rig.tap('toggle');
  rig.frame(2);
  rig.aim('left', 'a.kb', 350, 210);
  rig.frame(3);
  await rig.settle();
  rig.frame();
  await rig.settle();
  assert.deepEqual(rig.logs, ['steamvr connected']);
  skew = 2 / 1400;
  rig.wait(1000);
  rig.frame(2);
  await rig.settle();
  rig.frame();
  await rig.settle();
  assert.deepEqual(rig.logs.slice(1), ['warn: hit check a.kb: js 350,210 native 352,210']);
  rig.frame(20);
  await rig.settle();
  assert.equal(rig.logs.length, 2);                // 一秒内不再记
  assert.equal(rig.page().events.at(-1), 'move 350,210');
  rig.session.stop();
});

// ---------- 断开 ----------

test('断开：SteamVR 退出时为页面补发抬起和移出，拿掉悬浮层，页面停画但不关；运行时重新连上后接着用，按总开关键恢复', t => {
  const rig = keyboard(t);
  const page = rig.page();
  rig.aim('right', 'a.kb', 700, 350);
  rig.press('click', 'right', true);
  rig.frame(2);
  rig.vr.emit(EVENT_QUIT);
  rig.frame();
  assert.equal(rig.session.connected, false);
  assert.deepEqual([page.events.slice(-3), page.painting, page.closed], [['move 700,350 held', 'up 700,350', 'leave'], false, false]);
  assert.deepEqual(rig.handle.desired, { layers: [], sets: [{ name: '/actions/main', block: false }] });
  assert.deepEqual(rig.logs.filter(l => !l.startsWith('vr: ')), ['steamvr connected', 'steamvr disconnected']);
  assert.deepEqual([rig.changed, rig.status.at(-1), rig.panels.connected], [2, 'idle', false]);
  rig.press('click', 'right', false);
  rig.wait(PROBE);
  rig.frame();
  assert.deepEqual([rig.session.connected, rig.changed], [true, 3]);
  rig.frame();
  assert.equal(rig.overlay('a.kb'), undefined);    // 收起着：按总开关键后才建
  rig.tap('toggle');
  rig.frame(2);
  assert.deepEqual([rig.panel().visible, rig.pages.length, page.painting], [true, 1, true]);
  rig.session.stop();
});

test('组件的进程停顿 10 秒后恢复：常显和非常显的面板的悬浮窗口均重新出现，布局保持不变，按着的扳机不重复按下，手柄仍能点到面板', t => {
  const rig = shown(t, { settings: DIRECT, layout: pinned('a.clock', {}) });
  const views = rig.views();
  assert.deepEqual(views, ['a.kb true true', 'a.clock true true']);
  const page = rig.page();
  rig.aim('right', 'a.kb', 700, 350);
  rig.frame();
  rig.press('click', 'right', true);
  rig.frame();
  const sent = page.events.length;
  rig.stall(10_000);
  assert.deepEqual([rig.overlay('a.kb'), rig.overlay('a.clock')], [undefined, undefined]);
  rig.frame(30);
  rig.press('click', 'right', false);
  rig.frame();
  assert.deepEqual(page.events.slice(sent).filter(e => !e.startsWith('move ')), ['up 700,350'], '按着的扳机不补发抬起和按下');
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible], [true, true]);
  assert.deepEqual([rig.views(), rig.pages.length, rig.session.connected], [views, 2, true]);
  assert.deepEqual(rig.logs.filter(l => !l.startsWith('vr: ')), ['steamvr connected']);
  rig.tap('click');
  assert.deepEqual(page.events.slice(-3), ['down 700,350', 'move 700,350 held', 'up 700,350']);
  rig.session.stop();
});

// ---------- 附着的面板 ----------

// 手腕上的面板在手柄上方 0.1 米、和手柄同朝向
const WORN = at(0, 0.1, 0);
// 左手的指尖相对手柄：在手腕上的面板正前方 0.3 米朝着它——左手的射线一直打在自己手上那块面板的正中
const TIP_AT_OWN = at(0, 0.1, 0.3);
const LEFT_UP = at(-0.2, 1.2, -0.4);               // 左手抬在身前
// 布局：一块常显的面板(连上就显示)
const pinned = (id: string, patch: Partial<PanelRecord>): Layout => readLayout({
  locked: false, panels: { [id]: { open: true, pinned: true, locked: false, meters: null, anchor: 'world', glance: false, pose: null, ...patch } },
});

// 连上，左手抬在身前，手腕上的面板(附着在左手上、不用抬手)显示着
function worn(t: TestContext, patch: Partial<PanelRecord> = {}, options: RigOptions = {}): Rig {
  const rig = new Rig(t, { list: [WRIST], settings: DIRECT, layout: pinned('a.wrist', { anchor: 'left', pose: WORN, ...patch }), ...options });
  rig.hand('left', LEFT_UP);
  rig.session.start();
  rig.frame(3);
  assert.equal(rig.panel('a.wrist').visible, true);
  return rig;
}

test('附着于左手的面板不响应左手的射线：射线正打在它上面也没有事件、没有圆点、不挡游戏按键；右手照常指和点；面板交给运行时贴在左手上', t => {
  const rig = worn(t, { locked: true }, { layout: pinned('a.wrist', { anchor: 'left', locked: true, pose: WORN }) });
  rig.vr.setTip(DEVICE.left, TIP_AT_OWN);
  rig.frame(120);
  const page = rig.page('a.wrist');
  assert.deepEqual([rig.panel('a.wrist').device, rig.handle.desired.layers.find(l => l.key === 'panel.a.wrist')?.place], [DEVICE.left, { device: 'left', mat: WORN }]);
  near(rig.where('a.wrist'), at(-0.2, 1.3, -0.4), EPS);
  rig.tap('click', 'left');
  rig.tap('grab', 'left');
  assert.deepEqual([page.events, rig.dot('left').visible, rig.priorities().at(-1)], [[], false, 0]);
  rig.aim('right', 'a.wrist', 120, 60);
  rig.frame(2);
  assert.equal(rig.priorities().at(-1), BLOCK);
  rig.tap('click', 'right');
  assert.deepEqual(page.events.filter(e => !e.startsWith('move')), ['down 120,60', 'up 120,60']);
  rig.away('right');
  rig.frame();
  assert.equal(page.events.at(-1), 'leave');
  rig.session.stop();
});

test('抓取并移动附着于头显的面板：抓着的时候相对变换随手告诉运行时；松手后仍附着于头显，记录新的相对变换，不吸正；头部移动时面板随之移动', t => {
  const rig = connected(t, { list: [HUD], settings: settingsWith({ grabDelay: 0 }), layout: pinned('a.hud', { anchor: 'head', pose: at(0, -0.2, -0.6) }) });
  rig.frame(2);
  const hand = rig.aim('right', 'a.hud', 200, 100);
  rig.frame();
  rig.press('grab', 'right', true);
  rig.frame(2);
  near(rig.panel('a.hud').pose, at(0, -0.2, -0.6), EPS);
  rig.hand('right', shifted(hand, 0.1, 0.05, 0));
  rig.frame(2);
  near(rig.where('a.hud'), at(0.1, 1.45, -0.6), EPS);
  assert.deepEqual(rig.control.layout.panels['a.hud']?.pose, at(0, -0.2, -0.6));   // 抓着的时候不记进布局
  rig.press('grab', 'right', false);
  rig.frame(2);
  const kept = rig.control.layout.panels['a.hud'];
  near(kept?.pose ?? [], at(0.1, -0.15, -0.6), EPS);
  assert.deepEqual([kept?.anchor, rig.panel('a.hud').device, rig.count('place', rig.panel('a.hud'))], ['head', 0, 0]);
  const told = rig.count('placeOn', rig.panel('a.hud'));
  rig.setHead(turned(1, 1.6, 0));
  rig.frame(5);
  assert.equal(rig.count('placeOn', rig.panel('a.hud')), told);   // 松手后不用再告诉运行时
  near(rig.where('a.hud'), turned(0.9, 1.45, 0.6), EPS);
  rig.session.stop();
});

test('右手抓取并移动左手上的面板：其间左手移动，面板仍随右手；松手后记录相对左手的变换，此后随左手移动', t => {
  const rig = worn(t);
  const hand = rig.aim('right', 'a.wrist', 120, 60);
  rig.frame();
  rig.press('grab', 'right', true);
  rig.frame(45);
  rig.hand('right', shifted(hand, 0.05, 0.02, 0));
  rig.frame(20);
  rig.hand('left', at(-0.3, 1.1, -0.4));           // 左手往左下挪 0.1 米
  rig.frame(3);
  near(rig.where('a.wrist'), at(-0.15, 1.32, -0.4), EPS);
  rig.press('grab', 'right', false);
  rig.frame(2);
  const kept = rig.control.layout.panels['a.wrist'];
  near(kept?.pose ?? [], at(0.15, 0.22, 0), EPS);
  assert.deepEqual([kept?.anchor, rig.panel('a.wrist').device], ['left', DEVICE.left]);
  rig.away('right');
  rig.hand('left', turned(0.3, 1, 0.2));           // 左手转过身去
  rig.frame(3);
  near(rig.where('a.wrist'), turned(0.15, 1.22, 0.2), EPS);
  rig.session.stop();
});

test('双手缩放左手上的面板：右手抓着它时左手的握把按住满 0.4 秒(不用指着)，宽度按两手距离变，面板留在手腕上；松开时宽度记进布局', t => {
  const rig = worn(t);
  const right = rig.aim('right', 'a.wrist', 120, 60);
  rig.frame();
  rig.press('grab', 'right', true);
  rig.frame(45);
  rig.press('grab', 'left', true);
  rig.frame(45);
  near([rig.panel('a.wrist').meters], [0.12], EPS);
  rig.hand('right', shifted(LEFT_UP, 2 * (right[3] - LEFT_UP[3]), 2 * (right[7] - LEFT_UP[7]), 2 * (right[11] - LEFT_UP[11])));
  rig.frame(2);
  near([rig.panel('a.wrist').meters], [0.24], EPS);
  near(rig.where('a.wrist'), at(-0.2, 1.3, -0.4), EPS);
  rig.press('grab', 'right', false);
  rig.frame(2);
  assert.deepEqual([rig.control.layout.panels['a.wrist']?.meters, rig.panels.panels[0]?.meters], [0.24, 0.24]);
  rig.session.stop();
});

test('附着的面板自己算位置(attach 选 js)时抓着挪：每帧设绝对位置，不用相对设备的位置', t => {
  const rig = connected(t, { native: false, list: [HUD], settings: DIRECT, layout: pinned('a.hud', { anchor: 'head', pose: at(0, -0.2, -0.6) }) });
  rig.frame(2);
  const hand = rig.aim('right', 'a.hud', 200, 100);
  rig.frame();
  rig.press('grab', 'right', true);
  rig.frame(2);
  for (let i = 1; i <= 10; i++) {
    rig.setHead(at(0.01 * i, 1.6, 0));
    rig.hand('right', shifted(hand, 0, 0.005 * i, 0));
    rig.frame();
  }
  rig.frame(2);
  near(rig.panel('a.hud').pose, at(0, 1.45, -0.6), EPS);   // 随右手上移 0.05 米，头部移动不影响面板位置
  rig.press('grab', 'right', false);
  rig.frame(2);
  near(rig.control.layout.panels['a.hud']?.pose ?? [], at(-0.1, -0.15, -0.6), EPS);   // 头在 (0.1, 1.6, 0)
  assert.deepEqual([rig.args('placeOn').length, rig.panel('a.hud').device], [0, null]);
  rig.session.stop();
});

test('使用 SteamVR 求交与核对求交均仅作用于留在空间中的面板：附着的面板一律用组件算的姿态，不问 SteamVR', t => {
  for (const hit of [{ check: false, native: true }, { check: true, native: false }]) {
    const rig = new Rig(t, { list: [HUD], hit, layout: pinned('a.hud', { anchor: 'head', pose: at(0, -0.2, -0.6) }) });
    rig.prepare = vr => { vr.hit = () => null; };
    rig.session.start();
    rig.frame(3);
    rig.aim('right', 'a.hud', 100, 50);
    rig.frame(3);
    assert.deepEqual([rig.page('a.hud').events.at(-1), rig.args('intersect').length, rig.logs], ['move 100,50', 0, ['steamvr connected']], JSON.stringify(hit));
    rig.session.stop();
    t.mock.restoreAll();
    t.mock.timers.reset();
  }
});

test('悬浮层的键：运行时拼成「应用键:组件 id:组件给的键」', t => {
  const rig = keyboard(t);
  assert.deepEqual(rig.vr.overlays.filter(o => !o.destroyed).map(o => o.key), [DOT.left, DOT.right, layerKey('panel.a.kb')]);
  assert.equal(layerKey('panel.a.kb'), `yanuo.foxpanel:${COMPONENT}:panel.a.kb`);
  assert.equal(recordOf(rig.control.layout, 'a.kb')?.open, true);
  rig.session.stop();
});
