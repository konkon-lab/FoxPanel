// 核心自己的通道(src/main/core-ipc.ts)：收窄页面传来的内容，按次序调用各部分。各部分均为假对象，调用依次记进 calls。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerCoreIpc, type CoreIpcDeps } from '../src/main/core-ipc.ts';
import { readSettings } from '../src/main/settings.ts';
import type { LogEntry } from '../src/shared/public/base.ts';
import type { GraphicsState, Settings, UpdateState, VirtualMicView } from '../src/shared/public/fox.ts';
import { DEFAULT_APP, IPC, PAGE_IPC, type MediaPlan, type PanelPagePlan } from '../src/shared/types.ts';
import { invoke, invokeFrom, ipc, senders, WINDOW } from './comp-helpers.ts';

// 除主窗口以外的三种页面(webContents 的 id)
const PANEL = 2;
const MEDIA = 3;
const CANVAS = 4;
senders.addPanel(PANEL, 'a.clock', ['a.clock', 'a.side'], []);
senders.add(MEDIA, 'media', ['a.voice'], []);
senders.addCanvas(CANVAS, 'a.draw', []);

const MEDIA_PLAN: MediaPlan = { kind: 'media', components: [], remotes: ['osc'] };
const PANEL_PLAN: PanelPagePlan = {
  kind: 'panel', id: 'a.clock', root: { id: 'a.clock', name: 'a.clock', url:'fox://component/a.clock/panel.js', config: {} },
  parts: {}, services: [], remotes: [], skin: null, sound: false, focusable: true, pieced: false,
  size: { width: 400, height: 300 }, preview: false, visible: true,
};
const UPDATE: UpdateState = { state: 'latest' };
const MIC_VIEW: VirtualMicView = { driver: null, mics: [], setup: { running: null, last: null } };
const LOG_LINE: LogEntry = { id: 1, time: 1, source: '', level: 'info', text: 'started' };

interface Rig {
  calls: unknown[][];         // 依次发生的调用：名字、参数
  settings(): Settings;       // 当前的设置
}

// 注册全部通道；over 替换其中几项依赖
function rig(over: Partial<CoreIpcDeps> = {}): Rig {
  const calls: unknown[][] = [];
  const note = (name: string) => (...args: unknown[]): void => { calls.push([name, ...args]); };
  let settings = readSettings({}, path.join(os.tmpdir(), 'foxpanel-core-ipc-none'));
  registerCoreIpc(ipc, {
    config: {
      get value() { return settings; },
      update: patch => {
        settings = { ...settings, ...patch };
        calls.push(['update', patch]);
      },
    },
    senders,
    pageBus: { accepts: (channel): channel is string => channel === 'a.side/x', listen: note('listen') },
    states: { list: reads => Object.fromEntries(['a.clock', 'a.side', 'a.other'].filter(reads).map(id => [id, `state of ${id}`])) },
    hosts: { broadcast: note('broadcast') },
    panels: {
      planOf: page => (page === PANEL ? PANEL_PLAN : null),
      resize: (page, width, height) => {
        calls.push(['resize', page, width, height]);
        return page === PANEL ? { width: 500, height: 200 } : null;
      },
    },
    relay: { tell: note('tell') },
    appBridge: { refresh: note('refresh') },
    updater: {
      state: UPDATE,
      check: () => {
        calls.push(['checkUpdate']);
        return Promise.resolve();
      },
      download: () => {
        calls.push(['downloadUpdate']);
        return Promise.resolve();
      },
      install: note('installUpdate'), configure: note('configure'),
    },
    graphics: null,
    virtualMic: { view: () => MIC_VIEW, act: note('micAct') },
    xr: { restart: note('xrRestart') },
    logs: { list: [LOG_LINE] },
    window: {
      minimize: note('minimize'), toggleMaximize: note('toggleMaximize'), close: note('close'), answerClose: note('answerClose'),
      closeHandledBy: note('closeHandledBy'), applyLook: note('applyLook'), localeChanged: note('localeChanged'),
    },
    pages: { busToPages: note('busToPages'), mediaPlan: () => MEDIA_PLAN, look: () => ({ dark: true, locale: 'ja' }), pushLook: note('pushLook') },
    log: note('log'),
    version: '1.2.3',
    dataDir: 'D:\\data',
    openExternal: url => {
      calls.push(['openExternal', url]);
      return Promise.resolve();
    },
    openPath: dir => {
      calls.push(['openPath', dir]);
      return Promise.resolve('');
    },
    ...over,
  });
  return { calls, settings: () => settings };
}

// 临时的数据文件夹，含子文件夹 sub
function dataFolder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-core-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'sub'));
  return dir;
}

test('总线消息：合格的转给组件进程和其他页面，带发送页面的 id；页面总线不接受的不转交；登记频道交给页面总线', async () => {
  const { calls } = rig();
  await invokeFrom(PANEL, IPC.busSend, 'a.side/x', { n: 1 });
  assert.deepEqual(calls.splice(0), [['broadcast', { t: 'bus', channel: 'a.side/x', data: { n: 1 } }], ['busToPages', 'a.side/x', { n: 1 }, PANEL]]);
  await invokeFrom(PANEL, IPC.busSend, 'a.side/y', { n: 1 });
  await invoke(IPC.busSend, 'core/component-removed', 'a.side');
  assert.deepEqual(calls, []);
  await invokeFrom(PANEL, IPC.busListen, 'a.side/x', true);
  assert.deepEqual(calls, [['listen', PANEL, 'a.side/x', true]]);
});

test('组件的状态：主窗口取得全部，面板页面只取得该页加载的组件的', async () => {
  rig();
  assert.deepEqual(await invoke(IPC.stateList), { 'a.clock': 'state of a.clock', 'a.side': 'state of a.side', 'a.other': 'state of a.other' });
  assert.deepEqual(await invokeFrom(PANEL, IPC.stateList), { 'a.clock': 'state of a.clock', 'a.side': 'state of a.side' });
});

test('页面的计划：媒体页面取得媒体页面的，面板页面取得自己这块面板的；没有计划的页面调用失败', async () => {
  rig();
  assert.equal(await invokeFrom(MEDIA, PAGE_IPC.plan), MEDIA_PLAN);
  assert.equal(await invokeFrom(PANEL, PAGE_IPC.plan), PANEL_PLAN);
  await assert.rejects(invokeFrom(CANVAS, PAGE_IPC.plan), /没有这一页的计划/);
});

test('面板的深色：值未变时不保存、不推送；变化时保存一次后推送外观；不是 true 的值按浅色', async () => {
  const { calls, settings } = rig();
  assert.deepEqual(await invokeFrom(PANEL, PAGE_IPC.look), { dark: true, locale: 'ja' });
  await invokeFrom(PANEL, PAGE_IPC.setDark, false);
  await invokeFrom(PANEL, PAGE_IPC.setDark, 'true');
  assert.deepEqual(calls, []);
  await invokeFrom(PANEL, PAGE_IPC.setDark, true);
  assert.deepEqual(calls.splice(0), [['update', { panels: { dark: true } }], ['pushLook']]);
  assert.deepEqual(settings().panels, { dark: true });
  await invokeFrom(PANEL, PAGE_IPC.setDark, true);
  assert.deepEqual(calls, []);
});

test('面板页面收起自己：以核心记录的面板 id 调用显示方，页面传来的内容不使用', async () => {
  const { calls } = rig();
  await invokeFrom(PANEL, PAGE_IPC.hide, 'a.other');
  assert.deepEqual(calls, [['tell', 'panels', 'open', ['a.clock', false], { component: 'a.clock', where: 'panel' }]]);
});

test('面板页面改宽高：返回实际的宽高；不是面板页面时失败', async () => {
  const { calls } = rig();
  assert.deepEqual(await invokeFrom(PANEL, PAGE_IPC.resize, 500, 200), { width: 500, height: 200 });
  assert.deepEqual(calls, [['resize', PANEL, 500, 200]]);
  rig({ panels: { planOf: () => null, resize: () => null } });
  await assert.rejects(invokeFrom(PANEL, PAGE_IPC.resize, 500, 200), /该页面不是面板页面/);
});

test('初始数据：当前的设置、程序版本、数据文件夹', async () => {
  const { settings } = rig();
  assert.deepEqual(await invoke(IPC.init), { settings: settings(), version: '1.2.3', dataDir: 'D:\\data' });
});

test('界面语言：不认识的值不处理；依次保存、更新应用信息、推送外观、更新托盘菜单', async () => {
  const { calls, settings } = rig();
  for (const lang of ['fr', 5, undefined]) await invoke(IPC.language, lang);
  assert.deepEqual(calls, []);
  await invoke(IPC.language, 'ja');
  assert.deepEqual(calls, [['update', { language: 'ja' }], ['refresh'], ['pushLook'], ['localeChanged']]);
  assert.equal(settings().language, 'ja');
});

test('应用设置：改动合并并收窄后保存；主题或缩放变化时才更新外观；更新程序取得新的设置', async () => {
  const { calls } = rig();
  await invoke(IPC.setApp, { closeAction: 'tray', admin: 'yes', other: 1 });
  const tray = { ...DEFAULT_APP, closeAction: 'tray' };
  assert.deepEqual(calls.splice(0), [['update', { app: tray }], ['configure', tray]]);
  await invoke(IPC.setApp, { zoom: 9 });
  assert.deepEqual(calls.splice(0), [['update', { app: { ...tray, zoom: 1.5 } }], ['applyLook'], ['configure', { ...tray, zoom: 1.5 }]]);
  await invoke(IPC.setApp, { theme: 'dark' });
  assert.deepEqual(calls.splice(0).map(c => c[0]), ['update', 'applyLook', 'configure']);
  await invoke(IPC.setApp, 'x');
  assert.deepEqual(calls.map(c => c[0]), ['update', 'configure']);
});

test('窗口控制：最小化、最大化、关闭；关闭询问的回答只接受 tray 和 quit；关闭询问由发来登记的页面显示', async () => {
  const { calls } = rig();
  await invoke(IPC.winMinimize);
  await invoke(IPC.winMaximize);
  await invoke(IPC.winClose);
  for (const answer of ['ask', '', undefined, 'tray', 'quit']) await invoke(IPC.closeAnswer, answer);
  await invoke(IPC.closeHandler);
  assert.deepEqual(calls, [['minimize'], ['toggleMaximize'], ['close'], ['answerClose', 'tray'], ['answerClose', 'quit'], ['closeHandledBy', WINDOW]]);
});

test('显卡：读取设备和选择；没有显卡模块时给出当前的选择和空的设备列表', async () => {
  rig();
  assert.deepEqual(await invoke(IPC.graphics), { adapters: [], selected: DEFAULT_APP.gpu, applied: 'system', preferred: '', error: '' });
  const state: GraphicsState = { adapters: [{ id: 'x', name: 'X' }], selected: 'x', applied: 'x', preferred: 'x', error: '' };
  rig({ graphics: { read: () => state } });
  assert.equal(await invoke(IPC.graphics), state);
});

test('虚拟麦克风、更新、VR 运行时：读取情况和操作交给对应的部分', async () => {
  const { calls } = rig();
  assert.equal(await invoke(IPC.virtualMic), MIC_VIEW);
  assert.equal(await invoke(IPC.updateState), UPDATE);
  await invoke(IPC.virtualMicAct, { action: 'install' });
  await invoke(IPC.updateCheck);
  await invoke(IPC.updateDownload);
  await invoke(IPC.updateInstall);
  await invoke(IPC.xrRestart);
  assert.deepEqual(calls, [['micAct', { action: 'install' }], ['checkUpdate'], ['downloadUpdate'], ['installUpdate'], ['xrRestart']]);
});

test('打开网址：只放行 http 和 https', async () => {
  const { calls } = rig();
  for (const url of ['file:///C:/Windows', 'javascript:alert(1)', 'fox://host/', 5, 'https://example.com/a', 'http://example.com/']) await invoke(IPC.openExternal, url);
  assert.deepEqual(calls, [['openExternal', 'https://example.com/a'], ['openExternal', 'http://example.com/']]);
});

test('页面写日志：来源须为组件 id，内容须为文字，最长 2000 个字符，不认识的级别按 info；读取全部日志', async () => {
  const { calls } = rig();
  await invoke(IPC.logWrite, 'a.side', 'x'.repeat(2001), 'warn');
  await invoke(IPC.logWrite, 'a.side', 'y', 'fatal');
  await invoke(IPC.logWrite, 'a.side', 5, 'info');
  await invoke(IPC.logWrite, 'not an id', 'z', 'info');
  assert.deepEqual(calls, [['log', 'x'.repeat(2000), 'warn', 'a.side'], ['log', 'y', 'info', 'a.side']]);
  assert.deepEqual(await invoke(IPC.logList), [LOG_LINE]);
});

test('数据文件夹：列出、新建、打开子文件夹；越出数据文件夹的路径不处理', async t => {
  const dataDir = dataFolder(t);
  const { calls } = rig({ dataDir });
  assert.deepEqual(await invoke(IPC.dirList, ''), { ok: true, rel: '', dirs: ['sub'] });
  assert.deepEqual(await invoke(IPC.dirMake, 'sub', 'new'), { ok: true });
  assert.ok(fs.existsSync(path.join(dataDir, 'sub', 'new')));
  const outside = { ok: false, error: '路径不在数据文件夹里' };
  assert.deepEqual(await invoke(IPC.dirList, '..'), outside);
  assert.deepEqual(await invoke(IPC.dirMake, '..', 'new'), outside);
  await invoke(IPC.openDataDir, '../..');
  assert.deepEqual(calls, []);
  await invoke(IPC.openDataDir, 'sub');
  await invoke(IPC.openDataDir, '');
  assert.deepEqual(calls, [['openPath', path.join(dataDir, 'sub')], ['openPath', dataDir]]);
});
