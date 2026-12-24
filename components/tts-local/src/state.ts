// 主进程部分发给主窗口部分的状态：格式及接收后的收窄。两侧共用，本文件不依赖 Node。

import type { Text } from '@konkon-lab/foxpanel-sdk';
import { readDownloadFault, type DownloadFault } from '../../_shared/download-fault.ts';
import { readPacks, type PackState } from '../../_shared/pack-state.ts';
import { isCount, isObject, isText } from '../../_shared/util.ts';

export const TAKES = 3;                  // 每次设计生成的候选音色数
export const DESCRIPTION_CHARS = 500;    // 音色描述的最大字数

export type Size = '1.7b' | '0.6b';      // 说话用的模型的大小
export const SIZES: readonly Size[] = ['1.7b', '0.6b'];

export type Pack = 'speak' | 'design';   // 一组一起下载、一起加载的模型：说话用的、设计音色用的
export const PACKS: readonly Pack[] = ['speak', 'design'];

// 试听的是哪一段：一个音色的参考音频，或第几个候选
export type Playing = { voice: string } | { take: number };

export interface Voice {
  id: string;              // 文件夹名
  name: Text;
  description: Text;       // 设计它时写的描述
  preset: boolean;         // 组件内置，不可重命名或删除
}

// 显卡任务的失败原因：显存不足时包含剩余和所需字节数，其他情况为错误文本
export type MemoryFault = { kind: 'memory'; free: number; need: number } | { kind: 'other'; text: string };

// 加载失败的一组模型及原因
export interface EngineFault {
  pack: Pack;
  fault: MemoryFault;
}

export interface LocalState {
  size: Size;                             // 说话用的模型的大小(设置 size)
  packs: PackState<Pack>[];
  downloading: Pack | null;
  downloadFault: DownloadFault | null;    // 最近一次下载失败的原因
  loading: boolean;                       // 正在加载模型
  engineFault: EngineFault | null;        // 最近一次加载失败的组及原因
  voices: Voice[];
  voice: string;                          // 选用的音色的 id；一个音色都没有时为空
  designing: boolean;
  takes: number;                          // 已生成但未保存的候选音色数
  designFault: MemoryFault | null;        // 最近一次设计失败的原因
  playing: Playing | null;                // 当前试听的音频
}

export const isSize = (v: unknown): v is Size => (SIZES as readonly unknown[]).includes(v);
export const isPack = (v: unknown): v is Pack => (PACKS as readonly unknown[]).includes(v);

// 试听的是哪一段；不是这两种写法时为 null
export function readPlaying(v: unknown): Playing | null {
  if (!isObject(v)) return null;
  if (typeof v['voice'] === 'string') return { voice: v['voice'] };
  return isCount(v['take']) ? { take: v['take'] } : null;
}

// 两段是不是同一段
export function samePlaying(a: Playing | null, b: Playing): boolean {
  if (!a) return false;
  return 'voice' in a ? 'voice' in b && a.voice === b.voice : 'take' in b && a.take === b.take;
}

function readMemoryFault(v: unknown): MemoryFault | null {
  if (!isObject(v)) return null;
  if (v['kind'] === 'memory' && typeof v['free'] === 'number' && typeof v['need'] === 'number') return { kind: 'memory', free: v['free'], need: v['need'] };
  if (v['kind'] === 'other' && typeof v['text'] === 'string') return { kind: 'other', text: v['text'] };
  return null;
}

function readEngineFault(v: unknown): EngineFault | null {
  if (!isObject(v) || !isPack(v['pack'])) return null;
  const fault = readMemoryFault(v['fault']);
  return fault && { pack: v['pack'], fault };
}

function readVoice(v: unknown): Voice | null {
  if (!isObject(v) || typeof v['id'] !== 'string' || !isText(v['name']) || !isText(v['description']) || typeof v['preset'] !== 'boolean') return null;
  return { id: v['id'], name: v['name'], description: v['description'], preset: v['preset'] };
}

// 总线上收到的状态；有一项格式不对时为 null
export function readState(v: unknown): LocalState | null {
  if (!isObject(v) || !isSize(v['size']) || !Array.isArray(v['voices'])) return null;
  const packs = readPacks(v['packs'], isPack);
  const voices = v['voices'].map(readVoice);
  const engineFault = readEngineFault(v['engineFault']);
  const { downloading, voice, takes } = v;
  if (!packs || voices.includes(null) || typeof voice !== 'string' || !isCount(takes)) return null;
  if (downloading !== null && !isPack(downloading)) return null;
  if (v['engineFault'] !== null && !engineFault) return null;
  if (typeof v['loading'] !== 'boolean' || typeof v['designing'] !== 'boolean') return null;
  return {
    size: v['size'], packs, voices: voices.filter(x => x !== null),
    downloading, downloadFault: readDownloadFault(v['downloadFault']),
    loading: v['loading'], engineFault,
    voice, designing: v['designing'], takes, designFault: readMemoryFault(v['designFault']),
    playing: readPlaying(v['playing']),
  };
}
