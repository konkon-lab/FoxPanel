// 设置页「虚拟麦克风」一节的显示内容(仅列出编号 0 的一支)：将主进程提供的情况对应为第一行的标签、说明、按钮、按钮下的安装说明和行下的提示，
// 第二行录音音量的数值、颜色和按钮，以及最下方驱动的来源。仅做对应，界面在 VirtualMicRows.vue。

import type { fox } from '@konkon-lab/foxpanel-window';

// 主进程提供的虚拟麦克风情况
export type MicView = Awaited<ReturnType<typeof fox.virtualMic>>;
type MicRow = MicView['mics'][number];

// 标签的色调：正常、录音中、空闲、注意、出错
export type Tone = 'ok' | 'live' | 'idle' | 'warn' | 'bad';

export interface MicTag {
  tone: Tone;
  key: 'vm.running' | 'vm.usable' | 'vm.capturing' | 'vm.notCapturing' | 'vm.installing' | 'vm.absent' | 'vm.error' | 'vm.reconnecting' | 'vm.restart' | 'vm.disabled';
  spin: boolean;   // 文字前显示旋转指示(正在安装)
}

// 第一行的说明：文案的键和参数(麦克风或播放设备的名称 name、驱动的名称 driver、问题码 code)
export interface MicDesc {
  key: 'vm.descUsage' | 'vm.descIdle' | 'vm.descInstalling' | 'vm.descAbsent' | 'vm.descNoPackage' | 'vm.descNoDriver'
    | 'vm.descProblem' | 'vm.descReconnecting' | 'vm.descRestart' | 'vm.descEndpointOff' | 'vm.descPlaybackOff';
  params: Record<string, string | number>;
}

// 第一行的按钮「安装」：未安装时为主按钮，正在安装时不可点击
export interface MicButton {
  key: 'vm.install';
  primary: boolean;
  disabled: boolean;
}

// 行下的提示：warn 为已取消，bad 为安装程序的签名不符或安装失败(参数 detail 为失败的步骤和错误码)
export interface MicNotice {
  tone: 'warn' | 'bad';
  key: 'vm.cancelled' | 'vm.badSignature' | 'vm.failed';
  params: Record<string, string>;
}

// 第二行：录音音量
export interface MicVolume {
  value: string | null;                         // 数值，如「0 dB」「+30.0 dB」；静音时为 null(显示「已静音」)
  warn: boolean;                                // 数值和说明使用注意色：高于 0 dB 或静音
  desc: 'vm.volumeDesc' | 'vm.volumeHigh' | 'vm.volumeMuted';
  fix: 'vm.restoreGain' | 'vm.unmute' | null;   // 恢复按钮，两者均为设为 0 dB 并取消静音；无按钮时为 null
}

// 一支麦克风的两行
export interface MicLines {
  index: number;               // 编号
  name: string;                // 设备的显示名称
  tags: MicTag[];
  desc: MicDesc;
  button: MicButton | null;
  note: 'vm.installNote' | null;   // 按钮下的安装说明：仅在提供可点击的「安装」时存在
  notice: MicNotice | null;
  volume: MicVolume | null;    // 不显示第二行时为 null
}

const ZERO_DB = 0.05;   // 音量的绝对值小于该值(dB)时视为 0 dB：数值显示到一位小数

// 音量的文字：0 dB，或带正负号、一位小数
export function dbText(db: number): string {
  if (Math.abs(db) < ZERO_DB) return '0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

// 错误码的文字：0x 加 8 位大写十六进制(按无符号 32 位)
export function hexCode(code: number): string {
  return `0x${(code >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

const tag = (tone: Tone, key: MicTag['key'], spin = false): MicTag => ({ tone, key, spin });
const desc = (key: MicDesc['key'], params: MicDesc['params'] = {}): MicDesc => ({ key, params });

// 第一行和 live(驱动在运行且录音端点未被禁用：仅此时可能有第二行)
type Status = Pick<MicLines, 'tags' | 'desc' | 'button'> & { live: boolean };

// 驱动在运行时的第一行(不考虑是否正在安装)：录音端点被禁用时仅说明禁用；驱动不报告是否有程序在录音(capturing 为 null)时为「可用」和用法，
// 报告时为「运行中」加「录音中」或「未录音」
function runningOf(row: MicRow): Status {
  if (row.endpoint?.state === 'disabled') return { tags: [tag('warn', 'vm.disabled')], desc: desc('vm.descEndpointOff'), button: null, live: false };
  const usage = desc('vm.descUsage', { name: row.name });
  if (row.capturing === null) return { tags: [tag('ok', 'vm.usable')], desc: usage, button: null, live: true };
  return {
    tags: [tag('ok', 'vm.running'), row.capturing ? tag('live', 'vm.capturing') : tag('idle', 'vm.notCapturing')],
    desc: row.capturing ? usage : desc('vm.descIdle'),
    button: null,
    live: true,
  };
}

// 上一次安装后驱动已存在于系统中、需重启才生效：设备仍为未安装，而安装已完成且需要重启，或在 check 步骤被拒绝(驱动的设备已存在)
function awaitsRestart(view: MicView, row: MicRow): boolean {
  const last = view.setup.last;
  if (!last || row.device.kind !== 'absent') return false;
  if (last.outcome === 'done') return last.reboot;
  return last.outcome === 'failed' && last.step === 'check';
}

// 第一行：驱动在运行(安装尚未收尾时亦然) → 正在安装 → 驱动已存在于系统中、需重启 → 设备的其余情况
function statusOf(view: MicView, row: MicRow): Status {
  const only = (head: MicTag, text: MicDesc, button: MicButton | null = null): Status => ({ tags: [head], desc: text, button, live: false });
  const { device } = row;
  if (device.kind === 'running') return runningOf(row);
  if (view.setup.running) return only(tag('idle', 'vm.installing', true), desc('vm.descInstalling'), { key: 'vm.install', primary: false, disabled: true });
  const restart = only(tag('warn', 'vm.restart'), desc('vm.descRestart'));
  if (awaitsRestart(view, row)) return restart;
  switch (device.kind) {
    case 'absent':
      return view.driver?.included
        ? only(tag('idle', 'vm.absent'), desc('vm.descAbsent', { driver: view.driver.name }), { key: 'vm.install', primary: true, disabled: false })
        : only(tag('idle', 'vm.absent'), desc('vm.descNoPackage'));
    case 'nodriver': return only(tag('bad', 'vm.error'), desc('vm.descNoDriver'));
    case 'problem': return only(tag('bad', 'vm.error'), desc('vm.descProblem', { code: device.code }));
    case 'reconnecting': return only(tag('warn', 'vm.reconnecting'), desc('vm.descReconnecting'));
    case 'restart': return restart;
    case 'disabled': return only(tag('warn', 'vm.disabled'), desc('vm.descEndpointOff'));
    case 'playbackoff': return only(tag('warn', 'vm.disabled'), desc('vm.descPlaybackOff', { name: device.playback }));
  }
}

// 第二行：仅在录音端点在用且可读取音量时存在；静音优先，其次为高于 0 dB
function volumeOf(row: MicRow): MicVolume | null {
  const ep = row.endpoint;
  if (ep?.state !== 'active' || ep.db === null || !Number.isFinite(ep.db)) return null;
  if (ep.mute === true) return { value: null, warn: true, desc: 'vm.volumeMuted', fix: 'vm.unmute' };
  const high = ep.db >= ZERO_DB;
  return { value: dbText(ep.db), warn: high, desc: high ? 'vm.volumeHigh' : 'vm.volumeDesc', fix: high ? 'vm.restoreGain' : null };
}

// 行下的提示：仅在上一次安装已取消或未成功，且此行仍提供可点击的按钮时存在。失败在 signature 步骤表示安装程序的数字签名不符；
// 其他失败写出对应步骤，有错误码时一并写出
function noticeOf(view: MicView, button: MicButton | null): MicNotice | null {
  const last = view.setup.last;
  if (!last || !button || button.disabled) return null;
  if (last.outcome === 'cancelled') return { tone: 'warn', key: 'vm.cancelled', params: {} };
  if (last.outcome !== 'failed') return null;
  const { step, code } = last;
  if (step === 'signature') return { tone: 'bad', key: 'vm.badSignature', params: {} };
  return { tone: 'bad', key: 'vm.failed', params: { detail: code === 0 ? step : `${step} ${hexCode(code)}` } };
}

// 驱动的来源：说明(参数为出品方 vendor、驱动的名称 name)和打开其网站 href 的链接(参数 site 为网站的主机名)
export interface MicCredit {
  text: { key: 'vm.creditDonationware'; params: { vendor: string; name: string } };
  link: { key: 'vm.donateLink'; params: { site: string } };
  href: string;
}

// 各种分发方式对应的来源说明和链接
const CREDIT = {
  donationware: { text: 'vm.creditDonationware', link: 'vm.donateLink' },
} as const satisfies Record<NonNullable<MicView['driver']>['terms'], { text: string; link: string }>;

// 驱动的来源；无驱动可用时为 null
export function micCredit(view: MicView): MicCredit | null {
  const { driver } = view;
  if (!driver) return null;
  const { text, link } = CREDIT[driver.terms];
  return {
    text: { key: text, params: { vendor: driver.vendor, name: driver.name } },
    link: { key: link, params: { site: new URL(driver.site).host } },
    href: driver.site,
  };
}

// 编号为 index 的一支的两行；情况中不含该支时为 null
export function micLines(view: MicView, index = 0): MicLines | null {
  const row = view.mics.find(m => m.index === index);
  if (!row) return null;
  const { live, ...status } = statusOf(view, row);
  const offered = status.button !== null && !status.button.disabled;
  return {
    index, name: row.name, ...status,
    note: offered ? 'vm.installNote' : null,
    notice: noticeOf(view, status.button),
    volume: live ? volumeOf(row) : null,
  };
}
