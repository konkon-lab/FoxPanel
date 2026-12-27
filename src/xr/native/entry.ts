// openvr_api.dll 的入口：检测 SteamVR 是否正在运行、以悬浮窗口应用身份初始化并取各接口的函数表、结束。

import { loadLib } from '../../native/ffi.ts';
import { ENTRY_PROTOS, INTERFACES, type TableName, type Tables } from './protos.ts';
import { APP_BACKGROUND, APP_OVERLAY, INIT_INTERFACE_NOT_FOUND, OPENVR_VERSION } from './structs.ts';
import { FnTable, type Table } from './table.ts';

let dllPath = '';
// openvr_api.dll 的位置(程序目录的 vendor/openvr)；连接前设好
export function useOpenVrDll(file: string): void {
  dllPath = file;
}

// openvr_api.dll 的入口函数
interface Entry {
  installed(): boolean;
  init(err: number[], type: number, info: null): number;
  shutdown(): void;
  validVersion(name: string): boolean;
  getInterface(name: string, err: number[]): unknown;
  errorSymbol(code: number): string | null;
  errorDescription(code: number): string | null;
}
let entry: Entry | null = null;
// 入口函数在首次用到时绑定
function api(): Entry {
  if (entry) return entry;
  const lib = loadLib(dllPath);
  entry = {
    installed: lib.func(ENTRY_PROTOS.VR_IsRuntimeInstalled) as Entry['installed'],
    init: lib.func(ENTRY_PROTOS.VR_InitInternal2) as Entry['init'],
    shutdown: lib.func(ENTRY_PROTOS.VR_ShutdownInternal) as Entry['shutdown'],
    validVersion: lib.func(ENTRY_PROTOS.VR_IsInterfaceVersionValid) as Entry['validVersion'],
    getInterface: lib.func(ENTRY_PROTOS.VR_GetGenericInterface) as Entry['getInterface'],
    errorSymbol: lib.func(ENTRY_PROTOS.VR_GetVRInitErrorAsSymbol) as Entry['errorSymbol'],
    errorDescription: lib.func(ENTRY_PROTOS.VR_GetVRInitErrorAsEnglishDescription) as Entry['errorDescription'],
  };
  return entry;
}

// 初始化错误保留错误码，优先附加名称，无名称时使用英文说明。
function initError(code: number): string {
  const { errorSymbol, errorDescription } = api();
  const detail = errorSymbol(code)?.trim() || errorDescription(code)?.trim();
  return detail ? `${code} (${detail})` : String(code);
}

// 装了 SteamVR 且 vrserver 正在运行(以后台应用类型尝试初始化，不会启动 SteamVR)
export function runtimeRunning(): boolean {
  const { installed, init, shutdown } = api();
  const err = [0];
  if (installed()) init(err, APP_BACKGROUND, null);
  else err[0] = -1;
  if (err[0] !== 0) return false;
  shutdown();
  return true;
}

// 获取接口函数表所需的三项信息
interface Spec {
  version: string;
  methods: readonly string[];
  protos: Readonly<Record<string, string>>;
}

// 以悬浮窗口应用身份连接 SteamVR。初始化成功后校验系统接口并按顺序取表，期间失败时释放连接。
export function openTables<K extends TableName>(names: readonly K[]): Pick<Tables, K> {
  const { init, shutdown, validVersion, getInterface } = api();
  const err: [number] = [0];
  init(err, APP_OVERLAY, null);
  if (err[0] !== 0) throw new Error(`SteamVR 初始化失败 ${initError(err[0])}`);
  try {
    const system = INTERFACES.system.version;
    if (!validVersion(system)) throw new Error(`SteamVR 不支持接口 ${system}，错误 ${initError(INIT_INTERFACE_NOT_FOUND)}`);
    const tables: Partial<Record<TableName, Table<string>>> = {};
    for (const name of names) {
      const { version, methods, protos }: Spec = INTERFACES[name];
      const e: [number] = [0];
      const p = getInterface(`FnTable:${version}`, e);
      if (e[0] !== 0 || !p) throw new Error(`无法获取 ${version}，错误 ${initError(e[0] || INIT_INTERFACE_NOT_FOUND)}`);
      const table = new FnTable(p, methods, protos);
      tables[name] = table;
      // VR_InitInternal2 不声明 SDK 版本。SteamVR 据此版本决定是否绘制原生背板。
      if (name === 'system') {
        const setVersion = table.fn<[number, number, number], number>('SetSDKVersion');
        const code = setVersion(...OPENVR_VERSION);
        if (code !== 0) throw new Error(`SteamVR 设置 OpenVR SDK 版本失败 ${initError(code)}`);
      }
    }
    return tables as Pick<Tables, K>;
  } catch (e) {
    shutdown();
    throw e;
  }
}

// 结束 openTables 做的初始化
export function closeOpenVr(): void {
  api().shutdown();
}
