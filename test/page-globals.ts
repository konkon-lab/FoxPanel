// 测试中替换全局对象：组件的页面代码用到的 document、Audio 等，在 Node 里没有或与页面不同
import type { TestContext } from 'node:test';

// 各个测试替换过的全局对象：替换之前的描述符(没有该对象时为 undefined)，和其中尚未卸载的加载次数
const replaced = new WeakMap<TestContext, { real: Map<string, PropertyDescriptor | undefined>; loads: number }>();

// 以 values 替换同名的全局对象，再执行 load 加载组件；测试结束、各次加载的组件均已卸载后还原。
// after 的回调按登记的先后执行，还原因此登记于 load 之后
export async function withGlobals<T>(t: TestContext, values: Readonly<Record<string, unknown>>, load: () => Promise<T>): Promise<T> {
  const state = replaced.get(t) ?? { real: new Map<string, PropertyDescriptor | undefined>(), loads: 0 };
  replaced.set(t, state);
  state.loads++;
  for (const [name, value] of Object.entries(values)) {
    if (!state.real.has(name)) state.real.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  try {
    return await load();
  } finally {
    t.after(() => {
      if (--state.loads > 0) return;
      for (const [name, had] of state.real) {
        if (had) Object.defineProperty(globalThis, name, had);
        else Reflect.deleteProperty(globalThis, name);
      }
    });
  }
}
