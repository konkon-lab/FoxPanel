// openvr_api.dll 的入口：检测 SteamVR 是否正在运行、以悬浮窗口应用身份初始化并取各接口的函数表、结束。

import { loadLib } from '../../native/ffi.ts';
import { ENTRY_PROTOS, INTERFACES, type TableName, type Tables } from './protos.ts';
import { APP_BACKGROUND, APP_OVERLAY } from './structs.ts';
import { FnTable, type Table } from './table.ts';

let dllPath = '';
// openvr_api.dll 的位置(程序目录的 vendor/openvr)；连接前设好
export function useOpenVrDll(file: string): void {
  dllPath = file;
}

// openvr_api.dll 的入口函数
interface Entry {
  installed(): boolean;
  init(err: number[], type: number, info: null): unknown;
  shutdown(): void;
  getInterface(name: string, err: number[]): unknown;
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
    getInterface: lib.func(ENTRY_PROTOS.VR_GetGenericInterface) as Entry['getInterface'],
  };
  return entry;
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

// 以悬浮窗口应用身份连接 SteamVR，按 names 的次序取各接口的函数表；失败抛出带错误码的 Error，取函数表失败时结束已经做完的初始化
export function openTables<K extends TableName>(names: readonly K[]): Pick<Tables, K> {
  const { init, shutdown, getInterface } = api();
  const err = [0];
  init(err, APP_OVERLAY, null);
  if (err[0] !== 0) throw new Error(`SteamVR 初始化失败 ${err[0]}`);
  try {
    const tables: Partial<Record<TableName, Table<string>>> = {};
    for (const name of names) {
      const { version, methods, protos }: Spec = INTERFACES[name];
      const e = [0];
      const p = getInterface(`FnTable:${version}`, e);
      if (e[0] !== 0 || !p) throw new Error(`无法获取 ${version}(${e[0]})`);
      tables[name] = new FnTable(p, methods, protos);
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
