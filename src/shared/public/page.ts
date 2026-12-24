// 组件看得到的类型：面板页面、媒体页面、画布页面里组件的 ctx。

import type { Context } from 'cordis';
import type { Locale, LogLevel, Text } from './base.ts';
import type { BusService, ReadStateService, RelayService, StorageService } from './services.ts';

// 组件自己的元素：面板的根组件拿到整个页面的根元素，部件拿到所在插槽里属于自己的子元素。
// 插槽是根组件页面里带 data-slot 的元素，名字写在清单的 panel.slots 里；清单 slot 写了这个名字的部件组件
// 由宿主挂进去(panel.slots 里写了 single 的插槽只挂选用的那一个)。带 data-region 的元素是给弹层盖的区域
export interface SlotService {
  readonly el: HTMLElement;
  // 在 el 里渲染，返回卸载函数(调用 render 返回的清理函数并清空 el)；放在 ctx.effect 里，组件卸载时自动调用：
  // ctx.effect(() => ctx.slot.mount(el => { ...; return () => {...} }))
  mount(render: (el: HTMLElement) => (() => void) | void): () => void;
  // 报这个部件想要的大小(CSS 像素，只写要的那一项；null = 不要求)。根组件可在 ctx.panel.parts 中读取，是否采纳及如何排布由根组件决定；
  // 不占插槽的组件(服务的页面部分、根组件)调了不起作用
  prefer(size: PartSize | null): void;
}

// 部件想要的大小(CSS 像素)
export interface PartSize {
  width?: number;
  height?: number;
}

export interface OverlayOptions {
  cover?: string;        // 盖住根组件里 data-region 为这个名字的元素；不写则盖住整个页面
  dismiss?: boolean;     // 点空白处关闭，默认 true
}

// 弹层：在根组件之上；返回关闭函数
export interface OverlayService {
  open(render: (el: HTMLElement, close: () => void) => (() => void) | void, options?: OverlayOptions): () => void;
}

export interface I18nService {
  readonly locale: Locale;   // 界面语言(响应式)
  text(t: Text): string;     // 按界面语言取文案
}

// 面板里的一个部件：挂在根组件插槽里的组件和它的元素
export interface PanelPart {
  readonly id: string;
  readonly slot: string;     // 它挂进的插槽名；宿主给它的元素带类名 fox-part 和 fox-<插槽名>
  readonly name: string;     // 按界面语言取好的名字(响应式)
  readonly icon?: string;    // 图标地址(svg)
  readonly el: HTMLElement;  // 宿主放进插槽元素里的那个元素；根组件可以改它的 hidden(比如只显示选中的侧栏页)
  readonly preferred: PartSize | null;   // 这个部件报的想要的大小(响应式)；没报是 null
}

// 面板页面里组件的 ctx.panel：这一页是哪块面板、外观、显示状态、各插槽里的部件
export interface PanelPageService {
  readonly id: string;                           // 面板 id
  readonly width: number;                        // 页面宽高(CSS 像素，响应式)：清单里的，或 resize 改成的
  readonly height: number;
  // 改这一页的宽高(CSS 像素；不写的那一项用清单里的值，都不写 = 回到清单的宽高)。宿主取整并夹在面板宽高的范围里，
  // 纹理像素超过上限的不改；改成后 width / height 跟着变，显示方把面板的宽度(米)按页面宽度等比缩放。
  // 页面重载后宽高照旧，页面关掉再开时回到清单里的值
  resize(width?: number, height?: number): void;
  readonly dark: boolean;                        // 深色(响应式)
  setDark(on: boolean): void;                    // 全部面板一起变
  // 显示方让这一页画着(响应式)；false 时页面不出帧。留在空间里的面板等于正被显示；附着在头显或手上的面板该显示而
  // 设备不在、没抬手时也是 true(这一刻在不在显示看远程服务 panels 的 PanelView.visible)
  readonly visible: boolean;
  readonly preview: boolean;                     // 显示在普通窗口里
  // 页面切成几块分别显示(清单声明了 panel.pieces)。遮盖整页的弹层会被各块切开，内容不完整：
  // 服务组件在别的组件的面板上打开这类弹层之前查看它，为真时不打开，需要的提示由这块面板自己显示
  readonly pieced: boolean;
  parts(slot: string): readonly PanelPart[];     // 这个插槽里的部件，按组件顺序；根组件用它画页签、判断缺件
  // 指定该插槽当前使用的部件(组件 id；null = 不指定)。本页的组件均可指定，以最后一次指定为准；显示哪个由根组件决定
  // (输入法组件的页面部分按当前语言指定键区 layout 使用的布局)
  select(slot: string, id: string | null): void;
  selected(slot: string): string | null;         // 该插槽当前指定的部件(响应式)；未指定时为 null
  // 请求显示方收起该面板(关闭并保留位置和大小)；没有显示方时无效。通过总开关显示面板时一并恢复
  hide(): void;
  // 显示方给这块面板的消息(显示方的 feed.input({ kind: 'signal', data }))：内容由显示方和面板约定，宿主只限大小，
  // 收到的值按外部输入收窄。返回取消函数
  onSignal(fn: (data: unknown) => void): () => void;
}

// 宿主给的各项；组件提供的服务由各约定的文件并入，要在插件的 inject 里声明。
// 媒体页面里的组件(清单写了 media 入口的)只有 id、config、storage、bus、log、relay
export interface PageServices {
  id: string;                // 本组件 id
  panel: PanelPageService;
  slot: SlotService;
  overlay: OverlayService;   // 宿主的全局服务，要 inject
  i18n: I18nService;         // 宿主的全局服务，要 inject
  storage: StorageService;
  bus: BusService;
  config: Record<string, unknown>;   // 设置(已补默认值，不含 secret)
  log(text: string, level?: LogLevel): void;   // 写进运行日志；级别默认 info
  relay: RelayService;       // 只有 use；名字要在本组件清单的 requires 里
  state: ReadStateService;   // 本组件主进程部分发布的状态
}

export type PageContext = Context & PageServices;

// 画布页面里的组件：这一页只跑开它的组件包里的一个入口。slot 的 el 是整页的根元素(透明底，铺满页面)，prefer 不起作用；
// 没有 panel、overlay，也没有别的组件在面板页面里提供的服务；和自己的主进程部分经 ctx.bus 的「组件 id/…」频道往来
export type CanvasContext = Context & Pick<PageServices, 'id' | 'config' | 'storage' | 'bus' | 'log' | 'relay' | 'slot' | 'i18n'>;
