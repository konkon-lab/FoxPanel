// OpenVR 接口的函数表：VR_GetGenericInterface('FnTable:<版本>') 给出的函数指针数组，第 i 个方法在偏移 i × PTR_SIZE。

import koffi from 'koffi';
import { proto, PTR_SIZE } from '../../native/ffi.ts';

// 一个接口的函数表里按方法名取函数
export interface Table<P extends string> {
  fn<A extends unknown[], R>(name: P): (...args: A) => R;
}

// 原生的函数表：methods 是头文件里的方法顺序(fntables.ts)，protos 是这个接口里手写了原型的方法 → koffi 声明
export class FnTable<M extends string, P extends M> implements Table<P> {
  private readonly table: unknown;
  private readonly methods: readonly M[];
  private readonly protos: Readonly<Record<P, string>>;

  constructor(table: unknown, methods: readonly M[], protos: Readonly<Record<P, string>>) {
    this.table = table;
    this.methods = methods;
    this.protos = protos;
  }

  fn<A extends unknown[], R>(name: P): (...args: A) => R {
    const i = this.methods.indexOf(name);
    if (i < 0) throw new Error(`OpenVR 函数表中不存在 ${name}`);
    const ptr = koffi.decode(this.table, i * PTR_SIZE, 'void *') as unknown;
    const type = proto(this.protos[name]);
    return (...args: A) => koffi.call(ptr, type, ...args) as R;
  }
}
