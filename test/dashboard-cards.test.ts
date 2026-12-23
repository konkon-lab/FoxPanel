// 快捷设置卡(清单 contributes.dashboard)：仪表盘的校验，和预装组件里写了的各份。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentRow, SettingDef } from '@konkon-lab/foxpanel-sdk';
import { invalidCards, readCard, settingCards } from '../components/window-dashboard/src/setting-cards.ts';
import { componentCodes } from './component-bundles.ts';

const SETTINGS: SettingDef[] = [{ key: 'target', label: '目标', type: 'text', default: 'ja' }];
const CARD = { title: '翻译', keys: ['target'] };

test('快捷设置卡：keys 是组件的设置项；没写的项用默认值', () => {
  assert.deepEqual(readCard(CARD, SETTINGS), { ...CARD, area: 'left', order: 0, link: false, grow: false });
  const full = { title: { 'zh-Hans': '翻译', en: 'Translation' }, keys: [], area: 'right', order: -1.5, toggle: '朗读前翻译', link: true, grow: true };
  assert.deepEqual(readCard({ ...full, note: 1 }, SETTINGS), full);
  for (const raw of [
    undefined, null, [], 'x', {}, { title: '翻译' }, { keys: ['target'] }, { ...CARD, title: 1 }, { ...CARD, keys: 'target' }, { ...CARD, keys: ['nope'] }, { ...CARD, keys: [1] },
    { ...CARD, area: 'top' }, { ...CARD, order: '1' }, { ...CARD, order: Infinity }, { ...CARD, toggle: 1 }, { ...CARD, link: 'yes' }, { ...CARD, grow: 0 },
  ]) assert.equal(readCard(raw, SETTINGS), null, JSON.stringify(raw));
});

test('快捷设置卡：按组件列表的次序给出，停用的组件也有；不合格的不画，列出组件 id', () => {
  const row = (id: string, contributes: Record<string, unknown>, active = true): ComponentRow => ({ id, active, settings: SETTINGS, contributes }) as Partial<ComponentRow> as ComponentRow;
  const rows = [row('a.none', {}), row('a.off', { dashboard: CARD }, false), row('a.bad', { dashboard: { ...CARD, keys: ['nope'] } }), row('a.on', { dashboard: { ...CARD, area: 'right' } })];
  assert.deepEqual(settingCards(rows).map(c => [c.row.id, c.card.area]), [['a.off', 'left'], ['a.on', 'right']]);
  assert.deepEqual(invalidCards(rows), ['a.bad']);
});

test('快捷设置卡：预装组件里键盘翻译和语音合成写了，都合格，排在右列', () => {
  const cards = componentCodes(['components']).flatMap(({ manifest: m }) => {
    const raw = m.contributes?.['dashboard'];
    return raw === undefined ? [] : [[m.id, readCard(raw, m.settings)] as const];
  });
  assert.deepEqual(cards.map(([id, c]) => [id, c?.area, c?.order, c?.keys, c?.toggle !== undefined, c?.link, c?.grow]), [
    ['yanuo.mt', 'right', 10, ['provider', 'target'], true, false, false],
    ['yanuo.tts', 'right', 20, ['provider', 'output', 'outputDevice', 'monitor', 'monitorDevice'], false, true, true],
  ]);
});
