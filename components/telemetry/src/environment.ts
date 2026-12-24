import os from 'node:os';
import type { PanelsState } from '@konkon-lab/foxpanel-sdk';

// 系统可用的物理内存按 GiB 向上取整，避免少量硬件保留内存影响分档。
export function memoryBand(bytes: number): string {
  const gb = Math.ceil(bytes / 2 ** 30);
  return gb < 8 ? '<8' : gb < 16 ? '8–15' : gb < 32 ? '16–31' : gb < 64 ? '32–63' : '64+';
}

export function windowsVersion(release: string): string {
  const build = Number(release.split('.')[2]);
  if (!Number.isInteger(build) || build < 10240) return 'Other';
  if (build < 22000) return build === 19045 ? '10 22H2' : '10';
  if (build === 22621) return '11 22H2';
  if (build === 22631) return '11 23H2';
  if (build === 26100) return '11 24H2';
  if (build === 26200) return '11 25H2';
  return '11';
}

const VENDORS = new Map([[0x10de, 'NVIDIA'], [0x1002, 'AMD'], [0x8086, 'Intel'], [0x5143, 'Qualcomm']]);

// 仅发送已知产品名，显示方的自定义字符串可能包含序列号。靠前的优先匹配
const MODELS = ['Quest 3S', 'Quest 3', 'Quest 2', 'Quest Pro', 'Quest', 'PICO 4 Ultra', 'PICO 4 Pro', 'PICO 4', 'PICO Neo 3',
  'VIVE Pro 2', 'VIVE Pro', 'VIVE Focus 3', 'VIVE Cosmos', 'VIVE', 'Rift S', 'Rift', 'Bigscreen Beyond', 'Reverb G2'];
const INDEX = 'Valve Index';

// 只比较字母和数字：SteamVR 给出的型号写法不一(Oculus Quest2、VIVE_Pro MV)
const compact = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export function headsetModel(state: Readonly<PanelsState> | null): string {
  if (state?.connected !== true || typeof state.headset !== 'string') return '';
  const name = compact(state.headset.slice(0, 128));
  // Valve Index 的型号仅为「Index」，需整体匹配
  if (name === 'index' || name.includes('valveindex') || name.includes('indexhmd')) return INDEX;
  return MODELS.find(m => name.includes(compact(m))) ?? 'Other';
}

// 系统给出的架构名称(os.machine())对应的 CPU 架构；不认识的为 Other
export function cpuOf(machine: string): string {
  if (machine === 'x86_64') return 'x64';
  return machine === 'arm64' || machine === 'aarch64' ? 'arm64' : 'Other';
}

export function environment(vendor: number | undefined | null, headset: string) {
  return {
    windows: windowsVersion(os.release()), cpu: cpuOf(os.machine()), ram: memoryBand(os.totalmem()),
    gpu: vendor ? VENDORS.get(vendor) ?? 'Other' : 'Unknown', headset,
  };
}
