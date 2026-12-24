import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closeHandle, currentProcess, duplicate, DUPLICATE_CLOSE_SOURCE, duplicateInto, openProcess, PROCESS_DUP_HANDLE,
} from '../src/native/handles.ts';
import { useFakeKoffi } from './fake-koffi.ts';

// 代替 kernel32：记录每次调用；process = OpenProcess 的返回值(0 = 无法打开)，copied = DuplicateHandle 写出的句柄(null = 复制失败)
const SELF = 0xFFFFFFFFFFFFFFFFn;   // GetCurrentProcess 返回的伪句柄
const kernel32 = {
  calls: [] as string[],
  process: 77 as number | bigint,
  copied: 4242 as number | bigint | null,
};
const loaded: string[] = [];   // 加载过的库
let missing = true;            // 为真时库无法加载

function nativeFunc(proto: string): (...args: unknown[]) => unknown {
  if (proto.includes('OpenProcess')) {
    return (...args) => {
      kernel32.calls.push(`open ${args.join(' ')}`);
      return kernel32.process;
    };
  }
  if (proto.includes('DuplicateHandle')) {
    return (srcProc, src, dstProc, out, ...rest) => {
      kernel32.calls.push(`dup ${String(srcProc)} ${String(src)} ${String(dstProc)} ${rest.join(' ')}`);
      if (kernel32.copied === null || !Array.isArray(out)) return false;
      out[0] = kernel32.copied;
      return true;
    };
  }
  if (proto.includes('CloseHandle')) {
    return h => {
      kernel32.calls.push(`close ${String(h)}`);
      return true;
    };
  }
  return () => SELF;
}

useFakeKoffi({
  load(file) {
    loaded.push(file);
    if (missing) throw new Error(`cannot load ${file}`);
    return { func: nativeFunc };
  },
});

test('进程和句柄：导入时不加载库；库无法加载时每次调用均抛出，可以加载后恢复，之后只加载一次', () => {
  assert.deepEqual(loaded, []);
  assert.throws(() => closeHandle(1n), /cannot load kernel32\.dll/);
  assert.throws(() => closeHandle(1n), /cannot load kernel32\.dll/);
  missing = false;
  loaded.length = 0;
  assert.equal(closeHandle(1n), true);
  assert.equal(closeHandle(0xFFFF_FFFF_FFFF_FFFEn), true);
  assert.deepEqual([loaded, kernel32.calls], [['kernel32.dll'], ['close 1', 'close 18446744073709551614']]);
});

test('进程和句柄：打开进程只申请给出的权限、不继承；复制进别的进程时权限同原句柄；无法打开、复制失败时为 null', () => {
  kernel32.calls.length = 0;
  assert.equal(openProcess(4321, PROCESS_DUP_HANDLE), 77n);
  assert.equal(openProcess(4321, 0x101040), 77n);
  assert.equal(duplicateInto(77n, 9n), 4242n);
  // 0x40 = 复制句柄的权限；复制的选项 2 = 权限同原句柄
  assert.deepEqual(kernel32.calls, ['open 64 false 4321', `open ${0x101040} false 4321`, `dup ${SELF} 9 77 0 false 2`]);
  // 目标进程中的句柄值超过安全整数范围时为 bigint
  kernel32.copied = 0x1000_0000_0000_0001n;
  assert.equal(duplicateInto(77n, 10n), 0x1000_0000_0000_0001n);
  kernel32.calls.length = 0;
  assert.equal(duplicate(77n, 11n, currentProcess(), 4, DUPLICATE_CLOSE_SOURCE), 0x1000_0000_0000_0001n);
  assert.deepEqual(kernel32.calls, [`dup 77 11 ${SELF} 4 false 1`]);
  kernel32.copied = null;
  assert.equal(duplicateInto(77n, 11n), null);
  kernel32.process = 0;
  assert.equal(openProcess(1, PROCESS_DUP_HANDLE), null);
});
