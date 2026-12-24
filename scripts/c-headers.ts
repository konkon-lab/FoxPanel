// 读 C 头文件：查找 Windows SDK 里的头文件，取 COM 接口的虚表方法名，去除注释。生成接口表的脚本和核对接口表的测试共用。

import fs from 'node:fs';
import path from 'node:path';

const KITS = 'C:/Program Files (x86)/Windows Kits/10/Include';   // Windows SDK 各版本头文件的位置

// 已安装的各版 Windows SDK 的 Include 目录，从新到旧；未安装时为空
export function sdkIncludes(kits = KITS): string[] {
  const versions = fs.existsSync(kits) ? fs.readdirSync(kits).filter(d => /^10\./.test(d)) : [];
  return versions.sort().reverse().map(version => path.join(kits, version));
}

// Windows SDK 里一个头文件的内容：取 includes 中第一个有该文件的目录(较新的一版可能只安装了一部分)；均没有时为 null
export function sdkHeader(file: string, includes: readonly string[] = sdkIncludes()): string | null {
  const full = includes.map(dir => path.join(dir, file)).find(f => fs.existsSync(f));
  return full === undefined ? null : fs.readFileSync(full, 'utf8');
}

// 生成脚本读头文件的函数：dir 是命令行指定的 Include 版本目录，未指定时查找已安装的各版；找不到头文件时抛出异常
export function headerReader(dir?: string): (file: string) => string {
  const includes = dir === undefined ? sdkIncludes() : [dir];
  return file => {
    const text = sdkHeader(file, includes);
    if (text === null) throw new Error(`Windows SDK 中未找到 ${file}：${includes.join('、') || KITS}`);
    return text;
  };
}

// 头文件里一个接口的虚表的方法名，按声明顺序
export function methodsOf(header: string, name: string): string[] {
  const body = new RegExp(`typedef struct ${name}Vtbl\\s*\\{([\\s\\S]*?)\\}\\s*${name}Vtbl;`).exec(header)?.[1];
  if (body === undefined) throw new Error(`头文件中未找到 ${name}Vtbl`);
  const methods = [...body.matchAll(/\(\s*STDMETHODCALLTYPE\s*\*(\w+)\s*\)/g)].map(m => m[1]).filter(m => m !== undefined);
  if (new Set(methods).size !== methods.length) throw new Error(`${name} 里有重名的方法`);
  return methods;
}

// 不含注释的头文件内容，换行为 LF
export function withoutComments(header: string): string {
  return header.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}
