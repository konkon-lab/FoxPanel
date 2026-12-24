// 不能使用的包在市场页的显示和操作：页面挂载到模拟渲染器上(fake-nodes.ts)，宿主的接口是 window-a-stub.ts，文案为简体中文。
// 这个文件同时是页面代码里的 naive-ui，所以页面在各测试里用 load() 加载。
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h } from 'vue';
import type { MarketItem, Messages } from '@konkon-lab/foxpanel-sdk';
import { byClass, byTag, flush, load, mount, textOf, type, undo, type FakeNode } from './fake-nodes.ts';
import { define, market, nav, store } from './window-a-stub.ts';

// 组件库的控件：画成同名的节点，属性和处理函数原样记在节点上；对话框打开时才画内容
const control = (tag: string) => defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs, slots }) => () => (tag === 'n-modal' && attrs['show'] !== true ? null : h(tag, attrs, slots['default']?.())),
});
export const NButton = control('n-button');
export const NModal = control('n-modal');
export const NSelect = control('n-select');

registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'naive-ui' ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});

// 各页面注册的文案合成一份
const texts: Record<string, string> = {};
for (const { messages } of [await import('../components/window-market/src/i18n.ts')]) {
  for (const bundle of messages) Object.assign(texts, bundle['zh-Hans']);
}
define({ 'zh-Hans': texts } as Messages);

beforeEach(() => {
  Object.assign(store.comps, { rows: [], packs: [], unusable: [] });
  Object.assign(market, { items: [], pkg: null });
});

const itemOf = (name: string, more: Partial<MarketItem> = {}): MarketItem => ({
  name: `foxpanel-component-${name}`, version: '2.0.0', reason: null, description: '', date: '', publisher: 'alice', downloads: 0, repository: '',
  content: { kind: 'component', component: { id: `x.${name}`, form: 'service', name, code: false } }, ...more,
});

test('市场页：带包名打开时搜索框填入包名、只列出该包，不带包名时列出全部；搜索文字随输入记为页面里的位置', async () => {
  const { service } = await import('../components/window-market/src/place.ts');
  market.items = [itemOf('lyrics'), itemOf('clock')];
  // 打开市场页后的搜索框和列出的包
  const view = async (): Promise<{ search: FakeNode; names: () => string[] }> => {
    const root = mount(await load('../components/window-market/src/MarketPage.vue'));
    await flush();
    return { search: byTag(root, 'input')[0] ?? assert.fail('没有搜索框'), names: () => byClass(root, 'card').map(n => textOf(byTag(n, 'h2')[0]!)) };
  };
  service.open('foxpanel-component-lyrics');
  assert.equal(nav.page, 'market');
  const { search, names } = await view();
  assert.deepEqual([search.value, names()], ['foxpanel-component-lyrics', ['lyrics']]);
  for (const [text, at, listed] of [['clock', 'clock', ['clock']], ['', null, ['lyrics', 'clock']], ['clock', 'clock', ['clock']]] as const) {
    type(search, text);
    await flush();
    assert.deepEqual([nav.at, names()], [at, listed]);
  }
  // 切到别的页面再回来
  undo.pop()?.();
  assert.equal((await view()).search.value, 'clock');
  undo.pop()?.();
  service.open();
  const all = await view();
  assert.deepEqual([all.search.value, all.names()], ['', ['lyrics', 'clock']]);
});
