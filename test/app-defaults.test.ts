// 核心保存的设置和界面上同一项的默认值、可选值、范围一致：设置页的应用设置和界面语言，市场的组件来源。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import './window-a-stub.ts';
import { readManifest } from '../src/main/components/package.ts';
import { isLanguage, readApp } from '../src/main/settings.ts';
import type { SettingDef } from '../src/shared/public/manifest.ts';
import { defaultConfig } from '../src/shared/schema.ts';
import { CLOSE_ACTIONS, THEME_MODES } from '../src/shared/public/fox.ts';
import { DEFAULT_APP, DEFAULT_MARKET } from '../src/shared/types.ts';

const { aboutRows, generalRows, lookRows } = await import('../components/window-settings/src/app-rows.ts');
const appDefs = [...generalRows, ...lookRows, ...aboutRows].map(r => r.def);

function settingsOf(name: string): readonly SettingDef[] {
  const r = readManifest(path.join(import.meta.dirname, '..', 'components', name));
  if (!r.ok) assert.fail(r.errors.join('；'));
  return r.manifest.settings;
}

function find<T extends SettingDef['type']>(defs: readonly SettingDef[], key: string, type: T): Extract<SettingDef, { type: T }> {
  const def = defs.find(d => d.key === key);
  assert.ok(def?.type === type, `${key} 不是 ${type}`);
  return def as Extract<SettingDef, { type: T }>;
}

test('应用设置的默认值：设置页除界面语言以外的各行和核心的默认值相同，核心另有的只有显卡', () => {
  const { language, ...app } = defaultConfig(appDefs);
  assert.equal(language, 'system');
  assert.deepEqual({ ...app, gpu: DEFAULT_APP.gpu }, DEFAULT_APP);
});

test('应用设置的可选值：关闭方式和主题与核心的名单相同，界面语言各项和缩放的两端核心均接受', () => {
  const values = (key: string): unknown[] => find(appDefs, key, 'select').options.map(o => o.value);
  assert.deepEqual(values('closeAction').sort(), [...CLOSE_ACTIONS].sort());
  assert.deepEqual(values('theme').sort(), [...THEME_MODES].sort());
  const languages = values('language');
  assert.ok(languages.length > 1);
  assert.deepEqual(languages.filter(v => !isLanguage(v)), []);
  const { min, max } = find(appDefs, 'zoom', 'number');
  for (const zoom of [min, max]) assert.equal(readApp({ zoom }).zoom, zoom);
});

test('组件来源的默认值：市场组件清单和核心相同', () => {
  assert.deepEqual(defaultConfig(settingsOf('window-market')), DEFAULT_MARKET);
});
