import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIpc, POLICY, type Channel, type ChannelPolicy, type Ipc, type IpcEvent, type IpcHandler } from '../src/main/ipc.ts';
import { SENDER_KINDS, Senders, type SenderKind } from '../src/main/senders.ts';
import { IPC, PAGE_IPC } from '../src/shared/types.ts';

// 通道的键：IPC 和 PAGE_IPC 的键合在一起
type Name = Channel;
const NAMES = [...new Set([...Object.keys(IPC), ...Object.keys(PAGE_IPC)])] as Name[];

// 测试里的窗口(webContents 的 id)和各自加载的组件；面板页面是面板 a.clock 的，画布页面是组件 a.snap 开的；STRANGER 没登记
const ID: Record<SenderKind, number> = { window: 1, media: 2, panel: 4, canvas: 5 };
const OWN: Record<SenderKind, string> = { window: 'a.any', media: 'a.tts', panel: 'a.clock', canvas: 'a.snap' };
// 媒体页面、面板页面、画布页面各自组件可访问的远程服务
const REMOTE: Record<Exclude<SenderKind, 'window'>, string> = { media: 'usage', panel: 'weather', canvas: 'notes' };
// 另一块面板 a.shell 的页面：其加载的组件和可访问的远程服务
const SHELL = 3;
const SHELL_ID = 'a.shell';
const SHELL_REMOTE = 'keyboard';
const STRANGER = 9;

interface Rig {
  ipc: Ipc;
  senders: Senders;
  warnings: string[];                 // 写出的警告日志
  clock: { now: number };             // 限频用的时间(毫秒)
  // 以 sender 这个窗口的身份发一条消息；subframe 为 true 时消息来自页面里的子框架
  fire(channel: string, sender: number, args?: unknown[], subframe?: boolean): unknown;
}

function rig(): Rig {
  const senders = new Senders();
  senders.add(ID.window, 'window');
  senders.add(ID.media, 'media', [OWN.media], [REMOTE.media]);
  senders.addPanel(SHELL, SHELL_ID, [SHELL_ID], [SHELL_REMOTE]);
  senders.addPanel(ID.panel, OWN.panel, [OWN.panel], [REMOTE.panel]);
  senders.addCanvas(ID.canvas, OWN.canvas, [REMOTE.canvas]);
  const handlers = new Map<string, IpcHandler>();
  const warnings: string[] = [];
  const clock = { now: 5_000_000 };
  const ipc = createIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => handlers.set(channel, fn) },
    senders, now: () => clock.now,
    log: (text, level) => warnings.push(`${level ?? 'info'}: ${text}`),
  });
  const fire: Rig['fire'] = (channel, sender, args = [], subframe = false) => {
    const fn = handlers.get(channel);
    assert.ok(fn, channel);
    const frame = {};
    const e: IpcEvent = { sender: { id: sender, mainFrame: frame }, senderFrame: subframe ? {} : frame };
    return fn(e, ...args);
  };
  return { ipc, senders, warnings, clock, fire };
}

// 每个通道授权的页面类别(按类别的固定顺序，逗号分隔；空 = 页面不可发送)
const GRANTED: Record<string, readonly Name[]> = {
  '': ['settingsEvent', 'compListEvent', 'busEvent', 'updateEvent', 'windowPlanEvent', 'logEvent', 'closeAsk', 'statsEvent', 'relayEvent', 'lookEvent', 'visibleEvent', 'signalEvent', 'stateEvent', 'virtualMicEvent'],
  'window': [
    'init', 'language', 'setApp', 'graphics', 'virtualMic', 'virtualMicAct',
    'compList', 'compPick', 'compInstall', 'compRemove', 'compRemoveUnusable', 'compSet', 'compSecret', 'compSecretReveal', 'compDevAdd', 'compOpenFolder', 'compHostRestart', 'compNpm', 'xrRestart',
    'marketSearch', 'marketInfo', 'windowPlan',
    'updateState', 'updateCheck', 'updateDownload', 'updateInstall',
    'winMinimize', 'winMaximize', 'winClose', 'closeAnswer', 'closeHandler',
    'dirList', 'dirMake', 'openDataDir', 'openExternal', 'logList',
  ],
  'window,panel': ['stateList'],
  'panel': ['setDark', 'hide', 'resize'],
  'media,panel,canvas': ['plan', 'look', 'relayUse', 'relayCall', 'busListen'],
  'window,media,panel,canvas': ['storageCall', 'busSend', 'logWrite'],
};

// 主窗口以外的页面能调用的通道，第一个参数各按哪一种核对(空 = 不核对)
const CHECKED: Record<string, readonly Name[]> = {
  '': ['stateList', 'setDark', 'hide', 'resize', 'plan', 'look'],
  'component': ['storageCall', 'logWrite'],
  'send': ['busSend'],
  'listen': ['busListen'],
  'remote': ['relayUse', 'relayCall'],
};

// 只限定页面的权限
const only = (...kinds: SenderKind[]): ChannelPolicy => ({ kinds, first: null });

test('通道名：PAGE_IPC 和 IPC 同名的键是同一个通道，不同名的键对应各自独立的通道', () => {
  const ipcNames: Record<string, string> = IPC;
  const pageNames: Record<string, string> = PAGE_IPC;
  const shared = Object.keys(pageNames).filter(k => k in ipcNames);
  assert.deepEqual(shared.sort(), ['busEvent', 'busListen', 'busSend', 'logWrite', 'relayCall', 'relayEvent', 'relayUse', 'stateEvent', 'stateList', 'storageCall']);
  for (const k of shared) assert.equal(pageNames[k], ipcNames[k], k);
  const channels = NAMES.map(n => pageNames[n] ?? ipcNames[n]);
  assert.ok(channels.every(c => typeof c === 'string' && c.length > 0));
  assert.equal(new Set(channels).size, NAMES.length);
});

test('策略表：IPC 和 PAGE_IPC 的每个通道都有一条，给的页面和约定的一致；主窗口以外的页面能调用的通道，第一个参数的核对方式和约定的一致', () => {
  assert.deepEqual(Object.keys(POLICY).sort(), [...NAMES].sort());
  assert.deepEqual(Object.values(GRANTED).flat().sort(), [...NAMES].sort());
  for (const [kinds, names] of Object.entries(GRANTED)) {
    for (const name of names) assert.equal(SENDER_KINDS.filter(k => POLICY[name].kinds.includes(k)).join(','), kinds, name);
  }
  assert.deepEqual(Object.values(CHECKED).flat().sort(), NAMES.filter(n => POLICY[n].kinds.some(k => k !== 'window')).sort());
  for (const [first, names] of Object.entries(CHECKED)) {
    for (const name of names) assert.equal(POLICY[name].first ?? '', first, name);
  }
});

test('每个通道对每种页面：在名单里的处理，不在的和没登记的窗口不处理', () => {
  for (const name of NAMES) {
    const r = rig();
    const calls: string[] = [];
    r.ipc.handle(`h:${name}`, POLICY[name], () => calls.push('handle'));
    r.ipc.on(`o:${name}`, POLICY[name], () => { calls.push('on'); });
    // 第一个参数用这种页面可以使用的值；不可以使用的值在后面的测试里
    const { first, kinds } = POLICY[name];
    const usable = (kind: SenderKind): unknown[] => {
      if (first === null) return [];
      if (first === 'remote') return [kind === 'window' ? SHELL_REMOTE : REMOTE[kind]];
      return [first === 'component' ? OWN[kind] : `${OWN[kind]}/x`];
    };
    for (const kind of SENDER_KINDS) {
      calls.length = 0;
      const ok = kinds.includes(kind);
      if (ok) r.fire(`h:${name}`, ID[kind], usable(kind));
      else assert.throws(() => r.fire(`h:${name}`, ID[kind], usable(kind)), /不允许调用/, `${name} ${kind}`);
      assert.doesNotThrow(() => r.fire(`o:${name}`, ID[kind], usable(kind)));
      assert.deepEqual(calls, ok ? ['handle', 'on'] : [], `${name} ${kind}`);
    }
    calls.length = 0;
    assert.throws(() => r.fire(`h:${name}`, STRANGER), /不允许调用/, name);
    r.fire(`o:${name}`, STRANGER);
    assert.deepEqual(calls, [], name);
  }
});

test('处理的调用：参数和消息原样交给处理函数，返回值原样返回', async () => {
  const r = rig();
  const seen: unknown[][] = [];
  r.ipc.handle('h', only('window'), (e, ...args) => {
    seen.push([e.sender.id, ...args]);
    return Promise.resolve('done');
  });
  r.ipc.on('o', only('window'), (e, ...args) => { seen.push([e.sender.id, ...args]); });
  assert.equal(await r.fire('h', ID.window, ['a', 2]), 'done');
  assert.equal(r.fire('o', ID.window, [{ k: 1 }]), undefined);
  assert.deepEqual(seen, [[ID.window, 'a', 2], [ID.window, { k: 1 }]]);
  assert.deepEqual(r.warnings, []);
});

test('不是页面主框架发来的消息不处理', () => {
  const r = rig();
  let calls = 0;
  r.ipc.handle('h', only(...SENDER_KINDS), () => ++calls);
  r.ipc.on('o', only(...SENDER_KINDS), () => { calls++; });
  for (const kind of SENDER_KINDS) {
    assert.throws(() => r.fire('h', ID[kind], [], true), /不允许调用/, kind);
    r.fire('o', ID[kind], [], true);
  }
  assert.equal(calls, 0);
  r.fire('h', SHELL);
  r.fire('o', SHELL);
  assert.equal(calls, 2);
  assert.equal(r.warnings.filter(w => w.includes('main frame')).length, 8);
});

test('组件数据和写日志：主窗口可使用任意组件 id，媒体页面、面板页面仅能使用自身加载的组件 id', () => {
  const r = rig();
  const got: unknown[] = [];
  r.ipc.handle(IPC.storageCall, POLICY.storageCall, (_e, id) => got.push(id));
  r.ipc.on(IPC.logWrite, POLICY.logWrite, (_e, id) => { got.push(id); });
  const both = (sender: number, id: unknown): boolean => {
    got.length = 0;
    let threw = false;
    try {
      r.fire(IPC.storageCall, sender, [id, { op: 'get', key: 'k' }]);
    } catch (e) {
      assert.match(String(e), /不允许调用/);
      threw = true;
    }
    r.fire(IPC.logWrite, sender, [id, 'text']);
    assert.deepEqual(got, threw ? [] : [id, id]);
    return !threw;
  };
  assert.deepEqual([both(ID.window, OWN.media), both(ID.window, SHELL_ID), both(ID.window, 'a.none'), both(ID.window, 5)], [true, true, true, true]);
  assert.deepEqual([both(ID.media, OWN.media), both(ID.media, SHELL_ID), both(ID.media, 'a.none')], [true, false, false]);
  assert.deepEqual([both(SHELL, SHELL_ID), both(SHELL, OWN.media), both(SHELL, undefined), both(SHELL, [SHELL_ID])], [true, false, false, false]);
  assert.deepEqual([both(ID.panel, OWN.panel), both(ID.panel, SHELL_ID), both(ID.panel, OWN.media), both(ID.panel, 'a.none'), both(ID.panel, undefined)], [true, false, false, false, false]);
  assert.equal(both(STRANGER, SHELL_ID), false);
  // 加载列表变了以后按新的列表
  r.senders.addPanel(SHELL, SHELL_ID, ['a.keys'], []);
  assert.deepEqual([both(SHELL, SHELL_ID), both(SHELL, 'a.keys')], [false, true]);
  // 面板的计划变了以后按新的计划；别的面板的页面不受影响
  r.senders.addPanel(5, 'a.notes', ['a.notes'], []);
  r.senders.addPanel(ID.panel, OWN.panel, [OWN.panel, 'a.part'], []);
  assert.deepEqual([both(ID.panel, 'a.part'), both(ID.panel, 'a.notes'), both(5, 'a.notes'), both(5, 'a.part')], [true, false, true, false]);
  // 窗口销毁后不处理
  r.senders.remove(ID.media);
  assert.equal(both(ID.media, OWN.media), false);
  // 不核对的通道：第一个参数不视为组件 id
  r.ipc.handle('other', only('panel'), (_e, id) => got.push(id));
  got.length = 0;
  r.fire('other', SHELL, ['a.none']);
  assert.deepEqual(got, ['a.none']);
});

test('总线：主窗口可向任意频道发送，媒体页面、面板页面仅能向自身组件的频道发送；数据原样交给处理函数', () => {
  const r = rig();
  const got: unknown[][] = [];
  r.ipc.on(IPC.busSend, POLICY.busSend, (e, channel, data) => { got.push([e.sender.id, channel, data]); });
  const sent = (sender: number, channel: unknown): boolean => {
    got.length = 0;
    r.fire(IPC.busSend, sender, [channel, { n: 1 }]);
    if (got.length) assert.deepEqual(got, [[sender, channel, { n: 1 }]]);
    return got.length > 0;
  };
  assert.deepEqual([sent(ID.window, `${OWN.media}/mic`), sent(ID.window, 'core/component-removed'), sent(ID.window, 'free'), sent(ID.window, 5)], [true, true, true, true]);
  assert.deepEqual([sent(ID.media, `${OWN.media}/pcm`), sent(ID.media, `${SHELL_ID}/x`), sent(ID.media, 'core/component-removed'), sent(ID.media, OWN.media)], [true, false, false, false]);
  assert.deepEqual([sent(SHELL, `${SHELL_ID}/x`), sent(SHELL, `${OWN.media}/mic`), sent(SHELL, 'core/component-removed'), sent(SHELL, undefined)], [true, false, false, false]);
  assert.deepEqual([sent(ID.panel, `${OWN.panel}/x`), sent(ID.panel, `${SHELL_ID}/x`), sent(ID.panel, 'core/component-removed'), sent(ID.panel, OWN.panel)], [true, false, false, false]);
  assert.equal(sent(STRANGER, `${SHELL_ID}/x`), false);
  assert.deepEqual(r.warnings, [
    `warn: ipc ${IPC.busSend} refused: bus channel does not start with a component id loaded on the media page`,
    `warn: ipc ${IPC.busSend} refused: bus channel does not start with a component id loaded on the panel page`,
    `warn: ipc ${IPC.busSend} refused: sender unknown is not allowed`,
  ]);
  // 加载列表变了以后按新的列表
  r.senders.addPanel(SHELL, SHELL_ID, [OWN.media], []);
  assert.deepEqual([sent(SHELL, `${SHELL_ID}/x`), sent(SHELL, `${OWN.media}/mic`)], [false, true]);
  // 不核对的通道：第一个参数不视为频道
  r.ipc.on('other', only('panel'), (_e, channel) => { got.push([channel]); });
  got.length = 0;
  r.fire('other', SHELL, ['core/x']);
  assert.deepEqual(got, [['core/x']]);
});

test('登记总线频道：媒体页面、面板页面只能登记自己组件的频道和核心的通知，别的组件的频道(麦克风的 PCM、合成的音频)登记不了', () => {
  const r = rig();
  const got: unknown[][] = [];
  r.ipc.on(IPC.busListen, POLICY.busListen, (e, channel, on) => { got.push([e.sender.id, channel, on]); });
  const heard = (sender: number, channel: unknown, on = true): boolean => {
    got.length = 0;
    r.fire(IPC.busListen, sender, [channel, on]);
    if (got.length) assert.deepEqual(got, [[sender, channel, on]]);
    return got.length > 0;
  };
  assert.deepEqual([heard(ID.media, `${OWN.media}/play`), heard(ID.media, 'core/component-removed'), heard(ID.media, `${SHELL_ID}/x`), heard(ID.media, `${OWN.panel}/tick`)], [true, true, false, false]);
  assert.deepEqual([heard(ID.panel, `${OWN.panel}/tick`), heard(ID.panel, 'core/component-removed'), heard(ID.panel, `${OWN.media}/pcm`), heard(ID.panel, `${OWN.media}/play`), heard(ID.panel, `${SHELL_ID}/x`)], [true, true, false, false, false]);
  // 取消登记同样仅接受自身频道；频道名非字符串、不含「/」或仅为组件 id 的均不予接受
  assert.deepEqual([heard(SHELL, `${SHELL_ID}/x`, false), heard(SHELL, `${OWN.media}/pcm`, false)], [true, false]);
  assert.deepEqual([heard(SHELL, undefined), heard(SHELL, 5), heard(SHELL, SHELL_ID), heard(SHELL, 'free'), heard(SHELL, 'core'), heard(SHELL, `/${SHELL_ID}/x`)], [false, false, false, false, false, false]);
  assert.equal(heard(STRANGER, `${SHELL_ID}/x`), false);
  // 主窗口无需登记(接收全部频道)
  assert.equal(heard(ID.window, `${SHELL_ID}/x`), false);
  assert.deepEqual(r.warnings, [
    `warn: ipc ${IPC.busListen} refused: bus channel belongs to a component that is not loaded on the media page`,
    `warn: ipc ${IPC.busListen} refused: bus channel belongs to a component that is not loaded on the panel page`,
    `warn: ipc ${IPC.busListen} refused: sender unknown is not allowed`,
    `warn: ipc ${IPC.busListen} refused: sender window is not allowed`,
  ]);
  // 加载列表变了以后按新的列表
  r.senders.addPanel(SHELL, SHELL_ID, [OWN.media], []);
  assert.deepEqual([heard(SHELL, `${SHELL_ID}/x`), heard(SHELL, `${OWN.media}/pcm`)], [false, true]);
});

test('远程服务：媒体页面、面板页面仅能订阅、调用自身组件可访问的服务名；主窗口不可调用；参数原样交给处理函数', () => {
  const r = rig();
  const got: unknown[][] = [];
  r.ipc.handle(IPC.relayUse, POLICY.relayUse, (e, ...args) => got.push([e.sender.id, ...args]));
  r.ipc.handle(IPC.relayCall, POLICY.relayCall, (e, ...args) => got.push([e.sender.id, ...args]));
  // 订阅和调用各试一次；两个通道的结果要一样
  const both = (sender: number, name: unknown): boolean => {
    got.length = 0;
    const tried = [[IPC.relayUse, [name, true]], [IPC.relayCall, [name, 'act', [{ kind: 'send' }], false]]] as const;
    const passed = tried.map(([channel, args]) => {
      try {
        r.fire(channel, sender, [...args]);
        return true;
      } catch (e) {
        assert.match(String(e), /不允许调用/);
        return false;
      }
    });
    assert.equal(passed[0], passed[1]);
    assert.deepEqual(got, passed[0] ? [[sender, name, true], [sender, name, 'act', [{ kind: 'send' }], false]] : []);
    return passed[0] === true;
  };
  assert.deepEqual([both(SHELL, SHELL_REMOTE), both(SHELL, REMOTE.media), both(SHELL, 'panels')], [true, false, false]);
  assert.deepEqual([both(ID.media, REMOTE.media), both(ID.media, SHELL_REMOTE)], [true, false]);
  assert.deepEqual([both(ID.panel, REMOTE.panel), both(ID.panel, SHELL_REMOTE), both(ID.panel, 'panels'), both(ID.panel, OWN.panel)], [true, false, false, false]);
  // 名字不是字符串、以组件 id 作为服务名
  assert.deepEqual([both(SHELL, undefined), both(SHELL, [SHELL_REMOTE]), both(SHELL, SHELL_ID)], [false, false, false]);
  // 主窗口和没登记的窗口
  assert.deepEqual([both(ID.window, SHELL_REMOTE), both(STRANGER, SHELL_REMOTE)], [false, false]);
  assert.deepEqual(r.warnings, [
    `warn: ipc ${IPC.relayUse} refused: remote service is not declared by a component loaded on the panel page`,
    `warn: ipc ${IPC.relayCall} refused: remote service is not declared by a component loaded on the panel page`,
    `warn: ipc ${IPC.relayUse} refused: remote service is not declared by a component loaded on the media page`,
    `warn: ipc ${IPC.relayCall} refused: remote service is not declared by a component loaded on the media page`,
    `warn: ipc ${IPC.relayUse} refused: sender window is not allowed`,
    `warn: ipc ${IPC.relayCall} refused: sender window is not allowed`,
    `warn: ipc ${IPC.relayUse} refused: sender unknown is not allowed`,
    `warn: ipc ${IPC.relayCall} refused: sender unknown is not allowed`,
  ]);
  // 加载列表变了以后按新的列表
  r.senders.addPanel(SHELL, SHELL_ID, [SHELL_ID], [REMOTE.media]);
  assert.deepEqual([both(SHELL, SHELL_REMOTE), both(SHELL, REMOTE.media)], [false, true]);
  // 不是主框架发的不处理
  assert.throws(() => r.fire(IPC.relayUse, SHELL, [REMOTE.media, true], true), /不允许调用/);
  // 不核对的通道：第一个参数不视为服务名
  r.ipc.handle('other', only('panel'), (_e, name) => got.push([name]));
  got.length = 0;
  r.fire('other', SHELL, ['panels']);
  assert.deepEqual(got, [['panels']]);
});

test('不处理时写一行警告；同一个通道的同一个原因 10 秒内只写一次', () => {
  const r = rig();
  r.ipc.handle(IPC.compRemove, POLICY.compRemove, () => undefined);
  r.ipc.on(IPC.winClose, POLICY.winClose, () => undefined);
  r.ipc.handle(IPC.storageCall, POLICY.storageCall, () => undefined);
  const refuse = (channel: string, sender: number, args: unknown[] = []): void => {
    try {
      r.fire(channel, sender, args);
    } catch { /* handle 的拒绝 */ }
  };
  for (let i = 0; i < 5; i++) refuse(IPC.compRemove, SHELL, ['a.shell']);
  assert.deepEqual(r.warnings, [`warn: ipc ${IPC.compRemove} refused: sender panel is not allowed`]);
  // 不同原因、不同通道分别计数
  refuse(IPC.compRemove, ID.media);
  refuse(IPC.compRemove, STRANGER);
  refuse(IPC.winClose, SHELL);
  refuse(IPC.storageCall, SHELL, ['a.none']);
  refuse(IPC.storageCall, SHELL, ['a.other']);
  assert.deepEqual(r.warnings.slice(1), [
    `warn: ipc ${IPC.compRemove} refused: sender media is not allowed`,
    `warn: ipc ${IPC.compRemove} refused: sender unknown is not allowed`,
    `warn: ipc ${IPC.winClose} refused: sender panel is not allowed`,
    `warn: ipc ${IPC.storageCall} refused: component id is not loaded on the panel page`,
  ]);
  r.clock.now += 9_999;
  refuse(IPC.compRemove, SHELL);
  assert.equal(r.warnings.length, 5);
  r.clock.now += 1;
  refuse(IPC.compRemove, SHELL);
  refuse(IPC.compRemove, SHELL);
  assert.equal(r.warnings.length, 6);
  assert.equal(r.warnings[5], r.warnings[0]);
  // 处理了的调用不写
  r.fire(IPC.compRemove, ID.window, ['a.shell']);
  assert.equal(r.warnings.length, 6);
});

test('画布页面：能取计划和外观、用自己组件的数据、日志、总线频道和可访问的远程服务；切换深色、收起、修改宽高等面板页面专用的通道不可调用', () => {
  const r = rig();
  const got: unknown[][] = [];
  const names: Name[] = ['plan', 'look', 'relayUse', 'relayCall', 'busListen', 'storageCall', 'busSend', 'logWrite', 'setDark', 'hide', 'resize'];
  const channelOf = (name: Name): string => ({ ...IPC, ...PAGE_IPC } as Record<string, string>)[name] ?? '';
  for (const name of names) r.ipc.handle(channelOf(name), POLICY[name], (_e, ...args) => got.push([name, ...args]));
  const args: Partial<Record<Name, unknown[]>> = {
    relayUse: [REMOTE.canvas, true], relayCall: [REMOTE.canvas, 'act', [], false], busListen: [`${OWN.canvas}/sheet`, true],
    storageCall: [OWN.canvas, { op: 'get', key: 'k' }], busSend: [`${OWN.canvas}/drawn`, 1], logWrite: [OWN.canvas, 'hi'],
  };
  const passes = (name: Name, list: unknown[] = args[name] ?? []): boolean => {
    try {
      r.fire(channelOf(name), ID.canvas, list);
      return true;
    } catch (e) {
      assert.match(String(e), /不允许调用/);
      return false;
    }
  };
  assert.deepEqual(names.map(n => passes(n)), [true, true, true, true, true, true, true, true, false, false, false]);
  assert.deepEqual(got.map(g => g[0]), names.slice(0, 8));
  assert.deepEqual(r.warnings, [
    `warn: ipc ${PAGE_IPC.setDark} refused: sender canvas is not allowed`,
    `warn: ipc ${PAGE_IPC.hide} refused: sender canvas is not allowed`,
    `warn: ipc ${PAGE_IPC.resize} refused: sender canvas is not allowed`,
  ]);
  // 别的组件的数据、日志、总线频道，自己的组件没写的远程服务
  r.warnings.length = 0;
  assert.deepEqual([
    passes('storageCall', [OWN.panel, { op: 'get', key: 'k' }]), passes('logWrite', [OWN.media, 'x']),
    passes('busSend', [`${OWN.panel}/x`, 1]), passes('busListen', [`${OWN.media}/pcm`, true]), passes('busListen', ['core/component-removed', true]),
    passes('relayUse', [REMOTE.panel, true]), passes('relayCall', [SHELL_REMOTE, 'act', [], false]),
  ], [false, false, false, false, true, false, false]);
  assert.deepEqual(r.warnings, [
    `warn: ipc ${IPC.storageCall} refused: component id is not loaded on the canvas page`,
    `warn: ipc ${IPC.logWrite} refused: component id is not loaded on the canvas page`,
    `warn: ipc ${IPC.busSend} refused: bus channel does not start with a component id loaded on the canvas page`,
    `warn: ipc ${IPC.busListen} refused: bus channel belongs to a component that is not loaded on the canvas page`,
    `warn: ipc ${IPC.relayUse} refused: remote service is not declared by a component loaded on the canvas page`,
    `warn: ipc ${IPC.relayCall} refused: remote service is not declared by a component loaded on the canvas page`,
  ]);
});

const ROOT = path.join(import.meta.dirname, '..');
const read = (...parts: string[]): string => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

test('主进程的源码：页面能调的通道都经 ipc 注册，各自使用策略表中对应的条目，注册方式与 preload 的调用方式一致', () => {
  const dir = path.join(ROOT, 'src', 'main');
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'));
  const registered = new Map<string, string>();   // 通道的键 → handle / on
  for (const f of files) {
    const source = fs.readFileSync(path.join(dir, f), 'utf8');
    // 直接用 electron 的 ipcMain 注册(ipc.ts 里注入进来的 deps.ipcMain 不算)
    assert.doesNotMatch(source, /(?<![.\w])ipcMain\s*\.\s*(handle|on|once|handleOnce)\b/, f);
    for (const [, how = '', name = '', policy = ''] of source.matchAll(/\bipc\.(handle|on)\(\s*(?:PAGE_)?IPC\.(\w+),\s*([\w.]+)/g)) {
      assert.equal(policy, `POLICY.${name}`, `${f}: ${name}`);
      assert.ok(!registered.has(name), `${f}: ${name} registered twice`);
      registered.set(name, how);
    }
  }
  const callable = NAMES.filter(n => POLICY[n].kinds.length > 0);
  assert.deepEqual([...registered.keys()].sort(), [...callable].sort());
  // 两个 preload：invoke 的通道用 handle 注册，send 的用 on；两边都用的通道调用方式一样
  const calls = new Map<string, string>();
  const called = (file: string, table: string): string[] => {
    const names: string[] = [];
    for (const [, how = '', name = ''] of read('src', 'preload', file).matchAll(new RegExp(`ipcRenderer\\.(invoke|send)\\(${table}\\.(\\w+)`, 'g'))) {
      const way = how === 'invoke' ? 'handle' : 'on';
      assert.equal(calls.get(name) ?? way, way, `${file}: ${name}`);
      calls.set(name, way);
      names.push(name);
    }
    return names;
  };
  called('preload.ts', 'IPC');
  const narrow = called('page.ts', 'PAGE_IPC');
  assert.deepEqual([...calls].sort(), [...registered].sort());
  // 窄 preload：只用 PAGE_IPC 里的通道(页面能发的每一个都用到)，不直接用 IPC 的通道名
  assert.deepEqual([...narrow].sort(), Object.keys(PAGE_IPC).filter(n => POLICY[n as Name].kinds.length > 0).sort());
  assert.doesNotMatch(read('src', 'preload', 'page.ts'), /(?<![\w.])IPC\./);
});

test('窄 preload：window.fox 上只有 PageApi 的接口，没有组件管理、应用设置、窗口控制、目录、市场、更新的接口', () => {
  const source = read('src', 'preload', 'page.ts');
  const body = /const fox: PageApi = \{([\s\S]*?)\n\};/.exec(source)?.[1] ?? assert.fail('page.ts 里没有 fox 对象');
  const keys = [...body.matchAll(/^ {2}(\w+):/gm)].flatMap(m => (m[1] ? [m[1]] : []));
  assert.deepEqual(keys.sort(), [
    'busListen', 'busSend', 'hide', 'logWrite', 'look', 'onBus', 'onLook', 'onRelay', 'onSignal', 'onState', 'onVisible', 'plan', 'relayCall', 'relayUse', 'resize', 'setDark', 'stateList', 'storageCall',
  ]);
  assert.match(source, /contextBridge\.exposeInMainWorld\('fox', fox\);/);
  assert.equal([...source.matchAll(/exposeInMainWorld/g)].length, 1);
});

test('主进程的源码：窗口只在三个文件里建；入口给各窗口选用对应的 preload，面板窗口在沙箱里并加上页面限制，会话的限制加在默认会话上', () => {
  const dir = path.join(ROOT, 'src', 'main');
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'));
  const makers = files.filter(f => /\bnew BrowserWindow\(/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(makers.sort(), ['pages.ts', 'panel-window.ts', 'window.ts']);

  const main = read('src', 'main', 'main.ts');
  // 主窗口用完整的 preload，媒体页面、面板页面和画布页面用窄 preload(登记和启动的次序见 core.test.ts、coordinator.test.ts)
  assert.match(main, /new MainWindow\(\{\n\s+\.\.\.deps, url: WINDOW_PAGE, preload: PRELOAD,/);
  assert.match(main, /createMedia: opened => new MediaPage\(MEDIA_PAGE, PAGE_PRELOAD, opened\),/);
  assert.match(main, /createPanelWindow: \(spec, title, events\) => createPanelWindow\(spec, PAGE_PRELOAD, title, events\),/);
  assert.match(main, /const PAGE_PRELOAD = path\.join\(DIST, 'preload-page\.cjs'\);/);
  assert.deepEqual([[...main.matchAll(/\bPRELOAD\b/g)].length, [...main.matchAll(/\bPAGE_PRELOAD\b/g)].length], [2, 3]);
  assert.match(main, /limitPermissions: senders => limitPermissions\(session\.defaultSession, senders\),/);
  // 面板窗口的适配：沙箱、上下文隔离、页面限制
  const adapter = read('src', 'main', 'panel-window.ts');
  assert.match(adapter, /preload, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false,/);
  assert.match(adapter, /\blockDown\(wc\);/);
});
