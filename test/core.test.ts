// 核心的装配(src/main/core.ts)：以假的系统能力创建，检查启动和停止的次序、各部分之间的连接。组件由临时文件夹里的预装组件扫描得出。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { STATS_MS, UPDATE_DELAY_MS } from '../src/main/core.ts';
import { PANELS_ENV } from '../src/main/dev.ts';
import type { ToProcess } from '../src/shared/host-protocol.ts';
import type { ComponentList } from '../src/shared/public/components.ts';
import { IPC, PAGE_IPC } from '../src/shared/types.ts';
import { writeComponent, type FakeProcess } from './comp-helpers.ts';
import { BOARD, coreRig, DISPLAY, MEDIA, settled, SVC, VOICE, WINDOW, type CoreRig } from './core-rig.ts';
import { APP } from './sdk-fixture.ts';

const PANEL = 10;   // 第一个面板页面的 webContents 的 id

const processOf = (r: CoreRig): FakeProcess => r.processes[0] ?? assert.fail('没有组件进程');
// 发给组件进程的一种消息
const posted = <T extends ToProcess['t']>(r: CoreRig, t: T): Extract<ToProcess, { t: T }>[] => (
  (processOf(r).sent as ToProcess[]).filter((m): m is Extract<ToProcess, { t: T }> => m.t === t)
);
const say = (r: CoreRig, m: Record<string, unknown>): void => { processOf(r).emit('message', m); };
const openBoard = (r: CoreRig): void => say(r, { t: 'pnOpen', component: DISPLAY, id: BOARD, mode: 'window' });
// 主窗口收到的一个通道的消息的内容
const inWindow = (r: CoreRig, channel: string): unknown[] => r.toWindow.filter(m => m[0] === channel).map(m => m[1]);

test('创建：读取设置并选定显卡，不创建窗口和进程；启动之前显示主窗口不起作用，停止立即完成', async t => {
  const switches: string[] = [];
  const r = coreRig(t, { language: 'ko', app: { gpu: 'high-performance' } }, {
    graphics: { list: () => ({ adapters: [], preferred: '', error: '' }), commandLine: { appendSwitch: name => { switches.push(name); }, removeSwitch: () => undefined } },
  });
  assert.equal(r.core.config.value.language, 'ko');
  assert.deepEqual(switches, ['force_high_performance_gpu']);
  r.core.show();
  await r.core.stop();
  assert.deepEqual([r.trail, r.core.knows(WINDOW)], [[], false]);
});

test('启动：会话的限制、fox:// 和各通道在打开主窗口和媒体页面之前就绪，组件解密之后才启动组件进程；窗口登记成对应的页面', async t => {
  const r = coreRig(t);
  await r.start();
  assert.deepEqual(r.trail, ['window.followTheme', 'limitPermissions', 'serveFiles', 'window.open(ipc)', `media.sync(${VOICE})`, 'forkHost']);
  assert.deepEqual(r.info(WINDOW), { kind: 'window' });
  assert.deepEqual(r.info(MEDIA), { kind: 'media', ids: new Set([VOICE]), remotes: new Set(['svc']) });
  assert.deepEqual([r.core.knows(WINDOW), r.core.knows(MEDIA), r.core.knows(PANEL)], [true, true, false]);
  r.core.show();
  assert.equal(r.trail.at(-1), 'window.show');
});

test('组件进程启动时依次收到应用信息、面板目录、虚拟麦克风的状态、已有的日志行，然后加载主进程组件；此后的日志行发给主窗口和组件进程', async t => {
  const r = coreRig(t);
  await r.start();
  const { sent } = processOf(r);
  assert.deepEqual((sent as ToProcess[]).map(m => m.t), ['info', 'pnList', 'vmState', 'logs', 'load']);
  const [{ info } = assert.fail()] = posted(r, 'info');
  assert.deepEqual([info.version, info.packaged, info.locale, info.runtime], [APP, false, 'ja', { startupMs: 1235, gpuVendor: null }]);
  assert.deepEqual(info.components.map(c => [c.id, c.serves]), [[BOARD, []], [DISPLAY, ['panels']], [VOICE, []], [SVC, ['svc']]]);
  assert.deepEqual(posted(r, 'pnList')[0]?.panels.map(p => p.id), [BOARD]);
  assert.deepEqual(posted(r, 'load')[0]?.components.map(c => c.id), [DISPLAY, SVC]);
  const started = posted(r, 'logs')[0]?.lines.map(l => [l.source, l.text]) ?? [];
  assert.deepEqual(started.slice(0, 4), [
    ['', 'graphics: high-performance'], ['', 'loaded 4 components'], [DISPLAY, 'service panels started'], [SVC, 'service svc started'],
  ]);
  r.core.log('later', 'warn', SVC);
  assert.equal(posted(r, 'logs').length, 1);
  r.clock.advance(300);
  for (const lines of [posted(r, 'logs').at(-1)?.lines, inWindow(r, IPC.logEvent).at(-1)]) {
    assert.deepEqual((lines as { text: string }[]).at(-1)?.text, 'later');
  }
});

test('面板页面：生效的显示方打开时按界面语言起标题，登记它加载的组件；页面出错时列表里标在这块面板上；窗口关闭后注销', async t => {
  const r = coreRig(t);
  await r.start();
  say(r, { t: 'pnOpen', component: SVC, id: BOARD, mode: 'window' });
  assert.equal(r.panels.length, 0);
  openBoard(r);
  assert.equal(r.trail.at(-1), `panel(${BOARD}, ${BOARD})`);
  assert.deepEqual(r.info(PANEL), { kind: 'panel', panel: BOARD, ids: new Set([BOARD]), remotes: new Set() });
  r.panels[0]?.events.failed('broken');
  r.clock.advance(0);
  const list = inWindow(r, IPC.compListEvent).at(-1) as ComponentList;
  assert.match(list.rows.find(c => c.id === BOARD)?.error ?? '', /broken/);
  r.panels[0]?.events.closed();
  assert.equal(r.info(PANEL), undefined);
});

test('远程服务：状态和生效的提供方按页面的登记发给订阅了的页面', async t => {
  const r = coreRig(t);
  await r.start();
  say(r, { t: 'rvServe', component: SVC, name: 'svc' });
  say(r, { t: 'rvState', component: SVC, name: 'svc', state: { on: true } });
  await r.invoke(MEDIA, IPC.relayUse, 'svc', true);
  assert.deepEqual(r.toPages, [[MEDIA, IPC.relayEvent, 'svc', { on: true }, SVC]]);
});

test('总线和组件状态：组件进程发出的总线消息发给主窗口，页面发出的发给组件进程；组件的状态发给读得到它的页面', async t => {
  const r = coreRig(t);
  await r.start();
  say(r, { t: 'bus', channel: `${SVC}/x`, data: 1 });
  assert.deepEqual(r.toWindow.at(-1), [IPC.busEvent, `${SVC}/x`, 1]);
  await r.invoke(WINDOW, IPC.busSend, `${SVC}/y`, 2);
  assert.deepEqual(posted(r, 'bus').at(-1), { t: 'bus', channel: `${SVC}/y`, data: 2 });
  say(r, { t: 'state', component: SVC, value: { n: 1 } });
  assert.deepEqual(r.toPages, [[WINDOW, IPC.stateEvent, SVC, { n: 1 }]]);
});

test('更换界面语言：写入配置文件，新的设置发给主窗口，外观发给媒体页面和面板页面，应用信息发给组件进程，托盘菜单随之更换', async t => {
  const r = coreRig(t);
  await r.start();
  openBoard(r);
  await r.invoke(WINDOW, IPC.language, 'ko');
  assert.equal((JSON.parse(fs.readFileSync(path.join(r.data, 'config.json'), 'utf8')) as { settings: { language: string } }).settings.language, 'ko');
  assert.deepEqual(inWindow(r, IPC.settingsEvent).map(s => (s as { language: string }).language), ['ko']);
  const look = [PAGE_IPC.lookEvent, { dark: false, locale: 'ko' }];
  assert.deepEqual([r.toMedia, r.panels[0]?.sent.filter(m => m[0] === PAGE_IPC.lookEvent)], [[look], [look]]);
  assert.equal(posted(r, 'info').at(-1)?.info.locale, 'ko');
  assert.equal(r.trail.at(-1), 'window.localeChanged');
});

test('停用一个组件：面板目录、应用信息和媒体页面随之更新，组件进程按新的列表加载', async t => {
  const r = coreRig(t);
  await r.start();
  await r.invoke(WINDOW, IPC.compSet, { kind: 'on', id: SVC, on: false });
  await settled();
  assert.deepEqual(posted(r, 'apply').at(-1)?.components.map(c => c.id), [DISPLAY]);
  assert.equal(posted(r, 'info').at(-1)?.info.components.find(c => c.id === SVC)?.on, false);
  // 依赖它的媒体页面组件不再在用
  assert.equal(r.trail.at(-1), 'media.sync()');
});

test('定时：每隔 STATS_MS 发送状态栏的数据；启动后过 UPDATE_DELAY_MS 检查一次更新，设置关闭时不检查；停止后均不再进行', async t => {
  const r = coreRig(t);
  await r.start();
  r.clock.advance(STATS_MS * 2);
  assert.deepEqual(inWindow(r, IPC.statsEvent), Array.from({ length: 2 }, () => ({ cpu: 3, mem: 40, items: [], vrStopped: false })));
  assert.deepEqual(inWindow(r, IPC.updateEvent), []);
  r.clock.advance(UPDATE_DELAY_MS);
  assert.deepEqual(inWindow(r, IPC.updateEvent), [{ state: 'dev' }]);

  const off = coreRig(t, { app: { autoCheck: false } });
  await off.start();
  off.clock.advance(UPDATE_DELAY_MS);
  assert.deepEqual(inWindow(off, IPC.updateEvent), []);
  const stopping = off.core.stop();
  processOf(off).emit('exit', 0);
  await stopping;
  assert.equal(off.clock.pending, 0);
});

test('停止：主窗口、媒体页面和组件进程先停，组件进程退出后停 VR 运行时，运行时的线程退出后才销毁面板页面；停止后不再启动组件进程', async t => {
  const r = coreRig(t);
  await r.start();
  openBoard(r);
  say(r, { t: 'xrAcquire', component: SVC, lease: 1, options: { spaces: ['raw'], frames: true, eyes: false } });
  assert.equal(r.trail.at(-1), 'spawnXr');
  const start = r.toRuntime[0];
  assert.ok(start?.t === 'start');
  assert.deepEqual([start.start.exe, start.start.sim, path.basename(start.start.dll)], ['FoxPanel.exe', null, 'openvr_api.dll']);

  let done = false;
  const stopping = r.core.stop().then(() => { done = true; });
  assert.deepEqual(r.trail.slice(-2), ['window.stop', 'media.stop']);
  assert.deepEqual(processOf(r).sent.at(-1), { t: 'stop' });
  await settled();
  assert.ok(!r.toRuntime.some(m => m.t === 'stop'));
  processOf(r).emit('exit', 0);
  await settled();
  assert.deepEqual([r.toRuntime.at(-1), r.panels[0]?.destroyed, done], [{ t: 'stop' }, false, false]);
  r.exitRuntime();
  await stopping;
  assert.equal(r.panels[0]?.destroyed, true);
  assert.equal(r.processes.length, 1);
});

// 带环境变量启动，dist/dev/ 里有开发用的显示方 a.dev，各预装组件带 npm 包的 package.json(打包后的程序按它安装)；返回发给组件进程的组件
async function startWithDevDisplay(t: TestContext, packaged: boolean): Promise<[CoreRig, string[] | undefined]> {
  const r = coreRig(t, {}, { env: { [PANELS_ENV]: '1' }, packaged });
  writeComponent(path.join(r.dist, 'dev'), 'a.dev', { page: undefined, main: 'main.js', provides: { panels: {} } }, 'display-desktop');
  for (const id of [BOARD, DISPLAY, VOICE, SVC]) {
    fs.writeFileSync(path.join(r.dist, 'components', id, 'package.json'), JSON.stringify({ name: `foxpanel-component-${id.replace('.', '-')}`, version: '1.0.0' }));
  }
  await r.start();
  return [r, posted(r, 'load')[0]?.components.map(c => c.id).sort()];
}

test('打包后的程序不加载开发用的显示方', async t => {
  const [, loaded] = await startWithDevDisplay(t, true);
  assert.deepEqual(loaded, [DISPLAY, SVC].sort());
});

test('从源码启动且环境变量要求时加载开发用的显示方，由它打开面板页面', async t => {
  const [r, loaded] = await startWithDevDisplay(t, false);
  assert.deepEqual(loaded, ['a.dev', DISPLAY, SVC].sort());
  openBoard(r);
  assert.equal(r.panels.length, 0);
  say(r, { t: 'pnOpen', component: 'a.dev', id: BOARD, mode: 'window' });
  assert.equal(r.panels.length, 1);
});
