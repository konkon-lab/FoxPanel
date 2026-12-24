// 画 VR 指针圆点的贴图到 components/steamvr/pointer.png：白色实心圆加主色描边，边缘抗锯齿。
// 用法：node scripts/gen-pointer.ts

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const root = path.resolve(import.meta.dirname, '..');
const OUT = 'components/steamvr/pointer.png';
const SIZE = 128;                        // 贴图边长(像素)
const RING = 12;                         // 描边宽度(像素)
const FILL = [255, 255, 255] as const;   // 填充色(RGB)
const EDGE = [79, 91, 213] as const;     // 描边色 #4f5bd5

// 画出 SIZE×SIZE 的贴图(RGBA)
export function draw(): PNG {
  const png = new PNG({ width: SIZE, height: SIZE });
  const c = (SIZE - 1) / 2;
  const outer = SIZE / 2 - 1;
  const inner = outer - RING;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const d = Math.hypot(x - c, y - c);
      const alpha = Math.min(1, Math.max(0, outer - d + 0.5));
      // 描边和填充之间过渡 1 像素
      const t = Math.min(1, Math.max(0, d - inner + 0.5));
      const i = (y * SIZE + x) * 4;
      for (let k = 0; k < 3; k++) png.data[i + k] = Math.round((FILL[k] ?? 0) * (1 - t) + (EDGE[k] ?? 0) * t);
      png.data[i + 3] = Math.round(alpha * 255);
    }
  }
  return png;
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  fs.writeFileSync(path.join(root, OUT), PNG.sync.write(draw()));
  console.log(`已生成 ${OUT}`);
}
