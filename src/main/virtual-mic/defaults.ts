// 系统的默认播放设备和默认录音设备：读取各用途的默认端点；将一个端点设为某一用途的默认设备。
// 安装音频驱动时 Windows 会将其端点设为默认设备；keepDefaults 在安装前后各读取一次，被驱动的端点占用的项恢复为安装前的设备。
// 设置默认设备使用 Windows 的 IPolicyConfig(系统的声音设置所用的接口，不在 Windows SDK 的头文件中)。

import { errorText } from '../../shared/util.ts';
import { check, type Com, guid, IUNKNOWN_METHODS } from '../../xr/native/com.ts';
import type { InstallOutcome } from './backend.ts';
import { createObject, endpointId, type Flow, flowCode, interfaceNameOf, METHODS, withEnumerator, withObject } from './endpoints.ts';

// 默认设备的用途(ERole)：0 一般的声音、1 多媒体、2 通信
export const ROLES: readonly number[] = [0, 1, 2];

const FLOWS: readonly Flow[] = ['render', 'capture'];
const E_NOTFOUND = 0x80070490;   // 该方向无任何在用的端点时 GetDefaultAudioEndpoint 的返回值

export const POLICY_IDS = {
  PolicyConfigClient: '870af99c-171d-4f9e-af0d-e63df40c2bc9',   // CLSID_PolicyConfigClient
  IPolicyConfig: 'f8679f50-850a-41cf-9c72-430f290290c8',
} as const;

// IPolicyConfig 的虚表
export const POLICY_METHODS = [...IUNKNOWN_METHODS, 'GetMixFormat', 'GetDeviceFormat', 'ResetDeviceFormat', 'SetDeviceFormat',
  'GetProcessingPeriod', 'SetProcessingPeriod', 'GetShareMode', 'SetShareMode', 'GetPropertyValue', 'SetPropertyValue',
  'SetDefaultEndpoint', 'SetEndpointVisibility'] as const;

const GET_DEFAULT = 'int __stdcall MmGetDefaultAudioEndpoint(void *self, int flow, int role, _Out_ void **device)';
const SET_DEFAULT = 'int __stdcall PolicySetDefaultEndpoint(void *self, const char16_t *id, int role)';

// 一个用途的默认端点
export interface DefaultEndpoint {
  flow: Flow;
  role: number;                   // ROLES 中的一项
  id: string;                     // 端点的 ID
  interfaceName: string | null;   // 所在设备接口的名字
}

// 两个方向、各用途当前的默认端点；某一方向无在用的端点时不含其对应项。调用失败时抛出
export function defaultEndpoints(): DefaultEndpoint[] {
  return withEnumerator(enumerator => {
    const found: DefaultEndpoint[] = [];
    for (const flow of FLOWS) {
      for (const role of ROLES) {
        const out: unknown[] = [null];
        const hr = Number(enumerator.call('GetDefaultAudioEndpoint', GET_DEFAULT, flowCode(flow), role, out)) >>> 0;
        if (hr === E_NOTFOUND) continue;
        check(hr, 'GetDefaultAudioEndpoint');
        if (!out[0]) continue;
        found.push(withObject(out[0], METHODS.IMMDevice, device => ({ flow, role, id: endpointId(device), interfaceName: interfaceNameOf(device) })));
      }
    }
    return found;
  });
}

// 将 ID 为 id 的端点设为用途 role 的默认设备；调用失败时抛出
export function setDefaultEndpoint(id: string, role: number): void {
  const policy = createObject(guid(POLICY_IDS.PolicyConfigClient), guid(POLICY_IDS.IPolicyConfig), 'PolicyConfigClient');
  withObject(policy, POLICY_METHODS, (config: Com<typeof POLICY_METHODS[number]>) => {
    check(config.call('SetDefaultEndpoint', SET_DEFAULT, id, role), 'SetDefaultEndpoint');
  });
}

// 需恢复的各项：after 中由 taken 认定的设备接口占用、而 before 中同一方向同一用途为其他设备的，返回 before 中的对应项
export function restorable(before: readonly DefaultEndpoint[], after: readonly DefaultEndpoint[], taken: (interfaceName: string | null) => boolean): DefaultEndpoint[] {
  return before.filter(was => !taken(was.interfaceName)
    && after.some(now => now.flow === was.flow && now.role === was.role && now.id !== was.id && taken(now.interfaceName)));
}

export interface KeepDefaultsIo {
  read(): DefaultEndpoint[];                           // 当前的默认端点；无法读取时抛出
  set(id: string, role: number): void;                 // 设置默认设备；无法设置时抛出
  taken(interfaceName: string | null): boolean;        // 是否为新安装驱动的设备接口
  wait(ms: number): Promise<void>;
  log(text: string, level?: 'info' | 'warn'): void;
}

const SETTLE_MS = 1000;   // 驱动的端点出现后读取默认设备前的等待时间(毫秒)：系统更换默认设备发生在端点出现之后

// 运行 install；安装完成且端点已出现时，将被新驱动的端点占用的默认设备恢复为安装前的设备。无法读取或无法恢复时仅记录日志，安装的结果不变
export async function keepDefaults(install: () => Promise<InstallOutcome>, io: KeepDefaultsIo): Promise<InstallOutcome> {
  let before: DefaultEndpoint[] | null = null;
  try {
    before = io.read();
  } catch (e) {
    io.log(`cannot read the default audio devices: ${errorText(e)}`, 'warn');
  }
  const outcome = await install();
  if (outcome.kind !== 'done' || outcome.reboot || !before) return outcome;
  await io.wait(SETTLE_MS);
  try {
    const back = restorable(before, io.read(), io.taken);
    for (const was of back) io.set(was.id, was.role);
    if (back.length > 0) io.log(`default audio devices restored after the driver install: ${back.length}`);
  } catch (e) {
    io.log(`cannot restore the default audio devices: ${errorText(e)}`, 'warn');
  }
  return outcome;
}
