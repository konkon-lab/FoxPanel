import { shallowRef } from 'vue';
import { isObject } from '../../_shared/util.ts';

const CHANCES = { normal: 0x2648, rare: 0xb9, epic: 0xc, legendary: 0x3 };
const TOTAL = 0x2710;

export type Level = keyof typeof CHANCES;
export type Tips = Record<Level, readonly string[]>;

const isLevel = (v: unknown): v is Level => typeof v === 'string' && Object.hasOwn(CHANCES, v);

export const tips = shallowRef<Tips | null>(null);

export function readTips(content: string): Tips {
  const all: Record<Level, string[]> = { normal: [], rare: [], epic: [], legendary: [] };
  for (const [i, line] of content.trimEnd().split('\n').entries()) {
    const v: unknown = JSON.parse(line);
    if (!isObject(v) || !isLevel(v['level']) || typeof v['text'] !== 'string' || !v['text']) throw new Error(`invalid tip on line ${i + 1}`);
    all[v['level']].push(v['text']);
  }
  return all;
}

export async function loadTips(url: string | URL): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  tips.value = readTips(await res.text());
}

function levelAt(at: number): Level {
  const { legendary, epic, rare } = CHANCES;
  if (at < legendary) return 'legendary';
  if (at < legendary + epic) return 'epic';
  return at < legendary + epic + rare ? 'rare' : 'normal';
}

export function pickTip(from: Tips, current: string, random: () => number): string {
  const others = (level: Level): string[] => from[level].filter(text => text !== current);
  const own = others(levelAt(random() * TOTAL));
  const list = own.length ? own : others('normal');
  return list[Math.floor(random() * list.length)] ?? current;
}
