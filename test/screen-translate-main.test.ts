// 截图翻译的清单(components/screen-translate/component.json)。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PACKS } from '../components/screen-translate/src/ocr-models.ts';
import { MERGES } from '../components/screen-translate/src/paragraphs.ts';
import { ALIGNS, COLOR_MODES, PINS, TARGETS } from '../components/screen-translate/src/settings.ts';
import { parseManifest } from '../src/shared/manifest.ts';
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
  // 名字、说明、一个节标题，各项设置的名字和说明，再加各选项的名字
  const { settings } = r.manifest;
  const options = settings.reduce((n, d) => n + (d.type === 'select' ? d.options.length : 0), 0);
  assert.equal(texts, 2 + 1 + settings.length * 2 + options);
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
