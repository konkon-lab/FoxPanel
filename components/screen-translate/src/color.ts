// 颜色的三个通道，和写成文字的颜色('#rrggbb')之间的换算。

// 红、绿、蓝，各 0–255
export type Rgb = readonly [number, number, number];

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

// '#rrggbb'(忽略首尾空白，不区分大小写)的三个通道；其他值为 null
export function rgbOf(raw: unknown): Rgb | null {
  const m = typeof raw === 'string' ? HEX.exec(raw.trim()) : null;
  return m ? [parseInt(m[1] ?? '', 16), parseInt(m[2] ?? '', 16), parseInt(m[3] ?? '', 16)] : null;
}

// '#rrggbb' 的颜色加上不透明度(0–1)，写成 '#rrggbbaa'
export const withOpacity = (hex: string, opacity: number): string => `${hex}${Math.round(opacity * 255).toString(16).padStart(2, '0')}`;

// 写成 '#rrggbb'(小写)，各通道四舍五入
export const hexOf = (c: Rgb): string => `#${c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
