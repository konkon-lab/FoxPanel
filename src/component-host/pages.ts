// 组件的 ctx.panels 和 ctx.canvas(组件进程一侧)：面板目录、本进程开着的面板页面和画布页面、宿主交来的帧。

import { canvasId, type FromProcess, type ToProcess } from '../shared/host-protocol.ts';
import type { CanvasHostService, PanelFeed, PanelFrame, PanelInfo, PanelPageState, PanelsHostService } from '../shared/public/main.ts';
import { errorText } from '../shared/util.ts';
import type { Link } from './link.ts';
import type { Owned } from './owned.ts';

// 本进程开着的一页(面板页面或画布页面)：开它的组件、组件登记的回调、宿主发来的大小和状态
interface FeedEntry {
  owner: string;
  frame: ((f: PanelFrame) => void) | null;
  drop: ((seq: number) => void) | null;
  size: ((width: number, height: number) => void) | null;
  state: ((state: PanelPageState, detail?: string) => void) | null;
  width: number;
  height: number;
  now: PanelPageState;
}

// 宿主发来的关于一页的消息
type PageMessage = Extract<ToProcess, { t: 'pnFrame' | 'pnDrop' | 'pnSize' | 'pnState' }>;

export interface PagesPart {
  panelsFor(comp: string, owner: Owned): PanelsHostService;   // 一个组件的 ctx.panels；owner 记录卸载时需释放的资源
  canvasFor(comp: string, owner: Owned): CanvasHostService;   // 一个组件的 ctx.canvas
  listed(list: readonly PanelInfo[]): void;                   // 宿主发来的面板目录，告诉登记了的回调
  receive(m: PageMessage): void;                              // 宿主发来的一帧、已释放的帧、大小、状态
}

// closeHandle 关闭本进程的一个句柄；原生库无法加载时抛出，句柄已失效时不抛出
export function pagesPart({ post, guard, logError }: Link, closeHandle: (handle: bigint) => unknown): PagesPart {
  let panelList: readonly PanelInfo[] = [];   // 宿主推来的面板目录
  const panelListeners = new Set<{ id: string; fn: (list: readonly PanelInfo[]) => void }>();   // 面板目录变化时调用的回调，id 为登记该回调的组件
  // 开着的页面：按「开它的组件、页面 id」记(组件 id 里没有换行)；同一组件重复打开同一页面时，宿主的消息均送达后打开的把手
  const feeds = new Map<string, FeedEntry>();
  const feedKey = (component: string, id: string): string => `${component}\n${id}`;
  let closeError = '';   // 上一次关闭句柄失败的原因
  let repaints = 0;      // 最近一次重画请求的编号：各页共用，页面关闭后重新打开时编号仍递增

  // 一帧没有组件收(没登记帧回调，或页面已经关了)：关闭复制到本进程的句柄(handle，十进制)，关闭完成或失败后调用 release 告诉宿主这一帧用完了。
  // 关闭失败时记录一行日志，同一错误仅记录一次
  function dropFrame(handle: string, release: () => void): void {
    try {
      closeHandle(BigInt(handle));
    } catch (e) {
      const text = errorText(e);
      if (text !== closeError) logError('', 'panel frame', e);
      closeError = text;
    }
    release();
  }

  // 组件 comp 开一页：发 first(pnOpen 或 pnCanvas)，给出这一页的把手和 send(仅在该页面仍由此把手持有时发送的消息)；
  // id 是页面 id(面板 id 或画布页面的 id)。组件已卸载时不打开(重新加载的组件打开的页面不受影响)，把手不起作用
  function openFeed(comp: string, id: string, owner: Owned, first: FromProcess): { feed: PanelFeed; send(m: FromProcess): void } {
    const key = feedKey(comp, id);
    const s: FeedEntry = { owner: comp, frame: null, drop: null, size: null, state: null, width: 0, height: 0, now: 'loading' };
    if (!owner.released) {
      feeds.set(key, s);
      post(first);
    }
    // 仅在该页面仍由此把手持有时发送
    const mine = (m: FromProcess): void => { if (feeds.get(key) === s) post(m); };
    // 关掉：linger = 页面留在宿主那里(组件停用时)
    const close = (linger: boolean): void => {
      if (feeds.get(key) !== s) return;
      feeds.delete(key);
      post({ t: 'pnClose', component: comp, id, linger });
    };
    // 组件卸载时释放；主动关闭后从占用资源中移除此项
    const held = owner.hold(() => close(true));
    const feed: PanelFeed = {
      id,
      get width() { return s.width; },
      get height() { return s.height; },
      get state() { return s.now; },
      onFrame: fn => { s.frame = fn; },
      onDrop: fn => { s.drop = fn; },
      onSize: fn => { s.size = fn; },
      onState: fn => { s.state = fn; },
      release: seq => mine({ t: 'pnRelease', component: comp, id, seq }),
      input: event => mine({ t: 'pnInput', component: comp, id, event }),
      setPainting: on => mine({ t: 'pnPaint', component: comp, id, on: on === true }),
      setFrameRate: fps => mine({ t: 'pnFps', component: comp, id, fps }),
      close: () => {
        close(false);
        held.forget();
      },
    };
    return { feed, send: mine };
  }

  return {
    // 面板目录，开面板页面(是否允许打开由宿主根据其是否为生效的显示方决定)
    panelsFor: (comp, owner) => ({
      get list() { return panelList; },
      watch(fn) {
        const mine = { id: comp, fn };
        panelListeners.add(mine);
        return owner.add(() => panelListeners.delete(mine));
      },
      open(target, mode = 'frames') {
        const id = String(target);
        return openFeed(comp, id, owner, { t: 'pnOpen', component: comp, id, mode }).feed;
      },
    }),
    // 开本组件自己的画布页面(入口和宽高、纹理倍数、帧率是否有效由宿主校验)
    canvasFor: (comp, owner) => ({
      open(target, options) {
        const entry = String(target);
        const { width, height, scale, fps } = options;
        const id = canvasId(comp, entry);
        const { feed, send } = openFeed(comp, id, owner, { t: 'pnCanvas', component: comp, entry, width, height, scale, fps });
        // 保留把手原有成员(宽高、状态为取值函数)，并增加调整宽高、请求重画的方法
        return Object.assign(feed, {
          resize: (w: number, h: number): void => send({ t: 'pnResize', component: comp, id, width: w, height: h }),
          repaint: (): number => {
            const request = ++repaints;
            send({ t: 'pnRepaint', component: comp, id, request });
            return request;
          },
        });
      },
    }),
    listed(list) {
      panelList = list;
      for (const l of [...panelListeners]) guard(l.id, 'panel list', () => l.fn(list));
    },
    receive(m) {
      const feed = feeds.get(feedKey(m.component, m.id));
      switch (m.t) {
        case 'pnFrame': {
          const fn = feed?.frame;
          if (!feed || !fn) return dropFrame(m.handle, () => post({ t: 'pnRelease', component: m.component, id: m.id, seq: m.seq }));
          return guard(feed.owner, 'panel frame', () => fn({ seq: m.seq, handle: BigInt(m.handle), width: m.width, height: m.height }));
        }
        case 'pnDrop': {
          const fn = feed?.drop;
          if (feed && fn) guard(feed.owner, 'panel frame', () => fn(m.seq));
          return;
        }
        case 'pnSize': {
          if (!feed) return;
          feed.width = m.width;
          feed.height = m.height;
          const fn = feed.size;
          if (fn) guard(feed.owner, 'panel size', () => fn(m.width, m.height));
          return;
        }
        case 'pnState': {
          if (!feed) return;
          feed.now = m.state;
          const fn = feed.state;
          if (fn) guard(feed.owner, 'panel state', () => fn(m.state, m.detail));
          return;
        }
        default: m satisfies never;
      }
    },
  };
}
