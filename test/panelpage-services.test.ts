import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import type { Plugin } from 'cordis';
import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import type { CodeComponent } from '../src/shared/public/fox.ts';

// 模拟 window.fox：记录页面发给宿主的总线消息、频道登记和日志；deliver 模拟宿主向页面投递一条总线消息
const calls: unknown[][] = [];
let deliver: (channel: string, data: unknown) => void = () => undefined;
const fox = {
  busSend: (channel: string, data: unknown) => { calls.push(['send', channel, data]); },
  busListen: (channel: string, on: boolean) => { calls.push(['listen', channel, on]); },
  onBus: (fn: (channel: string, data: unknown) => void) => { deliver = fn; },
  logWrite: (source: string, text: string, level?: string) => { calls.push(['log', source, text, level]); },
  storageCall: () => Promise.resolve(null),
  onRelay: () => undefined,
  relayUse: () => Promise.resolve(),
  relayCall: () => Promise.resolve(undefined),
};
Object.assign(globalThis, { window: { fox } });

// services.ts 加载时即使用 window.fox：须在模拟接口就绪后加载
const { loadPlugin } = await import('../src/panel/services.ts');
const { WAIT_LOG_MS } = await import('../src/shared/component-services.ts');
const { Context } = await import('cordis');

// 等待服务的计时由 mock.timers.tick 推进
mock.timers.enable({ apis: ['setTimeout'] });

const comp = (id: string): CodeComponent => ({ id, name: id, config: {}, url: `fox://component/${id}/page.js` });
const take = (): unknown[][] => calls.splice(0);

test('页面里的总线：组件监听的频道向宿主登记一次，宿主送来的消息交给监听；组件发的消息本页直接送达并交给宿主', async () => {
  const root = new Context();
  const got: string[] = [];
  const listener = (who: string): Plugin => ({
    name: who,
    apply(ctx: PageContext) {
      ctx.bus.on('a.tts/play', data => got.push(`${who} play ${String(data)}`));
      ctx.bus.on(`${ctx.id}/own`, data => got.push(`${who} own ${String(data)}`));
      ctx.bus.on('talk', () => ctx.bus.send(`${ctx.id}/reply`, 'pong'));
    },
  });
  await loadPlugin(root, comp('a.one'), () => listener('one'));
  await loadPlugin(root, comp('a.two'), () => listener('two'));
  // 两个组件均监听的频道仅登记一次
  assert.deepEqual(take(), [
    ['listen', 'a.tts/play', true], ['listen', 'a.one/own', true], ['listen', 'talk', true],
    ['listen', 'a.two/own', true],
  ]);
  deliver('a.tts/play', 'mp3');
  deliver('a.two/own', 1);
  deliver('a.none/x', 2);
  assert.deepEqual(got, ['one play mp3', 'two play mp3', 'two own 1']);
  // 组件发送的消息：交由宿主转发
  deliver('talk', null);
  assert.deepEqual(take(), [['send', 'a.one/reply', 'pong'], ['send', 'a.two/reply', 'pong']]);
});

test('页面中的总线：组件加载失败时取消其登记的监听，无其他组件监听的频道向宿主取消登记，并写入运行日志', async () => {
  const root = new Context();
  const keeper: Plugin = { name: 'keeper', apply(ctx: PageContext) { ctx.bus.on('shared/ch', () => undefined); } };
  const broken: Plugin = {
    name: 'broken',
    apply(ctx: PageContext) {
      ctx.bus.on('shared/ch', () => undefined);
      ctx.bus.on('a.bad/only', () => undefined);
      throw new Error('bad plugin');
    },
  };
  await loadPlugin(root, comp('a.keep'), () => keeper);
  take();
  const error = console.error;
  console.error = () => undefined;
  try {
    await assert.rejects(loadPlugin(root, comp('a.bad'), () => broken), /bad plugin/);
  } finally {
    console.error = error;
  }
  assert.deepEqual(take(), [
    ['listen', 'a.bad/only', true],
    ['log', 'a.bad', 'page load failed: bad plugin', 'error'],
    ['listen', 'a.bad/only', false],
  ]);
});

test('页面中的组件取不到插件：原因写入运行日志，加载失败', async () => {
  const error = console.error;
  console.error = () => undefined;
  try {
    await assert.rejects(loadPlugin(new Context(), comp('a.none'), () => Promise.reject(new Error('入口没有默认导出'))), /入口没有默认导出/);
  } finally {
    console.error = error;
  }
  assert.deepEqual(take(), [['log', 'a.none', 'page load failed: 入口没有默认导出', 'error']]);
});

test('页面中的组件等待服务：不阻塞后续组件；每个组件从自己加载时起过 5 秒，每个仍待提供的服务记录一条日志，服务齐备后自动启动', async () => {
  const root = new Context();
  const applied: string[] = [];
  const waits = (name: string): Plugin => ({ name, inject: ['kb', 'keys'], apply() { applied.push(name); } });
  const provider = (name: string): Plugin => ({ name: `provide-${name}`, apply(ctx: PageContext) { ctx.provide(name, {}); } });
  mock.timers.tick(WAIT_LOG_MS);
  await loadPlugin(root, comp('a.part'), () => waits('part'));
  await loadPlugin(root, comp('a.other'), () => ({ name: 'ready', apply() { applied.push('ready'); } }));
  assert.deepEqual(applied, ['ready']);
  take();
  mock.timers.tick(WAIT_LOG_MS - 1);
  // 即将到时才加载的组件：从它自己加载时起算
  await loadPlugin(root, comp('a.late'), () => waits('late'));
  assert.deepEqual(take(), []);
  mock.timers.tick(1);
  assert.deepEqual(take(), [
    ['log', 'a.part', 'waiting for service: kb', 'warn'],
    ['log', 'a.part', 'waiting for service: keys', 'warn'],
  ]);
  await loadPlugin(root, comp('a.ime'), () => provider('kb'));
  mock.timers.tick(WAIT_LOG_MS - 1);
  assert.deepEqual(take(), [['log', 'a.late', 'waiting for service: keys', 'warn']]);
  await loadPlugin(root, comp('a.keys'), () => provider('keys'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(applied.sort(), ['late', 'part', 'ready']);
  mock.timers.tick(WAIT_LOG_MS * 2);
  assert.deepEqual(take(), []);
});

test('页面中的组件等待服务：有组件的 apply 一直不结束时，在它之前加载的组件仍记录', async () => {
  const root = new Context();
  await loadPlugin(root, comp('a.part'), () => ({ name: 'part', inject: ['kb'], apply() { /* 等待 kb */ } }));
  void loadPlugin(root, comp('a.stuck'), () => ({ name: 'stuck', apply: () => new Promise<void>(() => undefined) as never }));
  take();
  mock.timers.tick(WAIT_LOG_MS);
  assert.deepEqual(take(), [['log', 'a.part', 'waiting for service: kb', 'warn']]);
});
