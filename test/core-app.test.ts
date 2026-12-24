import test from 'node:test';
import assert from 'node:assert/strict';
import { AppBridge, type AppBridgeDeps } from '../src/main/app.ts';
import type { KindOf, Received } from '../src/shared/host-protocol.ts';
import { parseManifest, providesOf } from '../src/shared/manifest.ts';
import type { Locale } from '../src/shared/public/base.ts';
import type { AppInfo } from '../src/shared/public/main.ts';

// 应用信息里的一个组件：清单是按最少的字段校验出来的，fields 是它自己的字段(入口、slot、provides、requires、contributes 等)
function comp(id: string, fields: Record<string, unknown>, on = true, active = on): AppInfo['components'][number] {
  const r = parseManifest({ id, name: { en: id }, version: '1.0.0', author: 'test', license: 'MIT', ...fields });
  assert.ok(r.ok, id);
  return { id, name: r.manifest.name, dir: `/components/${id}`, manifest: r.manifest, on, active, serves: active ? providesOf(r.manifest) : [] };
}
// 只有主进程入口、提供 provides 这些服务的组件的字段
const service = (provides: string[], more: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ main: 'main.js', provides: Object.fromEntries(provides.map(name => [name, {}])), ...more });

interface Rig {
  bridge: AppBridge;
  state: {
    locale: Locale;
    components: AppInfo['components'];
    runs: string[];               // 发起请求的进程中的组件
  };
  pushed: AppInfo[];              // 推给组件进程的应用信息
  done: string[];                 // 交给组件管理做的事
  clip: { text: string; fail: boolean };   // 系统剪贴板里的文字；fail = 读写都失败
  replies: unknown[][];           // 回给发请求的进程的
  logs: string[];                 // 日志，前面带级别
  ask(m: Received<KindOf<'app'>>): void;
}

function rig(over: Partial<AppBridgeDeps> = {}): Rig {
  const state: Rig['state'] = {
    locale: 'zh-Hans',
    components: [
      comp('a.shell', { slot: 'sidepage', page: 'page.js' }),
      comp('a.ime', service(['keyboard'], { requires: { output: { optional: true }, dictation: { optional: true } } })),
      comp('a.out', service(['output'])),
      comp('b.out', service(['output']), false),
      comp('a.mic', service(['dictation'], { requires: { keyboard: { optional: true } } })),
      comp('a.osc', service(['osc'])),
      comp('a.zh', { requires: { keyboard: {} }, contributes: { keyboard: {} } }),
    ],
    runs: ['a.ime', 'a.mic'],
  };
  const pushed: AppInfo[] = [];
  const done: string[] = [];
  const replies: unknown[][] = [];
  const logs: string[] = [];
  const clip = { text: 'copied', fail: false };
  const bridge = new AppBridge({
    hosts: () => ({ broadcast: m => { if (m.t === 'info') pushed.push(m.info); } }),
    version: '1.2.3',
    packaged: true,
    runtime: { startupMs: 1200, gpuVendor: null },
    locale: () => state.locale,
    components: () => state.components,
    setOn: (id, on) => { done.push(`setOn ${id} ${on}`); },
    clipboard: {
      readText: () => (clip.fail ? Promise.reject(new Error('locked')) : Promise.resolve(clip.text)),
      writeText: text => {
        if (clip.fail) return Promise.reject(new Error('locked'));
        clip.text = text;
        return Promise.resolve();
      },
    },
    log: (text, level = 'info') => { logs.push(`${level} ${text}`); },
    ...over,
  });
  const host = {
    reply: (req: number, value: unknown, error?: string): void => { replies.push(error === undefined ? [req, value] : [req, value, error]); },
    runs: (id: string): boolean => state.runs.includes(id),
  };
  return { bridge, state, pushed, done, clip, replies, logs, ask: m => bridge.message(m, host) };
}

test('应用信息：程序版本、是不是安装包里的程序、启动耗时和显卡厂商、界面语言、装着的全部组件，没有别的字段', () => {
  const r = rig();
  const info = r.bridge.info();
  assert.deepEqual(Object.keys(info).sort(), ['components', 'locale', 'packaged', 'runtime', 'version']);
  assert.deepEqual([info.version, info.packaged, info.runtime], ['1.2.3', true, { startupMs: 1200, gpuVendor: null }]);
  assert.equal(info.locale, 'zh-Hans');
  assert.deepEqual(info.components, r.state.components);
  // 组件带着目录和清单：语言组件的 contributes 原样在清单里
  const lang = info.components.find(c => c.manifest.contributes['keyboard'] !== undefined);
  assert.deepEqual([lang?.dir, lang?.manifest.contributes, lang?.active], ['/components/a.zh', { keyboard: {} }, true]);
  assert.deepEqual(Object.keys(lang ?? {}).sort(), ['active', 'dir', 'id', 'manifest', 'name', 'on', 'serves']);
});

test('应用信息：变了才推给组件进程，内容没变不推', () => {
  const r = rig();
  r.bridge.refresh();
  r.bridge.refresh();
  assert.equal(r.pushed.length, 1);
  assert.deepEqual(r.pushed[0], r.bridge.info());
  // 界面语言、组件的开关各变一次
  r.state.locale = 'ja';
  r.bridge.refresh();
  r.state.components = r.state.components.map(c => (c.id === 'b.out' ? { ...c, on: true, active: true } : c));
  r.bridge.refresh();
  r.bridge.refresh();
  assert.deepEqual(r.pushed.slice(1).map(i => [i.locale, i.components.find(c => c.id === 'b.out')?.on]), [['ja', false], ['ja', true]]);
});

test('通用请求：开关的只能是提供了发请求的组件清单 requires 里写的服务的组件(关着的、没在用的也算)，其他及未安装的 id 不予处理', () => {
  const r = rig();
  r.state.components = [...r.state.components, comp('a.win', { window: 'window.js' }), comp('c.out', service(['output']), true, false)];
  // 页面部件、自己、语言、提供别的服务的、主窗口页面、没装的组件、空串
  for (const id of ['a.shell', 'a.ime', 'a.zh', 'a.osc', 'a.win', 'x.none', '']) {
    r.ask({ t: 'setOn', component: 'a.ime', id, on: false });
    r.ask({ t: 'setOn', component: 'a.ime', id, on: true });
  }
  assert.deepEqual(r.done, []);
  r.ask({ t: 'setOn', component: 'a.ime', id: 'b.out', on: true });
  r.ask({ t: 'setOn', component: 'a.ime', id: 'c.out', on: false });
  r.ask({ t: 'setOn', component: 'a.ime', id: 'a.mic', on: false });
  // 另一个组件按它自己写的服务名算：a.mic 写了 keyboard，能开关提供 keyboard 的，无法开关发送目标
  r.ask({ t: 'setOn', component: 'a.mic', id: 'a.ime', on: false });
  r.ask({ t: 'setOn', component: 'a.mic', id: 'a.out', on: false });
  assert.deepEqual(r.done, ['setOn b.out true', 'setOn c.out false', 'setOn a.mic false', 'setOn a.ime false']);
  // 组件卸载后其 id 同样不予处理
  r.state.components = r.state.components.filter(c => c.id !== 'b.out');
  r.ask({ t: 'setOn', component: 'a.ime', id: 'b.out', on: false });
  assert.equal(r.done.length, 4);
  // 服务是必需的请求方同样算：能开关提供它的，开关不了别的
  r.state.components = [...r.state.components, comp('a.chat', service(['output'], { requires: { osc: {} } }))];
  r.state.runs = [...r.state.runs, 'a.chat'];
  r.ask({ t: 'setOn', component: 'a.chat', id: 'a.out', on: false });
  r.ask({ t: 'setOn', component: 'a.chat', id: 'a.osc', on: false });
  assert.deepEqual(r.done.slice(4), ['setOn a.osc false']);
});

test('通用请求：打开一个组件只交给组件管理开关那一个，处于停用状态的必需服务不包含在请求中', () => {
  const r = rig();
  r.state.components = [
    ...r.state.components.filter(c => c.id !== 'a.osc'),
    comp('a.osc', service(['osc']), false),
    comp('a.chat', service(['output'], { requires: { osc: {} } }), false),
  ];
  r.ask({ t: 'setOn', component: 'a.ime', id: 'a.chat', on: true });
  assert.deepEqual(r.done, ['setOn a.chat true']);
});

test('通用请求：开关组件的请求里写的组件要在发请求的那个进程里、是装着的组件；进程消息中格式错误的字段不予执行', () => {
  const r = rig();
  // 别的进程里的组件、没装的组件、无可用服务的组件无法冒用身份
  r.state.runs = ['a.mic'];
  r.ask({ t: 'setOn', component: 'a.ime', id: 'a.out', on: false });
  r.state.runs = ['x.none', 'a.osc'];
  r.ask({ t: 'setOn', component: 'x.none', id: 'a.out', on: false });
  r.ask({ t: 'setOn', component: 'a.osc', id: 'a.out', on: false });
  assert.deepEqual(r.done, []);
  // 组件进程发来的内容不可信：按 unknown 收窄
  r.state.runs = ['a.ime'];
  r.ask({ t: 'setOn', component: 'a.ime', id: 5, on: true });
  assert.deepEqual(r.done, []);
  // on 不是 true 的都算关
  r.ask({ t: 'setOn', component: 'a.ime', id: 'a.out', on: 'yes' });
  assert.deepEqual(r.done, ['setOn a.out false']);
  assert.deepEqual(r.replies, []);
});

test('通用请求：剪贴板读到文字回给发请求的进程，读取失败时返回空串；写入系统剪贴板失败时不抛出异常；失败各记一行日志', async () => {
  const r = rig();
  const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
  r.ask({ t: 'clipRead', req: 1 });
  await settle();
  r.ask({ t: 'clipWrite', text: 'new' });
  assert.equal(r.clip.text, 'new');
  r.ask({ t: 'clipRead', req: 2 });
  await settle();
  assert.deepEqual(r.logs, []);
  r.clip.fail = true;
  r.ask({ t: 'clipRead', req: 3 });
  r.ask({ t: 'clipWrite', text: 'lost' });
  await settle();
  assert.deepEqual(r.replies, [[1, 'copied'], [2, 'new'], [3, '']]);
  assert.deepEqual(r.logs, ['warn cannot read the clipboard: locked', 'warn cannot write the clipboard: locked']);
  assert.equal(r.clip.text, 'new');
  // 文字不是字符串的不写
  r.clip.fail = false;
  r.ask({ t: 'clipWrite', text: 5 });
  assert.equal(r.clip.text, 'new');
});
