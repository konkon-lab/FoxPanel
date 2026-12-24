// 设置页版本一行的徽标和按钮、新版本弹窗(components/window-settings/src/update-view.ts)：各更新状态的显示内容、按钮行为及弹窗是否显示。
// 界面挂载后的显示和点击在 winpages-mount.test.ts。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { badgeOf, buttonOf, progressOf, promptButtonOf, promptOf, releaseOf } from '../components/window-settings/src/update-view.ts';
import type { UpdateRelease, UpdateState } from '../src/shared/public/fox.ts';

const release = (version: string): UpdateRelease => ({ version, notes: [], date: null, url: null });

// 每种更新状态各一例
const STATES: Record<UpdateState['state'], UpdateState> = {
  idle: { state: 'idle' },
  dev: { state: 'dev' },
  unconfigured: { state: 'unconfigured' },
  checking: { state: 'checking' },
  latest: { state: 'latest' },
  available: { state: 'available', release: release('1.2.0') },
  downloading: { state: 'downloading', release: release('1.2.0'), percent: 40 },
  downloaded: { state: 'downloaded', release: release('1.2.0') },
  error: { state: 'error', message: 'Error: offline' },
};
const { idle, dev, unconfigured, checking, latest, available, downloading, downloaded, error } = STATES;

test('徽标：每种状态的文案和色调；开发版与未配置更新源的版本分别显示各自的文案', () => {
  assert.equal(badgeOf(idle), null);
  assert.deepEqual(badgeOf(checking), { key: 'upd.checking', params: {}, tone: 'wait' });
  assert.deepEqual(badgeOf(latest), { key: 'upd.latest', params: {}, tone: 'ok' });
  assert.deepEqual(badgeOf(available), { key: 'upd.new', params: { v: '1.2.0' }, tone: 'wait' });
  assert.deepEqual(badgeOf(downloading), { key: 'upd.downloading', params: { p: 40 }, tone: 'wait' });
  assert.deepEqual(badgeOf(downloaded), { key: 'upd.downloaded', params: { v: '1.2.0' }, tone: 'ok' });
  assert.deepEqual(badgeOf(error), { key: 'upd.failed', params: {}, tone: 'warn' });
  assert.deepEqual(badgeOf(dev), { key: 'upd.dev', params: {}, tone: 'wait' });
  assert.deepEqual(badgeOf(unconfigured), { key: 'upd.none', params: {}, tone: 'wait' });
});

test('按钮：下载完成时为重启并安装，有新版本未下载时为下载更新，其余为检查更新；开发版与未配置更新源的版本不可点击', () => {
  assert.deepEqual(buttonOf('downloaded'), { action: 'updateInstall', text: 'upd.restartInstall', disabled: false });
  assert.deepEqual(buttonOf('available'), { action: 'updateDownload', text: 'upd.downloadUpdate', disabled: false });
  for (const state of ['idle', 'checking', 'latest', 'downloading', 'error'] as const) assert.deepEqual(buttonOf(state), { action: 'updateCheck', text: 'upd.checkUpdate', disabled: false }, state);
  for (const state of ['dev', 'unconfigured'] as const) assert.deepEqual(buttonOf(state), { action: 'updateCheck', text: 'upd.checkUpdate', disabled: true }, state);
});

test('徽标和按钮使用的文案五种语言齐全，失败的文案不限于检查失败', () => {
  const keys = new Set<string>();
  for (const u of Object.values(STATES)) {
    const badge = badgeOf(u);
    if (badge) keys.add(badge.key);
    keys.add(buttonOf(u.state).text);
  }
  const locales = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/locales.ts'), 'utf8');
  for (const key of keys) assert.equal([...locales.matchAll(new RegExp(`'${key.replace('.', '\\.')}': `, 'g'))].length, 5, key);
  assert.match(locales, /'upd\.failed': '更新失败'/);
  assert.match(locales, /'upd\.failed': 'Update failed'/);
  assert.doesNotMatch(locales, /'upd\.none': '[^']*开发版/);
});

// ---------- 新版本弹窗 ----------

test('新版本弹窗：已发现、下载中、下载完成时显示；点击过「稍后」或已选择跳过的版本不再显示，版本变化后重新显示', () => {
  for (const u of [available, downloading, downloaded]) assert.deepEqual(releaseOf(u), release('1.2.0'), u.state);
  for (const u of [idle, dev, unconfigured, checking, latest, error]) assert.equal(releaseOf(u), null, u.state);

  assert.equal(promptOf(null, null, null), false);
  assert.equal(promptOf(release('1.2.0'), null, null), true);
  assert.equal(promptOf(release('1.2.0'), null, '1.2.0'), false);
  assert.equal(promptOf(release('1.3.0'), null, '1.2.0'), true);
  assert.equal(promptOf(release('1.3.0'), '1.3.0', '1.2.0'), false);
  assert.equal(promptOf(release('1.2.0'), '1.2.0', null), false);
  assert.equal(promptOf(release('1.3.0'), '1.2.0', null), true);
});

test('新版本弹窗：左下角在下载中显示进度和进度条，下载完成时显示提示文字，未下载时不显示；下载中主按钮不可点击', () => {
  assert.deepEqual(progressOf(downloading), { key: 'upd.bgDownloading', params: { p: 40 }, percent: 40 });
  assert.deepEqual(progressOf(downloaded), { key: 'upd.ready', params: {}, percent: null });
  for (const u of [available, idle, error]) assert.equal(progressOf(u), null, u.state);
  assert.deepEqual(promptButtonOf('available'), { action: 'updateDownload', text: 'upd.downloadUpdate', disabled: false });
  assert.deepEqual(promptButtonOf('downloading'), { action: 'updateInstall', text: 'upd.restartInstall', disabled: true });
  assert.deepEqual(promptButtonOf('downloaded'), { action: 'updateInstall', text: 'upd.restartInstall', disabled: false });
});

test('新版本弹窗：使用的文案五种语言齐全；弹窗登记在整个窗口上，发布说明不以 HTML 形式插入页面', () => {
  const locales = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/locales.ts'), 'utf8');
  for (const key of ['upd.found', 'upd.current', 'upd.noNotes', 'upd.later', 'upd.bgDownloading', 'upd.ready', 'upd.released', 'upd.releasePage', 'upd.skip']) {
    assert.equal([...locales.matchAll(new RegExp(`'${key.replace('.', '\\.')}': `, 'g'))].length, 5, key);
  }
  const dialog = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/UpdateDialog.vue'), 'utf8');
  assert.doesNotMatch(dialog, /v-html|innerHTML/);
  const entry = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/window.ts'), 'utf8');
  assert.match(entry, /ctx\.window\.slot\(\{ type: 'app', component: UpdateDialog \}\);/);
});
