// 核对 components/_shared/d3d/ 里手写的 koffi 结构体和 vtables.ts 里各 COM 接口的方法顺序；
// 已安装 Windows SDK 时，用其头文件逐项比对方法顺序。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import koffi from 'koffi';
import '../components/_shared/d3d/device.ts';
import { IUNKNOWN_METHODS } from '../components/_shared/d3d/com.ts';
import * as VTABLES from '../components/_shared/d3d/vtables.ts';

const KITS = 'C:/Program Files (x86)/Windows Kits/10/Include';   // Windows SDK 头文件的位置

// 接口 → 声明它的头文件(和 scripts/gen-d3d.ts 的一样)
const HEADERS: Readonly<Record<string, string>> = {
  ID3D11Device1: 'um/d3d11_1.h',
  ID3D11DeviceContext: 'um/d3d11.h',
  IDXGIFactory4: 'shared/dxgi1_4.h',
};

const METHODS: Readonly<Record<string, readonly string[]>> = {
  ID3D11Device1: VTABLES.ID3D11Device1_METHODS,
  ID3D11DeviceContext: VTABLES.ID3D11DeviceContext_METHODS,
  IDXGIFactory4: VTABLES.IDXGIFactory4_METHODS,
};

// 装着的最新一版 Windows SDK 里的一个头文件；没装时为 null
function sdkHeader(file: string): string | null {
  const versions = fs.existsSync(KITS) ? fs.readdirSync(KITS).filter(d => /^10\./.test(d)).sort() : [];
  const latest = versions[versions.length - 1];
  return latest === undefined ? null : fs.readFileSync(path.join(KITS, latest, file), 'utf8');
}

test('结构体：大小和 Windows SDK 里的一样', () => {
  const sizes = Object.fromEntries(['GUID', 'LUID', 'D3D11_TEXTURE2D_DESC', 'D3D11_QUERY_DESC', 'D3D11_MAPPED_SUBRESOURCE'].map(name => [name, koffi.sizeof(name)]));
  assert.deepEqual(sizes, { GUID: 16, LUID: 8, D3D11_TEXTURE2D_DESC: 44, D3D11_QUERY_DESC: 8, D3D11_MAPPED_SUBRESOURCE: 16 });
});

test('结构体：D3D11_TEXTURE2D_DESC 的字段次序', () => {
  assert.deepEqual(Object.values(koffi.type('D3D11_TEXTURE2D_DESC').members ?? {}).map(m => m.name), [
    'Width', 'Height', 'MipLevels', 'ArraySize', 'Format', 'SampleCount', 'SampleQuality', 'Usage', 'BindFlags', 'CPUAccessFlags', 'MiscFlags',
  ]);
});

test('虚表：用到的方法在各接口里的序号', () => {
  const at = (iface: string, method: string): number => (METHODS[iface] ?? []).indexOf(method);
  assert.deepEqual({
    map: at('ID3D11DeviceContext', 'Map'), unmap: at('ID3D11DeviceContext', 'Unmap'),
    end: at('ID3D11DeviceContext', 'End'), getData: at('ID3D11DeviceContext', 'GetData'),
    copyResource: at('ID3D11DeviceContext', 'CopyResource'),
    flush: at('ID3D11DeviceContext', 'Flush'),
    createTexture: at('ID3D11Device1', 'CreateTexture2D'), createQuery: at('ID3D11Device1', 'CreateQuery'), openShared: at('ID3D11Device1', 'OpenSharedResource1'),
    enumAdapter: at('IDXGIFactory4', 'EnumAdapterByLuid'),
  }, {
    map: 14, unmap: 15, end: 28, getData: 29, copyResource: 47, flush: 111,
    createTexture: 5, createQuery: 24, openShared: 48, enumAdapter: 26,
  });
  // 每个接口开头都是 IUnknown 的三个方法
  for (const [iface, methods] of Object.entries(METHODS)) assert.deepEqual(methods.slice(0, IUNKNOWN_METHODS.length), [...IUNKNOWN_METHODS], iface);
});

test('虚表：各接口的方法顺序和 Windows SDK 头文件一样', t => {
  if (sdkHeader('um/d3d11.h') === null) {
    t.skip('这台机器没装 Windows SDK');
    return;
  }
  for (const [iface, file] of Object.entries(HEADERS)) {
    const text = sdkHeader(file) ?? '';
    const body = new RegExp(`typedef struct ${iface}Vtbl\\s*\\{([\\s\\S]*?)\\}\\s*${iface}Vtbl;`).exec(text)?.[1];
    assert.ok(body, `${file} 里没有 ${iface}Vtbl`);
    assert.deepEqual([...body.matchAll(/\(\s*STDMETHODCALLTYPE\s*\*(\w+)\s*\)/g)].map(m => m[1]), [...(METHODS[iface] ?? [])], iface);
  }
});
