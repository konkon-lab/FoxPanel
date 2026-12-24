// 测试的辅助模块：把一个 .vue 文件编译为 TypeScript 模块，脚本与模板合并为一个组件，忽略样式；文件解析出错时抛出。
// 不导入 vue：vue-dom.ts 须在 vue 加载之前放好模拟的 document。

import fs from 'node:fs';
import { compileScript, parse } from 'vue/compiler-sfc';

export function compileVue(file: string): string {
  const { descriptor, errors } = parse(fs.readFileSync(file, 'utf8'), { filename: file });
  if (errors[0]) throw errors[0];
  return compileScript(descriptor, { id: file, inlineTemplate: true }).content;
}
