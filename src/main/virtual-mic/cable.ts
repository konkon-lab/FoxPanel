// 以 VB-CABLE 为后端的虚拟麦克风：一条虚拟线，写入其播放端点「CABLE Input」的声音，可由其他程序从录音端点「CABLE Output」录得。
// 仅有一支麦克风(编号 0)。核心续写至一条软件线(soft-line.ts)，本文件按节拍将线中的采样送入播放端点的流(render.ts)。
// 线无法得知是否有程序在录音，其他程序也可向同一播放端点播放。端点按驱动写入的设备接口名字识别，不受用户重命名端点影响。
// 设备的情况仅有 running、disabled、playbackoff、reconnecting 四种，系统中不存在该线时不列出；capturing 为 null；不提供重新安装。

import type { VirtualMicDevice, VirtualMicDriver, VirtualMicEndpointState as EndpointState, VirtualMicSetupAction } from '../../shared/public/fox.ts';
import { errorText } from '../../shared/util.ts';
import { openRender, type RenderStream } from './audio-client.ts';
import type { BackendMic, InstallOutcome, MicBackend } from './backend.ts';
import { type AudioEndpoint, describeEndpoint, type Flow, listEndpoints, plainInterfaceName, resetEndpointGain, scanEndpoints } from './endpoints.ts';
import { LineRender } from './render.ts';
import { SoftLine } from './soft-line.ts';

export const CABLE_INTERFACE = 'VB-Audio Virtual Cable';   // 驱动写入的设备接口名字
export const CABLE_NAME = 'CABLE Output';                  // 录音端点默认显示的名字：系统中不存在该线时使用
export const CABLE_PLAYBACK = 'CABLE Input';               // 写入声音所经的播放端点的名称
export const CABLE_DRIVER = { name: 'VB-CABLE', vendor: 'VB-Audio', site: 'https://vb-cable.com', terms: 'donationware' } as const satisfies Omit<VirtualMicDriver, 'included'>;
const SPEAKERS = 1;                                        // 外形为扬声器的播放端点(EndpointFormFactor 的 Speakers)：线的两个播放端点中使用此项
const MIC = 0;                                             // 该线对应的麦克风编号

export interface CableDeps {
  included: boolean;                                   // 程序附带驱动的安装包
  list(flow: Flow): AudioEndpoint[];                   // flow 方向的全部端点；无法查询时抛出
  openStream(): RenderStream | null;                   // 在线的播放端点上打开一条流；无在用的播放端点时为 null，无法打开时抛出
  resetGain(): boolean;                                // 线的录音端点音量恢复为 0 dB 并取消静音；无在用的录音端点时为 false
  install(): Promise<InstallOutcome>;                  // 以管理员身份运行驱动的安装程序并等待其结束
  uninstall(): Promise<InstallOutcome>;                // 以管理员身份运行同一安装程序卸载驱动并等待其结束
}

// 设备接口的名字是否属于该线(移除 Windows 添加的序号后比较)
export const isCableInterface = (name: string | null): boolean => name !== null && plainInterfaceName(name) === CABLE_INTERFACE;

// 是否为该线的端点
export const isCable = (e: AudioEndpoint): boolean => isCableInterface(e.interfaceName);

// 是否为该线用于写入声音的播放端点
export const isCablePlayback = (e: AudioEndpoint): boolean => e.flow === 'render' && isCable(e) && e.formFactor === SPEAKERS;

// 端点的选取顺序：可用、已停用、已拔出、不在系统中
const RANK: Readonly<Record<EndpointState, number>> = { active: 0, disabled: 1, unplugged: 2, notpresent: 3 };

// 若干端点中顺序最靠前的一项；无端点时为 null
function best(list: readonly AudioEndpoint[]): AudioEndpoint | null {
  let found: AudioEndpoint | null = null;
  for (const e of list) if (!found || RANK[e.state] < RANK[found.state]) found = e;
  return found;
}

// 写入声音所经的播放端点、录音端点 → 设备的情况：录音端点不在用时为 disabled，仅播放端点不在用时为 playbackoff，均在用时为 running
export function cableDevice(play: AudioEndpoint | null, record: AudioEndpoint | null): VirtualMicDevice {
  if (record?.state !== 'active') return { kind: 'disabled' };
  return play?.state === 'active' ? { kind: 'running' } : { kind: 'playbackoff', playback: CABLE_PLAYBACK };
}

// 两个方向的端点 → 该线在系统中的情况；系统中不存在该线(无任何端点，或现有端点均不在系统中)时为 null
export function cableMic(render: readonly AudioEndpoint[], capture: readonly AudioEndpoint[]): BackendMic | null {
  const play = best(render.filter(isCablePlayback));
  const record = best(capture.filter(e => e.flow === 'capture' && isCable(e)));
  const states = [play, record].flatMap(e => (e ? [e.state] : []));
  if (!states.some(s => s !== 'notpresent')) return null;
  return {
    index: MIC, name: record?.name ?? CABLE_NAME, device: cableDevice(play, record), driver: '',
    endpoint: record ? { state: record.state, db: record.db, mute: record.mute } : null,
  };
}

// VB-CABLE 的后端。输送声音的流出错时(端点被停用、格式变更)，下一次 scan 将该支报为 reconnecting，核心据此断开；再下一次 scan 正常上报，核心重新连接
export function cableBackend(deps: CableDeps): MicBackend {
  let render: LineRender | null = null;   // 已连接时的线和流
  let broken = false;                     // 流已出错，尚未经 scan 告知核心

  return {
    driver: { ...CABLE_DRIVER, included: deps.included },
    readsCapture: false,
    name: () => CABLE_NAME,
    scan() {
      const mic = cableMic(deps.list('render'), deps.list('capture'));
      const failed = broken;
      broken = false;
      if (!mic) return [];
      return [failed ? { ...mic, device: { kind: 'reconnecting' } } : mic];
    },
    open(index) {
      if (index !== MIC) return null;
      const stream = deps.openStream();
      if (!stream) return null;
      const line = new SoftLine();
      render = new LineRender(line, stream);
      return line;
    },
    close(index) {
      if (index !== MIC) return;
      render?.close();
      render = null;
    },
    service(now) {
      if (!render || broken) return;
      try {
        render.tick(now);
      } catch (e) {
        broken = true;
        throw new Error(`cannot write to the playback endpoint: ${errorText(e)}`);
      }
    },
    resetGain: index => index === MIC && deps.resetGain(),
    // 驱动已安装时安装程序执行的是卸载，此处不提供重新安装
    install: (action: VirtualMicSetupAction) => (action === 'install'
      ? deps.install()
      : Promise.resolve({ kind: 'failed', step: 'unsupported', error: 'reinstalling this driver is not supported', code: 0 })),
    uninstall: () => deps.uninstall(),
  };
}

// 系统中是否存在该线(卸载后系统保留的、不在系统中的端点不计入)
export function cablePresent(list: (flow: Flow) => AudioEndpoint[]): boolean {
  return cableMic(list('render'), list('capture')) !== null;
}

// 在线的播放端点上打开一条流；系统中同时存在多个时使用第一个，其余释放
function openCableStream(): RenderStream | null {
  const opened = scanEndpoints('render', device => {
    const endpoint = describeEndpoint('render', device);
    return endpoint.state === 'active' && isCablePlayback(endpoint) ? openRender(device) : null;
  });
  for (const extra of opened.slice(1)) extra.close();
  return opened[0] ?? null;
}

// 使用系统音频接口的各项依赖
export const cableSystem = {
  list: (flow: Flow): AudioEndpoint[] => listEndpoints(flow, isCableInterface),
  openStream: openCableStream,
  resetGain: (): boolean => resetEndpointGain('capture', isCable),
} satisfies Pick<CableDeps, 'list' | 'openStream' | 'resetGain'>;
