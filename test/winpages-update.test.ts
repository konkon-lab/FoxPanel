// 设置页版本一行的徽标和按钮、新版本弹窗(components/window-settings/src/update-view.ts)：各更新状态的显示内容、按钮行为及弹窗是否显示。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { badgeOf, buttonOf, progressOf, promptButtonOf, promptOf } from '../components/window-settings/src/update-view.ts';

const STATES = ['idle', 'dev', 'unconfigured', 'checking', 'latest', 'available', 'downloading', 'downloaded', 'error'];

test('徽标：每种状态的文案和色调；开发版与未配置更新源的版本分别显示各自的文案', () => {
  assert.equal(badgeOf({ state: 'idle' }), null);
  assert.deepEqual(badgeOf({ state: 'checking' }), { key: 'upd.checking', params: {}, tone: 'wait' });
  assert.deepEqual(badgeOf({ state: 'latest' }), { key: 'upd.latest', params: {}, tone: 'ok' });
  assert.deepEqual(badgeOf({ state: 'available', version: '1.2.0' }), { key: 'upd.new', params: { v: '1.2.0' }, tone: 'wait' });
  assert.deepEqual(badgeOf({ state: 'downloading', version: '1.2.0', percent: 40 }), { key: 'upd.downloading', params: { p: 40 }, tone: 'wait' });
  assert.deepEqual(badgeOf({ state: 'downloading' }), { key: 'upd.downloading', params: { p: 0 }, tone: 'wait' });
  assert.deepEqual(badgeOf({ state: 'downloaded', version: '1.2.0' }), { key: 'upd.downloaded', params: { v: '1.2.0' }, tone: 'ok' });
  assert.deepEqual(badgeOf({ state: 'downloaded' }), { key: 'upd.downloadedNoVer', params: {}, tone: 'ok' });
  assert.deepEqual(badgeOf({ state: 'error' }), { key: 'upd.failed', params: {}, tone: 'warn' });
  assert.deepEqual(badgeOf({ state: 'dev' }), { key: 'upd.dev', params: {}, tone: 'wait' });
  assert.deepEqual(badgeOf({ state: 'unconfigured' }), { key: 'upd.none', params: {}, tone: 'wait' });
});

test('按钮：下载完成时为重启并安装，有新版本未下载时为下载更新，其余为检查更新；开发版与未配置更新源的版本不可点击', () => {
  assert.deepEqual(buttonOf('downloaded'), { action: 'updateInstall', text: 'upd.restartInstall', disabled: false });
  assert.deepEqual(buttonOf('available'), { action: 'updateDownload', text: 'upd.downloadUpdate', disabled: false });
  for (const state of ['idle', 'checking', 'latest', 'downloading', 'error']) assert.deepEqual(buttonOf(state), { action: 'updateCheck', text: 'upd.checkUpdate', disabled: false }, state);
  for (const state of ['dev', 'unconfigured']) assert.deepEqual(buttonOf(state), { action: 'updateCheck', text: 'upd.checkUpdate', disabled: true }, state);
});

test('各更新状态与共用类型一致；徽标和按钮使用的文案五种语言齐全，失败的文案不限于检查失败', () => {
  // 状态的名单和共用类型里的一样
  const types = fs.readFileSync(path.resolve(import.meta.dirname, '../src/shared/public/fox.ts'), 'utf8');
  const union = /export interface UpdateState \{\n {2}state: ([^;]+);/.exec(types)?.[1] ?? '';
  assert.deepEqual([...union.matchAll(/'([a-z]+)'/g)].map(m => m[1]), STATES);
  const keys = new Set<string>();
  for (const state of STATES) {
    const badge = badgeOf({ state, version: '1.0.0' });
    if (badge) keys.add(badge.key);
    keys.add(buttonOf(state).text);
  }
  keys.add('upd.downloadedNoVer');
  const locales = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/locales.ts'), 'utf8');
  for (const key of keys) assert.equal([...locales.matchAll(new RegExp(`'${key.replace('.', '\\.')}': `, 'g'))].length, 5, key);
  assert.match(locales, /'upd\.failed': '更新失败'/);
  assert.match(locales, /'upd\.failed': 'Update failed'/);
  assert.doesNotMatch(locales, /'upd\.none': '[^']*开发版/);
  // 版本一行使用这两个函数
  const row = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/UpdateRow.vue'), 'utf8');
  assert.match(row, /badgeOf\(store\.update\)/);
  assert.match(row, /:disabled="button\.disabled"/);
});

// ---------- 新版本弹窗 ----------

test('新版本弹窗：已发现、下载中、下载完成且版本号已知时显示；点击过「稍后」或已选择跳过的版本不再显示，版本变化后重新显示', () => {
  for (const state of ['available', 'downloading', 'downloaded']) {
    assert.equal(promptOf({ state, version: '1.2.0' }, null), true, state);
    assert.equal(promptOf({ state, version: '1.2.0' }, null, '1.2.0'), false, state);
    assert.equal(promptOf({ state, version: '1.3.0' }, null, '1.2.0'), true, state);
    assert.equal(promptOf({ state, version: '1.3.0' }, '1.3.0', '1.2.0'), false, state);
    assert.equal(promptOf({ state, version: '1.2.0' }, '1.2.0'), false, state);
    assert.equal(promptOf({ state, version: '1.3.0' }, '1.2.0'), true, state);
    assert.equal(promptOf({ state }, null), false, state);
    assert.equal(promptOf({ state, version: '' }, null), false, state);
  }
  for (const state of ['idle', 'dev', 'unconfigured', 'checking', 'latest', 'error']) assert.equal(promptOf({ state, version: '1.2.0' }, null), false, state);
});

test('新版本弹窗：左下角在下载中显示进度和进度条，下载完成时显示提示文字，未下载时不显示；下载中主按钮不可点击', () => {
  assert.deepEqual(progressOf({ state: 'downloading', version: '1.2.0', percent: 42 }), { key: 'upd.bgDownloading', params: { p: 42 }, percent: 42 });
  assert.deepEqual(progressOf({ state: 'downloading' }), { key: 'upd.bgDownloading', params: { p: 0 }, percent: 0 });
  assert.deepEqual(progressOf({ state: 'downloaded', version: '1.2.0' }), { key: 'upd.ready', params: {}, percent: null });
  for (const state of ['available', 'idle', 'error']) assert.equal(progressOf({ state }), null, state);
  assert.deepEqual(promptButtonOf('available'), { action: 'updateDownload', text: 'upd.downloadUpdate', disabled: false });
  assert.deepEqual(promptButtonOf('downloading'), { action: 'updateInstall', text: 'upd.restartInstall', disabled: true });
  assert.deepEqual(promptButtonOf('downloaded'), { action: 'updateInstall', text: 'upd.restartInstall', disabled: false });
});

test('新版本弹窗：使用的文案五种语言齐全；弹窗登记在整个窗口上，条目按纯文本渲染，发布说明不以 HTML 形式插入页面', () => {
  const locales = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/locales.ts'), 'utf8');
  for (const key of ['upd.found', 'upd.current', 'upd.noNotes', 'upd.later', 'upd.bgDownloading', 'upd.ready', 'upd.released', 'upd.releasePage', 'upd.skip']) {
    assert.equal([...locales.matchAll(new RegExp(`'${key.replace('.', '\\.')}': `, 'g'))].length, 5, key);
  }
  const dialog = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/UpdateDialog.vue'), 'utf8');
  assert.match(dialog, /promptOf\(store\.update, dismissed\.value, skipped\.value\)/);
  // 发布页在浏览器中打开，仅在配置了更新源时显示该链接
  assert.match(dialog, /v-if="store\.update\.url"/);
  assert.match(dialog, /fox\.openExternal\(store\.update\.url\)/);
  assert.match(dialog, /promptButtonOf\(store\.update\.state\)/);
  assert.doesNotMatch(dialog, /v-html|innerHTML/);
  const entry = fs.readFileSync(path.resolve(import.meta.dirname, '../components/window-settings/src/window.ts'), 'utf8');
  assert.match(entry, /ctx\.window\.slot\(\{ type: 'app', component: UpdateDialog \}\);/);
});
