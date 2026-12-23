// 组件的入口和清单对照，构建脚本和测试共用：src/ 里的各入口清单都写着，清单指向的文件都在产物里，工作线程不按名字导入宿主的模块。

import type { Metafile } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileRefs } from '../src/main/components/package.ts';
import { ENTRY_NAMES, entryFile, LISTED_ENTRIES } from '../src/shared/entries.ts';
import { HOST_LIBS } from '../src/shared/libs.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';

// dir 是组件的源文件夹。产物由 src/ 以外的文件和 src/<名字>.ts 打成的 <名字>.js 组成；与清单不符的每处一句，相符时为空
export function entryProblems(m: Manifest, dir: string): string[] {
  const built = ENTRY_NAMES.filter(name => fs.existsSync(path.join(dir, 'src', `${name}.ts`)));
  const outputs = new Set(built.map(name => `${name}.js`));
  const shipped = (file: string): boolean => outputs.has(path.normalize(file)) || (file.split(/[\\/]/)[0] !== 'src' && fs.existsSync(path.join(dir, file)));
  return [
    ...fileRefs(m).flatMap(([field, file]) => (shipped(file) ? [] : [`${field} 指向的 ${file} 不在包里`])),
    ...LISTED_ENTRIES.filter(name => built.includes(name) && entryFile(m, name) !== `${name}.js`).map(name => `src/${name}.ts 打成入口 ${name}.js，清单里没有写它`),
  ];
}

// 打包产物里留着的、宿主交给组件进程的模块(HOST_LIBS)的导入，含它们的子路径
export function hostImports(meta: Metafile): string[] {
  const left = Object.values(meta.outputs).flatMap(o => o.imports).filter(i => i.external === true).map(i => i.path);
  return [...new Set(left.filter(p => HOST_LIBS.some(name => p === name || p.startsWith(`${name}/`))))];
}
