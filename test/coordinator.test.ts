// 核心各部分之间的协调(src/main/coordinator.ts)：组件在内存里由清单直接得出，各部分均为假对象，调用依次记进 calls。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { Active } from '../src/main/components/active.ts';
import type { HostsComponent } from '../src/main/components/hosts.ts';
import { Coordinator, type CoordinatorDeps } from '../src/main/coordinator.ts';
import { readSettings } from '../src/main/settings.ts';
import { IPC, PAGE_IPC, type Settings, type StatusItem } from '../src/shared/types.ts';
import { EMPTY, installed } from './store-views.ts';

const WINDOW = 1;   // 主窗口的 webContents 的 id

const CLOCK = installed('a.clock', { panel: { page: 'panel.js', width: 480, height: 200, slots: { corner: {} } } });
const BADGE = installed('a.badge', { page: 'page.js', slot: 'corner' });
const VOICE = installed('a.voice', { media: 'media.js', requires: { osc: {} } });
const OSC = installed('a.osc', { main: 'main.js', provides: ['osc'] });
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
    senders: { loadMedia: note('loadMedia') },
    pageBus: { deliver: note('deliver') },
    relay: { sync: note('relay.sync') },
    panels: { sync: note('panels.sync'), sendAll: note('sendAll') },
    hosts: { load: note('load') },
    xr: { fragments: note('fragments'), halted: false },
    appBridge: { refresh: note('refresh') },
    status: { items: new Map() },
    window: { get webContents() { return state.window ? { id: WINDOW } : null; }, send: note('window.send') },
    media: { get webContents() { return state.media ? { send: note('media.send') } : null; }, sync: note('media.sync') },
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

test('组件变化：依次更新媒体页面的登记、面板页面、远程服务、VR 运行时的动作声明、应用信息，最后加载组件进程和媒体页面', async () => {
  const { coordinator, calls, secrets } = rig();
  coordinator.componentsChanged();
  assert.deepEqual(calls.map(c => c[0]), ['loadMedia', 'panels.sync', 'relay.sync', 'fragments', 'refresh']);
  assert.deepEqual(calls[0], ['loadMedia', ['a.voice'], ['osc']]);
  assert.deepEqual(calls[1], ['panels.sync', coordinator.panelSpecs()]);
  calls.length = 0;
  secrets[0]?.([]);
  await settled();
  assert.deepEqual(calls, [['load', []], ['media.sync', coordinator.mediaPlan()]]);
});

test('加载组件进程：等待解密期间再次调用时只有最后一次生效；进入退出流程后不加载', async () => {
  const { coordinator, calls, secrets, state } = rig();
  const list: HostsComponent[] = [{ id: 'a.osc', file: 'main.js', mtime: 1, group: '', config: {}, exposed: {} }];
  void coordinator.loadHost();
  void coordinator.loadHost();
  secrets[0]?.([]);
  await settled();
  assert.deepEqual(calls, []);
  secrets[1]?.(list);
  await settled();
  assert.deepEqual(calls.splice(0).map(c => c[0]), ['load', 'media.sync']);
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
