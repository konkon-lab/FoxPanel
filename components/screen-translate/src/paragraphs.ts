// 把识别出的各行并成段落：距离相近、字号相近、方向一致的行相连，相连的行合为一段，段内文字按阅读顺序拼接。
// 一行的「沿」是文字排下去的方向，「跨」是换行的方向：横排的沿是从左到右、跨是从上到下；竖排的沿是从上到下、跨是从右到左。
// 各档的数值是相对行高(一行在跨方向上的长)的倍数；自定的一档(custom)的条件来自设置，没给的几项用 standard 的。
// 排向由框的形状判断；单字行无法据形状判断排向(横排里的「1」「!」又窄又高，竖排里的一个汉字是方的)，
// 采用可与其相连且排向可判定的行中距离最近者的排向，不存在时按横排。横排和竖排的行不在同一段里。
// 从右往左写的文字(Line.rtl)：横排的沿是从右到左，同一行里的几段、并排的几段也自右而左排。

import { median } from './median.ts';
import { cornersOf, type Line, type Quad } from './ocr-protocol.ts';

// 设置 merge 能选的值：none 不并，narrow / standard / wide 是预设的三档，custom 的条件由设置给
export type Merge = 'none' | 'narrow' | 'standard' | 'wide' | 'custom';
export const MERGES: readonly Merge[] = ['none', 'narrow', 'standard', 'wide', 'custom'];

// 行排向的判定和分行规则
export interface Shape {
  sameRow: number;         // 两行跨方向重叠不小于行高的该倍数时视为同一行
  verticalRatio: number;   // 多字行的高宽比不小于此值时按竖排处理
}

// 并成段落的条件
export interface Thresholds extends Shape {
  lineGap: number;   // 隔行相邻：两行间距不超过行高的该倍数
  overlap: number;   // 隔行相邻：沿方向重叠长度不小于较短行长度的该比例(0–1)
  wordGap: number;   // 同行相邻：两段间距不超过行高的该倍数
  ratio: number;     // 两行的行高之比(小的比大的)不小于它(0–1)
  tilt: number;      // 两行方向夹角的正弦超过此值时不相连
}

// 不并成段落时、预设的三档都用的排向和分行
export const SHAPE: Shape = { sameRow: 0.5, verticalRatio: 1.5 };
export const TILT_DEGREES = 15;   // 两行方向夹角的上限(度)：预设的三档都用它，也是自定的一档的默认值

const sine = (degrees: number): number => Math.sin(degrees * Math.PI / 180);
const PRESET_TILT = sine(TILT_DEGREES);

export const PRESETS: Readonly<Record<Exclude<Merge, 'none' | 'custom'>, Thresholds>> = {
  narrow: { ...SHAPE, lineGap: 0.3, overlap: 0.5, wordGap: 0.5, ratio: 0.7, tilt: PRESET_TILT },
  standard: { ...SHAPE, lineGap: 0.7, overlap: 0.3, wordGap: 1, ratio: 0.6, tilt: PRESET_TILT },
  wide: { ...SHAPE, lineGap: 1.5, overlap: 0.1, wordGap: 2, ratio: 0.5, tilt: PRESET_TILT },
};

// 自定的一档里由设置给的四项
export interface Custom {
  lineGap: number;         // 同 Thresholds.lineGap
  sameRow: number;         // 同 Shape.sameRow
  tiltDegrees: number;     // 两行方向夹角超过该度数时不相连(0–90)
  verticalRatio: number;   // 同 Shape.verticalRatio
}

// 自定的一档的条件：四项用给的，其余的用 standard 的
export function customThresholds(custom: Custom): Thresholds {
  return {
    ...PRESETS.standard,
    lineGap: custom.lineGap,
    sameRow: custom.sameRow,
    verticalRatio: custom.verticalRatio,
    tilt: sine(custom.tiltDegrees),
  };
}

// 一段文字；长度均为输入图的像素
export interface Paragraph {
  quad: Quad;                           // 各行四个角的外接矩形(不带旋转)
  text: string;
  vertical: boolean;                    // 竖排
  rtl: boolean;                         // 从右往左书写
  lineHeight: number;                   // 各行行高的中位数
  rows: readonly (readonly Line[])[];   // 这一段的各行，按阅读的先后；位于同一行(竖排时为同一列)的几个框为一组
}

// 一行按一种排向看的位置：沿、跨两个方向的单位向量，行高
interface Placed {
  ax: number; ay: number;   // 沿
  cx: number; cy: number;   // 跨
  size: number;             // 行高
}

// 一行按横排、按竖排看的位置，和它自己的排向
interface Way {
  flat: Placed;
  upright: Placed;
  vertical: boolean | null;   // 竖排、横排；只有一个字时是 null
}

// 一段里的一行
interface Member {
  line: Line;
  way: Way;
}

function wayOf(line: Line, verticalRatio: number): Way {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = line.quad;
  // 上下两边的平均是宽的方向，左右两边的平均是高的方向
  const wx = (x1 - x0 + x2 - x3) / 2;
  const wy = (y1 - y0 + y2 - y3) / 2;
  const hx = (x3 - x0 + x2 - x1) / 2;
  const hy = (y3 - y0 + y2 - y1) / 2;
  const width = Math.hypot(wx, wy) || 1;
  const height = Math.hypot(hx, hy) || 1;
  return {
    flat: { ax: wx / width, ay: wy / width, cx: hx / height, cy: hy / height, size: height },
    upright: { ax: hx / height, ay: hy / height, cx: -wx / width, cy: -wy / width, size: width },
    vertical: [...line.text.trim()].length > 1 ? height >= verticalRatio * width : null,
  };
}

// 一行按这种排向看的位置
const placed = (way: Way, vertical: boolean): Placed => vertical ? way.upright : way.flat;

// 多行合用的排向：取其中首个可判定排向的行的排向；均无法判定时按横排
const sharedWay = (ways: readonly Way[]): boolean => ways.find(way => way.vertical !== null)?.vertical ?? false;

// 四边形在一个方向上的范围
function span(q: Quad, dx: number, dy: number): [number, number] {
  const at = cornersOf(q).map(([x, y]) => x * dx + y * dy);
  return [Math.min(...at), Math.max(...at)];
}

// 两个范围重叠的长度；不重叠时是负的，绝对值是它们之间空的长度
const shared = (a: readonly [number, number], b: readonly [number, number]): number => Math.min(a[1], b[1]) - Math.max(a[0], b[0]);

// 跨方向上重叠 across 的两行算不算在同一行里：不少于较小的那个行高 size 的 sameRow 倍
const inRow = (across: number, size: number, sameRow: number): boolean => across >= sameRow * size;

// 两行可相连时返回间距(相邻或重叠时为 0)，不可相连时为 null：排向均可判定且不同时不相连；位置均沿 a 的方向测量
function gapOf(a: Line, wa: Way, b: Line, wb: Way, preset: Thresholds): number | null {
  if (wa.vertical !== null && wb.vertical !== null && wa.vertical !== wb.vertical) return null;
  const vertical = sharedWay([wa, wb]);
  const pa = placed(wa, vertical);
  const pb = placed(wb, vertical);
  if (Math.abs(pa.ax * pb.ay - pa.ay * pb.ax) > preset.tilt || pa.ax * pb.ax + pa.ay * pb.ay < 0) return null;
  const size = Math.min(pa.size, pb.size);
  if (size < preset.ratio * Math.max(pa.size, pb.size)) return null;
  const alongA = span(a.quad, pa.ax, pa.ay);
  const alongB = span(b.quad, pa.ax, pa.ay);
  const along = shared(alongA, alongB);
  const across = shared(span(a.quad, pa.cx, pa.cy), span(b.quad, pa.cx, pa.cy));
  if (inRow(across, size, preset.sameRow)) return -along <= preset.wordGap * size ? Math.max(-along, 0) : null;
  const near = -across <= preset.lineGap * size && along >= preset.overlap * Math.min(alongA[1] - alongA[0], alongB[1] - alongB[0]);
  return near ? Math.max(-across, 0) : null;
}

// 确定单字行的排向：采用可与其相连且排向可判定的行中距离最近者(距离相同时取靠前者)。
// 本轮新确定的排向于下一轮生效，迭代至无法再确定为止；仍未确定的保持为 null
function settled(lines: readonly Line[], ways: readonly Way[], preset: Thresholds): Way[] {
  let now = [...ways];
  for (;;) {
    const next = now.map((way, i) => {
      const line = lines[i];
      if (way.vertical !== null || !line) return way;
      let nearest: { gap: number; vertical: boolean } | null = null;
      for (const [j, other] of now.entries()) {
        const b = lines[j];
        if (other.vertical === null || !b) continue;
        const gap = gapOf(line, way, b, other, preset);
        if (gap !== null && (!nearest || gap < nearest.gap)) nearest = { gap, vertical: other.vertical };
      }
      return nearest ? { ...way, vertical: nearest.vertical } : way;
    });
    if (next.every((way, i) => way.vertical === now[i]?.vertical)) return next;
    now = next;
  }
}

// 相邻两段文字接在一起时中间不加空格的字：汉字、假名和全角的标点、符号
const TIGHT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;

// 将后一段文字拼接到前一段之后：衔接处两侧均为 TIGHT 中的字符时直接拼接，否则插入一个空格
function append(text: string, next: string): string {
  if (!text || !next) return text + next;
  const before = [...text].at(-1) ?? '';
  const after = [...next][0] ?? '';
  return TIGHT.test(before) && TIGHT.test(after) ? text + next : `${text} ${next}`;
}

// 一段里的各行按阅读的先后分组：按这一段的排向和其中第一行的方向，跨方向上分成几行(与该行首项重叠充分者归入同一行，规则和 gapOf 的一样)，行里按沿方向排；
// 首行为从右往左书写的横排时，行内逆序排列
function rowsOf(members: readonly Member[], vertical: boolean, sameRow: number): Member[][] {
  const [first] = members;
  if (!first) return [];
  const frame = placed(first.way, vertical);
  const at = members.map(member => {
    const along = span(member.line.quad, frame.ax, frame.ay);
    const across = span(member.line.quad, frame.cx, frame.cy);
    return { member, along: (along[0] + along[1]) / 2, across, size: placed(member.way, vertical).size };
  }).sort((a, b) => a.across[0] + a.across[1] - b.across[0] - b.across[1]);
  const rows: (typeof at)[] = [];
  for (const item of at) {
    const row = rows.at(-1);
    const head = row?.[0];
    if (row && head && inRow(shared(head.across, item.across), Math.min(head.size, item.size), sameRow)) row.push(item);
    else rows.push([item]);
  }
  const turn = !vertical && first.line.rtl ? -1 : 1;
  return rows.map(row => row.sort((a, b) => turn * (a.along - b.along)).map(item => item.member));
}

// 各行四个角的外接矩形
function bounds(quads: readonly Quad[]): Quad {
  const points = quads.flatMap(cornersOf);
  const xs = points.map(p => p[0]);
  const ys = points.map(p => p[1]);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return [left, top, right, top, right, bottom, left, bottom];
}

// rule 是并成段落的条件，null 时每行一段。返回的各段自上而下排，
// 上边相差不超过行高的 1 − sameRow 倍(行高相同的两行这时正好重叠 sameRow 倍)的自左而右排(其中头一段是从右往左写的时自右而左)
export function paragraphsOf(lines: readonly Line[], rule: Thresholds | null): Paragraph[] {
  const { sameRow, verticalRatio } = rule ?? SHAPE;
  const shapes = lines.map(line => wayOf(line, verticalRatio));
  const ways = rule ? settled(lines, shapes, rule) : shapes;
  // 并查集：parent[i] 是 i 所在那一组里的另一行，组的代表指着自己
  const parent = lines.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    for (let up = parent[root]; up !== undefined && up !== root; up = parent[root]) root = up;
    parent[i] = root;
    return root;
  };
  if (rule) {
    for (const [i, a] of lines.entries()) {
      for (let j = i + 1; j < lines.length; j++) {
        const b = lines[j];
        const wa = ways[i];
        const wb = ways[j];
        if (b && wa && wb && gapOf(a, wa, b, wb, rule) !== null) parent[find(j)] = find(i);
      }
    }
  }
  const groups = new Map<number, Member[]>();
  for (const [i, line] of lines.entries()) {
    const way = ways[i];
    if (!way) continue;
    const root = find(i);
    groups.set(root, [...groups.get(root) ?? [], { line, way }]);
  }
  // 各段和它头一行的行高(几段是否并排以它判断)
  const found = [...groups.values()].map(members => {
    const vertical = sharedWay(members.map(m => m.way));
    const rows = rowsOf(members, vertical, sameRow);
    const inOrder = rows.flat();
    const sizes = inOrder.map(m => placed(m.way, vertical).size);
    const paragraph: Paragraph = {
      quad: bounds(inOrder.map(m => m.line.quad)),
      text: inOrder.reduce((text, m) => append(text, m.line.text), ''),
      vertical,
      rtl: inOrder[0]?.line.rtl ?? false,
      lineHeight: median(sizes),
      rows: rows.map(row => row.map(m => m.line)),
    };
    return { paragraph, size: sizes[0] ?? 0 };
  }).sort((a, b) => a.paragraph.quad[1] - b.paragraph.quad[1]);
  const abreast: (typeof found)[] = [];
  for (const item of found) {
    const row = abreast.at(-1);
    const head = row?.[0];
    if (row && head && item.paragraph.quad[1] - head.paragraph.quad[1] <= (1 - sameRow) * Math.min(head.size, item.size)) row.push(item);
    else abreast.push([item]);
  }
  return abreast.flatMap(row => {
    const turn = row[0]?.paragraph.rtl ? -1 : 1;
    return row.map(item => item.paragraph).sort((a, b) => turn * (a.quad[0] - b.quad[0]));
  });
}
