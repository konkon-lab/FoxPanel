// 设置页「虚拟麦克风」一节：显示什么(components/window-settings/src/mic-view.ts)——每种情况的标签、说明、按钮、安装说明和行下的提示，录音音量一行；
// 情况的读取和操作(virtual-mic.ts)；用到的文案五种语言都有；这一节登记在「显卡」和「外观」之间。界面挂载后点按钮的测试在 winpages-mount.test.ts。
// 这个文件同时是组件代码里的 @konkon-lab/foxpanel-window(只有 virtual-mic.ts 用的 fox)，所以 virtual-mic.ts 在各测试里用 await import() 加载。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { dbText, hexCode, micCredit, micLines, type MicLines, type MicView } from '../components/window-settings/src/mic-view.ts';
import type * as VirtualMicModule from '../components/window-settings/src/virtual-mic.ts';
import { LOOK } from '../components/window-settings/src/sections.ts';
import { VIRTUAL_MIC_DEVICES, VIRTUAL_MIC_SETUP_STEPS, type VirtualMicSetupStep } from '../src/shared/public/fox.ts';

type Row = MicView['mics'][number];
type Setup = MicView['setup'];

const SRC = path.resolve(import.meta.dirname, '../components/window-settings/src');
const NAME = 'CABLE Output (VB-Audio Virtual Cable)';

// 组件代码拿的 fox：推送的监听、读情况的应答、发出的操作、打开的地址都记下来
const listeners: ((view: MicView) => void)[] = [];
const answers: { resolve(view: MicView): void; reject(e: unknown): void }[] = [];
const acts: unknown[] = [];
const urls: string[] = [];
export const fox = {
  onVirtualMic(fn: (view: MicView) => void): void {
    listeners.push(fn);
  },
  virtualMic(): Promise<MicView> {
    return new Promise((resolve, reject) => {
      answers.push({ resolve, reject });
    });
  },
  virtualMicAct(act: unknown): Promise<void> {
    acts.push(act);
    return Promise.resolve();
  },
  openExternal(url: string): Promise<void> {
    urls.push(url);
    return Promise.resolve();
  },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@konkon-lab/foxpanel-window') return { url: import.meta.url, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

// 加载一份新的 virtual-mic.ts：每份各接一次推送、各读一次
let loads = 0;
async function loadModule(): Promise<typeof VirtualMicModule> {
  const url = new URL(`../components/window-settings/src/virtual-mic.ts?load=${++loads}`, import.meta.url);
  return (await import(url.href)) as typeof VirtualMicModule;
}
// 等排着的 promise 跑完
const flush = (): Promise<void> => new Promise(r => setImmediate(r));

// 一种设备情况；problem 的问题码为 10，playbackoff 的播放设备为 Test Playback
type Kind = Row['device']['kind'];
function deviceOf(kind: Kind): Row['device'] {
  if (kind === 'problem') return { kind, code: 10 };
  return kind === 'playbackoff' ? { kind, playback: 'Test Playback' } : { kind };
}
const ABSENT = deviceOf('absent');

// 驱动的信息：附带安装包、不附带安装包
type Driver = NonNullable<MicView['driver']>;
const DRIVER: Driver = { name: 'Test Driver', vendor: 'Test Vendor', site: 'https://driver.example/', terms: 'donationware', included: true };
const NO_PACKAGE: Driver = { ...DRIVER, included: false };

// 编号 0 那一支：驱动在运行、录音端点在用、0 dB、驱动不报有没有程序在录；row、more 改其中几项
function viewOf(row: Partial<Row> = {}, more: Partial<MicView> = {}): MicView {
  return {
    driver: DRIVER,
    mics: [{ index: 0, name: NAME, device: deviceOf('running'), ready: true, capturing: null, endpoint: { state: 'active', db: 0, mute: false }, ...row }],
    setup: { running: null, last: null },
    ...more,
  };
}

// 编号 0 那一支的两行
function linesOf(view: MicView): MicLines {
  const lines = micLines(view);
  assert.ok(lines);
  return lines;
}

// 上一次安装的三种结果
const done = (reboot = false): Setup => ({ running: null, last: { action: 'install', outcome: 'done', reboot } });
const CANCELLED: Setup = { running: null, last: { action: 'install', outcome: 'cancelled' } };
const failed = (step: VirtualMicSetupStep, code = 0): Setup => ({ running: null, last: { action: 'install', outcome: 'failed', step, code } });
const tag = (tone: string, key: string, spin = false): unknown => ({ tone, key, spin });
const INSTALL = { key: 'vm.install', primary: true, disabled: false };
const USAGE = { key: 'vm.descUsage', params: { name: NAME } };

// ---------- 运行中和录音音量 ----------

test('运行中：驱动不报有没有程序在录时是「可用」和用法(带麦克风的名字)，没有「录音中」「未录音」和丢弃的说明；声音缓冲没接上也一样', () => {
  assert.deepEqual(linesOf(viewOf()), {
    index: 0,
    name: NAME,
    tags: [tag('ok', 'vm.usable')],
    desc: USAGE,
    button: null,
    note: null,
    notice: null,
    volume: { value: '0 dB', warn: false, desc: 'vm.volumeDesc', fix: null },
  });
  assert.deepEqual(linesOf(viewOf({ ready: false })), linesOf(viewOf()));
});

test('运行中：驱动报有没有程序在录时，有是「运行中」「录音中」和用法，没有是「未录音」和丢弃的说明', () => {
  const live = linesOf(viewOf({ capturing: true }));
  assert.deepEqual([live.tags, live.desc], [[tag('ok', 'vm.running'), tag('live', 'vm.capturing')], USAGE]);
  const idle = linesOf(viewOf({ capturing: false }));
  assert.deepEqual([idle.tags, idle.desc], [[tag('ok', 'vm.running'), tag('idle', 'vm.notCapturing')], { key: 'vm.descIdle', params: {} }]);
});

test('录音音量：绝对值不到 0.05 dB 时是 0 dB，其余带正负号和一位小数；高于 0 dB 用注意的颜色并给「恢复为 0 dB」，低于 0 dB 只有数值', () => {
  const volume = (db: number): MicLines['volume'] => linesOf(viewOf({ endpoint: { state: 'active', db, mute: false } })).volume;
  const plain = (value: string): MicLines['volume'] => ({ value, warn: false, desc: 'vm.volumeDesc', fix: null });
  const high = (value: string): MicLines['volume'] => ({ value, warn: true, desc: 'vm.volumeHigh', fix: 'vm.restoreGain' });
  assert.deepEqual(volume(0), plain('0 dB'));
  assert.deepEqual(volume(-0), plain('0 dB'));
  assert.deepEqual(volume(0.0499), plain('0 dB'));
  assert.deepEqual(volume(-0.0499), plain('0 dB'));
  assert.deepEqual(volume(0.05), high('+0.1 dB'));
  assert.deepEqual(volume(12.34), high('+12.3 dB'));
  assert.deepEqual(volume(30), high('+30.0 dB'));
  assert.deepEqual(volume(-0.05), plain('-0.1 dB'));
  assert.deepEqual(volume(-96), plain('-96.0 dB'));
  assert.equal(dbText(29.96), '+30.0 dB');
  assert.equal(dbText(-12.25), '-12.3 dB');
});

test('录音音量：静音时不论音量都是「已静音」和「取消静音」', () => {
  for (const db of [0, 30, -12]) {
    assert.deepEqual(linesOf(viewOf({ endpoint: { state: 'active', db, mute: true } })).volume, { value: null, warn: true, desc: 'vm.volumeMuted', fix: 'vm.unmute' }, String(db));
  }
});

test('录音音量：没有录音端点、端点不在用、读不出音量时没有这一行；端点被禁用时第一行是「已禁用」和系统声音设置', () => {
  const endpoints: Row['endpoint'][] = [
    null,
    { state: 'notpresent', db: null, mute: null },
    { state: 'unplugged', db: null, mute: null },
    { state: 'active', db: null, mute: null },
    { state: 'active', db: Number.NaN, mute: false },
  ];
  for (const endpoint of endpoints) {
    const lines = linesOf(viewOf({ endpoint }));
    assert.equal(lines.volume, null, JSON.stringify(endpoint));
    assert.deepEqual(lines.tags, [tag('ok', 'vm.usable')]);
  }
  for (const capturing of [null, true, false]) {
    assert.deepEqual(linesOf(viewOf({ capturing, endpoint: { state: 'disabled', db: null, mute: null } })), {
      index: 0,
      name: NAME,
      tags: [tag('warn', 'vm.disabled')],
      desc: { key: 'vm.descEndpointOff', params: {} },
      button: null,
      note: null,
      notice: null,
      volume: null,
    });
  }
});

// ---------- 设备的各种情况 ----------

test('设备不在运行时只有第一行：未安装给「安装」(主按钮)和安装说明；驱动没装上、别的问题是「出错」，要重启、被禁用是注意，都没有按钮', () => {
  // 都带着在用的录音端点和高于 0 dB 的音量：设备不在运行时照样不显示录音音量
  const lines = (kind: Kind): MicLines => linesOf(viewOf({ device: deviceOf(kind), endpoint: { state: 'active', db: 30, mute: false } }));
  const first = (l: MicLines): unknown => ({ tags: l.tags, desc: l.desc, button: l.button, note: l.note });
  assert.deepEqual(first(lines('absent')), { tags: [tag('idle', 'vm.absent')], desc: { key: 'vm.descAbsent', params: { driver: 'Test Driver' } }, button: INSTALL, note: 'vm.installNote' });
  assert.deepEqual(first(lines('nodriver')), { tags: [tag('bad', 'vm.error')], desc: { key: 'vm.descNoDriver', params: {} }, button: null, note: null });
  assert.deepEqual(first(lines('problem')), { tags: [tag('bad', 'vm.error')], desc: { key: 'vm.descProblem', params: { code: 10 } }, button: null, note: null });
  assert.deepEqual(first(lines('restart')), { tags: [tag('warn', 'vm.restart')], desc: { key: 'vm.descRestart', params: {} }, button: null, note: null });
  assert.deepEqual(first(lines('disabled')), { tags: [tag('warn', 'vm.disabled')], desc: { key: 'vm.descEndpointOff', params: {} }, button: null, note: null });
  for (const kind of VIRTUAL_MIC_DEVICES) {
    const l = lines(kind);
    assert.equal(l.volume === null, kind !== 'running', kind);
    assert.equal(l.notice, null, kind);
  }
});

test('被禁用：disabled 说明这支麦克风被禁用，playbackoff 说明播放设备被禁用并写出其名称，和录音端点的状态无关；都是「已禁用」，没有按钮和录音音量', () => {
  const off = (desc: MicLines['desc']): unknown => ({ index: 0, name: NAME, tags: [tag('warn', 'vm.disabled')], desc, button: null, note: null, notice: null, volume: null });
  const endpoints: Row['endpoint'][] = [
    null,
    { state: 'active', db: 0, mute: false },
    { state: 'active', db: null, mute: null },
    { state: 'disabled', db: null, mute: null },
    { state: 'unplugged', db: null, mute: null },
    { state: 'notpresent', db: null, mute: null },
  ];
  for (const endpoint of endpoints) {
    const label = JSON.stringify(endpoint);
    assert.deepEqual(linesOf(viewOf({ device: deviceOf('disabled'), endpoint })), off({ key: 'vm.descEndpointOff', params: {} }), label);
    assert.deepEqual(linesOf(viewOf({ device: deviceOf('playbackoff'), endpoint })), off({ key: 'vm.descPlaybackOff', params: { name: 'Test Playback' } }), label);
  }
});

test('别的问题一律写出问题代码，问题码为 0 时也一样', () => {
  assert.deepEqual(linesOf(viewOf({ device: { kind: 'problem', code: 0 } })).desc, { key: 'vm.descProblem', params: { code: 0 } });
});

test('正在重新连接：说明是连接中断，不写问题代码，没有按钮', () => {
  assert.deepEqual(linesOf(viewOf({ device: deviceOf('reconnecting') })), {
    index: 0,
    name: NAME,
    tags: [tag('warn', 'vm.reconnecting')],
    desc: { key: 'vm.descReconnecting', params: {} },
    button: null,
    note: null,
    notice: null,
    volume: null,
  });
});

test('没有驱动可用、程序没带驱动的安装包：未安装时说明此版本未附带驱动；哪种情况都没有按钮和安装说明', () => {
  for (const driver of [null, NO_PACKAGE]) {
    const lines = (kind: Kind): MicLines => linesOf(viewOf({ device: deviceOf(kind) }, { driver }));
    const absent = lines('absent');
    assert.deepEqual([absent.tags, absent.desc], [[tag('idle', 'vm.absent')], { key: 'vm.descNoPackage', params: {} }]);
    for (const kind of VIRTUAL_MIC_DEVICES) assert.deepEqual([lines(kind).button, lines(kind).note], [null, null], kind);
  }
});

test('正在安装：设备不在运行时是转圈的「正在安装」和两个窗口里怎么点、点完关闭窗口的说明，按钮点不了，没有安装说明、提示和录音音量', () => {
  for (const kind of VIRTUAL_MIC_DEVICES) {
    if (kind === 'running') continue;
    const l = linesOf(viewOf({ device: deviceOf(kind) }, { setup: { running: 'install', last: null } }));
    assert.deepEqual(l.tags, [tag('idle', 'vm.installing', true)], kind);
    assert.deepEqual(l.desc, { key: 'vm.descInstalling', params: {} }, kind);
    assert.deepEqual(l.button, { key: 'vm.install', primary: false, disabled: true }, kind);
    assert.deepEqual([l.note, l.notice, l.volume], [null, null, null], kind);
  }
});

test('正在安装：设备在运行时照运行中显示(标签、说明、录音音量)，没有「正在安装」和按钮', () => {
  const rows: Partial<Row>[] = [
    {},
    { capturing: true },
    { capturing: false },
    { endpoint: { state: 'active', db: 30, mute: false } },
    { endpoint: { state: 'disabled', db: null, mute: null } },
  ];
  for (const row of rows) {
    const l = linesOf(viewOf(row, { setup: { running: 'install', last: null } }));
    assert.deepEqual(l, linesOf(viewOf(row)), JSON.stringify(row));
    assert.equal(l.button, null);
  }
});

test('驱动已经在系统里：设备是未安装、上一次安装在 check 这一步被拒绝时是「需要重启计算机」，没有按钮、安装说明和提示；没带安装包时也一样，别的设备情况照旧', () => {
  const setup = failed('check');
  const restart = { index: 0, name: NAME, tags: [tag('warn', 'vm.restart')], desc: { key: 'vm.descRestart', params: {} }, button: null, note: null, notice: null, volume: null };
  assert.deepEqual(linesOf(viewOf({ device: ABSENT, endpoint: null }, { setup })), restart);
  assert.deepEqual(linesOf(viewOf({ device: ABSENT }, { setup, driver: NO_PACKAGE })), restart);
  for (const kind of VIRTUAL_MIC_DEVICES) {
    if (kind === 'absent') continue;
    assert.deepEqual(linesOf(viewOf({ device: deviceOf(kind) }, { setup })), linesOf(viewOf({ device: deviceOf(kind) })), kind);
  }
});

test('装好了要重启：设备还是未安装时是「需要重启计算机」，没有按钮、提示和录音音量；设备是别的情况时照那种情况显示；装好了不用重启时照设备的情况', () => {
  const setup = done(true);
  assert.deepEqual(linesOf(viewOf({ device: ABSENT, endpoint: null }, { setup })), {
    index: 0,
    name: NAME,
    tags: [tag('warn', 'vm.restart')],
    desc: { key: 'vm.descRestart', params: {} },
    button: null,
    note: null,
    notice: null,
    volume: null,
  });
  for (const kind of VIRTUAL_MIC_DEVICES) {
    const device = deviceOf(kind);
    if (kind !== 'absent') assert.deepEqual(linesOf(viewOf({ device }, { setup })), linesOf(viewOf({ device })), kind);
    assert.deepEqual(linesOf(viewOf({ device }, { setup: done() })), linesOf(viewOf({ device })), kind);
  }
});

// ---------- 行下的提示 ----------

test('行下的提示：已取消是注意；安装程序的签名不符是出错；其他失败写出对应的步骤，有错误码时一并写出；在 check 这一步被拒绝时没有提示', () => {
  const notice = (setup: Setup): MicLines['notice'] => linesOf(viewOf({ device: ABSENT, endpoint: null }, { setup })).notice;
  assert.deepEqual(notice(CANCELLED), { tone: 'warn', key: 'vm.cancelled', params: {} });
  assert.equal(notice(failed('check')), null);
  assert.deepEqual(notice(failed('signature')), { tone: 'bad', key: 'vm.badSignature', params: {} });
  for (const step of VIRTUAL_MIC_SETUP_STEPS) {
    if (step === 'check' || step === 'signature') continue;
    assert.deepEqual(notice(failed(step, 0xE000022F)), { tone: 'bad', key: 'vm.failed', params: { detail: `${step} 0xE000022F` } });
    assert.deepEqual(notice(failed(step)), { tone: 'bad', key: 'vm.failed', params: { detail: step } });
  }
  assert.equal(notice(done()), null);
  // 有提示时仍显示安装说明
  assert.equal(linesOf(viewOf({ device: ABSENT }, { setup: CANCELLED })).note, 'vm.installNote');
});

test('行下的提示：这一行不给「安装」时不显示(在运行、端点被禁用、出错、要重启、被禁用、没带安装包)', () => {
  for (const setup of [CANCELLED, failed('elevate', 5), failed('check'), failed('signature')]) {
    const label = JSON.stringify(setup.last);
    for (const kind of VIRTUAL_MIC_DEVICES) if (kind !== 'absent') assert.equal(linesOf(viewOf({ device: deviceOf(kind) }, { setup })).notice, null, `${label} ${kind}`);
    assert.equal(linesOf(viewOf({ device: deviceOf('disabled'), endpoint: null }, { setup })).notice, null, label);
    assert.equal(linesOf(viewOf({ endpoint: { state: 'disabled', db: null, mute: null } }, { setup })).notice, null, label);
    assert.equal(linesOf(viewOf({ device: ABSENT }, { setup, driver: NO_PACKAGE })).notice, null, label);
  }
});

test('错误码：0x 加 8 位大写十六进制，按无符号 32 位', () => {
  assert.equal(hexCode(0xE000022F), '0xE000022F');
  assert.equal(hexCode(1), '0x00000001');
  assert.equal(hexCode(3010), '0x00000BC2');
  assert.equal(hexCode(-1), '0xFFFFFFFF');
});

test('只列编号 0 那一支：别的几支不画，名字取主进程给的；没有编号 0 时什么都不画', () => {
  const base = viewOf();
  const second: Row = { index: 1, name: 'Second', device: deviceOf('problem'), ready: false, capturing: null, endpoint: null };
  const lines = linesOf({ ...base, mics: [second, ...base.mics] });
  assert.deepEqual([lines.index, lines.name, lines.tags], [0, NAME, [tag('ok', 'vm.usable')]]);
  assert.equal(micLines({ ...base, mics: [second] }), null);
});

test('驱动的来源：说明带出品方和驱动的名称，链接写网站的主机名、打开状态给的地址；程序没带安装包时一样，没有驱动可用时没有这一行', () => {
  const credit = {
    text: { key: 'vm.creditDonationware', params: { vendor: 'Test Vendor', name: 'Test Driver' } },
    link: { key: 'vm.donateLink', params: { site: 'driver.example' } },
    href: 'https://driver.example/',
  };
  assert.deepEqual(micCredit(viewOf()), credit);
  assert.deepEqual(micCredit(viewOf({}, { driver: NO_PACKAGE })), credit);
  assert.equal(micCredit(viewOf({}, { driver: null })), null);
});

// ---------- 情况的读取和操作 ----------

test('情况的读取：推送只接一次、读一次；没推来过时用读回来的，推来过之后读回来的不用，读不出时等推送', async () => {
  // 读回来之后推来
  const a = await loadModule();
  assert.equal(listeners.length, 1);
  assert.equal(answers.length, 1);
  assert.equal(a.micView.value, null);
  const read = viewOf();
  answers[0]?.resolve(read);
  await flush();
  assert.equal(a.micView.value, read);
  const pushed = viewOf({ device: deviceOf('disabled') });
  listeners[0]?.(pushed);
  assert.equal(a.micView.value, pushed);

  // 推来在前：之后读回来的那一份不用
  const b = await loadModule();
  const problem = viewOf({ device: deviceOf('problem') });
  listeners[1]?.(problem);
  answers[1]?.resolve(viewOf());
  await flush();
  assert.equal(b.micView.value, problem);

  // 读不出：等推送
  const c = await loadModule();
  answers[2]?.reject(new Error('no handler'));
  await flush();
  assert.equal(c.micView.value, null);
  listeners[2]?.(problem);
  assert.equal(c.micView.value, problem);
  assert.equal(listeners.length, 3);
});

test('操作：恢复录音音量、安装各发一条给主进程；打开网站用浏览器开给的地址', async () => {
  const { install, openSite, resetGain } = await loadModule();
  acts.length = 0;
  urls.length = 0;
  resetGain(0);
  install();
  openSite(DRIVER.site);
  assert.deepEqual(acts, [{ action: 'gain', mic: 0 }, { action: 'install' }]);
  assert.deepEqual(urls, [DRIVER.site]);
});

// ---------- 文案和登记 ----------

test('文案：用到的 vm.* 五种语言都有，没有用不到的；参数只在该带的键里；结尾不带句号；没有「重新安装」', () => {
  // 各种情况对出来的键
  const used = new Set<string>();
  const endpoints: Row['endpoint'][] = [
    null,
    { state: 'active', db: 0, mute: false },
    { state: 'active', db: 30, mute: false },
    { state: 'active', db: 0, mute: true },
    { state: 'disabled', db: null, mute: null },
  ];
  const setups: Setup[] = [
    { running: null, last: null }, { running: 'install', last: null },
    done(true), CANCELLED, ...VIRTUAL_MIC_SETUP_STEPS.map(step => failed(step)), failed('elevate', 5),
  ];
  for (const kind of VIRTUAL_MIC_DEVICES) {
    for (const capturing of [null, false, true]) {
      for (const endpoint of endpoints) {
        for (const setup of setups) {
          for (const driver of [null, DRIVER, NO_PACKAGE]) {
            const l = linesOf(viewOf({ device: deviceOf(kind), capturing, endpoint }, { setup, driver }));
            for (const key of [...l.tags.map(x => x.key), l.desc.key, l.button?.key, l.note, l.notice?.key, l.volume?.desc, l.volume?.fix]) if (key) used.add(key);
          }
        }
      }
    }
  }
  const credit = micCredit(viewOf());
  assert.ok(credit);
  used.add(credit.text.key).add(credit.link.key);
  // 界面和登记里直接写的键
  for (const file of ['VirtualMicRows.vue', 'window.ts']) {
    for (const m of fs.readFileSync(path.join(SRC, file), 'utf8').matchAll(/'(vm\.\w+)'/g)) used.add(m[1] ?? '');
  }
  const locales = fs.readFileSync(path.join(SRC, 'locales.ts'), 'utf8');
  const entries = [...locales.matchAll(/'(vm\.\w+)': '([^']*)'/g)].map(m => ({ key: m[1] ?? '', text: m[2] ?? '' }));
  assert.deepEqual([...new Set(entries.map(e => e.key))].sort(), [...used].sort());
  for (const key of used) assert.equal(entries.filter(e => e.key === key).length, 5, key);
  const PARAMS: Record<string, string[]> = {
    'vm.descUsage': ['name'], 'vm.descAbsent': ['driver'], 'vm.descPlaybackOff': ['name'], 'vm.descProblem': ['code'], 'vm.failed': ['detail'],
    'vm.creditDonationware': ['name', 'vendor'], 'vm.donateLink': ['site'],
  };
  for (const { key, text } of entries) {
    assert.deepEqual([...new Set([...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort(), PARAMS[key] ?? [], key);
    assert.doesNotMatch(text, /[。.]$/, key);
    assert.doesNotMatch(text, /重新安装|重新安裝|再インストール|[Rr]einstall|재설치/, key);
  }
  // 简体中文(每个键第一次出现的那一条)
  const zh = (key: string): string => entries.find(e => e.key === key)?.text ?? '';
  assert.equal(zh('vm.descUsage'), '在需要使用麦克风的程序(如 VRChat)中，将麦克风选为「{name}」');
  assert.equal(zh('vm.creditDonationware'), '虚拟麦克风由 {vendor} 的 {name} 提供。{name} 为捐赠软件');
  assert.match(zh('vm.installNote'), /管理员权限.*选择「是」.*自动完成.*重启/);
  assert.match(zh('vm.descInstalling'), /选择「是」.*自动安装/);
  // 两处安装的说明都写了在系统确认窗口里选「是」，不提安装程序的窗口
  const YES = /选择「是」|選擇「是」|「はい」を選択|select "Yes"|"예"를 선택/i;
  for (const { key, text } of entries) {
    if (key === 'vm.descInstalling' || key === 'vm.installNote') {
      assert.match(text, YES, key);
      assert.doesNotMatch(text, /Install Driver/, key);
    }
  }
  assert.match(zh('vm.descPlaybackOff'), /播放设备「\{name\}」.*系统声音设置.*启用/);
  assert.equal(zh('vm.cancelled'), '已取消');
  assert.equal(zh('vm.badSignature'), '安装程序的数字签名不符，未运行');
  assert.equal(zh('vm.reconnecting'), '正在重新连接');
  assert.equal(zh('vm.restart'), '需要重启计算机');
  assert.match(zh('vm.descEndpointOff'), /系统声音设置/);
});

test('界面：驱动的来源和网站的链接取自 micCredit，不在麦克风情况的判断里，链接经 openSite 用浏览器打开', () => {
  const rows = fs.readFileSync(path.join(SRC, 'VirtualMicRows.vue'), 'utf8');
  const template = /<template>\n([\s\S]*)\n<\/template>/.exec(rows)?.[1] ?? '';
  const guarded = /<template v-if="lines">[\s\S]*?\n {4}<\/template>/.exec(template)?.[0] ?? '';
  assert.ok(guarded.length > 0);
  assert.doesNotMatch(guarded, /credit/);
  assert.match(template, /<p v-if="credit" class="credit">\s*<span>\{\{ t\(credit\.text\.key, credit\.text\.params\) \}\}<\/span>\s*<a class="site" :href="credit\.href" @click\.prevent="openSite\(credit\.href\)">\{\{ t\(credit\.link\.key, credit\.link\.params\) \}\}<\/a>/);
  assert.doesNotMatch(rows, /v-html|innerHTML/);
});

test('设置组件的源码里不写具体驱动的名称、端点名和网址', () => {
  for (const file of fs.readdirSync(SRC)) {
    assert.doesNotMatch(fs.readFileSync(path.join(SRC, file), 'utf8'), /VB-?CABLE|VB-Audio|CABLE (?:In|Out)put/i, file);
  }
});

test('登记：「虚拟麦克风」一节只有自定义内容，排在「显卡」之后、「外观」之前', () => {
  const entry = fs.readFileSync(path.join(SRC, 'window.ts'), 'utf8');
  const graphics = /ctx\.window\.settings\(\{ id: 'graphics', [^}]*?order: (\d+),/.exec(entry)?.[1];
  const vm = /ctx\.window\.settings\(\{ id: 'virtual-mic', title: textFrom\(own, 'vm\.title'\), order: (\d+), keys: \[\], component: VirtualMicRows \}\);/.exec(entry)?.[1];
  assert.ok(graphics !== undefined && vm !== undefined);
  assert.ok(Number(graphics) < Number(vm), `${graphics} < ${vm}`);
  assert.ok(Number(vm) < LOOK.order, `${vm} < ${LOOK.order}`);
  assert.match(entry, /import VirtualMicRows from '\.\/VirtualMicRows\.vue';/);
});
