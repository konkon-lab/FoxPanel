import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCore, type Core } from '../src/main/core.ts';
import { Diagnostics } from '../src/main/diagnostics.ts';
import type { IpcEvent, IpcHandler } from '../src/main/ipc.ts';
import type { Platform } from '../src/main/platform.ts';
import type { SenderInfo, Senders } from '../src/main/senders.ts';
import type { ToRuntime } from '../src/shared/xr-thread.ts';
import { FakeProcess, writeComponent } from './comp-helpers.ts';
import { FakeContents } from './fake-contents.ts';
import { FakeWindow } from './fake-page-window.ts';
import { ManualClock } from './manual-clock.ts';
import { APP } from './sdk-fixture.ts';
import { noBackend } from './virtual-mic-helpers.ts';

export const WINDOW = 1;   // 主窗口的 webContents 的 id
export const MEDIA = 2;    // 媒体页面的 webContents 的 id
const PANEL_ID = 10;       // 第一个面板页面的 webContents 的 id，之后的依次加 1

// 预装的组件：一块面板、生效的显示方、有媒体页面代码的组件、提供服务 svc 的主进程组件
export const BOARD = 'a.board';
export const DISPLAY = 'a.display';
export const VOICE = 'a.voice';
export const SVC = 'a.svc';

export interface CoreRig {
  core: Core;
  clock: ManualClock;
  trail: string[];                 // 各项系统能力被调用的先后
  toWindow: unknown[][];           // 发给主窗口的消息：[通道, 参数…]
  toMedia: unknown[][];            // 发给媒体页面的消息
  toPages: unknown[][];            // 按 webContents 的 id 发给页面的消息：[页面, 通道, 参数…]
  processes: FakeProcess[];        // 启动过的组件进程
  panels: FakeWindow[];            // 打开过的面板窗口
  toRuntime: ToRuntime[];          // 发给 VR 运行时线程的消息
  contents: Record<'window' | 'media', FakeContents>;
  dist: string;                    // 打包产物的目录
  data: string;                    // 数据文件夹
  start(): Promise<void>;          // 启动核心，等待组件进程启动
  exitRuntime(): void;             // VR 运行时的线程退出
  info(page: number): SenderInfo | undefined;   // 页面登记的内容
  invoke(page: number, channel: string, ...args: unknown[]): unknown;   // 以页面 page 的身份调用一个通道
}

export const settled = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });

// 以假的系统能力创建的核心；config 是启动前写入配置文件的设置，over 替换其中的几项能力
export function coreRig(t: TestContext, config: Record<string, unknown> = {}, over: Partial<Platform> = {}): CoreRig {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-core-'));
  const [app, dist, data] = ['app', 'dist', 'data'].map(name => path.join(root, name)) as [string, string, string];
  for (const dir of [app, dist, data]) fs.mkdirSync(dir);
  const pre = path.join(dist, 'components');
  writeComponent(pre, BOARD, { page: undefined, panel: { page: 'panel.js', width: 480, height: 200 } });
  fs.writeFileSync(path.join(pre, BOARD, 'panel.js'), '');
  writeComponent(pre, DISPLAY, { page: undefined, main: 'main.js', provides: { panels: {} } });
  writeComponent(pre, VOICE, { page: undefined, media: 'media.js', requires: { svc: {} } });
  fs.writeFileSync(path.join(pre, VOICE, 'media.js'), '');
  writeComponent(pre, SVC, { page: undefined, main: 'main.js', provides: { svc: {} } });
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify([BOARD, DISPLAY, VOICE, SVC]));
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ settings: config }));

  const trail: string[] = [];
  const clock = new ManualClock();
  const handlers = new Map<string, IpcHandler>();
  const [toWindow, toMedia, toPages]: [unknown[][], unknown[][], unknown[][]] = [[], [], []];
  const processes: FakeProcess[] = [];
  const panels: FakeWindow[] = [];
  const toRuntime: ToRuntime[] = [];
  const contents = { window: new FakeContents(WINDOW), media: new FakeContents(MEDIA) };
  const runtime = new EventEmitter();
  let senders: Senders | null = null;
  const note = (name: string) => (): void => { trail.push(name); };
  const unexpected = (): never => assert.fail('不应调用');

  const platform: Platform = {
    paths: { app, dist, data, resources: path.join(root, 'resources'), exe: 'FoxPanel.exe' },
    version: APP, packaged: false, pid: 99, env: {},
    systemLocale: () => 'ja-JP',
    uptime: () => 1234.5,
    usage: () => ({ cpu: 3, mem: 40 }),
    clock, monotonic: () => 0,
    ipcMain: {
      handle: (channel, fn) => { handlers.set(channel, fn); },
      on: (channel, fn) => { handlers.set(channel, fn); },
    },
    createWindow: deps => {
      let open = false;
      return {
        get webContents() { return open ? contents.window : null; },
        send: (...message) => {
          if (open) toWindow.push(message);
        },
        open: () => {
          trail.push(`window.open(${handlers.size > 0 ? 'ipc' : 'no ipc'})`);
          open = true;
          deps.opened(contents.window);
        },
        stop: () => {
          trail.push('window.stop');
          open = false;
        },
        followTheme: note('window.followTheme'), show: note('window.show'), minimize: unexpected, toggleMaximize: unexpected, close: unexpected,
        answerClose: unexpected, closeHandledBy: unexpected, applyLook: note('window.applyLook'), localeChanged: note('window.localeChanged'),
      };
    },
    createMedia: opened => {
      let open = false;
      return {
        get webContents() { return open ? { id: MEDIA, send: (...message: unknown[]) => { toMedia.push(message); } } : null; },
        sync: plan => {
          trail.push(`media.sync(${plan.components.map(c => c.id).join()})`);
          if (!open) opened(contents.media);
          open = true;
        },
        stop: note('media.stop'),
      };
    },
    createPanelWindow: (spec, title, events) => {
      trail.push(`panel(${spec.id}, ${title})`);
      const w = new FakeWindow(PANEL_ID + panels.length, spec, events);
      panels.push(w);
      return w;
    },
    sendTo: (...message) => { toPages.push(message); },
    limitPermissions: s => {
      trail.push('limitPermissions');
      senders = s;
    },
    serveFiles: note('serveFiles'),
    hostLibs: { cordis: 'file:///cordis.js' },
    forkHost: (_file, { name, env }) => {
      const p = new FakeProcess();
      p.name = name;
      p.env = env;
      trail.push('forkHost');
      processes.push(p);
      return p;
    },
    forkYarn: unexpected,
    spawnXr: () => {
      trail.push('spawnXr');
      return {
        worker: Object.assign(runtime, { terminate: () => Promise.resolve(0) }),
        port: { postMessage: m => { toRuntime.push(m); }, on: () => undefined, close: () => undefined },
      };
    },
    processCreated: () => '1',
    cipher: { encrypt: text => Promise.resolve(text), decrypt: stored => Promise.resolve(stored) },
    clipboard: { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() },
    pickPaths: unexpected, openPath: unexpected, openExternal: unexpected, verifyUser: unexpected,
    handles: { openProcess: () => 1n, duplicate: () => 2n, closeHandle: () => undefined },
    graphics: { list: () => ({ adapters: [], preferred: '', error: '' }), commandLine: { appendSwitch: () => undefined, removeSwitch: () => undefined } },
    micBackend: noBackend,
    updateSource: () => Object.assign(new EventEmitter(), {
      logger: null, autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false,
      checkForUpdates: unexpected, downloadUpdate: unexpected, quitAndInstall: unexpected,
    }),
    ...over,
  };

  const core = createCore(platform);
  t.after(async () => {
    const stopping = core.stop();
    for (const p of processes) p.emit('exit', 0);
    await settled();
    runtime.emit('exit', 0);
    await stopping;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    core, clock, trail, toWindow, toMedia, toPages, processes, panels, toRuntime, contents, dist, data,
    start: async () => {
      core.start(new Diagnostics(path.join(data, 'diagnostics.json'), platform.version, text => assert.fail(text), clock.now));
      await settled();
    },
    exitRuntime: () => { runtime.emit('exit', 0); },
    info: page => senders?.get(page),
    invoke: (page, channel, ...args) => {
      const frame = {};
      const e: IpcEvent = { sender: { id: page, mainFrame: frame }, senderFrame: frame };
      return (handlers.get(channel) ?? assert.fail(`没有注册 ${channel}`))(e, ...args);
    },
  };
}
