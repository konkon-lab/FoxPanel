// 手柄输入面板的画面：一页包含四块，显示方按清单的 panel.pieces 切分，各块跟随对应的设备——
// 左手按键牌、右手按键牌(各键的输入内容和摇杆的用途)，右手内侧的轮盘(8 格，0 为正上方，按顺时针编号)，视野下方的输入栏。
// 配色：深灰底色(不透明度 70%)，按下的键和选中的格为蓝色；文字不透明。页面其余部分透明。

import type { Text } from '@konkon-lab/foxpanel-sdk';
import { PAD_SLOTS } from '../../_shared/pad.ts';
import { WORDS, type Word } from './words.ts';

export const SLOTS = PAD_SLOTS;            // 轮盘的格数：右摇杆的每个方向一格

// 四块在页面上的位置(CSS 像素)，和清单的 panel.pieces 对应
const PLATE_X = [6, 166];                  // 左右手按键牌的左边界
const PLATE_Y = 6;
const PLATE_W = 148;
const ROW_H = 36;                          // 按键牌上一行键的高度
const STICK_H = 26;                        // 按键牌上一行摇杆说明的高度
const CX = 460;                            // 轮盘的圆心
const CY = 140;
const R_OUT = 134;                         // 轮盘外沿、内沿的半径
const R_IN = 63;
const R_TEXT = 100;                        // 格内文字的中心到圆心的距离
const BAR = { x: 8, y: 286, w: 400, h: 48 };   // 输入栏

const PLATE = 'rgba(20,24,30,0.7)';        // 底色
const SEG = 'rgba(24,28,35,0.7)';          // 轮盘的格
const SEG_DIM = 'rgba(24,28,35,0.32)';     // 空格子
const LINE = 'rgba(255,255,255,0.16)';     // 分隔线
const SUB = '#c3cbd6';                     // 次要文字
const BLUE = '#1681dc';                    // 按下的键、选中的格
const SKY = '#7cc7ff';                     // 拼音、预览、光标

// 一处文字：word 为 WORDS 中的词，按界面语言显示；text 为原文
export type Label<W extends Word> = { word: W } | { text: string };

// 键的名称：扳机、握把为词，面键为字母(显示时带圆圈)
export type KeyLabel = Label<'trigger' | 'grip'>;

// 按键牌上的一行：键的名称和该键的输入内容
export interface PlateRow {
  key: KeyLabel;
  text: string;
  down: boolean;          // 是否按下
}

// 轮盘的一格：候选、标点、数字为原文，功能格为词；null 为空格子
export type WheelSlot = Label<'send' | 'space' | 'digits' | 'pinyin' | 'more' | 'back'> | null;

export interface Scene {
  hints: boolean;                              // 是否显示双手的按键牌
  plates: readonly [readonly PlateRow[], readonly PlateRow[]];
  wheel: readonly WheelSlot[];                 // SLOTS 格
  hit: number | null;                          // 右摇杆选中的格
  middle: string;                              // 轮盘中央：正在拼写的拼音
  text: string;                                // 输入栏：输入框中的文字
  preview: string;                             // 输入栏末尾的预览(选中的候选)
  notice: Word | null;                         // 输入栏中的提示(替代文字)
}

type Say = (t: Text) => string;

const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

function box(css: string, text = ''): HTMLDivElement {
  const e = document.createElement('div');
  e.style.cssText = css;
  e.textContent = text;
  return e;
}

// 圆环上第 i 格的路径(相邻两格之间留有细缝)
function segment(i: number): string {
  const gap = 0.008;
  const a = (i - 0.5) * 2 * Math.PI / SLOTS + gap;
  const b = (i + 0.5) * 2 * Math.PI / SLOTS - gap;
  const p = (angle: number, r: number): string => `${(CX + r * Math.sin(angle)).toFixed(1)} ${(CY - r * Math.cos(angle)).toFixed(1)}`;
  return `M${p(a, R_IN)} L${p(a, R_OUT)} A${R_OUT} ${R_OUT} 0 0 1 ${p(b, R_OUT)} L${p(b, R_IN)} A${R_IN} ${R_IN} 0 0 0 ${p(a, R_IN)} Z`;
}

// 在 root 中创建画面，返回按 Scene 重绘的函数
export function mountView(root: HTMLElement, say: Say): (scene: Scene) => void {
  root.style.cssText = 'position:absolute;inset:0;overflow:hidden;color:#fff;font-weight:500;line-height:1';

  // 两块按键牌：四行键、一条分隔线、摇杆说明
  const plates = PLATE_X.map(x => {
    const plate = box(`position:absolute;left:${x}px;top:${PLATE_Y}px;width:${PLATE_W}px;background:${PLATE};border-radius:4px;overflow:hidden`);
    const rows = Array.from({ length: 4 }, () => {
      const row = box(`height:${ROW_H}px;display:flex;align-items:center;padding:0 14px`);
      const key = box(`width:48px;font-size:14px;display:flex`);
      const text = box('font-size:20px');
      row.append(key, text);
      plate.append(row);
      return { row, key, text };
    });
    const sticks = box(`border-top:1px solid ${LINE};padding:6px 0`);
    plate.append(sticks);
    root.append(plate);
    return { plate, rows, sticks };
  });
  const stickRows: readonly (readonly [Word, Word])[][] = [[['pressStick', 'leave']], [['pushStick', 'pick'], ['pressStick', 'erase']]];

  // 轮盘：8 格、中央的圆、格内文字、中央的拼音
  const ring = svg('svg', { width: 600, height: 340, viewBox: '0 0 600 340', 'aria-hidden': 'true' });
  ring.style.cssText = 'position:absolute;left:0;top:0';
  const segs = Array.from({ length: SLOTS }, (_, i) => {
    const path = svg('path', { d: segment(i) });
    ring.append(path);
    return path;
  });
  ring.append(svg('circle', { cx: CX, cy: CY, r: R_IN - 3, fill: PLATE }));
  root.append(ring);
  const labels = Array.from({ length: SLOTS }, (_, i) => {
    const a = i * 2 * Math.PI / SLOTS;
    const label = box(`position:absolute;left:${(CX + R_TEXT * Math.sin(a)).toFixed(1)}px;top:${(CY - R_TEXT * Math.cos(a)).toFixed(1)}px;transform:translate(-50%,-50%);white-space:nowrap`);
    root.append(label);
    return label;
  });
  const middle = box(`position:absolute;left:${CX}px;top:${CY}px;transform:translate(-50%,-50%);max-width:${2 * R_IN - 16}px;overflow:hidden;white-space:nowrap;font-size:18px;color:${SKY}`);
  root.append(middle);

  // 输入栏：文字靠左，超出宽度时靠右(仅显示末尾)；预览为蓝色文字，其后为光标
  const bar = box(`position:absolute;left:${BAR.x}px;top:${BAR.y}px;width:${BAR.w}px;height:${BAR.h}px;box-sizing:border-box;padding:0 16px;background:${PLATE};border-radius:4px;display:flex;align-items:center;overflow:hidden;font-size:20px;font-weight:400`);
  const line = box('display:flex;align-items:center;white-space:pre;min-width:0');
  const said = document.createElement('span');
  const preview = document.createElement('span');
  preview.style.color = SKY;
  const caret = box(`width:2px;height:22px;margin-left:2px;background:${SKY};flex:none`);
  const notice = box(`font-size:16px;color:${SUB};white-space:nowrap`);
  line.append(said, preview);
  bar.append(line, caret, notice);
  root.append(bar);

  return scene => {
    plates.forEach((p, side) => {
      p.plate.style.display = scene.hints ? '' : 'none';
      scene.plates[side]?.forEach((r, i) => {
        const row = p.rows[i];
        if (!row) return;
        row.row.style.background = r.down ? BLUE : '';
        row.key.style.color = r.down ? '#fff' : SUB;
        row.text.textContent = r.text;
        // 面键：带圆圈的字母
        row.key.replaceChildren('word' in r.key ? say(WORDS[r.key.word]) : box(
          'width:22px;height:22px;box-sizing:border-box;border:1.5px solid currentColor;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:13px',
          r.key.text,
        ));
      });
      p.sticks.replaceChildren(...(stickRows[side] ?? []).map(([k, v]) => {
        const row = box(`height:${STICK_H}px;display:flex;align-items:center;padding:0 14px;font-size:14px;font-weight:400`);
        row.append(box(`width:56px;color:${SUB}`, say(WORDS[k])), box('', say(WORDS[v])));
        return row;
      }));
    });
    scene.wheel.forEach((slot, i) => {
      const hit = scene.hit === i;
      segs[i]?.setAttribute('fill', hit ? BLUE : slot ? SEG : SEG_DIM);
      const label = labels[i];
      if (!label) return;
      const named = slot !== null && 'word' in slot;
      label.textContent = named ? say(WORDS[slot.word]) : slot?.text ?? '';
      label.style.fontSize = named ? '16px' : '23px';
      label.style.color = named && !hit ? SUB : '#fff';
    });
    middle.textContent = scene.middle;
    said.textContent = scene.notice ? '' : scene.text;
    preview.textContent = scene.notice ? '' : scene.preview;
    caret.style.display = scene.notice ? 'none' : '';
    notice.textContent = scene.notice ? say(WORDS[scene.notice]) : '';
    bar.style.justifyContent = line.scrollWidth + caret.offsetWidth > bar.clientWidth - 32 ? 'flex-end' : 'flex-start';
  };
}
