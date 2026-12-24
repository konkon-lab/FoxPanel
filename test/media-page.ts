// 测试用的媒体页面：在其中加载组件的媒体页部分，总线和日志由测试读写，Audio 为模拟实现
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { loadPage } from './component-context.ts';
import { withGlobals } from './page-globals.ts';

// 假的 Audio：记录地址、播放设备和是否正在播放；播放完毕和无法播放由测试以 end、fail 触发
export class FakeAudio {
  readonly url: string;
  sink = '';
  playing = false;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly refused: () => boolean;

  constructor(url: string, refused: () => boolean) {
    this.url = url;
    this.refused = refused;
  }

  setSinkId(id: string): Promise<void> {
    this.sink = id;
    return Promise.resolve();
  }

  play(): Promise<void> {
    if (this.refused()) return Promise.reject(new Error('NotAllowedError'));
    this.playing = true;
    return Promise.resolve();
  }

  pause(): void { this.playing = false; }

  end(): void {
    this.playing = false;
    this.onended?.();
  }

  fail(): void {
    this.playing = false;
    this.onerror?.();
  }

  // 地址对应的内容和类型；地址已释放时为 null
  async content(): Promise<[bytes: number[], mime: string] | null> {
    const blob = resolveObjectURL(this.url);
    return blob ? [[...new Uint8Array(await blob.arrayBuffer())], blob.type] : null;
  }
}

export interface MediaPage {
  audios: FakeAudio[];                             // 组件创建的各个 Audio，按先后
  readonly playing: FakeAudio[];                   // 其中正在播放的
  refuse: boolean;                                 // 为真时 play() 被拒绝
  sent: [channel: string, data: unknown][];        // 组件往总线发的
  logs: string[];                                  // 组件的日志，info 以外的级别写在前面
  deliver(channel: string, data: unknown): void;   // 从总线送来一条消息；组件未监听该频道时测试失败
  unload(): Promise<void>;
}

// 加载组件的媒体页部分，测试结束时卸载；globals 是 Audio 以外要替换的全局对象
export async function mountMedia(
  t: TestContext, plugin: { apply(ctx: PageContext): unknown }, { config = {}, globals = {} }: { config?: Record<string, unknown>; globals?: Record<string, unknown> } = {},
): Promise<MediaPage> {
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const page = {
    audios: [] as FakeAudio[],
    get playing() { return page.audios.filter(a => a.playing); },
    refuse: false,
    sent: [] as [string, unknown][],
    logs: [] as string[],
    deliver(channel: string, data: unknown): void {
      const heard = listeners.get(channel);
      if (!heard?.size) assert.fail(`组件未监听 ${channel}`);
      for (const fn of [...heard]) fn(data);
    },
  };
  class PageAudio extends FakeAudio {
    constructor(url: string) {
      super(url, () => page.refuse);
      page.audios.push(this);
    }
  }
  const { unload } = await withGlobals(t, { Audio: PageAudio, ...globals }, () => loadPage(t, plugin, {
    config,
    bus: {
      on: (channel, fn) => {
        const heard = listeners.get(channel) ?? new Set();
        listeners.set(channel, heard.add(fn));
        return () => { heard.delete(fn); };
      },
      send: (channel, data) => { page.sent.push([channel, data]); },
    },
    log: (text, level = 'info') => { page.logs.push(level === 'info' ? text : `${level} ${text}`); },
  }));
  return Object.assign(page, { unload });
}
