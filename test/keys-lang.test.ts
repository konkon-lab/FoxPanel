import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { langKeyAction } from '../components/keys/src/lang-key.ts';

// 语言键按下做什么(按键渲染服务的 langKey)：按布局 JSON 绘制的键盘和自绘按键的布局组件均调用它。

const SRC = path.resolve(import.meta.dirname, '..', 'components', 'keys', 'src');
const packs = (...ids: string[]): { id: string }[] => ids.map(id => ({ id }));

test('语言键：启用两种语言时切换为另一种；多于两种时打开语言面板，面板已打开时再按则关闭；仅一种或没有时不执行操作', () => {
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en'), 'a.zh', false), { kind: 'switch', lang: 'a.en' });
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en'), 'a.en', false), { kind: 'switch', lang: 'a.zh' });
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en', 'a.t9'), 'a.t9', false), { kind: 'panel', open: true });
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en', 'a.t9'), 'a.t9', true), { kind: 'panel', open: false });
  assert.deepEqual([langKeyAction(packs('a.zh'), 'a.zh', false), langKeyAction([], '', false)], [null, null]);
  // 当前语言不在开着的里面(刚被关掉)：两种时换到第一种
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en'), 'a.gone', false), { kind: 'switch', lang: 'a.zh' });
});

test('语言键和语言面板仅由服务统一实现：键区组件不自己换语言、不自己开面板，按下交给属性 langKey(服务的 langKey)；面板整页一个，从按下的那个键上方弹出', () => {
  const keys = fs.readFileSync(path.join(SRC, 'Keys.vue'), 'utf8');
  assert.match(keys, /defineProps<\{ layout: LayoutDef; langKey: \(key: HTMLElement\) => void \}>\(\)/);
  assert.match(keys, /if \(k\.fn === 'lang'\) \{\s+if \(key instanceof HTMLElement\) props\.langKey\(key\);\s+return;\s+\}/);
  assert.match(keys, /@mousedown="down\(k, \$event\.currentTarget\)"/);
  assert.doesNotMatch(keys, /ui\.langOpen = |kind: 'lang', lang: other/);
  // 键区组件的代码不读上下文上的 keys 服务
  const script = /<script setup[^>]*>([\s\S]*?)<\/script>/.exec(keys)?.[1] ?? assert.fail('Keys.vue 里没有 script');
  assert.ok(!/\bctx\.keys\b/.test(script));
  const page = fs.readFileSync(path.join(SRC, 'page.ts'), 'utf8');
  assert.match(page, /inject: \['kb', 'overlay', 'i18n'\]/);
  assert.match(page, /ctx\.provide\('keys', \{ mount: \(part: PageContext, raw: unknown\) => mount\(ctx, langKey, part, raw\), langKey \}\);/);
  assert.match(page, /const action = langKeyAction\(ctx\.kb\.state\.packs, ctx\.kb\.pack\.id, ui\.langOpen\);/);
  // 绘制键区的 mount 不打开弹层：多个布局同时加载时面板也只有一个
  const mount = /function mount\([\s\S]*?\n\}\n/.exec(page)?.[0] ?? assert.fail('page.ts 里没有 mount');
  assert.doesNotMatch(mount, /overlayWhile|LangPicker/);
  // 键区用按键渲染组件自己的上下文画，部件的上下文只用插槽和日志
  assert.match(mount, /part\.slot\.mount\(el => mountVue\(own, el, Keys, \{ layout, langKey \}\)\)/);
  assert.deepEqual([...new Set([...mount.matchAll(/\bpart\.(\w+)/g)].map(m => m[1]))].sort(), ['log', 'slot']);
  assert.equal([...page.matchAll(/overlayWhile\(/g)].length, 1);
});
