// 设置页「虚拟麦克风」一节显示什么(只列编号 0 那一支)：主进程给的情况对到第一行的标签、说明、按钮、按钮下的安装说明和行下的提示，
// 以及第二行录音音量的数值、颜色和按钮。只做对应，界面在 VirtualMicRows.vue。

import type { fox } from '@konkon-lab/foxpanel-window';

// 主进程给的虚拟麦克风情况
export type MicView = Awaited<ReturnType<typeof fox.virtualMic>>;
type MicRow = MicView['mics'][number];

// 标签的色调：正常、录音中、无事、注意、出错
export type Tone = 'ok' | 'live' | 'idle' | 'warn' | 'bad';

export interface MicTag {
  tone: Tone;
  key: 'vm.running' | 'vm.usable' | 'vm.capturing' | 'vm.notCapturing' | 'vm.installing' | 'vm.absent' | 'vm.error' | 'vm.reconnecting' | 'vm.restart' | 'vm.disabled';
  spin: boolean;   // 文字前转圈(正在安装)
}

// 第一行的说明：文案的键和参数(麦克风的名字 name、问题码 code)
export interface MicDesc {
  key: 'vm.descUsage' | 'vm.descIdle' | 'vm.descInstalling' | 'vm.descAbsent' | 'vm.descNoPackage' | 'vm.descNoDriver'
    | 'vm.descProblem' | 'vm.descReconnecting' | 'vm.descRestart' | 'vm.descEndpointOff' | 'vm.descPlaybackOff';
  params: Record<string, string | number>;
}

// 第一行的按钮「安装」：未安装时是主按钮，正在装时点不了
export interface MicButton {
  key: 'vm.install';
  primary: boolean;
  disabled: boolean;
}

// 行下的提示：warn 已取消，bad 安装程序的签名不符、装不上(参数 detail 是失败的那一步和错误码)
export interface MicNotice {
  tone: 'warn' | 'bad';
  key: 'vm.cancelled' | 'vm.badSignature' | 'vm.failed' | 'vm.failedPlain';
  params: Record<string, string>;
}

// 第二行：录音音量
export interface MicVolume {
  value: string | null;                         // 数值，如「0 dB」「+30.0 dB」；静音时为 null(显示「已静音」)
  warn: boolean;                                // 数值和说明用注意的颜色：高于 0 dB、静音
  desc: 'vm.volumeDesc' | 'vm.volumeHigh' | 'vm.volumeMuted';
  fix: 'vm.restoreGain' | 'vm.unmute' | null;   // 恢复的按钮，两个都是设为 0 dB 并取消静音；没有时为 null
}

// 一支麦克风的两行
export interface MicLines {
  index: number;               // 编号
  name: string;                // 设备显示的名字
  tags: MicTag[];
  desc: MicDesc;
  button: MicButton | null;
  note: 'vm.installNote' | null;   // 按钮下的安装说明：给着能点的「安装」时才有
  notice: MicNotice | null;
  volume: MicVolume | null;    // 不显示第二行时为 null
}

const ZERO_DB = 0.05;   // 音量的绝对值小于它(dB)时算 0 dB：数值显示到一位小数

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

// 第一行和 live(驱动在运行、录音端点没被禁用：第二行只在这时才可能有)
type Status = Pick<MicLines, 'tags' | 'desc' | 'button'> & { live: boolean };

// 驱动在运行时的第一行(不看是不是正在装)：录音端点被禁用时只说禁用；驱动不报有没有程序在录(capturing 为 null)时是「可用」和用法，
// 报的时候是「运行中」加「录音中」或「未录音」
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

// 上一次安装之后驱动已经在系统里、要重启才生效：设备还是未安装，而安装装好了并且要重启，或在 check 这一步被拒绝(驱动的设备已经存在)
function awaitsRestart(view: MicView, row: MicRow): boolean {
  const last = view.setup.last;
  if (!last || row.device !== 'absent') return false;
  if (last.outcome === 'done') return last.reboot;
  return last.outcome === 'failed' && last.step === 'check';
}

// 第一行：驱动在运行(安装窗口还开着时也是) → 正在装 → 驱动已经在系统里、要重启 → 设备的其余情况
function statusOf(view: MicView, row: MicRow): Status {
  const only = (head: MicTag, text: MicDesc, button: MicButton | null = null): Status => ({ tags: [head], desc: text, button, live: false });
  if (row.device === 'running') return runningOf(row);
  if (view.setup.running) return only(tag('idle', 'vm.installing', true), desc('vm.descInstalling'), { key: 'vm.install', primary: false, disabled: true });
  const restart = only(tag('warn', 'vm.restart'), desc('vm.descRestart'));
  if (awaitsRestart(view, row)) return restart;
  switch (row.device) {
    case 'absent':
      return view.driverIncluded
        ? only(tag('idle', 'vm.absent'), desc('vm.descAbsent'), { key: 'vm.install', primary: true, disabled: false })
        : only(tag('idle', 'vm.absent'), desc('vm.descNoPackage'));
    case 'nodriver': return only(tag('bad', 'vm.error'), desc('vm.descNoDriver'));
    case 'problem':
      // 问题码 0：播放的一侧出错，核心正在重新连接
      return row.problem === 0
        ? only(tag('warn', 'vm.reconnecting'), desc('vm.descReconnecting'))
        : only(tag('bad', 'vm.error'), desc('vm.descProblem', { code: row.problem }));
    case 'restart': return restart;
    // 录音端点在用时被禁用的是播放的一侧(CABLE Input)，否则是录音端点(麦克风)
    case 'disabled': return only(tag('warn', 'vm.disabled'), desc(row.endpoint?.state === 'active' ? 'vm.descPlaybackOff' : 'vm.descEndpointOff'));
  }
}

// 第二行：录音端点在用、读得出音量时才有；静音优先，其次高于 0 dB
function volumeOf(row: MicRow): MicVolume | null {
  const ep = row.endpoint;
  if (ep?.state !== 'active' || ep.db === null || !Number.isFinite(ep.db)) return null;
  if (ep.mute === true) return { value: null, warn: true, desc: 'vm.volumeMuted', fix: 'vm.unmute' };
  const high = ep.db >= ZERO_DB;
  return { value: dbText(ep.db), warn: high, desc: high ? 'vm.volumeHigh' : 'vm.volumeDesc', fix: high ? 'vm.restoreGain' : null };
}

// 行下的提示：上一次安装已取消或没装上，并且这一行还给着能点的按钮时才有。失败在 signature 这一步是安装程序的数字签名不符；
// 别的失败写出那一步和错误码(都没有时不写)
function noticeOf(view: MicView, button: MicButton | null): MicNotice | null {
  const last = view.setup.last;
  if (!last || !button || button.disabled) return null;
  if (last.outcome === 'cancelled') return { tone: 'warn', key: 'vm.cancelled', params: {} };
  if (last.outcome !== 'failed') return null;
  const { step } = last;
  if (step === 'signature') return { tone: 'bad', key: 'vm.badSignature', params: {} };
  const detail = [step, last.code === 0 ? '' : hexCode(last.code)].filter(Boolean).join(' ');
  return detail ? { tone: 'bad', key: 'vm.failed', params: { detail } } : { tone: 'bad', key: 'vm.failedPlain', params: {} };
}

// 编号 index 那一支的两行；情况里没有这一支时为 null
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
