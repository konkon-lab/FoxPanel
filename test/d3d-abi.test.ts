// 核对 components/_shared/d3d/ 里手写的 koffi 结构体和 vtables.ts 里各 COM 接口的方法顺序；
// 已安装 Windows SDK 时，用其头文件逐项比对方法顺序。VR 运行时 src/xr/native/ 里的同一套声明和这里的逐个比对。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import koffi from 'koffi';
import { READ_FORMATS } from '../components/_shared/d3d/device.ts';
import { IUNKNOWN_METHODS } from '../components/_shared/d3d/com.ts';
import * as VTABLES from '../components/_shared/d3d/vtables.ts';
import { READ_FORMATS as XR_READ_FORMATS } from '../src/xr/native/device.ts';

const KITS = 'C:/Program Files (x86)/Windows Kits/10/Include';   // Windows SDK 头文件的位置

// 接口 → 声明它的头文件(和 scripts/gen-d3d.ts 的一样)
const HEADERS: Readonly<Record<string, string>> = {
  ID3D11Device1: 'um/d3d11_1.h',
  ID3D11DeviceContext: 'um/d3d11.h',
  IDXGIFactory4: 'shared/dxgi1_4.h',
  IDXGIAdapter1: 'shared/dxgi.h',
  ID3D11ShaderResourceView: 'um/d3d11.h',
  ID3D11Texture2D: 'um/d3d11.h',
};

const METHODS: Readonly<Record<string, readonly string[]>> = {
  ID3D11Device1: VTABLES.ID3D11Device1_METHODS,
  ID3D11DeviceContext: VTABLES.ID3D11DeviceContext_METHODS,
  IDXGIFactory4: VTABLES.IDXGIFactory4_METHODS,
  IDXGIAdapter1: VTABLES.IDXGIAdapter1_METHODS,
  ID3D11ShaderResourceView: VTABLES.ID3D11ShaderResourceView_METHODS,
  ID3D11Texture2D: VTABLES.ID3D11Texture2D_METHODS,
};

// 装着的最新一版 Windows SDK 里的一个头文件；没装时为 null
function sdkHeader(file: string): string | null {
  const versions = fs.existsSync(KITS) ? fs.readdirSync(KITS).filter(d => /^10\./.test(d)).sort() : [];
  const latest = versions[versions.length - 1];
  return latest === undefined ? null : fs.readFileSync(path.join(KITS, latest, file), 'utf8');
}

test('结构体：大小和 Windows SDK 里的一样', () => {
  const sizes = Object.fromEntries(['GUID', 'LUID', 'D3D11_TEXTURE2D_DESC', 'D3D11_QUERY_DESC', 'D3D11_MAPPED_SUBRESOURCE', 'D3D11_BOX'].map(name => [name, koffi.sizeof(name)]));
  assert.deepEqual(sizes, { GUID: 16, LUID: 8, D3D11_TEXTURE2D_DESC: 44, D3D11_QUERY_DESC: 8, D3D11_MAPPED_SUBRESOURCE: 16, D3D11_BOX: 24 });
});

test('结构体：D3D11_BOX 是六个 32 位无符号数，次序是左、上、前、右、下、后；D3D11_TEXTURE2D_DESC 的字段次序', () => {
  const fields = (name: string): string[] => Object.values(koffi.type(name).members ?? {}).map(m => `${m.name} @${m.offset} ${m.type.primitive}`);
  assert.deepEqual(fields('D3D11_BOX'), ['left @0 UInt32', 'top @4 UInt32', 'front @8 UInt32', 'right @12 UInt32', 'bottom @16 UInt32', 'back @20 UInt32']);
  assert.deepEqual(fields('D3D11_TEXTURE2D_DESC').map(f => f.split(' ')[0]), [
    'Width', 'Height', 'MipLevels', 'ArraySize', 'Format', 'SampleCount', 'SampleQuality', 'Usage', 'BindFlags', 'CPUAccessFlags', 'MiscFlags',
  ]);
});

test('虚表：用到的方法在各接口里的序号', () => {
  const at = (iface: string, method: string): number => (METHODS[iface] ?? []).indexOf(method);
  assert.deepEqual({
    srvGetResource: at('ID3D11ShaderResourceView', 'GetResource'),
    textureGetDesc: at('ID3D11Texture2D', 'GetDesc'),
    map: at('ID3D11DeviceContext', 'Map'), unmap: at('ID3D11DeviceContext', 'Unmap'),
    end: at('ID3D11DeviceContext', 'End'), getData: at('ID3D11DeviceContext', 'GetData'),
    copyRegion: at('ID3D11DeviceContext', 'CopySubresourceRegion'), copyResource: at('ID3D11DeviceContext', 'CopyResource'),
    flush: at('ID3D11DeviceContext', 'Flush'),
    createTexture: at('ID3D11Device1', 'CreateTexture2D'), createQuery: at('ID3D11Device1', 'CreateQuery'), openShared: at('ID3D11Device1', 'OpenSharedResource1'),
    enumAdapter: at('IDXGIFactory4', 'EnumAdapterByLuid'),
  }, {
    srvGetResource: 7, textureGetDesc: 10, map: 14, unmap: 15, end: 28, getData: 29, copyRegion: 46, copyResource: 47, flush: 111,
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

test('读回：认得的格式各自用哪种格式的纹理读、通道是什么次序', () => {
  assert.deepEqual(READ_FORMATS, {
    27: [28, 'rgba'], 28: [28, 'rgba'], 29: [29, 'rgba'],
    87: [87, 'bgra'], 90: [87, 'bgra'], 91: [91, 'bgra'],
  });
});

test('读回：格式号和 Windows SDK 头文件里的名字对得上', t => {
  const text = sdkHeader('shared/dxgiformat.h');
  if (text === null) {
    t.skip('这台机器没装 Windows SDK');
    return;
  }
  const value = (name: string): number => Number(new RegExp(`\\b${name}\\s*=\\s*(\\d+)`).exec(text)?.[1]);
  assert.deepEqual([
    value('DXGI_FORMAT_R8G8B8A8_TYPELESS'), value('DXGI_FORMAT_R8G8B8A8_UNORM'), value('DXGI_FORMAT_R8G8B8A8_UNORM_SRGB'),
    value('DXGI_FORMAT_B8G8R8A8_UNORM'), value('DXGI_FORMAT_B8G8R8A8_TYPELESS'), value('DXGI_FORMAT_B8G8R8A8_UNORM_SRGB'),
  ], [27, 28, 29, 87, 90, 91]);
});

// ---------- VR 运行时(src/xr/native/)里的同一套声明 ----------

const source = (file: string): string => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const body = (text: string): string => text.replace(/^import[\s\S]*?;\n/gm, '');
// 源码里的结构体定义和带调用约定的声明
const decls = (text: string): string[] => [...text.matchAll(/struct\('\w+', \{[\s\S]*?\}\);|'[^'\n]*__stdcall[^'\n]*'/g)].map(m => m[0]);

test('VR 运行时：vtables.ts 和这里的一字不差，com.ts 除导入外一样，device.ts 的结构体、声明和读回的格式一样', () => {
  assert.equal(source('../src/xr/native/vtables.ts'), source('../components/_shared/d3d/vtables.ts'));
  assert.equal(body(source('../src/xr/native/com.ts')), body(source('../components/_shared/d3d/com.ts')));
  const mine = decls(source('../src/xr/native/device.ts'));
  assert.ok(mine.length >= 15, `只找到 ${mine.length} 条`);
  assert.deepEqual(mine, decls(source('../components/_shared/d3d/device.ts')));
  assert.deepEqual(XR_READ_FORMATS, READ_FORMATS);
});
