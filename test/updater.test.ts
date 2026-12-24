// 检查和安装更新(src/main/updater.ts)：更新源换成假的，检查状态的变化过程；main.ts 在程序为安装更新退出前通知主窗口允许退出。

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Updater } from '../src/main/updater.ts';
import type { UpdateRelease, UpdateState } from '../src/shared/public/fox.ts';
import { DEFAULT_APP } from '../src/shared/types.ts';

// 各假接口被调的先后
const calls: string[] = [];

// 假的更新源：检查和下载由测试决定结果
class FakeAutoUpdater extends EventEmitter {
  logger: unknown = 'unset';
  autoDownload = false;
  autoInstallOnAppQuit = true;
  allowPrerelease = false;
  download: () => Promise<void> = () => Promise.resolve();
  background: Promise<void> | null = null;   // 检查时开始的后台下载；null = 没有开始

  checkForUpdates(): Promise<{ downloadPromise: Promise<void> | null }> {
    calls.push('check');
    return Promise.resolve({ downloadPromise: this.background });
  }

  downloadUpdate(): Promise<void> {
    calls.push('download');
    return this.download();
  }

  quitAndInstall(): void {
    calls.push('quitAndInstall');
  }
}

let auto = new FakeAutoUpdater();

interface Rig {
  updater: Updater;
  states: UpdateState[];   // 推给主窗口的各个状态
  logs: string[];          // 运行日志的各行(「级别 文字」)
}

// 一个 Updater：是否打包、是否存在 app-update.yml 由参数决定；每个测试用新的假更新源
function rig(t: TestContext, packaged = true, configured = true): Rig {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-updater-'));
  const feedFile = path.join(resources, 'app-update.yml');
  if (configured) fs.writeFileSync(feedFile, 'owner: konkon-lab\nrepo: FoxPanel\nprovider: github\n');
  t.after(() => fs.rmSync(resources, { recursive: true, force: true }));
  calls.length = 0;
  auto = new FakeAutoUpdater();
  const states: UpdateState[] = [];
  const logs: string[] = [];
  const updater = new Updater({
    source: auto, packaged, feedFile,
    emit: s => { states.push(s); }, log: (text, level = 'info') => { logs.push(`${level} ${text}`); },
  });
  return { updater, states, logs };
}

// 状态中的 1.2.0 版；没有发布说明和发布日期
const BARE: UpdateRelease = { version: '1.2.0', notes: [], date: null, url: 'https://github.com/konkon-lab/FoxPanel/releases/tag/v1.2.0' };

test('开发版和没有 app-update.yml 的版本只给状态，不检查', async t => {
  let r = rig(t, false, true);
  await r.updater.check();
  assert.deepEqual([r.states, calls], [[{ state: 'dev' }], []]);
  r = rig(t, true, false);
  await r.updater.check();
  assert.deepEqual([r.states, calls], [[{ state: 'unconfigured' }], []]);
});

test('检查：状态随 electron-updater 的事件变化；下载中和已下载时再检查不做任何事', async t => {
  const r = rig(t);
  assert.equal(auto.logger, null);
  assert.equal(auto.autoInstallOnAppQuit, false);
  assert.equal(auto.autoDownload, false, '是否后台下载只由 configure 按设置确定');
  r.updater.configure({ ...DEFAULT_APP, autoDownload: true, prerelease: true });
  assert.deepEqual([auto.autoDownload, auto.allowPrerelease], [true, true]);
  await r.updater.check();
  assert.deepEqual(calls, ['check']);
  auto.emit('checking-for-update');
  auto.emit('update-available', { version: '1.2.0' });
  auto.emit('download-progress', { percent: 41.6 });
  assert.deepEqual(r.states, [{ state: 'checking' }, { state: 'downloading', release: BARE, percent: 0 }, { state: 'downloading', release: BARE, percent: 42 }]);
  await r.updater.check();
  auto.emit('update-downloaded', { version: '1.2.0' });
  await r.updater.check();
  assert.deepEqual([calls, r.updater.state], [['check'], { state: 'downloaded', release: BARE }]);
  // 检查中、下载进度不写日志
  assert.deepEqual(r.logs, ['info update downloading 1.2.0', 'info update downloaded 1.2.0']);
});

test('下载：仅在有新版本且未下载时进行，开始下载时状态即为下载中；检查更新不下载', async t => {
  const r = rig(t);
  r.updater.configure({ ...DEFAULT_APP, autoDownload: false, prerelease: false });
  // 尚未发现新版本
  await r.updater.download();
  assert.deepEqual([calls, r.states], [[], []]);
  auto.emit('update-available', { version: '1.2.0' });
  assert.deepEqual(r.updater.state, { state: 'available', release: BARE });
  await r.updater.check();
  assert.deepEqual([calls, r.updater.state.state], [['check'], 'available']);
  // 尚无下载进度时状态已为下载中
  let finish: () => void = () => undefined;
  auto.download = () => new Promise<void>(resolve => { finish = resolve; });
  const pending = r.updater.download();
  assert.deepEqual([calls, r.updater.state], [['check', 'download'], { state: 'downloading', release: BARE, percent: 0 }]);
  assert.deepEqual(r.states.at(-1), { state: 'downloading', release: BARE, percent: 0 });
  // 下载中再次调用不重复下载
  await r.updater.download();
  assert.deepEqual(calls, ['check', 'download']);
  finish();
  await pending;
});

test('下载失败：没发 error 事件的也给失败状态，记成 warn；之后能再检查', async t => {
  const r = rig(t);
  r.updater.configure({ ...DEFAULT_APP, autoDownload: false, prerelease: false });
  auto.emit('update-available', { version: '1.2.0' });
  auto.download = () => Promise.reject(new Error('sha512 mismatch'));
  await r.updater.download();
  assert.deepEqual(r.updater.state, { state: 'error', message: 'Error: sha512 mismatch' });
  assert.equal(r.logs.at(-1), 'warn update error: Error: sha512 mismatch');
  await r.updater.check();
  assert.deepEqual(calls, ['download', 'check']);
});

test('后台下载：检查不等待它结束；失败时只报告一次，没有未处理的拒绝', async t => {
  const unhandled: unknown[] = [];
  const listen = (e: unknown): void => { unhandled.push(e); };
  process.on('unhandledRejection', listen);
  t.after(() => process.off('unhandledRejection', listen));
  // evented：更新源在拒绝之前是否发 error 事件
  for (const evented of [true, false]) {
    const r = rig(t);
    r.updater.configure({ ...DEFAULT_APP, autoDownload: true, prerelease: false });
    let fail: (e: Error) => void = () => undefined;
    auto.background = new Promise<void>((_resolve, reject) => { fail = reject; });
    await r.updater.check();
    auto.emit('update-available', { version: '1.2.0' });
    assert.deepEqual(r.updater.state, { state: 'downloading', release: BARE, percent: 0 });
    const error = new Error('connection reset');
    if (evented) auto.emit('error', error);
    fail(error);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(r.states.slice(1), [{ state: 'error', message: 'Error: connection reset' }]);
    assert.deepEqual(r.logs.slice(1), ['warn update error: Error: connection reset']);
  }
  assert.deepEqual(unhandled, []);
});

test('下载进度：仅在下载中更新；下载失败或完成后迟到的进度不改变状态', t => {
  const r = rig(t);
  auto.emit('download-progress', { percent: 10 });
  assert.deepEqual(r.states, []);
  auto.emit('update-available', { version: '1.2.0' });
  auto.emit('error', new Error('offline'));
  auto.emit('download-progress', { percent: 20 });
  assert.deepEqual(r.updater.state, { state: 'error', message: 'Error: offline' });
  auto.emit('update-downloaded', { version: '1.2.0' });
  auto.emit('download-progress', { percent: 30 });
  assert.deepEqual(r.updater.state, { state: 'downloaded', release: BARE });
});

test('安装：下载完成后才安装；main.ts 在程序为安装更新退出前通知主窗口允许退出(关闭确认、最小化到托盘均不阻止本次退出)', t => {
  const r = rig(t);
  r.updater.install();
  assert.deepEqual(calls, []);
  auto.emit('update-downloaded', { version: '1.2.0' });
  r.updater.install();
  assert.deepEqual(calls, ['quitAndInstall']);
  const main = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'main', 'main.ts'), 'utf8');
  assert.match(main, /const w = new MainWindow\(\{[^;]*\}\);[^;]*?\n\s+autoUpdater\.on\('before-quit-for-update', \(\) => w\.allowQuit\(\)\);/);
  // 发这个事件的是 electron 自己的 autoUpdater，不是 electron-updater 的
  assert.match(main, /import \{[^}]*\bautoUpdater\b[^}]*\} from 'electron';/);
  assert.match(main, /import electronUpdater from 'electron-updater';/);
});

test('发布说明：有新版本时解析为条目并写入状态，下载中和下载完成后均保留；没有发布说明时为空数组', async t => {
  const r = rig(t);
  r.updater.configure({ ...DEFAULT_APP, autoDownload: true, prerelease: false });
  const releaseNotes = '<h2>新增</h2>\n<ul>\n<li>一项 <code>改动</code></li>\n</ul>\n<p>安装包 SHA256：<code>35d78b7dc2d69daafee5c2dac611f2b689aef5c805d8d25c453694bf92f7a48e</code></p>';
  const info = { version: '1.2.0', releaseNotes };   // 有新版本和下载完成的事件带有同一份版本信息
  const release: UpdateRelease = { ...BARE, notes: [{ kind: 'heading', text: '新增' }, { kind: 'item', text: '一项 改动' }] };
  auto.emit('update-available', info);
  assert.deepEqual(r.updater.state, { state: 'downloading', release, percent: 0 });
  auto.emit('download-progress', { percent: 50 });
  assert.deepEqual(r.updater.state, { state: 'downloading', release, percent: 50 });
  auto.emit('update-downloaded', info);
  assert.deepEqual(r.updater.state, { state: 'downloaded', release });

  // 未启用后台下载：有新版本时状态包含发布说明，用户开始下载后仍保留
  const manual = rig(t);
  manual.updater.configure({ ...DEFAULT_APP, autoDownload: false, prerelease: false });
  auto.emit('update-available', info);
  assert.deepEqual(manual.updater.state, { state: 'available', release });
  await manual.updater.download();
  assert.deepEqual(manual.updater.state, { state: 'downloading', release, percent: 0 });

  // 没有发布说明、发布说明是空的
  for (const bare of [{ version: '1.2.0' }, { version: '1.2.0', releaseNotes: null }, { version: '1.2.0', releaseNotes: '' }]) {
    const { updater } = rig(t);
    updater.configure({ ...DEFAULT_APP, autoDownload: false, prerelease: false });
    auto.emit('update-available', bare);
    assert.deepEqual(updater.state, { state: 'available', release: BARE });
    auto.emit('update-downloaded', bare);
    assert.deepEqual(updater.state, { state: 'downloaded', release: BARE });
  }
});

test('发布日期和发布页：有新版本时写入状态，下载中和下载完成后均保留；不合格的发布日期为 null', t => {
  const r = rig(t);
  r.updater.configure({ ...DEFAULT_APP, autoDownload: true, prerelease: false });
  const info = { version: '1.2.0', releaseDate: new Date(2026, 10, 24, 12).toISOString() };
  const release: UpdateRelease = { ...BARE, date: '2026-11-24' };
  auto.emit('update-available', info);
  assert.deepEqual(r.updater.state, { state: 'downloading', release, percent: 0 });
  auto.emit('download-progress', { percent: 50 });
  assert.deepEqual(r.updater.state, { state: 'downloading', release, percent: 50 });
  auto.emit('update-downloaded', info);
  assert.deepEqual(r.updater.state, { state: 'downloaded', release });

  const undated = rig(t);
  undated.updater.configure({ ...DEFAULT_APP, autoDownload: false, prerelease: false });
  auto.emit('update-available', { version: '1.2.0', releaseDate: 'soon' });
  assert.deepEqual(undated.updater.state, { state: 'available', release: BARE });
});
