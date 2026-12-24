// 组件页的「安装组件」菜单：各项什么时候有，选「从市场安装」时交给市场的 market 服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { store } from './window-a-stub.ts';

const { installMenu, market, onInstallMenu } = await import('../components/window-components/src/install.ts');

const keys = (): string[] => installMenu.value.map(item => item.key);

test('安装菜单：市场启用时有「从市场安装」，开发者模式打开时有「从文件夹加载」，选择 zip 总是有', () => {
  assert.deepEqual(keys(), ['zip']);
  store.settings.components.devMode = true;
  market.value = { open: () => {} };
  assert.deepEqual(keys(), ['market', 'zip', 'dev']);
  store.settings.components.devMode = false;
  assert.deepEqual(keys(), ['market', 'zip']);
  market.value = null;
  assert.deepEqual(keys(), ['zip']);
});

test('安装菜单：选「从市场安装」时打开市场；市场已停用时不做任何事', () => {
  let opened = 0;
  market.value = { open: () => { opened++; } };
  onInstallMenu('market');
  assert.equal(opened, 1);
  market.value = null;
  onInstallMenu('market');
  assert.equal(opened, 1);
});
