// D3D11(koffi 调 COM 虚表)：在头显所在显卡上创建设备；把共享纹理复制到常驻纹理；把一张纹理里的一块区域复制进读回用纹理并映射进内存。
// 复制和读回都不阻塞：提交后通过事件查询轮询 GPU 是否完成(帧循环不能阻塞等待)。读回的像素留在映射的原生内存里，不复制进 JS。

import koffi from 'koffi';
import type { PixelOrder } from '../../shared/xr-codes.ts';
import { check, Com, deviceLost, guid, IUNKNOWN_METHODS, QUERY_INTERFACE, RELEASE, releaseCom } from '../../native/com.ts';
import { loadLib, struct } from '../../native/ffi.ts';
import {
  ID3D11Device1_METHODS, ID3D11DeviceContext_METHODS, ID3D11ShaderResourceView_METHODS, ID3D11Texture2D_METHODS, IDXGIFactory4_METHODS,
} from '../../native/vtables.ts';

struct('D3D11_TEXTURE2D_DESC', {
  Width: 'uint32', Height: 'uint32', MipLevels: 'uint32', ArraySize: 'uint32', Format: 'uint32',
  SampleCount: 'uint32', SampleQuality: 'uint32', Usage: 'uint32', BindFlags: 'uint32', CPUAccessFlags: 'uint32', MiscFlags: 'uint32',
});
struct('D3D11_QUERY_DESC', { Query: 'uint32', MiscFlags: 'uint32' });
struct('D3D11_MAPPED_SUBRESOURCE', { pData: 'void *', RowPitch: 'uint32', DepthPitch: 'uint32' });
struct('D3D11_SUBRESOURCE_DATA', { pSysMem: 'void *', SysMemPitch: 'uint32', SysMemSlicePitch: 'uint32' });
struct('D3D11_BOX', { left: 'uint32', top: 'uint32', front: 'uint32', right: 'uint32', bottom: 'uint32', back: 'uint32' });

// 用到的接口 ID
const IID = {
  factory4: guid('1bc6ea02-ef36-464f-bf0c-21ca39e5168a'),    // IDXGIFactory4
  adapter: guid('2411e7e1-12ac-4ccf-bd14-9798e8534dc0'),     // IDXGIAdapter
  device1: guid('a04bfb29-08ef-43d6-a49c-a9bdbdcbe686'),     // ID3D11Device1
  texture2d: guid('6f15aaf2-d208-4e89-9ab4-489535d34f9c'),   // ID3D11Texture2D
};

// Windows SDK 头文件里的常量
const FORMAT_B8G8R8A8_UNORM = 87;    // DXGI_FORMAT
const BIND_SHADER_RESOURCE = 0x8;    // D3D11_BIND_FLAG
const CREATE_BGRA_SUPPORT = 0x20;    // D3D11_CREATE_DEVICE_FLAG
const DRIVER_UNKNOWN = 0;            // D3D_DRIVER_TYPE：指定了显卡时用
const DRIVER_HARDWARE = 1;           // D3D_DRIVER_TYPE：默认显卡
const SDK_VERSION = 7;               // D3D11_SDK_VERSION
const QUERY_EVENT = 0;               // D3D11_QUERY：之前提交的命令都执行完时为真
const GETDATA_DONOTFLUSH = 0x1;      // D3D11_ASYNC_GETDATA_FLAG：查询时不刷新命令缓冲
const USAGE_STAGING = 3;             // D3D11_USAGE：能读回内存的纹理
const CPU_ACCESS_READ = 0x20000;     // D3D11_CPU_ACCESS_FLAG
const MAP_READ = 1;                  // D3D11_MAP
const MAP_DO_NOT_WAIT = 0x100000;    // D3D11_MAP_FLAG：GPU 还没做完时 Map 不等，返回 WAS_STILL_DRAWING
const WAS_STILL_DRAWING = 0x887a000a; // DXGI_ERROR_WAS_STILL_DRAWING：GPU 还没做完
const PIXEL_BYTES = 4;               // 能读回的格式一个像素的字节数

// 能读回的纹理格式(DXGI_FORMAT) → 读回用的纹理的格式和通道次序。27 R8G8B8A8_TYPELESS、28 R8G8B8A8_UNORM、29 R8G8B8A8_UNORM_SRGB、
// 87 B8G8R8A8_UNORM、90 B8G8R8A8_TYPELESS、91 B8G8R8A8_UNORM_SRGB；都是每像素 4 字节
export const READ_FORMATS: Readonly<Record<number, readonly [format: number, order: PixelOrder]>> = {
  27: [28, 'rgba'], 28: [28, 'rgba'], 29: [29, 'rgba'], 87: [87, 'bgra'], 90: [87, 'bgra'], 91: [91, 'bgra'],
};

const CREATE_TEXTURE = 'int __stdcall CreateTexture2D(void *self, const D3D11_TEXTURE2D_DESC *desc, void *init, _Out_ void **tex)';
const COPY_RESOURCE = 'void __stdcall CopyResource(void *self, void *dst, void *src)';
const COPY_REGION = 'void __stdcall CopySubresourceRegion(void *self, void *dst, uint32 dstSub, uint32 dstX, uint32 dstY, uint32 dstZ, void *src, uint32 srcSub, const D3D11_BOX *box)';
const END = 'void __stdcall End(void *self, void *q)';
const FLUSH = 'void __stdcall Flush(void *self)';
const MAP = 'int __stdcall Map(void *self, void *res, uint32 sub, uint32 type, uint32 flags, _Out_ D3D11_MAPPED_SUBRESOURCE *out)';
const UNMAP = 'void __stdcall Unmap(void *self, void *res, uint32 sub)';
const GET_RESOURCE = 'void __stdcall SrvGetResource(void *self, _Out_ void **resource)';
const GET_DESC = 'void __stdcall Texture2DGetDesc(void *self, _Out_ D3D11_TEXTURE2D_DESC *desc)';

type DeviceMethod = typeof ID3D11Device1_METHODS[number];
type ContextMethod = typeof ID3D11DeviceContext_METHODS[number];
type FactoryMethod = typeof IDXGIFactory4_METHODS[number];

// 一张纹理的尺寸(像素)、格式(DXGI_FORMAT)、每像素的采样数
export interface TextureInfo {
  width: number;
  height: number;
  format: number;
  samples: number;
}

// 纹理里的一块区域(像素)：左、上含，右、下不含
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// 映射着的读回用纹理：address 处自上而下逐行，每行占 pitch 字节，共 bytes 字节
export interface MappedTexture {
  address: bigint;
  pitch: number;
  bytes: number;
}

// LUID 对应的显卡(IDXGIAdapter)；找不到时为 null
function adapterByLuid(luid: bigint): unknown {
  const out: unknown[] = [null];
  check(loadLib('dxgi.dll').func('int __stdcall CreateDXGIFactory1(const GUID *riid, _Out_ void **factory)')(IID.factory4, out), 'CreateDXGIFactory1');
  const factory = new Com<FactoryMethod>(out[0], IDXGIFactory4_METHODS);
  const adapter: unknown[] = [null];
  const hr = factory.call('EnumAdapterByLuid', 'int __stdcall EnumAdapterByLuid(void *self, LUID luid, const GUID *riid, _Out_ void **adapter)',
    { LowPart: Number(luid & 0xffffffffn), HighPart: Number(BigInt.asIntN(32, luid >> 32n)) }, IID.adapter, adapter);
  factory.call('Release', RELEASE);
  return Number(hr) >= 0 ? adapter[0] : null;
}

let closeFn: ((h: bigint) => boolean) | null = null;

export class D3D {
  private readonly device: Com<DeviceMethod>;
  private readonly ctx: Com<ContextMethod>;
  private readonly flag = Buffer.alloc(4);   // GetData 写结果的地方(内容不读)

  // luid：头显所在显卡(IVRSystem::GetOutputDevice)，0 = 默认显卡。失败时释放已获取的对象并抛出异常
  constructor(luid: bigint) {
    const create = loadLib('d3d11.dll').func('int __stdcall D3D11CreateDevice(void *adapter, int type, void *soft, uint32 flags, void *levels, uint32 n, uint32 sdk, _Out_ void **dev, _Out_ int *level, _Out_ void **ctx)');
    const adapter = luid !== 0n ? adapterByLuid(luid) : null;
    const dev: unknown[] = [null];
    const ctx: unknown[] = [null];
    const created: unknown = create(adapter, adapter ? DRIVER_UNKNOWN : DRIVER_HARDWARE, null, CREATE_BGRA_SUPPORT, null, 0, SDK_VERSION, dev, [0], ctx);
    releaseCom(adapter);
    check(created, 'D3D11CreateDevice');

    // OpenSharedResource1 位于 ID3D11Device1
    const base = new Com(dev[0], ID3D11Device1_METHODS);
    const dev1: unknown[] = [null];
    const queried = base.call('QueryInterface', QUERY_INTERFACE, IID.device1, dev1);
    base.call('Release', RELEASE);
    if (Number(queried) < 0) releaseCom(ctx[0]);
    check(queried, 'QueryInterface(ID3D11Device1)');
    this.device = new Com(dev1[0], ID3D11Device1_METHODS);
    this.ctx = new Com(ctx[0], ID3D11DeviceContext_METHODS);
  }

  // GPU 进度查询(每个悬浮窗口一个)
  createQuery(): unknown {
    const q: unknown[] = [null];
    check(this.device.call('CreateQuery', 'int __stdcall CreateQuery(void *self, const D3D11_QUERY_DESC *desc, _Out_ void **q)',
      { Query: QUERY_EVENT, MiscFlags: 0 }, q), 'CreateQuery');
    return q[0];
  }

  // 常驻的 width×height BGRA 纹理(SteamVR 从此处读取画面)
  createTexture(width: number, height: number): unknown {
    const out: unknown[] = [null];
    check(this.device.call('CreateTexture2D', CREATE_TEXTURE, {
      Width: width, Height: height, MipLevels: 1, ArraySize: 1, Format: FORMAT_B8G8R8A8_UNORM,
      SampleCount: 1, SampleQuality: 0, Usage: 0, BindFlags: BIND_SHADER_RESOURCE, CPUAccessFlags: 0, MiscFlags: 0,
    }, null, out), 'CreateTexture2D');
    return out[0];
  }

  // 打开共享纹理(NT HANDLE)，提交整张复制到 dst 并在 query 上标记；返回打开的源纹理(GPU 完成后释放)
  beginCopy(handle: bigint, dst: unknown, query: unknown): unknown {
    const src: unknown[] = [null];
    check(this.device.call('OpenSharedResource1', 'int __stdcall OpenSharedResource1(void *self, uint64 handle, const GUID *riid, _Out_ void **res)',
      handle, IID.texture2d, src), 'OpenSharedResource1');
    this.ctx.call('CopyResource', COPY_RESOURCE, dst, src[0]);
    this.ctx.call('End', END, query);
    this.ctx.call('Flush', FLUSH);
    return src[0];
  }

  // query 之前提交的 GPU 命令是否均已完成(不等待)；设备丢失时抛出 GpuLost，其他失败视为未完成
  done(query: unknown): boolean {
    const hr = this.ctx.call('GetData', 'int __stdcall GetData(void *self, void *q, void *data, uint32 size, uint32 flags)',
      query, this.flag, this.flag.length, GETDATA_DONOTFLUSH);
    if (deviceLost(hr)) check(hr, 'GetData');
    return Number(hr) === 0;
  }

  // 释放纹理、查询等 COM 对象；空指针时忽略
  release(obj: unknown): void {
    releaseCom(obj);
  }

  // 释放设备上下文和设备(断开 SteamVR 时)
  dispose(): void {
    this.ctx.call('Release', RELEASE);
    this.device.call('Release', RELEASE);
  }

  // 关掉宿主复制进来的 NT 句柄
  closeHandle(handle: bigint): void {
    closeFn ??= loadLib('kernel32.dll').func('bool __stdcall CloseHandle(uint64 h)') as (h: bigint) => boolean;
    closeFn(handle);
  }

  // 设备的指针(ID3D11Device1)，供需要在该设备上创建资源的原生接口使用
  get devicePointer(): unknown {
    return this.device.ptr;
  }

  // 着色器资源视图(ID3D11ShaderResourceView)背后的二维纹理；返回的纹理由调用方释放
  textureOf(view: unknown): unknown {
    const resource: unknown[] = [null];
    new Com(view, ID3D11ShaderResourceView_METHODS).call('GetResource', GET_RESOURCE, resource);
    if (!resource[0]) throw new Error('GetResource 没有给出资源');
    const texture: unknown[] = [null];
    const queried = new Com(resource[0], IUNKNOWN_METHODS).call('QueryInterface', QUERY_INTERFACE, IID.texture2d, texture);
    releaseCom(resource[0]);
    check(queried, 'QueryInterface(ID3D11Texture2D)');
    return texture[0];
  }

  // 一张二维纹理的尺寸、格式、采样数
  describe(texture: unknown): TextureInfo {
    const desc: { Width?: number; Height?: number; Format?: number; SampleCount?: number } = {};
    new Com(texture, ID3D11Texture2D_METHODS).call('GetDesc', GET_DESC, desc);
    return { width: desc.Width ?? 0, height: desc.Height ?? 0, format: desc.Format ?? 0, samples: desc.SampleCount ?? 0 };
  }

  // 两个 COM 对象的指针相同
  same(a: unknown, b: unknown): boolean {
    return koffi.address(a) === koffi.address(b);
  }

  // 格式为 format 的纹理读回时用的格式和通道次序；不在 READ_FORMATS 里时为 null
  readFormat(format: number): { format: number; order: PixelOrder } | null {
    const target = READ_FORMATS[format];
    return target ? { format: target[0], order: target[1] } : null;
  }

  // 显存里的 width×height 纹理，格式为 format(可以是无类型的)：存放从别的纹理复制来的一块，显存之间的复制不经过系统内存
  createSnapshot(width: number, height: number, format: number): unknown {
    const out: unknown[] = [null];
    check(this.device.call('CreateTexture2D', CREATE_TEXTURE, {
      Width: width, Height: height, MipLevels: 1, ArraySize: 1, Format: format,
      SampleCount: 1, SampleQuality: 0, Usage: 0, BindFlags: BIND_SHADER_RESOURCE, CPUAccessFlags: 0, MiscFlags: 0,
    }, null, out), 'CreateTexture2D');
    return out[0];
  }

  // 能映射进内存的 width×height 读回用纹理
  createStaging(width: number, height: number, format: number): unknown {
    const out: unknown[] = [null];
    check(this.device.call('CreateTexture2D', CREATE_TEXTURE, {
      Width: width, Height: height, MipLevels: 1, ArraySize: 1, Format: format,
      SampleCount: 1, SampleQuality: 0, Usage: USAGE_STAGING, BindFlags: 0, CPUAccessFlags: CPU_ACCESS_READ, MiscFlags: 0,
    }, null, out), 'CreateTexture2D');
    return out[0];
  }

  // 排一条复制命令：src 里 box 这块区域复制到 dst 的左上角。两张纹理的格式须属同一组，box 须在 src 里、不大于 dst；不提交
  copyBox(dst: unknown, src: unknown, box: Box): void {
    const { left, top, right, bottom } = box;
    this.ctx.call('CopySubresourceRegion', COPY_REGION, dst, 0, 0, 0, 0, src, 0, { left, top, front: 0, right, bottom, back: 1 });
  }

  // 在 query 上标记并提交排着的命令；done(query) 为真时此前的命令均已完成
  submit(query: unknown): void {
    this.ctx.call('End', END, query);
    this.ctx.call('Flush', FLUSH);
  }

  // 映射读回用纹理(不等待)，像素留在原生内存里；GPU 尚未完成时为 null。用完调 unmap
  map(staging: unknown): MappedTexture | null {
    const mapped: { pData?: unknown; RowPitch?: number } = {};
    const hr = this.ctx.call('Map', MAP, staging, 0, MAP_READ, MAP_DO_NOT_WAIT, mapped);
    if (Number(hr) >>> 0 === WAS_STILL_DRAWING) return null;
    check(hr, 'Map');
    const pitch = mapped.RowPitch ?? 0;
    if (!mapped.pData || pitch <= 0) {
      this.unmap(staging);
      throw new Error(`Map 返回的行距 ${pitch} 无效`);
    }
    return { address: koffi.address(mapped.pData), pitch, bytes: pitch * this.describe(staging).height };
  }

  unmap(staging: unknown): void {
    this.ctx.call('Unmap', UNMAP, staging, 0);
  }

  // 设备已被移除或重置时抛出 GpuLost
  alive(): void {
    check(this.device.call('GetDeviceRemovedReason', 'int __stdcall GetDeviceRemovedReason(void *self)'), 'GetDeviceRemovedReason');
  }

  // 显存里一张 width×height、格式为 format 的纹理，内容是 pixels(自上而下逐行，每行 width×4 字节，按该格式在内存里的通道次序)。
  // 仅供模拟模式使用：充当眼睛的镜像纹理
  createFilled(width: number, height: number, format: number, pixels: Uint8Array): unknown {
    if (pixels.length !== width * height * PIXEL_BYTES) throw new Error(`像素 ${pixels.length} 字节，不是 ${width}×${height} 的纹理`);
    const out: unknown[] = [null];
    const init = koffi.as({ pSysMem: pixels, SysMemPitch: width * PIXEL_BYTES, SysMemSlicePitch: 0 }, 'D3D11_SUBRESOURCE_DATA *');
    check(this.device.call('CreateTexture2D', CREATE_TEXTURE, {
      Width: width, Height: height, MipLevels: 1, ArraySize: 1, Format: format,
      SampleCount: 1, SampleQuality: 0, Usage: 0, BindFlags: BIND_SHADER_RESOURCE, CPUAccessFlags: 0, MiscFlags: 0,
    }, init, out), 'CreateTexture2D');
    return out[0];
  }

  // 把一张 width×height 的 BGRA 纹理读回内存：每行 width×4 字节，从上到下。仅供模拟模式使用：等待 GPU 执行完先前提交的命令后返回
  readback(texture: unknown, width: number, height: number): Uint8Array {
    const staging = this.createStaging(width, height, FORMAT_B8G8R8A8_UNORM);
    try {
      this.ctx.call('CopyResource', COPY_RESOURCE, staging, texture);
      const mapped: { pData?: unknown; RowPitch?: number } = {};
      check(this.ctx.call('Map', MAP, staging, 0, MAP_READ, 0, mapped), 'Map');
      try {
        const row = width * PIXEL_BYTES;
        const pitch = mapped.RowPitch ?? 0;
        if (!mapped.pData || pitch < row) throw new Error(`Map 返回的行距 ${pitch} 无效`);
        const line = koffi.array('uint8', row, 'Typed');
        const out = new Uint8Array(row * height);
        for (let y = 0; y < height; y++) out.set(koffi.decode(mapped.pData, y * pitch, line) as Uint8Array, y * row);
        return out;
      } finally {
        this.unmap(staging);
      }
    } finally {
      releaseCom(staging);
    }
  }
}
