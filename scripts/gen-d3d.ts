// 从 Windows SDK 头文件生成 src/native/vtables.ts：用到的 COM 接口方法在虚表里的顺序。
// 用法：node scripts/gen-d3d.ts [SDK Include 版本目录]

import fs from 'node:fs';
import path from 'node:path';
import { headerReader, methodsOf } from './c-headers.ts';

const root = path.resolve(import.meta.dirname, '..');
const OUT = 'src/native/vtables.ts';
const PER_LINE = 4;   // 生成的文件里一行写几个方法

// 接口名和声明它的头文件
export const INTERFACES: readonly (readonly [name: string, file: string])[] = [
  ['ID3D11Device1', 'um/d3d11_1.h'],
  ['ID3D11DeviceContext', 'um/d3d11.h'],
  ['IDXGIFactory4', 'shared/dxgi1_4.h'],
  ['IDXGIFactory6', 'shared/dxgi1_6.h'],
  ['IDXGIAdapter1', 'shared/dxgi.h'],
  ['ID3D11ShaderResourceView', 'um/d3d11.h'],
  ['ID3D11Texture2D', 'um/d3d11.h'],
];

// 生成的文件的内容；read 读 Include 目录下的一个头文件
export function render(read: (file: string) => string): string {
  const out = ['// 由 scripts/gen-d3d.ts 从 Windows SDK 头文件生成，请勿手动修改。', ''];
  for (const [name, file] of INTERFACES) {
    const methods = methodsOf(read(file), name).map(method => `'${method}'`);
    out.push(`export const ${name}_METHODS = [`);
    for (let i = 0; i < methods.length; i += PER_LINE) out.push(`  ${methods.slice(i, i + PER_LINE).join(', ')},`);
    out.push('] as const;', '');
  }
  return out.join('\n');
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  fs.writeFileSync(path.join(root, OUT), render(headerReader(process.argv[2])));
  console.log(`已生成 ${OUT}`);
}
