// 虚拟麦克风的协调部分(src/main/virtual-mic/virtual-mic.ts)：查各支麦克风、接上和断开声音缓冲、给组件和主窗口的状态、
// 组件转来的声音(取消、重新加载、几个组件一起送)、续写没赶上的警告、主窗口要的恢复录音音量、安装和重新安装驱动、停下。
// 后端用假的(缓冲关掉之后读写都抛出，装驱动由测试决定什么时候、以什么结果装完)，计时用手动推进的时钟。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { VirtualMicDeviceKind, VirtualMicDriver, VirtualMicEndpoint, VirtualMicSetup, VirtualMicSetupAction, VirtualMicView } from '../src/shared/public/fox.ts';
import type { VirtualMicState } from '../src/shared/public/main.ts';
import type { BackendMic, InstallOutcome } from '../src/main/virtual-mic/backend.ts';
import { FADE_SAMPLES } from '../src/main/virtual-mic/feed.ts';
import { OFFSET } from '../src/main/virtual-mic/layout.ts';
import { VirtualMic } from '../src/main/virtual-mic/virtual-mic.ts';
import { ManualClock } from './manual-clock.ts';
import { FakeDriver } from './virtual-mic-helpers.ts';

// 第 index 支的录音设备默认显示的名字
const nameOf = (index: number): string => (index === 0 ? 'Test Mic' : `Test Mic ${index + 1}`);

const DRIVER: VirtualMicDriver = { name: 'Test Driver', vendor: 'Test Vendor', site: 'https://driver.example', terms: 'donationware', included: true };

// 第 index 支在系统中的情况(不附带其他值的几种)
const mic = (index: number, kind: Exclude<VirtualMicDeviceKind, 'problem' | 'playbackoff'>, endpoint: VirtualMicEndpoint | null = null): BackendMic => ({
  index, name: nameOf(index), device: { kind }, driver: '', endpoint,
});

interface LogLine {
  text: string;
  level: string;
  source: string;   // 空 = 核心，否则是组件 id
}

// 一次还没装完的装驱动：finish 以给的结果装完，fail 让 install 抛出
interface PendingInstall {
  action: VirtualMicSetupAction;
  finish(outcome: InstallOutcome): void;
  fail(error: Error): void;
}

// 等 install 装完之后的那几步做完
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 起一个 VirtualMic：麦克风 0 的缓冲是一个假驱动的(断开之后再接上的是同一块)，别的还没准备好(openError 给了时抛出它)。
// mics 是 scan 给出的各支，不给时一支都没有
function rig(setup: { mics?: BackendMic[]; driver?: VirtualMicDriver | null; readsCapture?: boolean; openError?: Error; scanError?: Error } = {}) {
  const clock = new ManualClock(0);
  const driver = new FakeDriver();
  const logs: LogLine[] = [];
  const states: VirtualMicState[] = [];
  const views: VirtualMicView[] = [];
  const gains: number[] = [];
  const installs: PendingInstall[] = [];
  // scans：查了几次；scanError 不为 null 时 scan 抛出它；opens、closes：编号 0 那一支接上、断开了几次
  // services：续写之后后端各次处理的是哪一支；serviceError 不为 null 时 service 抛出它
  const world = {
    mics: setup.mics ?? [], gainThrows: false, scans: 0, scanError: setup.scanError ?? null, opens: 0, closes: 0,
    services: [] as number[], serviceError: null as Error | null,
  };
  const vm = new VirtualMic({
    backend: {
      driver: setup.driver === undefined ? DRIVER : setup.driver,
      readsCapture: setup.readsCapture !== false,
      name: nameOf,
      scan: () => {
        world.scans++;
        if (world.scanError) throw world.scanError;
        return world.mics;
      },
      open: index => {
        if (index !== 0) {
          if (setup.openError) throw setup.openError;
          return null;
        }
        world.opens++;
        driver.mem.closed = false;
        return driver.mem;
      },
      close: index => {
        if (index !== 0) return;
        world.closes++;
        driver.mem.close();
      },
      service: index => {
        world.services.push(index);
        if (world.serviceError) throw world.serviceError;
      },
      resetGain: index => {
        if (world.gainThrows) throw new Error('SetMasterVolumeLevel 失败 0x80070005');
        gains.push(index);
        return true;
      },
      install: action => new Promise<InstallOutcome>((finish, fail) => void installs.push({ action, finish, fail })),
      uninstall: () => assert.fail('核心不卸载驱动'),
    },
    now: clock.now,
    setTimer: clock.setTimer,
    pid: 42,
    log: (text, level = 'info', source = '') => void logs.push({ text, level, source }),
    stateChanged: s => void states.push(s),
    viewChanged: v => void views.push(v),
  });
  vm.start();
  return { mic: vm, driver, logs, states, views, gains, installs, world, clock, tick: (ms: number): void => clock.advance(ms) };
}

type Rig = ReturnType<typeof rig>;

// n 个值都是 v 的 16 位采样，当作字节
const pcm = (n: number, v: number): Uint8Array => new Uint8Array(new Int16Array(n).fill(v).buffer);

// 驱动取 n 次、每次 480 个(10 毫秒)，时间跟着走；取到的(不够的补静音)接在 tape 后面
function play(r: Rig, tape: number[], n: number): void {
  for (let i = 0; i < n; i++) {
    tape.push(...r.driver.take(480));
    r.tick(10);
  }
}

// tape[from…to) 不升
const falling = (tape: readonly number[], from: number, to: number): boolean => tape.slice(from, to).every((v, i, a) => i === 0 || v <= (a[i - 1] ?? v));

// 记过的 warn：[来源, 内容]
const warns = (r: Rig): [string, string][] => r.logs.filter(l => l.level === 'warn').map(l => [l.source, l.text]);

test('没装：只列编号 0 那一支(absent，名字是后端给的默认名字)，给组件的状态里没有麦克风，两份状态各告诉一次', () => {
  const r = rig();
  assert.deepEqual(r.mic.view(), {
    driver: DRIVER,
    mics: [{ index: 0, name: 'Test Mic', device: { kind: 'absent' }, ready: false, capturing: false, endpoint: null }],
    setup: { running: null, last: null },
  });
  assert.deepEqual(r.states, [{ mics: [] }]);
  assert.equal(r.views.length, 1);
  r.tick(3000);
  assert.equal(r.views.length, 1, '没变化时不再告诉');
  r.mic.stop();
});

test('没有驱动可用：给主窗口的状态里 driver 为 null，不记日志', () => {
  const r = rig({ driver: null });
  assert.equal(r.mic.view().driver, null);
  assert.deepEqual(r.logs, []);
  r.mic.stop();
});

test('驱动在运行：接上声音缓冲(写进程号)，有程序在录时 capturing 为真；停止录音后跟着变；停下时断开', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  assert.equal(r.driver.mem.u32(OFFSET.writerPid), 42);
  assert.ok(r.logs.some(l => l.text === 'virtual microphone 0 connected'));
  r.tick(600);
  assert.deepEqual(r.mic.state(), { mics: [{ index: 0, name: 'Test Mic', ready: true, capturing: true }] });
  assert.deepEqual(r.states.at(-1), r.mic.state());
  r.driver.stop();
  r.tick(600);
  assert.equal(r.mic.view().mics[0]?.capturing, false);
  r.mic.stop();
  assert.equal(r.driver.mem.closed, true);
});

test('后端不提供「有程序在录」时：给组件和主窗口的 capturing 都是 null，声音照常续写', () => {
  const r = rig({ mics: [mic(0, 'running')], readsCapture: false });
  r.tick(600);
  assert.deepEqual(r.mic.state(), { mics: [{ index: 0, name: 'Test Mic', ready: true, capturing: null }] });
  assert.equal(r.mic.view().mics[0]?.capturing, null);
  assert.equal(r.mic.begin('comp', 1, 0), true);
  r.mic.audio('comp', 1, pcm(4800, 1000));
  r.tick(0);
  assert.ok(r.driver.written > 0n);
  r.mic.stop();
});

test('第一次就查不了：照样列出编号 0 那一支(absent)，记一行；之后查到了就接上', () => {
  const r = rig({ scanError: new Error('CM_Locate_DevNodeW failed with CONFIGRET 0x13') });
  assert.deepEqual(r.mic.view().mics, [{ index: 0, name: 'Test Mic', device: { kind: 'absent' }, ready: false, capturing: false, endpoint: null }]);
  assert.equal(r.logs.filter(l => l.level === 'error' && l.text.includes('cannot read the devices')).length, 1);
  r.world.scanError = null;
  r.world.mics = [mic(0, 'running')];
  r.tick(3000);
  assert.deepEqual([r.mic.view().mics[0]?.device, r.mic.view().mics[0]?.ready], [{ kind: 'running' }, true]);
  r.mic.stop();
});

test('这次查不了时沿用上一次的结果，连接不断，同一个错误只记一行', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.world.scanError = new Error('CM_Get_DevNode_Status failed with CONFIGRET 0x1d');
  r.tick(6000);
  assert.deepEqual([r.mic.view().mics[0]?.device, r.mic.view().mics[0]?.ready], [{ kind: 'running' }, true]);
  assert.ok(!r.logs.some(l => l.text.includes('disconnected')));
  assert.equal(r.logs.filter(l => l.level === 'error' && l.text.includes('cannot read the devices') && l.text.includes('0x1d')).length, 1);
  r.world.scanError = null;
  r.tick(3000);
  assert.equal(r.mic.view().mics[0]?.ready, true);
  r.mic.stop();
});

test('设备停用、要重启时不接声音缓冲；设备从运行变成没装时断开，又在运行时重新接上', () => {
  const r = rig({ mics: [mic(0, 'disabled')] });
  assert.deepEqual(r.mic.view().mics[0]?.device, { kind: 'disabled' });
  assert.equal(r.driver.mem.u32(OFFSET.writerPid), 0);
  r.world.mics = [mic(0, 'restart')];
  r.tick(3000);
  assert.deepEqual([r.mic.view().mics[0]?.device, r.mic.view().mics[0]?.ready], [{ kind: 'restart' }, false]);
  assert.equal(r.driver.mem.u32(OFFSET.writerPid), 0);
  r.world.mics = [mic(0, 'running')];
  r.tick(3000);
  assert.equal(r.mic.view().mics[0]?.ready, true);
  r.world.mics = [];
  r.tick(3000);
  assert.deepEqual(r.mic.view().mics[0]?.device, { kind: 'absent' });
  assert.equal(r.driver.mem.closed, true);
  assert.deepEqual([r.world.opens, r.world.closes], [1, 1]);
  r.world.mics = [mic(0, 'running')];
  r.tick(3000);
  assert.equal(r.mic.view().mics[0]?.ready, true);
  assert.equal(r.mic.begin('comp', 1, 0), true);
  assert.deepEqual(r.logs.filter(l => l.text.startsWith('virtual microphone 0 ')).map(l => l.text), [
    'virtual microphone 0 connected', 'virtual microphone 0 disconnected', 'virtual microphone 0 connected',
  ]);
  r.mic.stop();
  assert.deepEqual([r.world.opens, r.world.closes], [2, 2]);
});

test('接上时日志里带上驱动的版本', () => {
  const r = rig({ mics: [{ ...mic(0, 'running'), driver: '1.2.0.0' }] });
  assert.ok(r.logs.some(l => l.text === 'virtual microphone 0 connected (driver 1.2.0.0)'));
  r.mic.stop();
});

test('第二支装着但缓冲还没准备好：列出来、不算能用、不记错误', () => {
  const r = rig({ mics: [mic(0, 'running'), mic(1, 'running')] });
  assert.deepEqual(r.mic.view().mics.map(m => [m.index, m.name, m.ready]), [[0, 'Test Mic', true], [1, 'Test Mic 2', false]]);
  assert.equal(r.logs.filter(l => l.level === 'error').length, 0);
  r.mic.stop();
});

test('缓冲接不上并抛出：记一行，同一个错误只记一次', () => {
  const r = rig({ mics: [mic(1, 'running')], openError: new Error('OpenFileMappingW failed with 5') });
  r.tick(6000);
  assert.equal(r.logs.filter(l => l.level === 'error' && l.text.includes('microphone 1') && l.text.includes('failed with 5')).length, 1);
  r.mic.stop();
});

test('头部不对的缓冲不接：每次查到都断开刚接上的那一块，同一个错误只记一行', () => {
  const r = rig();
  r.driver.mem.setU32(OFFSET.magic, 0x12345678);
  r.world.mics = [mic(0, 'running')];
  r.tick(9000);
  assert.equal(r.driver.mem.closed, true);
  assert.equal(r.mic.view().mics[0]?.ready, false);
  assert.deepEqual([r.world.opens, r.world.closes], [3, 3]);
  assert.equal(r.logs.filter(l => l.level === 'error' && l.text.includes('microphone 0') && l.text.includes('magic')).length, 1);
  assert.ok(!r.logs.some(l => l.text.includes('connected')));
  assert.equal(r.mic.begin('comp', 1, 0), false);
  r.mic.stop();
});

test('录音端点照后端给的列出；恢复音量交给后端并马上重查，失败记一行', () => {
  const r = rig({ mics: [mic(0, 'running', { state: 'active', db: 30, mute: true })] });
  assert.deepEqual(r.mic.view().mics[0]?.endpoint, { state: 'active', db: 30, mute: true });
  r.world.mics = [mic(0, 'running', { state: 'active', db: 0, mute: false })];
  const scans = r.world.scans;
  r.mic.act({ action: 'gain', mic: 0 });
  assert.deepEqual(r.gains, [0]);
  assert.equal(r.world.scans, scans + 1);
  assert.deepEqual(r.views.at(-1)?.mics[0]?.endpoint, { state: 'active', db: 0, mute: false });
  r.world.gainThrows = true;
  r.mic.act({ action: 'gain', mic: 0 });
  assert.ok(r.logs.some(l => l.level === 'error' && l.text.includes('0x80070005')));
  r.mic.stop();
});

test('主窗口发来格式不对的事：记一行，不做', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.mic.act({ action: 'tone', mic: 0 });
  r.mic.act({ action: 'gain', mic: 9 });
  r.mic.act(null);
  assert.equal(r.logs.filter(l => l.text.includes('bad message')).length, 3);
  assert.deepEqual(r.gains, []);
  r.mic.stop();
});

test('主窗口发来格式不对的装驱动：install、reinstall 带了别的字段，不认识的动作，不是对象：各记一行，不装', () => {
  const r = rig();
  const bad: unknown[] = [{ action: 'install', mic: 0 }, { action: 'reinstall', force: true }, { action: 'uninstall' }, { action: 'check' }, { action: 'Install' }, 'install', ['install']];
  for (const act of bad) r.mic.act(act);
  assert.equal(r.logs.filter(l => l.level === 'warn' && l.text === 'virtual microphone: act ignored: bad message').length, bad.length);
  assert.deepEqual(r.installs, []);
  assert.deepEqual(r.mic.view().setup, { running: null, last: null });
  assert.equal(r.views.length, 1);
  r.mic.stop();
});

test('装驱动：装的时候状态里 running 是这一次(马上告诉主窗口)；装好后记下结果，马上重查、接上声音缓冲，再告诉一次', async () => {
  const r = rig();
  r.mic.act({ action: 'install' });
  assert.deepEqual(r.installs.map(i => i.action), ['install']);
  const running: VirtualMicSetup = { running: 'install', last: null };
  assert.deepEqual(r.mic.view().setup, running);
  assert.deepEqual(r.views.map(v => v.setup), [{ running: null, last: null }, running]);
  // 装好时驱动已经在运行、录音端点已经有了：不等查设备的计时器
  r.world.mics = [mic(0, 'running', { state: 'active', db: 0, mute: false })];
  const scans = r.world.scans;
  r.installs[0]?.finish({ kind: 'done', reboot: false });
  await settle();
  const done: VirtualMicSetup = { running: null, last: { action: 'install', outcome: 'done', reboot: false } };
  assert.deepEqual(r.mic.view().setup, done);
  assert.equal(r.views.length, 3, '装完告诉一次');
  assert.deepEqual(r.views.at(-1), {
    driver: DRIVER,
    mics: [{ index: 0, name: 'Test Mic', device: { kind: 'running' }, ready: true, capturing: false, endpoint: { state: 'active', db: 0, mute: false } }],
    setup: done,
  });
  assert.equal(r.world.scans, scans + 1);
  assert.equal(r.driver.mem.u32(OFFSET.writerPid), 42, '接上了声音缓冲');
  assert.deepEqual(r.logs.filter(l => l.text.includes('driver installed')).map(l => [l.level, l.source, l.text]), [['info', '', 'virtual microphone: driver installed']]);
  r.mic.stop();
});

// 装完的几种结果：状态里记下的上一次、记的那一行日志
const OUTCOMES: { name: string; action: VirtualMicSetupAction; outcome: InstallOutcome; last: VirtualMicSetup['last']; log: [string, string] }[] = [
  {
    name: '重新装好了，要重启', action: 'reinstall', outcome: { kind: 'done', reboot: true },
    last: { action: 'reinstall', outcome: 'done', reboot: true },
    log: ['info', 'virtual microphone: driver reinstalled, a restart is needed'],
  },
  {
    name: '确认窗口里没选「是」', action: 'install', outcome: { kind: 'cancelled' },
    last: { action: 'install', outcome: 'cancelled' },
    log: ['warn', 'virtual microphone: driver install cancelled'],
  },
  {
    name: '装驱动出错', action: 'install', outcome: { kind: 'failed', step: 'setup', error: 'the setup program exited with 1', code: 0xe000022f },
    last: { action: 'install', outcome: 'failed', step: 'setup', code: 0xe000022f },
    log: ['error', 'virtual microphone: driver install failed at setup: the setup program exited with 1 (code 0xE000022F)'],
  },
  {
    name: '出错而没有错误码(日志里不写)', action: 'reinstall', outcome: { kind: 'failed', step: 'elevate', error: 'PowerShell exited with code 1', code: 0 },
    last: { action: 'reinstall', outcome: 'failed', step: 'elevate', code: 0 },
    log: ['error', 'virtual microphone: driver reinstall failed at elevate: PowerShell exited with code 1'],
  },
];

for (const c of OUTCOMES) {
  test(`装驱动的结果——${c.name}：状态里记下这一次的结果，记一行日志，重查并告诉主窗口`, async () => {
    const r = rig({ mics: [{ ...mic(0, 'absent'), device: { kind: 'problem', code: 10 } }] });
    r.mic.act({ action: c.action });
    assert.deepEqual(r.mic.view().setup, { running: c.action, last: null });
    const scans = r.world.scans;
    r.installs[0]?.finish(c.outcome);
    await settle();
    assert.deepEqual(r.mic.view().setup, { running: null, last: c.last });
    assert.deepEqual(r.views.at(-1)?.setup, { running: null, last: c.last });
    assert.equal(r.world.scans, scans + 1);
    assert.deepEqual(r.logs.filter(l => l.text.startsWith('virtual microphone: driver ')).map(l => [l.level, l.text]), [c.log]);
    r.mic.stop();
  });
}

test('装驱动：后端的 install 抛出算 start 这一步失败，错误码 0(日志里不写错误码)', async () => {
  const r = rig();
  r.mic.act({ action: 'reinstall' });
  r.installs[0]?.fail(new Error('spawn EPERM'));
  await settle();
  assert.deepEqual(r.mic.view().setup, { running: null, last: { action: 'reinstall', outcome: 'failed', step: 'start', code: 0 } });
  assert.ok(r.logs.some(l => l.level === 'error' && l.text === 'virtual microphone: driver reinstall failed at start: spawn EPERM'));
  r.mic.stop();
});

test('装驱动：正在装时再要装、要重新装都不做，各记一行；装完之后能再装，开始时清掉上一次的结果', async () => {
  const r = rig();
  r.mic.act({ action: 'install' });
  const views = r.views.length;
  r.mic.act({ action: 'reinstall' });
  r.mic.act({ action: 'install' });
  assert.equal(r.installs.length, 1);
  assert.deepEqual(warns(r), [
    ['', 'virtual microphone: driver reinstall ignored: the driver install is still running'],
    ['', 'virtual microphone: driver install ignored: the driver install is still running'],
  ]);
  assert.equal(r.views.length, views, '没有变化，不告诉');
  assert.deepEqual(r.mic.view().setup, { running: 'install', last: null });
  r.installs[0]?.finish({ kind: 'cancelled' });
  await settle();
  assert.equal(r.mic.view().setup.last?.outcome, 'cancelled');
  r.mic.act({ action: 'reinstall' });
  assert.deepEqual(r.installs.map(i => i.action), ['install', 'reinstall']);
  assert.deepEqual(r.mic.view().setup, { running: 'reinstall', last: null });
  assert.deepEqual(r.views.at(-1)?.setup, { running: 'reinstall', last: null });
  r.installs[1]?.finish({ kind: 'done', reboot: false });
  await settle();
  assert.deepEqual(r.mic.view().setup, { running: null, last: { action: 'reinstall', outcome: 'done', reboot: false } });
  r.mic.stop();
});

for (const driver of [null, { ...DRIVER, included: false }]) {
  test(`装驱动：${driver ? '程序没带安装包' : '没有驱动可用'}时不装，记一行`, () => {
    const r = rig({ driver });
    const views = r.views.length;
    r.mic.act({ action: 'install' });
    r.mic.act({ action: 'reinstall' });
    assert.deepEqual(r.installs, []);
    assert.deepEqual(warns(r).slice(-2), [
      ['', 'virtual microphone: driver install ignored: no driver package is included'],
      ['', 'virtual microphone: driver reinstall ignored: no driver package is included'],
    ]);
    assert.deepEqual(r.mic.view().setup, { running: null, last: null });
    assert.equal(r.views.length, views);
    r.mic.stop();
  });
}

test('装驱动：停下之后才装完，只记下结果和日志，不再查、不接声音缓冲、不告诉主窗口', async () => {
  const r = rig();
  r.mic.act({ action: 'install' });
  r.mic.stop();
  const views = r.views.length;
  const scans = r.world.scans;
  r.world.mics = [mic(0, 'running')];
  r.installs[0]?.finish({ kind: 'done', reboot: true });
  await settle();
  assert.deepEqual(r.mic.view().setup.last, { action: 'install', outcome: 'done', reboot: true });
  assert.ok(r.logs.some(l => l.text === 'virtual microphone: driver installed, a restart is needed'));
  assert.equal(r.views.length, views);
  assert.equal(r.world.scans, scans);
  assert.equal(r.driver.mem.u32(OFFSET.writerPid), 0);
  assert.ok(!r.logs.some(l => l.text.includes('connected')));
});

test('组件转来的声音：begin 收下、续写进声音缓冲；那支没接上时 begin 为 false，记一行 warn，来源是组件', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.tick(600);
  assert.equal(r.mic.begin('comp', 1, 1), false);
  assert.deepEqual(warns(r), [['comp', 'virtual microphone: microphone 1 is not ready']]);
  assert.equal(r.mic.begin('comp', 1, 0), true);
  r.mic.audio('comp', 1, pcm(4800, 1000));
  r.mic.end('comp', 1);
  r.tick(0);
  assert.ok(r.driver.written > 0n);
  const tape: number[] = [];
  play(r, tape, 30);
  assert.ok(tape.filter(v => v === 1000).length >= 4800 - 2 * FADE_SAMPLES);
  r.mic.stop();
});

test('取消一段：写出的马上从能改的地方淡出截断，淡出完之前编号还在用；取消之后才到的采样不理会、不记日志', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.tick(600);
  assert.equal(r.mic.begin('comp', 1, 0), true);
  r.mic.audio('comp', 1, pcm(24000, 1000));
  r.tick(0);
  const tape: number[] = [];
  play(r, tape, 10);
  const written = r.driver.written;
  r.mic.cancel('comp', 1);
  assert.ok(r.driver.written < written, '写出的马上截断');
  r.mic.audio('comp', 1, pcm(960, 1000));            // 取消时还在路上的一块
  assert.equal(r.mic.begin('comp', 1, 0), false, '还在淡出');
  play(r, tape, 10);
  assert.equal(r.mic.begin('comp', 1, 0), true, '淡出完了');
  const last = tape.findLastIndex(v => v !== 0);
  assert.equal(tape[last - FADE_SAMPLES], 1000);
  assert.ok(falling(tape, last - FADE_SAMPLES, last + 1), '末尾淡出');
  assert.ok(tape.slice(last + 1).every(v => v === 0), '之后是静音：在路上的那一块没放');
  assert.deepEqual(warns(r), [['comp', 'virtual microphone: clip 1 is still queued']]);
  r.mic.stop();
});

test('组件重新加载(forget)：旧的那一份的段淡出，之后到的旧调用不理会；新的一份马上能用同样的编号，声音不串', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.tick(600);
  assert.equal(r.mic.begin('comp', 1, 0), true);
  r.mic.audio('comp', 1, pcm(24000, 1000));
  r.tick(0);
  const tape: number[] = [];
  play(r, tape, 10);
  r.mic.forget('comp');
  r.mic.audio('comp', 1, pcm(4800, 1000));           // 旧的那一份还在路上的一块
  assert.equal(r.mic.begin('comp', 1, 0), true, '新的一份的编号从空的起，旧的那一段还在淡出也不冲突');
  r.mic.audio('comp', 1, pcm(4800, 300));
  r.mic.end('comp', 1);
  const cut = tape.length;
  play(r, tape, 60);
  const quiet = tape.indexOf(0, cut);                 // 旧的那一段淡出完
  assert.ok(quiet > cut);
  assert.ok(tape.slice(quiet).every(v => v <= 300), '淡出之后没有旧的那一份的声音');
  assert.ok(tape.filter(v => v === 300).length >= 4800 - 2 * FADE_SAMPLES, '新的一份的一段放出来了');
  assert.deepEqual(warns(r), []);
  r.mic.stop();
});

for (const drop of ['forget', 'cancel'] as const) {
  test(`两个组件一起送声音：一个${drop === 'forget' ? '卸载了' : '取消了它的一段'}，淡出之后只剩另一个的，另一个照常放完`, () => {
    const r = rig({ mics: [mic(0, 'running')] });
    r.tick(600);
    assert.equal(r.mic.begin('a', 1, 0), true);
    assert.equal(r.mic.begin('b', 1, 0), true);
    for (let i = 0; i < 4; i++) {
      r.mic.audio('a', 1, pcm(24000, 1000));
      r.mic.audio('b', 1, pcm(24000, 500));
    }
    r.mic.end('b', 1);
    r.tick(0);
    const tape: number[] = [];
    play(r, tape, 10);
    if (drop === 'forget') r.mic.forget('a');
    else r.mic.cancel('a', 1);
    r.mic.audio('a', 1, pcm(4800, 1000));             // 还在路上的一块
    play(r, tape, 10);                                 // 淡出
    const after = tape.length;
    play(r, tape, 200);
    const start = tape.findIndex(v => v !== 0);
    const last = tape.findLastIndex(v => v !== 0);
    assert.equal(last + 1, start + 4 * 24000, '另一个组件的声音一个不少');
    assert.ok(tape.slice(after, last + 1 - FADE_SAMPLES).every(v => v === 500), '淡出之后只剩另一个组件的');
    assert.deepEqual(warns(r), []);
    r.mic.stop();
  });
}

test('续写没赶上(有声音排着时驱动取空了)：记一行 warn，来源是核心；10 秒内最多一行', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.tick(600);
  assert.equal(r.mic.begin('comp', 1, 0), true);
  for (let i = 0; i < 8; i++) r.mic.audio('comp', 1, pcm(24000, 1000));
  r.tick(0);
  // 驱动一口气取走比写出的多：取空了，这时还有排着的声音
  const starve = (): void => {
    for (let i = 0; i < 40; i++) r.driver.take(480);
    r.tick(20);
  };
  const late = (): LogLine[] => r.logs.filter(l => l.text === 'virtual microphone 0 ran dry while audio was waiting: writing fell behind');
  starve();
  assert.deepEqual(late().map(l => [l.level, l.source]), [['warn', '']]);
  r.tick(5000);
  starve();
  assert.equal(late().length, 1, '10 秒内不再记');
  r.tick(5000);
  starve();
  assert.equal(late().length, 2, '隔了 10 秒又记一行');
  r.mic.stop();
});

test('每次续写之后，后端对已连接的各支各处理一次；未连接的不处理', () => {
  const r = rig({ mics: [mic(0, 'running'), mic(1, 'running')] });
  r.tick(0);
  r.world.services.length = 0;
  r.tick(500);
  assert.deepEqual(r.world.services, [0]);
  r.world.mics = [];
  r.tick(2500);
  r.world.services.length = 0;
  r.tick(500);
  assert.deepEqual(r.world.services, []);
  r.mic.stop();
});

test('后端处理声音时出错：该支立即断开，状态为 reconnecting、不可用，两份状态立即告知；下一次查询时重新连接', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.tick(600);
  assert.equal(r.mic.begin('comp', 1, 0), true);
  r.mic.audio('comp', 1, pcm(24000, 1000));
  r.world.serviceError = new Error('IAudioClient.GetCurrentPadding 失败 0x88890004');
  r.logs.length = 0;
  const { scans } = r.world;
  r.tick(0);
  assert.equal(r.driver.mem.closed, true);
  assert.deepEqual(r.states.at(-1), { mics: [{ index: 0, name: 'Test Mic', ready: false, capturing: false }] });
  assert.deepEqual([r.views.at(-1)?.mics[0]?.device, r.views.at(-1)?.mics[0]?.ready], [{ kind: 'reconnecting' }, false]);
  assert.equal(r.mic.begin('comp', 2, 0), false);
  assert.deepEqual(r.logs.map(l => [l.level, l.source, l.text]), [
    ['error', '', 'virtual microphone 0 failed: IAudioClient.GetCurrentPadding 失败 0x88890004'],
    ['info', '', 'virtual microphone 0 disconnected'],
    ['warn', 'comp', 'virtual microphone: microphone 0 is not ready'],
  ]);
  // 下一次查询之前不重新连接，后端也不再处理
  r.world.services.length = 0;
  r.tick(2000);
  assert.deepEqual([r.world.scans, r.world.opens, r.world.services], [scans, 1, []]);

  r.world.serviceError = null;
  r.tick(400);
  assert.deepEqual([r.world.scans, r.world.opens, r.world.closes], [scans + 1, 2, 1]);
  assert.deepEqual([r.mic.view().mics[0]?.device, r.mic.view().mics[0]?.ready], [{ kind: 'running' }, true]);
  assert.equal(r.mic.begin('comp', 2, 0), true);
  r.mic.stop();
});

test('后端处理声音时出错之后无法查询：保持 reconnecting、不连接，查询恢复后重新连接', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.world.serviceError = new Error('端点已失效');
  r.tick(0);
  r.world.scanError = new Error('CoCreateInstance 失败 0x800706ba');
  r.world.serviceError = null;
  r.tick(6000);
  assert.deepEqual([r.mic.view().mics[0]?.device, r.world.opens], [{ kind: 'reconnecting' }, 1]);
  r.world.scanError = null;
  r.tick(3000);
  assert.deepEqual([r.mic.view().mics[0]?.ready, r.world.opens], [true, 2]);
  r.mic.stop();
});

test('停下之后：forget、还在路上的调用和主窗口要的恢复音量都不碰已断开的声音缓冲，begin 为 false，不再续写、不再查、不再告诉状态', () => {
  const r = rig({ mics: [mic(0, 'running')] });
  r.tick(600);
  r.mic.begin('a', 1, 0);
  r.mic.audio('a', 1, pcm(24000, 1000));
  r.mic.begin('b', 1, 0);
  r.mic.audio('b', 1, pcm(24000, 500));
  r.tick(0);
  const written = r.driver.written;
  r.mic.stop();
  assert.equal(r.driver.mem.closed, true);
  assert.equal(r.clock.pending, 0);
  const states = r.states.length;
  const views = r.views.length;
  const scans = r.world.scans;
  r.mic.audio('b', 1, pcm(480, 500));
  r.mic.end('b', 1);
  r.mic.cancel('a', 1);
  r.mic.forget('a');
  r.mic.forget('b');
  assert.equal(r.mic.begin('c', 1, 0), false);
  assert.deepEqual(warns(r).at(-1), ['c', 'virtual microphone: microphone 0 is not ready']);
  r.mic.act({ action: 'gain', mic: 0 });
  r.tick(10_000);
  assert.equal(r.driver.mem.closed, true);
  assert.equal(r.driver.written, written);
  assert.equal(r.states.length, states);
  assert.equal(r.views.length, views);
  assert.equal(r.world.scans, scans);
});
