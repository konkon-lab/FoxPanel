// 测试的辅助模块：代替组件代码里的 naive-ui，与 fake-nodes.ts 一起使用。控件画成同名的节点，属性和处理函数原样记在节点上；对话框打开时才画内容。
// 导入它之后加载的代码取得这里的控件，因此组件在各测试里用 load() 或 import() 加载。
import { registerHooks } from 'node:module';
import { defineComponent, h } from 'vue';

const control = (tag: string) => defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs, slots }) => () => (tag === 'n-modal' && attrs['show'] !== true ? null : h(tag, attrs, slots['default']?.())),
});
export const NButton = control('n-button');
export const NDropdown = control('n-dropdown');
export const NInput = control('n-input');
export const NModal = control('n-modal');
export const NSelect = control('n-select');
export const NSwitch = control('n-switch');

registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'naive-ui' ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});
