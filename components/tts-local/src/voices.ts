// 音色的存取。一个音色是一个文件夹：voice.json(名称、描述、参考音频对应的文本)和 sample.wav(参考音频)。
// 内置音色位于组件文件夹的 voices/，只读；用户设计的位于数据文件夹。
// 引擎所需的说话人向量和编码从参考音频提取一次，按参考音频内容和提取所用模型保存在 timbres/，删除后将重新提取。
// 已生成但未保存为音色的候选位于 takes/，组件重新加载后仍保留。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Text } from '@konkon-lab/foxpanel-sdk';
import { replaceFile } from '../../_shared/data-file.ts';
import { isCount, isObject, isText } from '../../_shared/util.ts';
import type { Timbre } from './engine.ts';
import type { Voice } from './state.ts';
import { fromWav, toWav } from './wav.ts';

const INFO = 'voice.json';
const SAMPLE = 'sample.wav';
const TAKES_INFO = 'takes.json';
const NAME_CHARS = 40;   // 名称的最大字数

// 一次设计生成的候选：生成所用的描述和文本，以及各候选的采样
export interface Takes {
  description: string;
  text: string;
  samples: Float32Array[];
}

// 名字去掉首尾空白、截到 NAME_CHARS 个字；空的为 null
export function nameOf(raw: unknown): string | null {
  const name = typeof raw === 'string' ? [...raw.trim()].slice(0, NAME_CHARS).join('') : '';
  return name || null;
}

// 参考音频及其对应文本
export interface Sample {
  wav: Uint8Array;
  text: string;
}

export class Voices {
  private readonly presets: string;
  private readonly own: string;
  private readonly timbres: string;
  private readonly pending: string;

  // presets 是随组件带的音色的文件夹，data 是自己设计的音色、取出的数据、候选放的文件夹
  constructor(presets: string, data: string) {
    this.presets = presets;
    this.own = path.join(data, 'voices');
    this.timbres = path.join(data, 'timbres');
    this.pending = path.join(data, 'takes');
  }

  // 全部音色：内置的在前，用户设计的按创建顺序在后；文件不完整或已损坏的不列出
  list(): Voice[] {
    const read = (dir: string, preset: boolean): Voice[] => ids(dir).flatMap(id => {
      const info = infoIn(path.join(dir, id));
      return info ? [{ id, name: info.name, description: info.description, preset }] : [];
    });
    return [...read(this.presets, true), ...read(this.own, false)];
  }

  // 一个音色的参考音频；没有这个音色时抛出异常
  sample(id: string): Sample {
    const dir = this.folder(id);
    const info = infoIn(dir);
    if (!info) throw new Error(`no voice ${id}`);
    return { wav: fs.readFileSync(path.join(dir, SAMPLE)), text: info.text };
  }

  // 存下一个自己设计的音色，返回它的 id
  add(voice: { name: string; description: string; text: string; samples: Float32Array }): string {
    // 按时间生成的 id：文件夹按名称排序即为创建顺序
    const id = `v${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
    const dir = path.join(this.own, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, SAMPLE), toWav(voice.samples));
    fs.writeFileSync(path.join(dir, INFO), `${JSON.stringify({ name: voice.name, description: voice.description, text: voice.text }, null, 2)}\n`);
    return id;
  }

  // 重命名；内置、不存在或已损坏的音色不做修改
  rename(id: string, name: string): void {
    if (!ids(this.own).includes(id)) return;
    const info = infoIn(path.join(this.own, id));
    if (info) replaceFile(path.join(this.own, id, INFO), `${JSON.stringify({ ...info, name }, null, 2)}\n`);
  }

  // 删除音色及从其参考音频提取的数据；内置或不存在的音色不做处理
  remove(id: string): void {
    if (!ids(this.own).includes(id)) return;
    const dir = path.join(this.own, id);
    const wav = fs.existsSync(path.join(dir, SAMPLE)) ? fs.readFileSync(path.join(dir, SAMPLE)) : null;
    fs.rmSync(dir, { recursive: true, force: true });
    if (!wav || !fs.existsSync(this.timbres)) return;
    const prefix = `${audioKey(wav)}-`;
    for (const name of fs.readdirSync(this.timbres)) if (name.startsWith(prefix)) fs.rmSync(path.join(this.timbres, name), { force: true });
  }

  // 参考音频已保存的数据；尚未提取、文件损坏或编码数与帧数不符时为 null
  timbre(sample: Sample, model: string): Timbre | null {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.timbreFile(sample, model), 'utf8'));
      if (!isObject(raw) || typeof raw['speaker'] !== 'string' || typeof raw['codes'] !== 'string') return null;
      const { frames, codebooks } = raw;
      if (!isPositive(frames) || !isPositive(codebooks)) return null;
      const speaker = new Float32Array(unpack(raw['speaker']));
      const codes = new Int32Array(unpack(raw['codes']));
      if (!speaker.length || codes.length !== frames * codebooks) return null;
      return { speaker, codes, frames, codebooks, text: sample.text };
    } catch {
      return null;
    }
  }

  keepTimbre(sample: Sample, model: string, t: Timbre): void {
    fs.mkdirSync(this.timbres, { recursive: true });
    fs.writeFileSync(this.timbreFile(sample, model), JSON.stringify({ frames: t.frames, codebooks: t.codebooks, speaker: pack(t.speaker), codes: pack(t.codes) }));
  }

  // 已保存的候选；不存在或已损坏时为 null
  takes(): Takes | null {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(path.join(this.pending, TAKES_INFO), 'utf8'));
      if (!isObject(raw) || typeof raw['description'] !== 'string' || typeof raw['text'] !== 'string' || !isPositive(raw['count'])) return null;
      const samples = Array.from({ length: raw['count'] }, (_, i) => fromWav(fs.readFileSync(this.takeFile(i))));
      return { description: raw['description'], text: raw['text'], samples };
    } catch {
      return null;
    }
  }

  // 保存本次设计的候选，覆盖此前保存的候选
  keepTakes(takes: Takes): void {
    this.dropTakes();
    if (!takes.samples.length) return;
    fs.mkdirSync(this.pending, { recursive: true });
    takes.samples.forEach((s, i) => fs.writeFileSync(this.takeFile(i), toWav(s)));
    fs.writeFileSync(path.join(this.pending, TAKES_INFO), JSON.stringify({ description: takes.description, text: takes.text, count: takes.samples.length }));
  }

  dropTakes(): void {
    fs.rmSync(this.pending, { recursive: true, force: true });
  }

  private takeFile(index: number): string {
    return path.join(this.pending, `${index}.wav`);
  }

  private timbreFile(sample: Sample, model: string): string {
    return path.join(this.timbres, `${audioKey(sample.wav)}-${model}.json`);
  }

  private folder(id: string): string {
    const dir = [this.own, this.presets].find(d => ids(d).includes(id));
    if (!dir) throw new Error(`no voice ${id}`);
    return path.join(dir, id);
  }
}

// 文件夹里的音色的 id，按名字排；文件夹不存在时没有
function ids(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
  } catch {
    return [];
  }
}

// 一个音色的 voice.json；参考音频不在、内容不对时为 null
function infoIn(dir: string): { name: Text; description: Text; text: string } | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, INFO), 'utf8'));
    if (!isObject(raw) || !isText(raw['name']) || !isText(raw['description']) || typeof raw['text'] !== 'string' || !fs.existsSync(path.join(dir, SAMPLE))) return null;
    return { name: raw['name'], description: raw['description'], text: raw['text'] };
  } catch {
    return null;
  }
}

// 正整数：帧数、码本数、候选数
const isPositive = (v: unknown): v is number => isCount(v) && v > 0;

// 参考音频在 timbres/ 文件名中的标识部分：内容 sha256 的前缀
const audioKey = (wav: Uint8Array): string => crypto.createHash('sha256').update(wav).digest('hex').slice(0, 16);

const pack = (a: Float32Array | Int32Array): string => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
// base64 → 独占内存的字节数组(长度为 4 的倍数方可按 32 位数值读取)
const unpack = (text: string): ArrayBuffer => new Uint8Array(Buffer.from(text, 'base64')).buffer;
