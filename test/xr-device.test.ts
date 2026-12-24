// 运行时的显卡设备 src/xr/native/device.ts：按 LUID 选显卡(koffi 用假模块代替，不碰真的显卡)

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const NOT_FOUND = 0x887a0002 | 0;     // DXGI_ERROR_NOT_FOUND
const DRIVER_UNKNOWN = 0;
const DRIVER_HARDWARE = 1;

// 假的 COM 对象：name 记进 calls 里，refs 是引用数
class FakeObject {
  readonly name: string;
  refs = 1;
  constructor(name: string) { this.name = name; }
}

const system = {
  adapters: new Map<string, FakeObject>(),            // 「高 32 位,低 32 位」 → 显卡
  created: [] as [adapter: unknown, type: unknown][], // 建设备时给的显卡和驱动类型
  objects: [] as FakeObject[],
};

function made(name: string): FakeObject {
  const o = new FakeObject(name);
  system.objects.push(o);
  return o;
}

// 往输出参数里写
function put(out: unknown, value: unknown): number {
  assert.ok(Array.isArray(out));
  out[0] = value;
  return 0;
}

// DLL 导出的函数
function exported(decl: string): (...args: unknown[]) => unknown {
  if (decl.includes('CreateDXGIFactory1')) return (_iid, out) => put(out, made('factory'));
  if (decl.includes('D3D11CreateDevice')) {
    return (...args) => {
      system.created.push([args[0], args[1]]);
      put(args[9], made('context'));
      return put(args[7], made('device'));
    };
  }
  return assert.fail(`没有代替 ${decl}`);
}

// COM 方法：decl 是原型的声明
function method(decl: unknown, self: unknown, ...args: unknown[]): unknown {
  assert.ok(typeof decl === 'string' && self instanceof FakeObject);
  if (decl.includes('Release(')) return --self.refs;
  if (decl.includes('QueryInterface(')) return put(args[1], made(`${self.name}1`));
  if (decl.includes('EnumAdapterByLuid(')) {
    const luid = args[0] as { LowPart: number; HighPart: number };
    const adapter = system.adapters.get(`${luid.HighPart},${luid.LowPart}`);
    if (!adapter) return NOT_FOUND;
    adapter.refs++;
    return put(args[2], adapter);
  }
  return assert.fail(`没有代替 ${decl}`);
}

const KEY = 'foxpanel.test.xr-device';
Object.assign(globalThis, {
  [Symbol.for(KEY)]: {
    load: () => ({ func: exported }),
    type: () => { throw new Error('没有这个类型'); },
    struct: (name: string) => name,
    array: () => 'array',
    proto: (decl: string) => decl,
    decode: (o: unknown) => o,
    call: (_fn: unknown, decl: unknown, ...args: [unknown, ...unknown[]]) => method(decl, ...args),
  },
});
const STUB = `data:text/javascript,${encodeURIComponent(`export default globalThis[Symbol.for('${KEY}')];`)}`;
registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'koffi' ? { url: STUB, shortCircuit: true } : nextResolve(specifier, context)),
});

// device.ts 导入 koffi：在假模块装好之后加载
const { D3D } = await import('../src/xr/native/device.ts');

function reset(): void {
  system.adapters.clear();
  system.created.length = 0;
  system.objects.length = 0;
}

const refs = (): Record<string, number> => Object.fromEntries(system.objects.map(o => [o.name, o.refs]));

test('显卡设备：LUID 为 0(不知道)时建在默认显卡上，不枚举显卡', () => {
  reset();
  assert.ok(new D3D(0n));
  assert.deepEqual(system.created, [[null, DRIVER_HARDWARE]]);
  assert.deepEqual(refs(), { context: 1, device: 0, device1: 1 });
});

test('显卡设备：LUID 对应的显卡在时建在它上面，枚举用的对象都释放', () => {
  reset();
  const adapter = new FakeObject('adapter');
  system.adapters.set('-2,54321', adapter);
  assert.ok(new D3D(BigInt.asUintN(64, (-2n << 32n) | 54321n)));
  assert.deepEqual(system.created, [[adapter, DRIVER_UNKNOWN]]);
  assert.equal(adapter.refs, 1, '取得的引用已释放');
  assert.deepEqual(refs(), { factory: 0, context: 1, device: 0, device1: 1 });
});

test('显卡设备：LUID 对应的显卡找不到时抛出，文字带 LUID 和错误码；不改用默认显卡，枚举用的对象释放', () => {
  reset();
  system.adapters.set('0,1', new FakeObject('other'));
  assert.throws(() => new D3D((1n << 32n) | 54321n), /EnumAdapterByLuid\(LUID 1,54321\) 失败 0x887a0002/);
  assert.deepEqual(system.created, []);
  assert.deepEqual(refs(), { factory: 0 });
});
