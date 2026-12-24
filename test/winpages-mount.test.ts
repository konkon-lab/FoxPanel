// 把日志框、依赖图、设置页的虚拟麦克风一节、版本一行和配置项一行、新版本弹窗、模型文件一节、费用柱形图和翻译模型的说明挂载到模拟渲染器上测试(fake-nodes.ts)。
// 这个文件同时是组件代码里的 @konkon-lab/foxpanel-window，所以组件在各测试里用 load() 加载；
// 设置组件和共用零件里的 naive-ui 也是这个文件(下面的 NButton、NModal、NInput)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h, markRaw, reactive, ref, shallowRef } from 'vue';
import type { WindowComponentsService } from '@konkon-lab/foxpanel-sdk';
import { loadWindow } from './component-context.ts';
import { componentRow as row, offer } from './component-row.ts';
import { byClass, byTag, fire, flush, load, mount, textOf, undo, type FakeNode } from './fake-nodes.ts';
import { comps } from '../components/_shared/window/components-service.ts';
import { isDrawable } from '../components/window-settings/src/drawable.ts';
import { textOf as textIn } from '../src/shared/manifest.ts';
import { defineMessages } from '../src/shared/messages.ts';
import type { Locale, LogEntry } from '../src/shared/public/base.ts';
import type { ComponentRow } from '../src/shared/public/components.ts';
import type { UpdateNote, UpdateRelease, UpdateState, VirtualMicAct, VirtualMicRow, VirtualMicView } from '../src/shared/public/fox.ts';
import type { SettingDef } from '../src/shared/public/manifest.ts';

// 组件从 @konkon-lab/foxpanel-window 获取的接口：t 返回「语言 键 各参数」
export { defineMessages, textIn as textOf };
export const locale = ref<Locale>('zh-Hans');
export const t = (key: string, params: Readonly<Record<string, string | number>> = {}): string => [locale.value, key, ...Object.values(params)].join(' ');
export const store = reactive({ comps: { rows: [] as ComponentRow[] }, version: '1.0.0', update: { state: 'idle' } as UpdateState });

// 设置组件使用的 fox：虚拟麦克风的情况均经推送到达，读取一直不应答；推送的监听、发出的操作、更新的调用、打开的地址均有记录
const micListeners: ((view: VirtualMicView) => void)[] = [];
const micActs: VirtualMicAct[] = [];
const updateCalls: string[] = [];
const openedUrls: string[] = [];
const noteUpdate = (name: string) => (): Promise<void> => {
  updateCalls.push(name);
  return Promise.resolve();
};
export const fox = {
  updateCheck: noteUpdate('check'),
  updateDownload: noteUpdate('download'),
  updateInstall: noteUpdate('install'),
  onCloseAsk(): void { /* 关闭询问不在这里测试 */ },
  virtualMic: (): Promise<VirtualMicView> => new Promise(() => { /* 不应答 */ }),
  onVirtualMic(fn: (view: VirtualMicView) => void): void {
    micListeners.push(fn);
  },
  virtualMicAct(act: VirtualMicAct): Promise<void> {
    micActs.push(act);
    return Promise.resolve();
  },
  openExternal(url: string): Promise<void> {
    openedUrls.push(url);
    return Promise.resolve();
  },
};

// 设置组件用的 naive-ui：按钮画成 button 节点，类型和禁用记在属性上，禁用时点了不发 click(和真的一样)；弹窗显示时画成 modal 节点，其 onClose 相当于点击遮罩
export const NButton = defineComponent({
  props: { type: { type: String, default: 'default' }, disabled: Boolean },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () => h('button', { type: props.type, disabled: props.disabled, onClick: (e: unknown) => { if (!props.disabled) emit('click', e); } }, slots['default']?.());
  },
});
export const NModal = defineComponent({
  props: { show: Boolean },
  emits: ['update:show'],
  setup(props, { emit, slots }) {
    return () => (props.show ? h('modal', { onClose: () => { emit('update:show', false); } }, slots['default']?.()) : null);
  },
});
// 配置项一行用的文字框和控件：各画成一个节点
export const NInput = defineComponent({ props: { value: String }, render: () => h('input') });
export const SettingControl = defineComponent({ props: ['owner', 'def', 'value', 'config', 'width'], render: () => h('control') });

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@konkon-lab/foxpanel-window') return { url: import.meta.url, shortCircuit: true };
    if (specifier === 'naive-ui' && /\/(?:window-settings\/src|_shared\/window)\//.test(context.parentURL ?? '')) return { url: import.meta.url, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

// 带这个 class 的各节点的文字
const textsOf = (root: FakeNode, name: string): string[] => byClass(root, name).map(textOf);

// ---- 日志框 ----

// 一行日志；drawn 记录每一行的渲染次数(每次渲染读取一次该行内容)
const drawn = new Map<number, number>();
function line(id: number, source = 'yanuo.demo'): LogEntry {
  return markRaw({
    id, level: 'info' as const, source, time: new Date(2026, 10, 20, 12, 0, id).getTime(),
    get text() {
      drawn.set(id, (drawn.get(id) ?? 0) + 1);
      return `sent: ${id}`;
    },
  });
}
const total = (): number => [...drawn.values()].reduce((a, b) => a + b, 0);

test('日志框：每行的内容和分段；头部裁剪、尾部新增行时，保留的行不重绘', async () => {
  const LogLines = await load('../components/window-logs/src/LogLines.vue');
  drawn.clear();
  store.comps.rows = [];
  const lines = shallowRef([1, 2, 3, 4, 5].map(id => line(id)));
  const root = mount(LogLines, () => ({ lines: lines.value }));
  const rows = (): string[] => byClass(root, 'll').map(textOf);
  assert.deepEqual(rows(), [1, 2, 3, 4, 5].map(id => `2026-11-20 12:00:0${id}[I]demosent: ${id}`));
  assert.deepEqual(byClass(root, 'll').map(n => [n.props['class'], n.props['style']]).at(0), ['ll info', { '--src': '#9fd38a' }]);
  assert.deepEqual(byClass(root, 'hot').map(textOf).slice(0, 2), [' 1', ' 2']);
  assert.equal(total(), 5);

  // 行数达到上限：头部裁剪两行，尾部新增两行
  lines.value = [...lines.value.slice(2), line(6), line(7)];
  await flush();
  assert.deepEqual(rows().map(r => r.slice(-1)), ['3', '4', '5', '6', '7']);
  assert.deepEqual([3, 4, 5, 6, 7].map(id => drawn.get(id)), [1, 1, 1, 1, 1]);

  // 内容没变的一组新数组：一行都不重画
  lines.value = [...lines.value];
  await flush();
  assert.equal(total(), 7);
});

test('日志框：组件管理启用、来源为列表中的组件时显示跳转箭头(compact 时不显示)，点击后经 components 服务打开详情；文字随界面语言切换', async () => {
  const LogLines = await load('../components/window-logs/src/LogLines.vue');
  const opened: string[] = [];
  const service = { openComponent(id: string): void { opened.push(id); } } as unknown as WindowComponentsService;
  comps.value = service;
  undo.push(() => { comps.value = null; });
  drawn.clear();
  store.comps.rows = [];
  locale.value = 'zh-Hans';
  const compact = ref(false);
  const lines = shallowRef([line(1), line(2, ''), line(3, 'yanuo.other')]);
  const root = mount(LogLines, () => ({ lines: lines.value, compact: compact.value }));
  assert.equal(byClass(root, 'go').length, 0);
  assert.equal(textOf(byClass(root, 'll')[1]!), '2026-11-20 12:00:02[I]hostsent: 2');

  // 列表中加入该组件后：仅该组件的行重绘
  store.comps.rows = [{ id: 'yanuo.demo' } as ComponentRow];
  await flush();
  const [go] = byClass(root, 'go');
  assert.equal(byClass(root, 'go').length, 1);
  assert.equal(go?.parent, byClass(root, 'll')[0]);
  assert.deepEqual([go?.props['title'], go?.props['aria-label']], ['zh-Hans log.goto demo', 'zh-Hans log.goto demo']);
  assert.deepEqual([1, 2, 3].map(id => drawn.get(id)), [2, 1, 1]);
  fire(go!, 'onClick');
  assert.deepEqual(opened, ['yanuo.demo']);

  locale.value = 'en';
  await flush();
  assert.equal(byClass(root, 'go')[0]?.props['title'], 'en log.goto demo');

  // 组件管理停用时没有箭头，重新启用后恢复
  comps.value = null;
  await flush();
  assert.equal(byClass(root, 'go').length, 0);
  comps.value = service;
  await flush();
  assert.equal(byClass(root, 'go').length, 1);

  compact.value = true;
  await flush();
  assert.equal(byClass(root, 'go').length, 0);
  assert.equal(byClass(root, 'term')[0]?.props['class'], 'term compact');
});

test('日志框：显示的最后一行变化时才滚动到底部；内容未变或用户已向上滚动时保持位置', async () => {
  const LogLines = await load('../components/window-logs/src/LogLines.vue');
  locale.value = 'zh-Hans';
  const lines = shallowRef([line(1), line(2), line(3)]);
  const root = mount(LogLines, () => ({ lines: lines.value }));
  const [box] = byClass(root, 'term');
  assert.ok(box);
  await flush();
  // 框高 220，内容高 500，位于顶部(未滚动)
  Object.assign(box, { scrollHeight: 500, clientHeight: 220, scrollTop: 0 });

  // 其他来源产生日志：筛选结果仍为这三行，仅数组为新对象
  lines.value = [...lines.value];
  await flush();
  assert.equal(box.scrollTop, 0);

  lines.value = [...lines.value, line(4)];
  await flush();
  assert.equal(box.scrollTop, 500);

  // 行数到上限：行数不变，最后一行是新的
  box.scrollTop = 0;
  lines.value = [...lines.value.slice(1), line(5)];
  await flush();
  assert.equal(box.scrollTop, 500);

  // 用户向上滚动后，新增行时保持位置；滚动回距底部 24 像素以内时恢复自动滚动
  box.scrollTop = 100;
  fire(box, 'onScroll');
  lines.value = [...lines.value, line(6)];
  await flush();
  assert.equal(box.scrollTop, 100);
  box.scrollTop = 270;
  fire(box, 'onScroll');
  lines.value = [...lines.value, line(7)];
  await flush();
  assert.equal(box.scrollTop, 500);

  // 一行都没有时显示空的提示
  lines.value = [];
  await flush();
  assert.deepEqual(byClass(root, 'empty').map(textOf), ['zh-Hans log.empty']);
});

// ---- 依赖图 ----

// 依赖图使用的浏览器接口：动画帧存入 frames 队列，由测试逐帧执行；尺寸监听和 window 事件由测试触发
function fakeBrowser(): { frames: (() => void)[]; play(): void; resize(width: number, height: number): void; emit(type: string): void } {
  const frames: (() => void)[] = [];
  const observers: ((entries: { contentRect: { width: number; height: number } }[]) => void)[] = [];
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const fakes: Record<string, unknown> = {
    requestAnimationFrame(step: (time: number) => void): number {
      return frames.push(() => step(0));
    },
    cancelAnimationFrame(): void {
      frames.length = 0;
    },
    ResizeObserver: class {
      constructor(report: (typeof observers)[number]) {
        observers.push(report);
      }

      observe(): void {}
      disconnect(): void {}
    },
    window: {
      addEventListener(type: string, fn: (e: unknown) => void): void {
        listeners.set(type, (listeners.get(type) ?? new Set()).add(fn));
      },
      removeEventListener(type: string, fn: (e: unknown) => void): void {
        listeners.get(type)?.delete(fn);
      },
    },
  };
  const globals = globalThis as Record<string, unknown>;
  const before = Object.keys(fakes).map(k => [k, Object.getOwnPropertyDescriptor(globals, k)] as const);
  for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globals, k, { value: v, configurable: true, writable: true });
  undo.push(() => {
    for (const [k, d] of before) {
      if (d) Object.defineProperty(globals, k, d);
      else delete globals[k];
    }
  });
  return {
    frames,
    // 逐帧执行，直至模拟停止且队列中没有待执行的帧
    play() {
      for (let n = 0; frames.length; n++) {
        assert.ok(n < 5000, '模拟应当自己停下');
        frames.shift()?.();
      }
    },
    resize: (width, height) => { for (const report of observers) report([{ contentRect: { width, height } }]); },
    emit: type => { for (const fn of listeners.get(type) ?? []) fn({}); },
  };
}

// 两个分组各四个组件；a1 提供两个服务，b1 用其中的 svc
function running(): WindowComponentsService {
  const group = (key: string, rows: ComponentRow[]): unknown => ({ key, title: key, rows });
  return {
    tree: [
      group('a', [row('a1', { provides: [offer('svc'), offer('more')] }), row('a2'), row('a3'), row('a4')]),
      group('b', [row('b1', { requires: [{ name: 'svc', id: 'a1', on: true }] }), row('b2'), row('b3'), row('b4')]),
    ],
  } as unknown as WindowComponentsService;
}
const pointer = { clientX: 10, clientY: 20, preventDefault(): void {} };

test('依赖图：拖动后在连线上松开，连线的提示框保持显示；在空白处松开，高亮和提示框隐藏', async t => {
  const browser = fakeBrowser();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  locale.value = 'zh-Hans';
  comps.value = running();
  const root = mount(await load('../components/window-deps/src/DepsPage.vue'));
  await flush();
  const [tip] = byClass(root, 'tip');
  const [page] = byClass(root, 'page');
  const a1 = byClass(root, 'node')[2];
  const toA1 = byClass(root, 'link')[1];   // 分组 a → a1
  assert.ok(tip && page && a1 && toA1?.children[0]);
  assert.equal(tip.style['display'], 'none');

  // 按住 a1 拖离原位，移动到与其相连的连线上松开
  fire(a1, 'onMouseenter', pointer);
  fire(a1, 'onMousedown', pointer);
  fire(a1, 'onMouseleave', pointer);
  fire(toA1.children[0], 'onMouseenter', pointer);
  browser.emit('mouseup');
  t.mock.timers.tick(300);
  await flush();
  assert.notEqual(tip.style['display'], 'none');
  assert.equal(textOf(tip), 'zh-Hans deps.tipCall Group [a] a1');
  assert.equal(toA1.props['class'], 'link hot');

  // 离开连线：提示框在 300 毫秒后隐藏，高亮取消
  fire(toA1.children[0], 'onMouseleave', pointer);
  t.mock.timers.tick(300);
  await flush();
  assert.equal(tip.style['display'], 'none');
  assert.equal(page.props['class'], 'page');

  // 按住 a1 拖到空白处松手
  fire(a1, 'onMouseenter', pointer);
  fire(a1, 'onMousedown', pointer);
  fire(a1, 'onMouseleave', pointer);
  await flush();
  assert.equal(a1.props['class'], 'node hot');
  assert.notEqual(tip.style['display'], 'none');
  assert.match(textOf(tip), /zh-Hans deps\.tipProvides svczh-Hans comp\.commamore$/);
  browser.emit('mouseup');
  t.mock.timers.tick(300);
  await flush();
  assert.equal(tip.style['display'], 'none');
  assert.equal(page.props['class'], 'page');
  assert.equal(byClass(root, 'hot').length, 0);
});

test('依赖图：FoxPanel 节点的提示框列出宿主给组件的服务：页面根上下文的 i18n、overlay(与 panelpage-host.test.ts 核对的一致)，和各组件均有的 relay', async () => {
  fakeBrowser();
  locale.value = 'zh-Hans';
  comps.value = running();
  const root = mount(await load('../components/window-deps/src/DepsPage.vue'));
  await flush();
  const [host] = byClass(root, 'node');
  assert.ok(host);
  fire(host, 'onMouseenter', pointer);
  await flush();
  assert.deepEqual(textsOf(root, 'tip'), ['zh-Hans deps.tipComponent FoxPanelzh-Hans deps.tipProvides i18nzh-Hans comp.commaoverlayzh-Hans comp.commarelay']);
});

test('依赖图：首次获得画布尺寸时执行一次收拢；此后尺寸变化时已停止的图保持不变，新的宽高在下次建图时生效', async () => {
  const browser = fakeBrowser();
  comps.value = running();
  const root = mount(await load('../components/window-deps/src/DepsPage.vue'));
  const [svg] = byClass(root, 'page')[0]?.children ?? [];
  assert.ok(svg);
  // 节点外框的宽高比(viewBox 四周各留了 100)
  const shape = async (): Promise<number> => {
    await flush();
    const [, , width = 0, height = 0] = String(svg.props['viewBox']).split(' ').map(Number);
    return (width - 200) / (height - 200);
  };
  browser.play();

  browser.resize(600, 600);
  assert.equal(browser.frames.length, 1);
  browser.play();
  const square = await shape();

  browser.resize(1800, 300);
  assert.equal(browser.frames.length, 0);
  assert.equal(await shape(), square);

  comps.value = running();
  await flush();
  assert.equal(browser.frames.length, 1);
  browser.play();
  const wide = await shape();
  assert.ok(wide > square * 1.5, `方画布 ${square}，宽画布 ${wide}`);
});

// ---- 设置页的虚拟麦克风 ----

const MIC_NAME = 'CABLE Output (VB-Audio Virtual Cable)';
const MIC_DRIVER: VirtualMicView['driver'] = { name: 'Test Driver', vendor: 'Test Vendor', site: 'https://driver.example', terms: 'donationware', included: true };

// 挂载虚拟麦克风一节，推来编号 0 那一支的情况(row 改其中几项)、安装的情况和驱动的信息，等它画好
async function showMic(row: Partial<VirtualMicRow>, setup: VirtualMicView['setup'] = { running: null, last: null }, driver: VirtualMicView['driver'] = MIC_DRIVER): Promise<FakeNode> {
  const root = mount(await load('../components/window-settings/src/VirtualMicRows.vue'));
  const mic: VirtualMicRow = { index: 0, name: MIC_NAME, device: { kind: 'running' }, ready: true, capturing: null, endpoint: { state: 'active', db: 0, mute: false }, ...row };
  for (const fn of micListeners) fn({ driver, mics: [mic], setup });
  await flush();
  micActs.length = 0;
  return root;
}
test('设置页的虚拟麦克风：未安装时第一行是「未安装」、说明和主按钮「安装」，下面是安装说明，点了发 install；没有行下提示和录音音量', async () => {
  const root = await showMic({ device: { kind: 'absent' }, endpoint: null });
  assert.deepEqual(textsOf(root, 'tag'), ['zh-Hans vm.absent']);
  assert.deepEqual(textsOf(root, 'desc'), ['zh-Hans vm.descAbsent Test Driver']);
  assert.deepEqual(textsOf(root, 'note'), ['zh-Hans vm.installNote']);
  const [button, ...more] = byTag(root, 'button');
  assert.ok(button);
  assert.deepEqual([more.length, button.props['type'], button.props['disabled'], textOf(button)], [0, 'primary', false, 'zh-Hans vm.install']);
  assert.deepEqual([byClass(root, 'notice').length, byClass(root, 'volume').length], [0, 0]);
  fire(button, 'onClick');
  assert.deepEqual(micActs, [{ action: 'install' }]);
});

test('设置页的虚拟麦克风：正在装时标签转圈、按钮点不了、没有安装说明；已取消、装不上时行下有提示，装不上的带那一步和错误码', async () => {
  let root = await showMic({ device: { kind: 'absent' }, endpoint: null }, { running: 'install', last: null });
  const [tag] = byClass(root, 'tag');
  assert.ok(tag);
  assert.deepEqual([textOf(tag), byClass(tag, 'spin').length, byClass(root, 'note').length], ['zh-Hans vm.installing', 1, 0]);
  const [busy] = byTag(root, 'button');
  assert.ok(busy);
  assert.deepEqual([busy.props['disabled'], textOf(busy)], [true, 'zh-Hans vm.install']);
  fire(busy, 'onClick');
  assert.deepEqual(micActs, []);

  root = await showMic({ device: { kind: 'absent' }, endpoint: null }, { running: null, last: { action: 'install', outcome: 'failed', step: 'elevate', code: 0xe000022f } });
  assert.deepEqual(byClass(root, 'notice').map(n => [n.props['class'], textOf(n)]), [['notice error', 'zh-Hans vm.failed elevate 0xE000022F']]);
  root = await showMic({ device: { kind: 'absent' }, endpoint: null }, { running: null, last: { action: 'install', outcome: 'failed', step: 'setup', code: 0 } });
  assert.deepEqual(textsOf(root, 'notice'), ['zh-Hans vm.failed setup']);
  root = await showMic({ device: { kind: 'absent' }, endpoint: null }, { running: null, last: { action: 'install', outcome: 'cancelled' } });
  assert.deepEqual(byClass(root, 'notice').map(n => [n.props['class'], textOf(n)]), [['notice warn', 'zh-Hans vm.cancelled']]);
});

test('设置页的虚拟麦克风：正在装而设备在运行时照运行中画；安装在 check 这一步被拒绝时是「需要重启计算机」，没有按钮和提示；播放设备被禁用时说明写出它的名称，麦克风被禁用时说明是麦克风', async () => {
  let root = await showMic({}, { running: 'install', last: null });
  assert.deepEqual([textsOf(root, 'tag'), byClass(root, 'spin').length, byTag(root, 'button').length, byClass(root, 'volume').length], [['zh-Hans vm.usable'], 0, 0, 1]);

  root = await showMic({ device: { kind: 'absent' }, endpoint: null }, { running: null, last: { action: 'install', outcome: 'failed', step: 'check', code: 0 } });
  assert.deepEqual([textsOf(root, 'tag'), textsOf(root, 'desc')], [['zh-Hans vm.restart'], ['zh-Hans vm.descRestart']]);
  assert.deepEqual([byTag(root, 'button').length, byClass(root, 'note').length, byClass(root, 'notice').length], [0, 0, 0]);

  root = await showMic({ device: { kind: 'playbackoff', playback: 'CABLE Input' } });
  assert.deepEqual([textsOf(root, 'tag'), textsOf(root, 'desc'), byTag(root, 'button').length], [['zh-Hans vm.disabled'], ['zh-Hans vm.descPlaybackOff CABLE Input'], 0]);
  root = await showMic({ device: { kind: 'disabled' }, endpoint: { state: 'disabled', db: null, mute: null } });
  assert.deepEqual(textsOf(root, 'desc'), ['zh-Hans vm.descEndpointOff']);
});

test('设置页的虚拟麦克风：出错和正在重新连接时只有标签和说明，没有按钮', async () => {
  let root = await showMic({ device: { kind: 'problem', code: 10 } });
  assert.deepEqual([textsOf(root, 'tag'), textsOf(root, 'desc'), byTag(root, 'button').length], [['zh-Hans vm.error'], ['zh-Hans vm.descProblem 10'], 0]);
  root = await showMic({ device: { kind: 'reconnecting' } });
  assert.deepEqual([textsOf(root, 'tag'), textsOf(root, 'desc'), byTag(root, 'button').length], [['zh-Hans vm.reconnecting'], ['zh-Hans vm.descReconnecting'], 0]);
});

test('设置页的虚拟麦克风：运行中是「可用」和带名字的用法，第二行是录音音量；高于 0 dB 和静音时数值是注意的颜色，「恢复为 0 dB」「取消静音」都发 gain；0 dB 时没有按钮', async () => {
  let root = await showMic({});
  assert.deepEqual(textsOf(root, 'tag'), ['zh-Hans vm.usable']);
  assert.deepEqual(textsOf(root, 'desc'), [`zh-Hans vm.descUsage ${MIC_NAME}`, 'zh-Hans vm.volumeDesc']);
  assert.deepEqual(byClass(root, 'value').map(n => [n.props['class'], textOf(n)]), [['value', '0 dB']]);
  assert.deepEqual(byTag(root, 'button'), []);

  root = await showMic({ endpoint: { state: 'active', db: 30, mute: false } });
  assert.deepEqual(byClass(root, 'value').map(n => [n.props['class'], textOf(n)]), [['value warn', '+30.0 dB']]);
  const [restore] = byTag(root, 'button');
  assert.ok(restore);
  assert.equal(textOf(restore), 'zh-Hans vm.restoreGain');
  fire(restore, 'onClick');
  assert.deepEqual(micActs, [{ action: 'gain', mic: 0 }]);

  root = await showMic({ endpoint: { state: 'active', db: -6, mute: true } });
  assert.deepEqual(byClass(root, 'value').map(n => [n.props['class'], textOf(n)]), [['value warn', 'zh-Hans vm.muted']]);
  const [unmute] = byTag(root, 'button');
  assert.ok(unmute);
  assert.equal(textOf(unmute), 'zh-Hans vm.unmute');
  fire(unmute, 'onClick');
  assert.deepEqual(micActs, [{ action: 'gain', mic: 0 }]);
});

test('设置页的虚拟麦克风：有驱动信息时哪种情况都显示驱动的来源，没有编号 0 的麦克风时也显示，没有驱动可用时不显示；链接点了用浏览器打开状态给的网站', async () => {
  const CREDIT = 'zh-Hans vm.creditDonationware Test Vendor Test Driverzh-Hans vm.donateLink driver.example';
  for (const row of [{ device: { kind: 'absent' }, endpoint: null }, {}] satisfies Partial<VirtualMicRow>[]) {
    assert.deepEqual(textsOf(await showMic(row), 'credit'), [CREDIT]);
  }
  const root = await showMic({});
  for (const fn of micListeners) fn({ driver: MIC_DRIVER, mics: [], setup: { running: null, last: null } });
  await flush();
  assert.equal(textOf(root), CREDIT);
  const [site] = byClass(root, 'site');
  assert.ok(site);
  assert.equal(site.props['href'], 'https://driver.example');
  openedUrls.length = 0;
  let prevented = 0;
  fire(site, 'onClick', { preventDefault: () => { prevented += 1; } });
  assert.deepEqual([openedUrls, prevented], [['https://driver.example'], 1]);
  assert.deepEqual(byClass(await showMic({}, undefined, null), 'credit'), []);
});

// ---- 设置页的版本一行、新版本弹窗 ----

// 设定更新状态，等待重绘
async function setUpdate(state: UpdateState): Promise<void> {
  store.update = state;
  await flush();
}
// 点击写有该文案的按钮，返回由此产生的更新调用
function press(root: FakeNode, key: string): string[] {
  updateCalls.length = 0;
  const button = byTag(root, 'button').find(b => textOf(b) === `zh-Hans ${key}`);
  assert.ok(button, `没有按钮 ${key}`);
  fire(button, 'onClick');
  return updateCalls.slice();
}

// 一个新版本；没有发布说明、发布日期和发布页
const releaseOf = (version: string, more: Partial<UpdateRelease> = {}): UpdateRelease => ({ version, notes: [], date: null, url: null, ...more });

// 挂载新版本弹窗，跳过的版本视为已读出、没有；测试结束时恢复为未读出
async function mountDialog(): Promise<FakeNode> {
  const { dismissed, skipped } = await import('../components/window-settings/src/skipped.ts');
  skipped.value = null;
  undo.push(() => { [dismissed.value, skipped.value] = [null, undefined]; });
  return mount(await load('../components/window-settings/src/UpdateDialog.vue'));
}

test('设置页的版本一行：有新版本未下载时点击按钮下载，已下载时安装，其余状态检查更新；开发版不可点击', async () => {
  locale.value = 'zh-Hans';
  const root = mount(await load('../components/window-settings/src/UpdateRow.vue'));
  await setUpdate({ state: 'latest' });
  assert.deepEqual(press(root, 'upd.checkUpdate'), ['check']);
  await setUpdate({ state: 'available', release: releaseOf('1.2.0') });
  assert.deepEqual(press(root, 'upd.downloadUpdate'), ['download']);
  await setUpdate({ state: 'downloaded', release: releaseOf('1.2.0') });
  assert.deepEqual(press(root, 'upd.restartInstall'), ['install']);
  await setUpdate({ state: 'dev' });
  assert.deepEqual(press(root, 'upd.checkUpdate'), []);
});

test('设置页的版本一行：徽标随更新状态变化，更新失败时鼠标悬停的提示为失败的原因', async () => {
  locale.value = 'zh-Hans';
  const root = mount(await load('../components/window-settings/src/UpdateRow.vue'));
  const badges = (): unknown[] => byClass(root, 'badge').map(n => [n.props['class'], textOf(n), n.props['title']]);
  await setUpdate({ state: 'idle' });
  assert.deepEqual(badges(), []);
  await setUpdate({ state: 'downloading', release: releaseOf('1.2.0'), percent: 40 });
  assert.deepEqual(badges(), [['badge wait', 'zh-Hans upd.downloading 40', undefined]]);
  await setUpdate({ state: 'error', message: 'Error: offline' });
  assert.deepEqual(badges(), [['badge warn', 'zh-Hans upd.failed', 'Error: offline']]);
});

test('新版本弹窗：主按钮在未下载时下载，下载中不可点击，已下载时安装', async () => {
  locale.value = 'zh-Hans';
  await setUpdate({ state: 'available', release: releaseOf('1.2.0') });
  const root = await mountDialog();
  assert.deepEqual(press(root, 'upd.downloadUpdate'), ['download']);
  await setUpdate({ state: 'downloading', release: releaseOf('1.2.0'), percent: 40 });
  assert.deepEqual(press(root, 'upd.restartInstall'), []);
  await setUpdate({ state: 'downloaded', release: releaseOf('1.2.0') });
  assert.deepEqual(press(root, 'upd.restartInstall'), ['install']);
});

test('新版本弹窗：显示新版本号、发布日期和更新日志，条目为纯文字；有发布页时显示链接，点击后用浏览器打开；没有更新日志时注明', async () => {
  locale.value = 'zh-Hans';
  const url = 'https://github.com/konkon-lab/FoxPanel/releases/tag/v1.2.0';
  const notes: UpdateNote[] = [{ kind: 'heading', text: '新增' }, { kind: 'item', text: '<b>一项</b>' }, { kind: 'text', text: '说明' }];
  await setUpdate({ state: 'available', release: releaseOf('1.2.0', { notes, date: '2026-11-24', url }) });
  const root = await mountDialog();
  assert.deepEqual(byTag(root, 'h2').map(textOf), ['zh-Hans upd.found 1.2.0']);
  assert.deepEqual(textsOf(root, 'current'), ['zh-Hans upd.current 1.0.0 · zh-Hans upd.released 2026-11-24']);
  assert.deepEqual(byClass(root, 'notes').flatMap(n => n.children).filter(n => !n.tag.startsWith('#')).map(n => [n.tag, textOf(n)]), [['h3', '新增'], ['p', '<b>一项</b>'], ['p', '说明']]);
  openedUrls.length = 0;
  press(root, 'upd.releasePage');
  assert.deepEqual(openedUrls, [url]);

  await setUpdate({ state: 'available', release: releaseOf('1.2.0') });
  assert.deepEqual([textsOf(root, 'current'), textsOf(root, 'notes')], [['zh-Hans upd.current 1.0.0'], ['zh-Hans upd.noNotes']]);
  assert.ok(!byTag(root, 'button').some(b => textOf(b) === 'zh-Hans upd.releasePage'));
});

test('新版本弹窗：点击「稍后」或遮罩后不再为该版本显示，点击「跳过此版本」后同样不显示，出现更新的版本时重新显示；没有新版本时不显示', async () => {
  const { skipped } = await import('../components/window-settings/src/skipped.ts');
  locale.value = 'zh-Hans';
  await setUpdate({ state: 'available', release: releaseOf('1.2.0') });
  const root = await mountDialog();
  const shown = (): boolean => byTag(root, 'modal').length > 0;
  assert.equal(shown(), true);
  press(root, 'upd.later');
  await setUpdate({ state: 'downloading', release: releaseOf('1.2.0'), percent: 40 });
  assert.equal(shown(), false);

  await setUpdate({ state: 'available', release: releaseOf('1.3.0') });
  assert.equal(shown(), true);
  fire(byTag(root, 'modal')[0]!, 'onClose');
  await flush();
  assert.equal(shown(), false);

  await setUpdate({ state: 'available', release: releaseOf('1.4.0') });
  press(root, 'upd.skip');
  await flush();
  assert.deepEqual([shown(), skipped.value], [false, '1.4.0']);

  await setUpdate({ state: 'downloading', release: releaseOf('1.5.0'), percent: 0 });
  assert.equal(shown(), true);
  await setUpdate({ state: 'error', message: 'Error: offline' });
  assert.equal(shown(), false);
});

// ---- 设置页的配置项一行 ----

// 每种类型一项
const DEFS: Readonly<Record<SettingDef['type'], SettingDef>> = {
  toggle: { type: 'toggle', key: 'k', label: 'K', default: false },
  select: { type: 'select', key: 'k', label: 'K', default: 'a', options: [{ value: 'a', label: 'A' }] },
  number: { type: 'number', key: 'k', label: 'K', default: 1 },
  text: { type: 'text', key: 'k', label: 'K', default: '' },
  list: { type: 'list', key: 'k', label: 'K', default: [], fields: [] },
  tags: { type: 'tags', key: 'k', label: 'K', item: 'string', default: [] },
  audioOutput: { type: 'audioOutput', key: 'k', label: 'K', default: '' },
  audioInput: { type: 'audioInput', key: 'k', label: 'K', default: '' },
  directory: { type: 'directory', key: 'k', label: 'K', default: '' },
  provider: { type: 'provider', key: 'k', label: 'K', service: 's', default: '' },
  secret: { type: 'secret', key: 'k', label: 'K' },
};

test('设置页的配置项一行：可显示的类型(isDrawable，组件页据此隐藏)显示控件，其余类型显示「在组件页设置」并打开该组件；组件管理未启用时没有按钮', async () => {
  const opened: string[] = [];
  comps.value = { openComponent: (id: string) => void opened.push(id) } as unknown as WindowComponentsService;
  undo.push(() => { comps.value = null; });
  const SettingRow = await load('../components/window-settings/src/SettingRow.vue');
  const rowOf = (def: SettingDef): Record<string, unknown> => ({ owner: 'a.comp', def, value: undefined, config: {}, set: () => undefined });
  const shownOf = (def: SettingDef): string[] => {
    const root = mount(SettingRow, () => rowOf(def));
    return ['control', 'input', 'button'].filter(tag => byTag(root, tag).length > 0);
  };
  for (const [type, def] of Object.entries(DEFS)) {
    const expected = !isDrawable(def) ? 'button' : type === 'text' ? 'input' : 'control';
    assert.deepEqual(shownOf(def), [expected], type);
  }
  assert.deepEqual(Object.values(DEFS).filter(isDrawable).map(d => d.type), ['toggle', 'select', 'number', 'text']);
  const [button] = byTag(mount(SettingRow, () => rowOf(DEFS.provider)), 'button');
  assert.ok(button);
  fire(button, 'onClick');
  assert.deepEqual(opened, ['a.comp']);
  comps.value = null;
  assert.deepEqual(shownOf(DEFS.provider), []);
});

// ---- 文案中的数字 ----

test('文案中的数字：费用柱形图的标题和读屏名字为图中的天数，翻译模型的说明为闲置时限的分钟数', async t => {
  locale.value = 'zh-Hans';
  store.comps.rows = [];
  const bars = mount(await load('../components/usage/src/CostBars.vue'));
  const days = byClass(bars, 'col').length;
  assert.deepEqual([textOf(byTag(bars, 'h2')[0]!), byClass(bars, 'bars')[0]?.props['aria-label']], [`zh-Hans cost.recentTitle ${days}`, `zh-Hans cost.recentAria ${days}`]);

  const { connect, SELF } = await import('../components/mt-local/src/view.ts');
  const { IDLE_MINUTES } = await import('../components/mt-local/src/state.ts');
  const pack = { pack: 'model', total: 1024 ** 3, have: 0, ready: false, removable: false };
  const value = ref({ library: { packs: [pack], downloading: null, downloadFault: null }, engineFault: null });
  await loadWindow(t, { apply: connect }, { state: { value }, bus: { send: () => undefined } });
  await flush();
  const model = mount(await load('../components/mt-local/src/ModelSection.vue'), () => ({ id: SELF }));
  assert.equal(textOf(byTag(model, 'p')[0]!), `zh-Hans ml.modelDesc ${IDLE_MINUTES} · zh-Hans mf.rest 1.00 GB`);
});

// ---- 组件详情的「模型文件」一节 ----

test('模型文件：一组一行，说明后为大小；已下载的带徽标和「删除」，未下载的为「下载」；下载中的一行为「取消」，行下有进度条，其余的不可下载', async () => {
  locale.value = 'zh-Hans';
  const GB = 1024 ** 3;
  const packs = [
    { pack: 'small', title: '小', desc: '速度快', total: 2 * GB, have: 2 * GB, ready: true, removable: true },
    { pack: 'large', title: '大', desc: '效果好', total: 4 * GB, have: GB, ready: false, removable: false },
    { pack: 'extra', title: '附加', desc: '可选', total: GB, have: 0, ready: false, removable: false },
  ];
  const downloading = ref<string | null>(null);
  const ops: unknown[] = [];
  const ModelFiles = await load('../components/_shared/window/ModelFiles.vue');
  const root = mount(ModelFiles, () => ({ packs, downloading: downloading.value, fault: null, engineFault: '', onOp: (op: unknown) => ops.push(op) }));
  const rows = (): unknown[] => byClass(root, 'cfg').map(n => [...['h3', 'p'].map(tag => textOf(byTag(n, tag)[0]!)), textsOf(n, 'badge'), byTag(n, 'button').map(textOf)]);
  assert.deepEqual(rows(), [
    ['小', '速度快 · 2.00 GB', ['zh-Hans mf.ready'], ['zh-Hans mf.remove']],
    ['大', '效果好 · zh-Hans mf.rest 3.00 GB', [], ['zh-Hans mf.download']],
    ['附加', '可选 · zh-Hans mf.rest 1.00 GB', [], ['zh-Hans mf.download']],
  ]);
  const [, large, extra] = byClass(root, 'cfg');
  assert.ok(large && extra);
  fire(byTag(large, 'button')[0]!, 'onClick');

  downloading.value = 'large';
  await flush();
  assert.deepEqual(rows()[1], ['大', '效果好 · zh-Hans mf.progress 25 1.00 GB 4.00 GB', [], ['zh-Hans mf.cancel']]);
  assert.deepEqual(byClass(root, 'below').map(n => [n.parent, byClass(n, 'bar')[0]?.props['aria-valuenow']]), [[large, 25]]);
  assert.equal(byTag(extra, 'button')[0]?.props['disabled'], true);
  fire(byTag(large, 'button')[0]!, 'onClick');
  assert.deepEqual(ops, [{ action: 'download', pack: 'large' }, { action: 'cancel' }]);
});
