// 从 Windows SDK 头文件生成 components/windows-ime/src/tsf-slots.ts：IUnknown 和用到的 TSF 接口的方法在虚表里的序号。
// 用法：node scripts/gen-tsf.ts [SDK Include 版本目录]

import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const KITS = 'C:/Program Files (x86)/Windows Kits/10/Include';
const OUT = 'components/windows-ime/src/tsf-slots.ts';
const PER_LINE = 4;   // 生成的文件里一行写几个方法

// 接口名和声明它的头文件
export const INTERFACES: readonly (readonly [name: string, file: string])[] = [
  ['IUnknown', 'um/Unknwnbase.h'],
  ['ITfInputProcessorProfileMgr', 'um/msctf.h'],
  ['IEnumTfInputProcessorProfiles', 'um/msctf.h'],
  ['ITfInputProcessorProfiles', 'um/msctf.h'],
  ['ITfThreadMgrEx', 'um/msctf.h'],
  ['ITfDocumentMgr', 'um/msctf.h'],
  ['ITfContext', 'um/msctf.h'],
  ['ITfRange', 'um/msctf.h'],
  ['ITfRangeACP', 'um/msctf.h'],
  ['ITfCompartmentMgr', 'um/msctf.h'],
  ['ITfCompartment', 'um/msctf.h'],
  ['ITfSource', 'um/msctf.h'],
  ['ITfUIElementMgr', 'um/msctf.h'],
  ['ITfCandidateListUIElement', 'um/msctf.h'],
  // 由组件实现、交给 TSF 调用的接口
  ['ITfUIElementSink', 'um/msctf.h'],
  ['ITfKeyTraceEventSink', 'um/msctf.h'],
  ['ITfContextOwner', 'um/msctf.h'],
  ['ITfContextOwnerCompositionSink', 'um/msctf.h'],
  ['ITfTransitoryExtensionSink', 'um/msctf.h'],
];

// 已安装的最新一版 Windows SDK 的 Include 目录；未安装时为 null
export function newestSdk(): string | null {
  const versions = fs.existsSync(KITS) ? fs.readdirSync(KITS).filter(d => /^10\./.test(d)).sort() : [];
  const latest = versions.at(-1);
  return latest === undefined ? null : path.join(KITS, latest);
}

// 头文件里一个接口的虚表的方法名，按声明顺序
export function methodsOf(header: string, name: string): string[] {
  const body = new RegExp(`typedef struct ${name}Vtbl\\s*\\{([\\s\\S]*?)\\}\\s*${name}Vtbl;`).exec(header)?.[1];
  if (body === undefined) throw new Error(`头文件中未找到 ${name}Vtbl`);
  const methods = [...body.matchAll(/\(\s*STDMETHODCALLTYPE\s*\*(\w+)\s*\)/g)].map(m => m[1]).filter(m => m !== undefined);
  if (new Set(methods).size !== methods.length) throw new Error(`${name} 里有重名的方法`);
  return methods;
}

// 生成的文件的内容；read 读 Include 目录下的一个头文件
export function render(read: (file: string) => string): string {
  const out = ['// 由 scripts/gen-tsf.ts 从 Windows SDK 头文件生成，请勿手动修改。每个接口一个对象：方法名 → 在虚表里的序号。', ''];
  for (const [name, file] of INTERFACES) {
    const slots = methodsOf(read(file), name).map((method, i) => `${method}: ${i}`);
    out.push(`export const ${name} = {`);
    for (let i = 0; i < slots.length; i += PER_LINE) out.push(`  ${slots.slice(i, i + PER_LINE).join(', ')},`);
    out.push('} as const;', '');
  }
  return out.join('\n');
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  const sdk = process.argv[2] ?? newestSdk();
  if (sdk === null) throw new Error(`未安装 Windows SDK：${KITS}`);
  fs.writeFileSync(path.join(root, OUT), render(file => fs.readFileSync(path.join(sdk, file), 'utf8')));
  console.log(`已从 ${sdk} 生成 ${OUT}`);
}
