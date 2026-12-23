// 用量声明(清单 contributes.usage)：用量组件的校验，和预装组件里写了的各份。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';
import { declOf, invalidDecls, readUsage } from '../components/usage/src/decl.ts';
import { componentCodes } from './component-bundles.ts';

const GOOD = { currency: 'CNY', units: { chars: { 'zh-Hans': '字符', en: 'chars' }, calls: '句' } };

test('用量声明：币种是三个大写字母，单位的键是字母开头的标识符、值是文案；只取这两项', () => {
  assert.deepEqual(readUsage(GOOD), GOOD);
  assert.deepEqual(readUsage({ currency: 'USD', units: {}, note: 1 }), { currency: 'USD', units: {} });
  for (const raw of [
    undefined, null, 5, 'CNY', [], {}, { currency: 'CNY' }, { units: {} }, { ...GOOD, currency: 'cny' }, { ...GOOD, currency: 'CNYY' }, { ...GOOD, currency: 1 },
    { ...GOOD, units: [] }, { ...GOOD, units: { '1a': '字' } }, { ...GOOD, units: { 'a-b': '字' } }, { ...GOOD, units: { chars: 1 } }, { ...GOOD, units: { chars: { en: 1 } } },
  ]) assert.equal(readUsage(raw), null, JSON.stringify(raw));
});

test('用量声明：没写和不合格的都按没有声明处理，不合格的列出组件 id', () => {
  const row = (id: string, contributes?: Record<string, unknown>): ComponentRow => ({ id, ...(contributes ? { contributes } : {}) }) as Partial<ComponentRow> as ComponentRow;
  const rows = [row('a.none'), row('a.lang', { keyboard: {} }), row('a.good', { usage: GOOD }), row('a.bad', { usage: { currency: 'yuan', units: {} } }), row('a.null', { usage: null })];
  assert.deepEqual(rows.map(declOf), [null, null, GOOD, null, null]);
  assert.equal(declOf(undefined), null);
  assert.deepEqual(invalidDecls(rows), ['a.bad', 'a.null']);
});

test('用量声明：预装组件里百炼和 DeepSeek 的六个写了，都合格', () => {
  const declared = componentCodes(['components']).filter(c => c.manifest.contributes?.['usage'] !== undefined);
  assert.deepEqual(declared.map(c => c.manifest.id).sort(), [
    'yanuo.asr-bailian', 'yanuo.asr-deepseek', 'yanuo.mt-bailian', 'yanuo.mt-deepseek', 'yanuo.tts-bailian', 'yanuo.tts-deepseek',
  ]);
  for (const { manifest: m } of declared) assert.deepEqual(readUsage(m.contributes?.['usage']), m.contributes?.['usage'], m.id);
});
