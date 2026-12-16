// 截图翻译的清单(components/screen-translate/component.json)。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PACKS } from '../components/screen-translate/src/ocr-models.ts';
import { MERGES } from '../components/screen-translate/src/paragraphs.ts';
import { ALIGNS, COLOR_MODES, COLORS, PINS, RANGES, readSettings, TARGETS } from '../components/screen-translate/src/settings.ts';
import { defaultConfig, parseManifest } from '../src/shared/manifest.ts';
import { LOCALES } from '../src/shared/types.ts';

const DIR = path.resolve(import.meta.dirname, '..', 'components', 'screen-translate');
const RAW: unknown = JSON.parse(fs.readFileSync(path.join(DIR, 'component.json'), 'utf8'));

// ---------- 清单 ----------

test('清单：名字、说明、各设置项和各选项的文案五种语言都写了', () => {
  let texts = 0;
  const walk = (v: unknown, at: string): void => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${at}[${i}]`));
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if ('zh-Hans' in o) {
      texts++;
      assert.deepEqual(Object.keys(o), [...LOCALES], at);
      for (const lang of LOCALES) assert.ok(typeof o[lang] === 'string' && o[lang].trim() !== '', `${at}.${lang}`);
      return;
    }
    for (const [k, x] of Object.entries(o)) walk(x, `${at}.${k}`);
  };
  walk(RAW, '');
  const r = parseManifest(RAW);
  if (!r.ok) assert.fail(r.errors.join('；'));
  // 名字、说明、三个节标题，各项设置的名字和说明，再加各选项的名字
  const { settings } = r.manifest;
  const options = settings.reduce((n, d) => n + (d.type === 'select' ? d.options.length : 0), 0);
  assert.equal(texts, 2 + 3 + settings.length * 2 + options);
});

test('清单：各设置项能选的值和默认值，和源码里的收窄一样', () => {
  const r = parseManifest(RAW);
  if (!r.ok) assert.fail(r.errors.join('；'));
  const values = (key: string): unknown[] => {
    const d = r.manifest.settings.find(x => x.key === key);
    return d?.type === 'select' ? [d.default, ...d.options.map(o => o.value)] : [];
  };
  assert.deepEqual(values('target'), ['auto', 'auto', ...TARGETS]);
  assert.deepEqual(values('eye'), ['left', 'left', 'right']);
  assert.deepEqual(values('merge'), ['standard', ...MERGES]);
  assert.deepEqual(values('reader'), ['standard', ...PACKS]);
  assert.deepEqual(values('pin'), ['world', ...PINS]);
  assert.deepEqual(values('align'), ['auto', ...ALIGNS]);
  assert.deepEqual([values('textColor'), values('backColor')], [['auto', ...COLOR_MODES], ['auto', ...COLOR_MODES]]);
});

test('清单：数字的范围和默认值、颜色的默认值，和源码里的一样；自定的颜色和合并条件只在选了自定时显示', () => {
  const r = parseManifest(RAW);
  if (!r.ok) assert.fail(r.errors.join('；'));
  const { settings } = r.manifest;
  const numbers = settings.flatMap(d => (d.type === 'number' && d.key !== 'threads' ? [[d.key, { min: d.min, max: d.max, fallback: d.default }]] : []));
  assert.deepEqual(Object.fromEntries(numbers), RANGES);
  assert.deepEqual(settings.flatMap(d => (d.type === 'number' && d.slider ? [d.key] : [])), ['backdrop', 'markOpacity', 'gripForce']);
  const colors = settings.flatMap(d => (d.type === 'text' ? [[d.key, d.default]] : []));
  assert.deepEqual(Object.fromEntries(colors), COLORS);
  assert.deepEqual(Object.fromEntries(settings.flatMap(d => (d.visible ? [[d.key, d.visible]] : []))), {
    textColorValue: { textColor: ['custom'] },
    backColorValue: { backColor: ['custom'] },
    mergeLineGap: { merge: ['custom'] }, mergeSameRow: { merge: ['custom'] }, mergeTilt: { merge: ['custom'] }, mergeVerticalRatio: { merge: ['custom'] },
  });
  // 清单的默认值收窄出来和什么都没设置时一样
  assert.deepEqual(readSettings(defaultConfig(settings), 'ja'), readSettings({}, 'ja'));
});
