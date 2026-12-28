// 输入法组件的主窗口部分：语言组件详情里的「基础设置」一节依据主进程部分发布的语言信息显示，操作经总线发送。
// 挂载到模拟渲染器上(fake-nodes.ts)，宿主的接口是 window-a-stub.ts。组件代码里的 naive-ui 是 naive-stub.ts，所以组件在测试里用 import() 加载。
import test from 'node:test';
import assert from 'node:assert/strict';
import { shallowRef, type Component } from 'vue';
import { loadWindow } from './component-context.ts';
import { byClass, byTag, fire, flush, mount, textOf, type FakeNode } from './fake-nodes.ts';
import './naive-stub.ts';
import { openedDirs } from './window-a-stub.ts';
import { MODE, NO_WORDS, SOGOU, WORDS, WORDS_DIR, type LangsInfo, type WordsState } from '../components/ime/src/channels.ts';

const INFO: LangsInfo = {
  langs: [
    { id: 'x.zh', pinyin: true, modes: [{ id: 'simplified', label: '简体' }, { id: 'traditional', label: '繁体' }] },
    { id: 'x.ko', pinyin: false, modes: [{ id: 'default', label: '韩文' }] },
  ],
  modes: { 'x.zh': 'simplified' },
  sogou: { words: 0, importing: false, error: null },
  words: NO_WORDS,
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
    return [button().props['loading'], byTag(root, 'p').map(textOf).at(-2)];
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

test('个人词库：打开对话框时读出词库；搜索、翻页、添加、删除、导出、导入、清空各发一个操作；失败的原因和导出的文件在操作之后才显示', async t => {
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
  await flush();
  const root = mount(sections[0] ?? assert.fail('没有登记「基础设置」一节'), () => ({ id: 'x.zh' }));
  const button = (label: string): FakeNode => byTag(root, 'n-button').find(b => textOf(b) === label) ?? assert.fail(`没有「${label}」按钮`);
  const ops = (): unknown[] => sent.splice(0).map(([channel, op]) => (assert.equal(channel, WORDS), op));
  const publish = async (words: Partial<WordsState>): Promise<void> => {
    value.value = { ...INFO, words: { ...NO_WORDS, loaded: true, ...words } };
    await flush();
  };

  // 没有读出过时说明是用途，读出后是条数；对话框关着时不画内容
  assert.equal(byTag(root, 'p').map(textOf).at(-1), 'ime.wordsDesc');
  assert.equal(byTag(root, 'n-input').length, 0);
  fire(button('ime.wordsManage'), 'onClick');
  await flush();
  assert.deepEqual(ops(), [{ op: 'view', query: '', page: 0 }, { op: 'load' }]);
  await publish({ total: 120, matched: 120, items: [{ text: '你好', code: 'ni hao', count: 3 }, { text: '雅诺狐', code: 'ya nuo hu', count: 1 }], files: ['b.txt', 'a.txt'] });
  assert.equal(byTag(root, 'p').map(textOf).find(text => text === 'ime.wordsCount'), 'ime.wordsCount');
  assert.deepEqual(byClass(root, 'row').slice(1).map(row => byTag(row, 'span').map(textOf)), [['你好', 'ni hao', '3'], ['雅诺狐', 'ya nuo hu', '1']]);

  const [word, code, search] = byTag(root, 'n-input');
  assert.ok(word && code && search);
  fire(search, 'onUpdate:value', '好');
  assert.deepEqual(ops(), [{ op: 'view', query: '好', page: 0 }]);
  const [prev, next] = byClass(root, 'turn');
  assert.ok(prev && next);
  assert.deepEqual([prev.props['disabled'], next.props['disabled']], [true, false]);
  fire(next, 'onClick');
  assert.deepEqual(ops(), [{ op: 'view', query: '好', page: 1 }]);

  // 添加：词变了就请主进程部分给拼音，给出的填进拼音框；改过拼音后不再覆盖
  fire(word, 'onUpdate:value', '银行');
  assert.deepEqual(ops(), [{ op: 'reading', text: '银行' }]);
  await publish({ reading: { text: '银行', code: 'yin xing' } });
  assert.equal(byTag(root, 'n-input')[1]?.props['value'], 'yin xing');
  fire(code, 'onUpdate:value', 'yin hang');
  await publish({ reading: { text: '银行', code: 'yin xing' }, total: 1 });
  assert.equal(byTag(root, 'n-input')[1]?.props['value'], 'yin hang');
  assert.equal(byClass(root, 'message').length, 0);
  fire(button('ime.wordsAdd'), 'onClick');
  assert.deepEqual(ops(), [{ op: 'add', text: '银行', code: 'yin hang' }]);
  await publish({ error: 'code', total: 1, items: [{ text: '你好', code: 'ni hao', count: 3 }], files: ['b.txt', 'a.txt'] });
  assert.deepEqual(byClass(root, 'message').map(textOf), ['ime.wordsErr.code']);

  fire(byClass(root, 'del')[0] ?? assert.fail('没有删除按钮'), 'onClick');
  assert.deepEqual(ops(), [{ op: 'remove', words: [{ text: '你好', code: 'ni hao' }] }]);
  fire(button('ime.wordsExport'), 'onClick');
  assert.deepEqual(ops(), [{ op: 'export' }]);
  await publish({ saved: 'pinyin-1.txt', total: 1, files: ['b.txt', 'a.txt'] });
  assert.deepEqual(byClass(root, 'message').map(textOf), ['ime.wordsSaved']);
  // 导入的文件默认是最新的一个
  fire(button('ime.wordsImport'), 'onClick');
  assert.deepEqual(ops(), [{ op: 'import', file: 'b.txt' }]);
  fire(button('ime.wordsFolder'), 'onClick');
  assert.deepEqual(openedDirs, [WORDS_DIR]);
  // 清空要先确认
  fire(button('ime.wordsClear'), 'onClick');
  await flush();
  assert.deepEqual(ops(), []);
  fire(byTag(root, 'n-button').filter(b => textOf(b) === 'ime.wordsClear').at(-1)!, 'onClick');
  assert.deepEqual(ops(), [{ op: 'clear' }]);

  // 执行中各按钮不可点；主进程部分退出时复位
  await publish({ busy: true, total: 1, items: [{ text: '你好', code: 'ni hao', count: 3 }] });
  assert.equal(button('ime.wordsExport').props['disabled'], true);
  value.value = null;
  await flush();
  assert.equal(button('ime.wordsExport').props['disabled'], false);
});
