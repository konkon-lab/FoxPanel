// 进程代码页能否表示一段文字。librime 按进程代码页转换路径，无法表示时初始化会使进程崩溃。

import type koffiType from 'koffi';

const CP_UTF8 = 65001;
// 不以相近的字符代替无法表示的字符
const WC_NO_BEST_FIT_CHARS = 0x400;

export interface CodePages {
  current(): number;                                    // 进程代码页
  representable(text: string, codePage: number): boolean;   // 代码页 codePage 能否表示 text 的每个字符
}

type Narrow = (codePage: number, flags: number, text: string, length: number, out: null, size: number, fill: null, lost: [number]) => number;

export function codePages(koffi: typeof koffiType): CodePages {
  const lib = koffi.load('kernel32.dll');
  const acp = lib.func('uint32_t __stdcall GetACP()') as () => number;
  const narrow = lib.func('int __stdcall WideCharToMultiByte(uint32_t cp, uint32_t flags, str16 text, int length, void *out, int size, void *fill, _Out_ int *lost)') as Narrow;
  return {
    current: acp,
    representable(text, codePage) {
      if (codePage === CP_UTF8 || text === '') return true;
      const lost: [number] = [0];
      return narrow(codePage, WC_NO_BEST_FIT_CHARS, text, text.length, null, 0, null, lost) > 0 && lost[0] === 0;
    },
  };
}

// paths 中进程代码页无法表示的第一个；均可表示时为 null
export function lostPath(pages: CodePages, paths: readonly string[]): { codePage: number; path: string } | null {
  const codePage = pages.current();
  const path = paths.find(p => !pages.representable(p, codePage));
  return path === undefined ? null : { codePage, path };
}
