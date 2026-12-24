// 遥测组件的主进程部分(独立进程)：发送启动、运行环境和心跳事件，用于统计在线、活跃和留存；诊断上报由设置 diagnostics 控制(diagnostics.ts)。
// 是否发送由 state.ts 的 whyOff 判断；状态经 ctx.state 发布给主窗口部分。发送失败的启动、运行环境和心跳事件不保留、不补发。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { toggleSetting } from '../../_shared/settings.ts';
import { errorText } from '../../_shared/util.ts';
import { postBeat, startBeats } from './beat.ts';
import { deviceId, randomDevice, readMachineGuid } from './device.ts';
import { reportDiagnostics } from './diagnostics.ts';
import { ENDPOINT } from './endpoint.ts';
import { environment, headsetModel } from './environment.ts';
import { whyOff, type TelemetryState } from './state.ts';

const DEVICE_KEY = 'device';            // 组件数据里的键：读不到 MachineGuid 时用的随机设备标识
const DEFAULT_HEARTBEAT_MINUTES = 10;   // 心跳的初始间隔(分钟)，接收端给出间隔之前使用

export interface TelemetryDeps {
  endpoint: string;                                     // 接收地址，空 = 不发送
  env: Readonly<Record<string, string | undefined>>;    // 环境变量
  machineGuid(): Promise<string | null>;                // 本机的 MachineGuid，无法读取时为 null
  post: typeof postBeat;                                // 发送一个事件，接收端未受理时失败
}

export function telemetry(deps: TelemetryDeps): { name: string; apply(ctx: MainContext): void } {
  return {
    name: 'yanuo.telemetry',
    apply(ctx) {
      const source = ctx.diagnostics;
      const session = source.run;
      const enabled = toggleSetting(ctx.config, 'enabled');
      const diagnostics = toggleSetting(ctx.config, 'diagnostics');
      let device = '';
      let heartbeatMinutes = DEFAULT_HEARTBEAT_MINUTES;
      let stop: (() => void) | null = null;          // 停止心跳并取消对显示方的订阅；null = 未在发送
      let unsubscribe: (() => void) | undefined;     // 停止诊断上报
      let failed = false;                            // 本次加载中已记录过发送失败的日志
      const closing = new AbortController();         // 组件卸载时中止未完成的请求

      const state = (): TelemetryState => ({
        device, session, heartbeatMinutes,
        off: whyOff({ endpoint: deps.endpoint, packaged: ctx.app.info.packaged, env: deps.env, enabled }),
      });

      // 设备标识：由 MachineGuid 计算；无法读取时使用组件数据中保存的随机值(不存在时生成并保存)
      const loadDevice = async (): Promise<string> => {
        const guid = await deps.machineGuid();
        if (guid) return deviceId(guid);
        const stored = await ctx.storage.get(DEVICE_KEY);
        if (typeof stored === 'string' && stored) return stored;
        const made = randomDevice();
        await ctx.storage.set(DEVICE_KEY, made);
        return made;
      };

      // 发送启动和运行环境事件并启动心跳；头显首次连接或型号变化时再次发送运行环境。measured = 本次运行开启了诊断
      const begin = (measured: boolean): void => {
        const { runtime, components } = ctx.app.info;
        const beat = { device, session, app: ctx.app.info.version };

        // 发送一个事件，返回回执给出的心跳间隔；发送失败时为 null
        const send = async (name: 'app_start' | 'heartbeat' | 'environment', details: Record<string, unknown>): Promise<number | null> => {
          try {
            return await deps.post(deps.endpoint, beat, name, details, closing.signal);
          } catch (e) {
            if (!failed && !closing.signal.aborted) {
              failed = true;
              ctx.log(`event not sent: ${errorText(e)}`, 'warn');
            }
            return null;
          }
        };

        const pulse = (): void => { void send('heartbeat', { measured }).then(adopt); };
        let cancel = startBeats(pulse, heartbeatMinutes);
        // 采用接收端给出的心跳间隔，重新计时；为 null 时沿用当前间隔。按约定只用于启动和心跳的回执
        function adopt(minutes: number | null): void {
          if (closing.signal.aborted || minutes === null || minutes === heartbeatMinutes) return;
          cancel();
          heartbeatMinutes = minutes;
          cancel = startBeats(pulse, minutes);
          ctx.state.set(state());
        }

        void send('app_start', {
          startupMs: runtime?.startupMs, measured,
          ...(measured ? { loads: components.filter(c => c.active && c.manifest.main).length } : {}),
        }).then(adopt);
        const panels = ctx.relay.use('panels');
        let headset = headsetModel(panels.state);
        const describe = (): void => { void send('environment', environment(runtime?.gpuVendor, headset)); };
        describe();
        const unwatch = panels.watch(value => {
          const next = headsetModel(value);
          if (!next || next === headset) return;
          headset = next;
          describe();
        });
        stop = () => { cancel(); unwatch(); };
      };

      // 获取设备标识后：满足发送条件时开始发送，开启诊断时订阅诊断摘要，经 ctx.state 发布状态。
      // 未开启诊断时清除订阅进度
      const start = async (): Promise<void> => {
        const report = state().off === null && diagnostics;
        if (!report) source.reset();
        const id = await loadDevice();
        if (closing.signal.aborted) return;
        device = id;
        const s = state();
        if (s.off === null) begin(report);
        if (report) {
          unsubscribe = reportDiagnostics(source, deps.endpoint, device, () => ctx.log('diagnostic not sent', 'warn'));
        }
        ctx.log(s.off === null ? 'heartbeat on' : `heartbeat off: ${s.off}`);
        ctx.state.set(s);
      };

      ctx.effect(() => {
        start().catch((e: unknown) => ctx.log(`not started: ${errorText(e)}`, 'error'));
        return () => {
          closing.abort();
          unsubscribe?.();
          stop?.();
          stop = null;
        };
      });
    },
  };
}

export default telemetry({ endpoint: ENDPOINT, env: process.env, machineGuid: readMachineGuid, post: postBeat });
