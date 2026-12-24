import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FRAME_STYLE, GAP, PAD, panelWidth, SIDE } from '../components/shell-classic/src/frame.ts';
import { activePage, readIcon } from '../components/shell-classic/src/tabs.ts';
import { REQUIRED, TEXT } from '../components/shell-classic/src/words.ts';
import { parseManifest, shapeOf } from '../src/shared/manifest.ts';
import { isObject } from '../src/shared/util.ts';
import { LOCALES } from '../src/shared/public/base.ts';

// 经典外壳：键盘面板的根组件。清单、模板里的插槽、缺件提示、页签、面板宽度随键区调整。

const DIR = path.resolve(import.meta.dirname, '..', 'components', 'shell-classic');
const read = (...parts: string[]): string => fs.readFileSync(path.join(DIR, ...parts), 'utf8');

test('经典外壳的清单：形式是面板，入口在 panel.page，声明五个插槽，各起了五种语言的名字；不写 requires(输入法关着时面板还在)', () => {
  const r = parseManifest(JSON.parse(read('component.json')));
  if (!r.ok) assert.fail(r.errors.join('；'));
  const m = r.manifest;
  assert.deepEqual([m.id, shapeOf(m), m.page, m.requires, m.provides], ['yanuo.shell-classic', { form: 'panel' }, undefined, undefined, undefined]);
  const { names, ...panel } = m.panel ?? assert.fail('没有 panel');
  assert.deepEqual(Object.keys(names), panel.slots);
  for (const [slot, name] of Object.entries(names)) assert.deepEqual(Object.keys(isObject(name) ? name : {}), [...LOCALES], slot);
  assert.deepEqual([names['candidates'], names['layout']].map(name => (isObject(name) ? name['zh-Hans'] : name)), ['候选栏', '键盘布局']);
  assert.deepEqual(panel, {
    page: 'panel.js', width: 1400, height: 490, scale: 1, fps: 60, meters: 0.8, minMeters: 0.4, maxMeters: 1.6,
    anchor: 'world', spawn: 'low', glance: false, keep: true, sound: true, focusable: false,
    slots: ['candidates', 'textfield', 'layout', 'sidepage', 'sidebutton'],
    // 候选栏和输入框的插槽只放一个部件
    single: ['candidates', 'textfield'], pieces: [],
  });
  // 入口的源码是 src/panel.ts(打包成 panel.js)
  assert.ok(fs.existsSync(path.join(DIR, 'src', 'panel.ts')));
  assert.ok(!fs.existsSync(path.join(DIR, 'src', 'page.ts')));
});

test('经典外壳的模板：带 data-slot 的元素和清单声明的插槽一一对应；候选栏、输入框、键区的插槽里各有一条缺件提示', () => {
  const vue = read('src', 'Shell.vue');
  const template = /<template>([\s\S]*)<\/template>/.exec(vue)?.[1] ?? assert.fail('Shell.vue 里没有模板');
  const slots = [...template.matchAll(/data-slot="([\w-]+)"/g)].map(m => m[1]);
  const declared = Object.keys((JSON.parse(read('component.json')) as { panel: { slots: Record<string, unknown> } }).panel.slots);
  assert.deepEqual([...slots].sort(), [...declared].sort());
  assert.equal(new Set(slots).size, slots.length);
  // 缺件提示直接放在插槽元素里，没有部件时才有
  for (const slot of REQUIRED) {
    const inside = new RegExp(`<div data-slot="${slot}"[^>]*>\\s*<div v-if="missing\\('${slot}'\\)" class="fox-notice">\\{\\{ t\\.${slot} \\}\\}</div>\\s*</div>`);
    assert.match(template, inside, slot);
  }
  assert.equal([...template.matchAll(/class="fox-notice"/g)].length, REQUIRED.length);
  assert.match(vue, /const missing = \(slot: RequiredSlot\): boolean => ctx\.panel\.parts\(slot\)\.length === 0;/);
  // 页签和侧栏页的显示均依据面板中 sidepage 插槽的部件
  assert.match(vue, /const pages = computed\(\(\) => ctx\.panel\.parts\('sidepage'\)\);/);
  assert.match(vue, /for \(const p of pages\.value\) p\.el\.hidden = p\.id !== active\.value;/);
  assert.doesNotMatch(vue, /ctx\.shell|ctx\.kb/);
});

test('经典外壳的键区：插槽中有多个布局时显示面板指定的布局(未指定或指定的不存在时显示第一个)，其余隐藏', () => {
  const vue = read('src', 'Shell.vue');
  assert.match(vue, /const layouts = computed\(\(\) => ctx\.panel\.parts\('layout'\)\);/);
  assert.match(vue, /const id = activePage\(layouts\.value\.map\(p => p\.id\), ctx\.panel\.selected\('layout'\) \?\? ''\);\s+return layouts\.value\.find\(p => p\.id === id\);/);
  assert.match(vue, /for \(const p of layouts\.value\) p\.el\.hidden = p !== layout\.value;/);
  // 选哪个和侧栏页的页签是同一个规则
  assert.deepEqual([activePage(['a.d68', 'a.nine'], ''), activePage(['a.d68', 'a.nine'], 'a.nine'), activePage(['a.d68', 'a.nine'], 'a.gone')], ['a.d68', 'a.nine', 'a.d68']);
});

test('经典外壳的宽度：显示中的布局上报宽度时，键区插槽采用该宽度、面板宽度为其加上留白、间隔和右侧面板；未上报时恢复为清单宽度', () => {
  const manifest = JSON.parse(read('component.json')) as { panel: { width: number } };
  // 清单的宽度下键区占 1018 像素
  assert.deepEqual([PAD, GAP, SIDE, panelWidth(1018), panelWidth(552)], [16, 10, 340, manifest.panel.width, 934]);
  assert.deepEqual(FRAME_STYLE, { '--shell-pad': '16px', '--shell-gap': '10px', '--shell-side': '340px' });
  const vue = read('src', 'Shell.vue');
  assert.match(vue, /const layoutWidth = computed\(\(\) => layout\.value\?\.preferred\?\.width\);/);
  assert.match(vue, /watchEffect\(\(\) => ctx\.panel\.resize\(layoutWidth\.value === undefined \? undefined : panelWidth\(layoutWidth\.value\)\)\);/);
  assert.match(vue, /<div class="shell" :style="FRAME_STYLE">/);
  assert.match(vue, /<div data-slot="layout" class="layout" :style="layoutWidth === undefined \? undefined : \{ flex: '0 0 auto', width: `\$\{layoutWidth\}px` \}">/);
  // 样式中的留白、间隔、右侧面板宽度均使用变量，不另写数值
  const style = /<style scoped>([\s\S]*)<\/style>/.exec(vue)?.[1] ?? assert.fail('Shell.vue 里没有样式');
  assert.match(style, /\.shell \{[^}]*padding: var\(--shell-pad\);[^}]*gap: var\(--shell-gap\);/);
  assert.match(style, /\.bottom \{[^}]*gap: var\(--shell-gap\);/);
  assert.match(style, /\.side \{\s*width: var\(--shell-side\);/);
});

test('经典外壳的缺件提示：三个插槽、五种界面语言都有文字，互不相同', () => {
  assert.deepEqual([...REQUIRED], ['candidates', 'textfield', 'layout']);
  const all = LOCALES.flatMap(lang => REQUIRED.map(slot => TEXT[lang][slot]));
  assert.ok(all.every(Boolean));
  assert.equal(new Set(all).size, LOCALES.length * REQUIRED.length);
});

test('侧栏页的页签：未选择时显示第一页，已选页面仍存在时显示该页，不存在时显示第一页；无任何页面时为空', () => {
  const ids = ['a.quick', 'a.numpad', 'a.symbols'];
  assert.equal(activePage(ids, ''), 'a.quick');
  assert.equal(activePage(ids, 'a.numpad'), 'a.numpad');
  assert.equal(activePage(ids, 'a.gone'), 'a.quick');
  assert.equal(activePage(['a.numpad'], 'a.quick'), 'a.numpad');
  assert.equal(activePage([], 'a.quick'), '');
});

test('侧栏页的页签图标：取得文件的文本；文件不存在时抛出，响应的正文不作为图标', async t => {
  t.mock.method(globalThis, 'fetch', (url: string) => Promise.resolve(url.endsWith('/icon.svg') ? new Response('<svg/>') : new Response('not found', { status: 404 })));
  assert.equal(await readIcon('fox://component/a.quick/icon.svg'), '<svg/>');
  await assert.rejects(readIcon('fox://component/a.quick/gone.svg'), { message: 'fox://component/a.quick/gone.svg 404' });
});

test('日夜切换按钮：读面板的深色、调 ctx.panel.setDark，不用 kb；清单不依赖 keyboard', () => {
  const dir = path.resolve(DIR, '..', 'button-theme');
  const vue = fs.readFileSync(path.join(dir, 'src', 'Theme.vue'), 'utf8');
  assert.match(vue, /const dark = computed\(\(\) => ctx\.panel\.dark\);/);
  assert.match(vue, /@press="ctx\.panel\.setDark\(!dark\)"/);
  assert.doesNotMatch(vue, /ctx\.kb|darkMode/);
  assert.match(fs.readFileSync(path.join(dir, 'src', 'page.ts'), 'utf8'), /slotPlugin\('yanuo\.button-theme', Theme, \['i18n'\]\)/);
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')));
  if (!r.ok) assert.fail(r.errors.join('；'));
  assert.deepEqual([r.manifest.slot, r.manifest.requires], ['sidebutton', undefined]);
});
