// 把截图翻译的「提示词」一节挂载到模拟渲染器上测试(fake-nodes.ts)。
// 这个文件同时是组件代码里的 @konkon-lab/foxpanel-window 和 naive-ui，所以组件的代码在测试里加载。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h, reactive, ref, shallowRef } from 'vue';
import type { BusService, ComponentRow, Locale, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { componentRow, offer } from './component-row.ts';
import { byClass, flush, load, mount, textOf as shown, type FakeNode } from './fake-nodes.ts';
import type { Shared, TranslatorInfo } from '../components/screen-translate/src/state.ts';
import { textOf } from '../src/shared/manifest.ts';
import { defineMessages } from '../src/shared/messages.ts';

// 组件从 @konkon-lab/foxpanel-window 取得的接口：t 返回「键 各参数」
export { defineMessages, textOf };
export const locale = ref<Locale>('zh-Hans');
export const t = (key: string, params: Readonly<Record<string, string | number>> = {}): string => [key, ...Object.values(params)].join(' ');
export const store = reactive({
  comps: { rows: [] as ComponentRow[], packs: [] as PackInfo[] },
  settings: { components: { names: {} as Record<string, string> } },
});

// naive-ui 的控件：画成同名的节点
const control = (tag: string) => defineComponent({ inheritAttrs: false, setup: (_, { attrs, slots }) => () => h(tag, attrs, slots['default']?.()) });
export const NButton = control('n-button');
export const NInput = control('n-input');

registerHooks({
  resolve: (specifier, context, nextResolve) => (['@konkon-lab/foxpanel-window', 'naive-ui'].includes(specifier)
    ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});

const row = (id: string, name: string, pack?: string): ComponentRow => componentRow(id, { name, provides: [offer('translator')], ...(pack === undefined ? {} : { pack }) });

// 挂载这一节：组合包「甲」的主组件 p.main、子组件 p.mt，不属于组合包的 solo。pick 更新所选的翻译服务，返回所选服务的一行和提示条的文字
async function section(): Promise<{ pick(translator: TranslatorInfo): Promise<string[]> }> {
  Object.assign(store.comps, {
    rows: [row('p.main', '甲', 'pack-a'), row('p.mt', '翻译', 'pack-a'), row('solo', '单个')],
    packs: [{ name: 'pack-a', title: '包甲', version: '1.0.0', main: 'p.main', ids: ['p.main', 'p.mt'], lead: 'p.main' }],
  });
  store.settings.components.names = {};
  const { connect, SELF } = await import('../components/screen-translate/src/view.ts');
  const { IDLE_SHOT } = await import('../components/screen-translate/src/state.ts');
  const value = shallowRef<unknown>(null);
  connect({ state: { value }, bus: {} as BusService });
  const root: FakeNode = mount(await load('../components/screen-translate/src/PromptSection.vue'), () => ({ id: SELF }));
  return {
    async pick(translator) {
      const state: Shared = {
        connected: true, shot: IDLE_SHOT, reader: 'standard', library: { packs: [], downloading: null, downloadFault: null },
        engineFault: null, prompt: 'p', translator,
      };
      value.value = state;
      await flush();
      return [...byClass(root, 'using'), ...byClass(root, 'notice')].map(shown);
    },
  };
}

test('「提示词」一节：所选的翻译服务属于组合包时显示主组件的名字，重命名后随之更新', async () => {
  const { pick } = await section();
  assert.deepEqual(await pick({ id: 'p.mt', prompt: false }), ['st.translator 甲', 'st.promptUnused']);
  assert.deepEqual(await pick({ id: 'p.mt', prompt: null }), ['st.translator 甲', 'st.notRunning 甲']);
  store.settings.components.names = { 'p.main': '甲家' };
  assert.deepEqual(await pick({ id: 'p.mt', prompt: true }), ['st.translator 甲家']);
});

test('「提示词」一节：不属于组合包的翻译服务显示自己的名字，组件列表里没有的显示 id；未选用时仅显示提示', async () => {
  const { pick } = await section();
  assert.deepEqual(await pick({ id: 'solo', prompt: true }), ['st.translator 单个']);
  assert.deepEqual(await pick({ id: 'x.gone', prompt: null }), ['st.translator x.gone', 'st.notRunning x.gone']);
  assert.deepEqual(await pick({ id: null, prompt: null }), ['st.noTranslator']);
});
