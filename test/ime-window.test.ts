// 输入法组件的主窗口部分：语言组件详情里的「基础设置」一节依据主进程部分发布的语言信息显示，操作经总线发送。
// 挂载到模拟渲染器上(fake-nodes.ts)，宿主的接口是 window-a-stub.ts。这个文件同时是组件代码里的 naive-ui，所以组件在测试里用 import() 加载。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h, shallowRef, type Component } from 'vue';
import { loadWindow } from './component-context.ts';
import { byTag, fire, flush, mount, textOf, type FakeNode } from './fake-nodes.ts';
import './window-a-stub.ts';
import { MODE, SOGOU, type LangsInfo } from '../components/ime/src/channels.ts';

// 组件库的控件：画成同名的节点，属性和处理函数原样记在节点上
const control = (tag: string) => defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs, slots }) => () => h(tag, attrs, slots['default']?.()),
});
export const NButton = control('n-button');
export const NSelect = control('n-select');

registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'naive-ui' ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});

const INFO: LangsInfo = {
  langs: [
    { id: 'x.zh', pinyin: true, modes: [{ id: 'simplified', label: '简体' }, { id: 'traditional', label: '繁体' }] },
    { id: 'x.ko', pinyin: false, modes: [{ id: 'default', label: '韩文' }] },
  ],
  modes: { 'x.zh': 'simplified' },
  sogou: { words: 0, importing: false, error: null },
};

test('输入法组件的主窗口部分：依据发布的语言信息显示；选择模式后立即更新，随后以发布的一份为准；状态为 null 或格式不对时保留上一份；导入按钮在主进程部分退出时复位', async t => {
  const value = shallowRef<unknown>(INFO);
  const sent: [string, unknown][] = [];
  const sections: Component[] = [];
  const { default: ime } = await import('../components/ime/src/window.ts');
  await loadWindow(t, ime, {
    i18n: { define: () => undefined },
    state: { value },
    bus: { send: (channel, data) => { sent.push([channel, data]); }, on: () => () => undefined },
    window: {
      add: (_table, entry) => {
        sections.push(entry.component as Component);
        return () => undefined;
      },
    },
  }, { provided: { components: {} } });
  await flush();   // 等待使用 components 服务的部分启动
  const view = sections[0] ?? assert.fail('没有登记「基础设置」一节');
  const root = mount(view, () => ({ id: 'x.zh' }));
  const mode = (): unknown => byTag(root, 'n-select')[0]?.props['value'];
  const button = (): FakeNode => byTag(root, 'n-button')[0] ?? assert.fail('没有导入按钮');

  // 主窗口加载时已发布的一份随即可用，不经总线请求
  assert.equal(mode(), 'simplified');
  assert.deepEqual(sent, []);
  assert.equal(byTag(mount(view, () => ({ id: 'x.ko' })), 'section').length, 0);

  fire(byTag(root, 'n-select')[0]!, 'onUpdate:value', 'traditional');
  await flush();
  assert.equal(mode(), 'traditional');
  assert.deepEqual(sent, [[MODE, { id: 'x.zh', mode: 'traditional' }]]);
  for (const broken of [null, { langs: 'x' }]) {
    value.value = broken;
    await flush();
    assert.equal(mode(), 'traditional');
  }
  value.value = INFO;
  await flush();
  assert.equal(mode(), 'simplified');

  // 导入搜狗词库：按钮和说明依据发布的导入情况显示
  const publish = async (sogou: Partial<LangsInfo['sogou']> | null): Promise<[unknown, string | undefined]> => {
    value.value = sogou && { ...INFO, sogou: { ...INFO.sogou, ...sogou } };
    await flush();
    return [button().props['loading'], byTag(root, 'p').map(textOf).at(-1)];
  };
  fire(button(), 'onClick');
  assert.deepEqual(sent.at(-1), [SOGOU, undefined]);
  assert.deepEqual(await publish({ importing: true }), [true, 'ime.sogouDesc']);
  assert.deepEqual(await publish({ error: '未找到搜狗用户词库' }), [false, '未找到搜狗用户词库']);
  assert.deepEqual(await publish({ words: 12 }), [false, 'ime.sogouDone']);

  // 导入期间主进程部分退出(状态为 null)、重新加载：按钮复位，说明保留
  assert.deepEqual(await publish({ words: 12, importing: true }), [true, 'ime.sogouDone']);
  assert.deepEqual(await publish(null), [false, 'ime.sogouDone']);
  assert.deepEqual(await publish({ words: 12 }), [false, 'ime.sogouDone']);
});
