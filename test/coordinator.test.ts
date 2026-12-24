// 核心各部分之间的协调(src/main/coordinator.ts)：组件在内存里由清单直接得出，各部分均为假对象，调用依次记进 calls。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { Active } from '../src/main/components/active.ts';
import type { HostsComponent } from '../src/main/components/hosts.ts';
import { Coordinator, type CoordinatorDeps } from '../src/main/coordinator.ts';
import { readSettings } from '../src/main/settings.ts';
import type { StatusItem } from '../src/shared/public/base.ts';
import type { Settings } from '../src/shared/public/fox.ts';
import { IPC, PAGE_IPC } from '../src/shared/types.ts';
import { FakeContents } from './fake-contents.ts';
import { EMPTY, installed } from './store-views.ts';

const WINDOW = 1;   // 主窗口的 webContents 的 id
const MEDIA = 9;    // 媒体页面的

const CLOCK = installed('a.clock', { panel: { page: 'panel.js', width: 480, height: 200, slots: { corner: {} } } });
const BADGE = installed('a.badge', { page: 'page.js', slot: 'corner' });
const VOICE = installed('a.voice', { media: 'media.js', requires: { osc: {} } });
const OSC = installed('a.osc', { main: 'main.js', provides: { osc: {} } });
const LOADED = [CLOCK, BADGE, VOICE, OSC];

interface Rig {
  coordinator: Coordinator;
  calls: unknown[][];                              // 依次发生的调用：名字、参数
  settings: Settings;
  state: { stopped: boolean; media: boolean; window: boolean; system: string };   // 已进入退出流程；媒体页面、主窗口在不在；系统的界面语言
  secrets: ((list: HostsComponent[]) => void)[];   // 等待解密的 mainComponents()，调用后完成
}

function rig(over: Partial<CoordinatorDeps> = {}): Rig {
  const calls: unknown[][] = [];
  const note = (name: string) => (...args: unknown[]): void => { calls.push([name, ...args]); };
  const settings = readSettings({ language: 'en' }, path.join(os.tmpdir(), 'foxpanel-coordinator-none'));
  const state: Rig['state'] = { stopped: false, media: true, window: true, system: 'ko-KR' };
  const secrets: Rig['secrets'] = [];
  const coordinator = new Coordinator({
    config: { value: settings },
    components: {
      active: new Active(LOADED, { ...EMPTY, order: LOADED.map(c => c.manifest.id) }),
      mainComponents: () => new Promise(resolve => { secrets.push(resolve); }),
    },
    senders: { add: note('add'), addPanel: note('addPanel'), addCanvas: note('addCanvas'), remove: note('remove') },
    pageBus: { deliver: note('deliver'), drop: note('bus.drop') },
    relay: { sync: note('relay.sync'), forgetPage: note('relay.forget') },
    panels: { sync: note('panels.sync'), sendAll: note('sendAll') },
    hosts: { load: note('load') },
    xr: { fragments: note('fragments'), halted: false },
    appBridge: { refresh: note('refresh') },
    status: { items: new Map() },
    window: { get webContents() { return state.window ? { id: WINDOW } : null; }, send: note('window.send') },
    media: { get webContents() { return state.media ? { id: MEDIA, send: note('media.send') } : null; }, sync: note('media.sync') },
    usage: () => ({ cpu: 3, mem: 40 }),
    systemLocale: () => state.system,
    stopped: () => state.stopped,
    ...over,
  });
  return { coordinator, calls, settings, state, secrets };
}

const settled = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });

test('界面语言：设置里选定的，跟随系统时按系统语言选择', () => {
  const { coordinator, settings, state } = rig();
  assert.equal(coordinator.locale(), 'en');
  settings.language = 'system';
  assert.equal(coordinator.locale(), 'ko');
  state.system = 'fr-FR';
  assert.equal(coordinator.locale(), 'en');
});

test('外观：与页面当前持有的相同时不发送；深色或界面语言变化时发给全部面板页面和媒体页面各一次，没有媒体页面时只发面板页面', () => {
  const { coordinator, calls, settings, state } = rig();
  assert.deepEqual(coordinator.look(), { dark: false, locale: 'en' });
  coordinator.pushLook();
  assert.deepEqual(calls, []);
  settings.panels = { dark: true };
  coordinator.pushLook();
  coordinator.pushLook();
  const dark = { dark: true, locale: 'en' };
  assert.deepEqual(calls.splice(0), [['sendAll', PAGE_IPC.lookEvent, dark], ['media.send', PAGE_IPC.lookEvent, dark]]);
  state.media = false;
  settings.language = 'ja';
  coordinator.pushLook();
  assert.deepEqual(calls, [['sendAll', PAGE_IPC.lookEvent, { dark: true, locale: 'ja' }]]);
});

test('总线消息发给页面：登记了频道的页面和主窗口；主窗口发出的不回发给主窗口', () => {
  const { coordinator, calls } = rig();
  coordinator.busToPages('a.voice/x', 1);
  coordinator.busToPages('a.voice/x', 2, 7);
  coordinator.busToPages('a.voice/x', 3, WINDOW);
  assert.deepEqual(calls, [
    ['deliver', 'a.voice/x', 1, undefined], ['window.send', IPC.busEvent, 'a.voice/x', 1],
    ['deliver', 'a.voice/x', 2, 7], ['window.send', IPC.busEvent, 'a.voice/x', 2],
    ['deliver', 'a.voice/x', 3, WINDOW],
  ]);
});

test('面板目录和计划按面板 id 对应；媒体页面的计划包含写了 media 入口的组件和它们的远程服务', () => {
  const { coordinator } = rig();
  const specs = coordinator.panelSpecs();
  assert.deepEqual(specs.map(s => [s.info.id, s.plan.id, Object.entries(s.plan.parts).map(([slot, list]) => [slot, list.map(c => c.id)])]),
    [['a.clock', 'a.clock', [['corner', ['a.badge']]]]]);
  const media = coordinator.mediaPlan();
  assert.deepEqual([media.components.map(c => c.id), media.remotes], [['a.voice'], ['osc']]);
});

test('登记页面：主窗口不带组件 id，媒体页面、面板页面、画布页面各带其加载的组件 id 和远程服务；计划变化时以新的计划重新登记', () => {
  const { coordinator, calls } = rig();
  const plan = coordinator.panelSpecs()[0]?.plan ?? assert.fail('没有面板');
  coordinator.adopt(1, { kind: 'window' });
  coordinator.adopt(2, coordinator.mediaPlan());
  coordinator.adopt(3, plan);
  coordinator.adopt(3, { ...plan, parts: {}, remotes: ['keyboard'] });
  coordinator.adopt(4, { kind: 'canvas', id: 'a.osc', component: { id: 'a.osc', name: 'a.osc', url: 'fox://component/a.osc/canvas.js', config: {} }, remotes: ['osc'] });
  assert.deepEqual(calls, [
    ['add', 1, 'window'], ['add', 2, 'media', ['a.voice'], ['osc']],
    ['addPanel', 3, 'a.clock', ['a.clock', 'a.badge'], []], ['addPanel', 3, 'a.clock', ['a.clock'], ['keyboard']],
    ['addCanvas', 4, 'a.osc', ['osc']],
  ]);
});

test('主窗口和媒体页面的窗口建好时登记并加上页面限制；重新加载时清除总线频道和远程服务的订阅；销毁时另行注销', () => {
  const { coordinator, calls } = rig();
  for (const [wc, kind] of [[new FakeContents(WINDOW), 'window'], [new FakeContents(MEDIA), 'media']] as const) {
    coordinator.opened(wc, kind);
    assert.deepEqual(calls.splice(0), [kind === 'window' ? ['add', WINDOW, 'window'] : ['add', MEDIA, 'media', ['a.voice'], ['osc']]]);
    assert.equal(wc.fire('will-navigate', 'https://example.com/'), true);
    assert.deepEqual(wc.openHandler?.(), { action: 'deny' });
    wc.startNavigation(true, false);
    assert.deepEqual(calls.splice(0), [['bus.drop', wc.id], ['relay.forget', wc.id]]);
    wc.fire('destroyed');
    assert.deepEqual(calls.splice(0), [['remove', wc.id], ['bus.drop', wc.id], ['relay.forget', wc.id]]);
  }
});

test('组件变化：媒体页面以新计划登记并随即更新，然后依次更新面板页面、远程服务、VR 运行时的动作声明、应用信息，解密之后加载组件进程', async () => {
  const { coordinator, calls, secrets } = rig();
  coordinator.componentsChanged();
  assert.deepEqual(calls.map(c => c[0]), ['add', 'media.sync', 'panels.sync', 'relay.sync', 'fragments', 'refresh']);
  assert.deepEqual(calls.slice(0, 3), [
    ['add', MEDIA, 'media', ['a.voice'], ['osc']], ['media.sync', coordinator.mediaPlan()], ['panels.sync', coordinator.panelSpecs()],
  ]);
  calls.length = 0;
  secrets[0]?.([]);
  await settled();
  assert.deepEqual(calls, [['load', []]]);
});

test('加载媒体页面：窗口不在时不登记，由窗口建好时登记；进入退出流程后不打开', () => {
  const { coordinator, calls, state } = rig();
  state.media = false;
  coordinator.loadMedia();
  assert.deepEqual(calls.splice(0), [['media.sync', coordinator.mediaPlan()]]);
  state.stopped = true;
  coordinator.loadMedia();
  assert.deepEqual(calls, []);
});

test('加载组件进程：等待解密期间再次调用时只有最后一次生效；进入退出流程后不加载', async () => {
  const { coordinator, calls, secrets, state } = rig();
  const list: HostsComponent[] = [{ id: 'a.osc', file: 'main.js', mtime: 1, group: '', requires: {}, config: {}, exposed: {} }];
  void coordinator.loadHost();
  void coordinator.loadHost();
  secrets[0]?.([]);
  await settled();
  assert.deepEqual(calls, []);
  secrets[1]?.(list);
  await settled();
  assert.deepEqual(calls.splice(0), [['load', list]]);
  void coordinator.loadHost();
  state.stopped = true;
  secrets[2]?.(list);
  await settled();
  assert.deepEqual(calls, []);
});

test('状态栏：在用的组件上报的项按组件顺序列出，不在用的不列；带 CPU、内存和 VR 运行时是否停下', () => {
  const item = (label: string): StatusItem => ({ led: 'ok', label });
  const { coordinator, calls } = rig({
    status: { items: new Map([['a.osc', item('osc')], ['a.gone', item('gone')], ['a.voice', item('voice')]]) },
    xr: { fragments: () => undefined, halted: true },
  });
  coordinator.sendStats();
  assert.deepEqual(calls, [['window.send', IPC.statsEvent, {
    cpu: 3, mem: 40, items: [{ id: 'a.voice', item: item('voice') }, { id: 'a.osc', item: item('osc') }], vrStopped: true,
  }]]);
});
