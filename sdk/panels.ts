// 显示方的约定：远程服务 panels，由显示方实现。
// 显示方：把面板页面显示出来并处理交互的主进程组件。每块面板是否打开、位置、附着对象、宽度、是否锁定均由显示方管理，存在它自己的组件数据里。
// 选项、同时显示的上限、两个快捷位指向哪块面板是显示方自己的设置(在组件页改)，状态里照设置给出。
// 面板进目录时(显示方第一次见到它，或者它的组件关掉后又打开)算打开；如需隐藏某块面板，请停用其组件

import type { Text } from '../src/shared/public/base.ts';
import type { PanelAnchor } from '../src/shared/public/manifest.ts';

// 一块面板在显示方那里的状态
export interface PanelView {
  id: string;                      // 面板 id(等于组件 id)
  name: Text;
  icon?: string;                   // 图标地址(svg)
  // 打开着；被总开关收起着的也算。面板用自己的收起按钮(ctx.panel.hide)收起后是 false，通过总开关显示面板时(toggleAll)一并恢复
  open: boolean;
  // 这一刻在显示：打开着、没被总开关收起、显示方连着、没超过同时显示的上限；附着在头显或手上的还要那个设备在，
  // 抬手才显示的还要正面朝向眼睛；留在空间里的面板显示时须放到面前的(见 DisplayOptions.recenter)，还要头显的位置可用
  visible: boolean;
  pinned: boolean;                 // 常显：总开关不收起它
  locked: boolean;                 // 锁定：不能抓、不能缩放，点击照常
  // 附着在哪：world = 留在空间里，head = 跟着头显，left / right = 跟着左手 / 右手的手柄。面板第一次出现时取清单的值，
  // 清单写附着在手上的一开始锁着
  anchor: PanelAnchor;
  glance: boolean;                 // 抬手才显示：附着在手上时只在正面朝向眼睛时显示；附着在别处时不起作用
  meters: number;                  // 宽度(米)，在 minMeters 和 maxMeters 之间：页面是清单里的宽度时的，页面改了自己的宽度的，显示出来的等比变
  minMeters: number;               // 能缩放到的宽度范围(米)，清单里声明的
  maxMeters: number;
  quick: 0 | 1 | 2;                // 显示方的设置里指向它的快捷位，0 = 没有
  error?: string;                  // 出错停用的原因；出错的面板算关着(open 为 false)，再打开、总开关显示面板、显示方重新连上时重试
}

// 显示方的选项
export interface DisplayOptions {
  blockInput: boolean;             // 指着或抓着面板时挡住游戏按键
  grabDelay: 0 | 0.15 | 0.4;       // 抓取延迟(秒)：握把按住这么久面板才跟手；附着在手上的面板固定 0.4 秒
  stretch: boolean;                // 双手缩放
  snap: boolean;                   // 松手时吸正
  // 面板由不显示变成显示时(总开关恢复、快捷位键、打开、重连后重建都算)的摆放：不动 / 只拉回不在面前的 / 每次重排；
  // 仅作用于留在空间中的面板，附着在头显或手上的不受影响
  recenter: 'never' | 'away' | 'always';
}

export interface PanelsState {
  headset?: string;                // 显示方连接的头显型号
  display: Text;                   // 显示方的名字
  connected: boolean;              // 显示方连上了；没连上时面板都不在显示，布局照常能改
  stowed: boolean;                 // 有面板被总开关收起着：toggleAll 会恢复它们
  locked: boolean;                 // 全局锁：所有面板都不能抓、不能缩放
  limit: number;                   // 同时显示的上限(块)；打开着的面板多过它时快捷位指向的面板优先占用名额，其余的只显示目录里靠前的
  options: DisplayOptions;
  panels: PanelView[];             // 面板目录里的每一块，按组件顺序
  controller: ControllerKind | null;   // 已连接手柄的种类；未连接、没有手柄或显示方不区分种类时为 null
  // 手柄输入期间为手柄输入面板(清单声明了 panel.pieces)的 id；未进入手柄输入、显示方没有手柄输入时为 null。
  // 手柄输入面板不在 panels 中
  pad: string | null;
}

// 手柄的种类：touch = Meta(Oculus) Touch 和按键布局相同的 PICO 手柄，index = Valve Index，vive = HTC Vive，other = 其他
export type ControllerKind = 'touch' | 'index' | 'vive' | 'other';

// 一块面板能改的项
export type PanelPatch = Partial<Pick<PanelView, 'pinned' | 'locked' | 'meters' | 'anchor' | 'glance'>>;

// 参数不对、目录里没有这块面板的调用不做任何事；结果都从状态里看
export interface PanelsCalls {
  // 打开或关掉一块面板，不动别的。有面板被总开关收起着时打开的这一块单独显示；显示着的已到上限时打不开(快捷位指向的面板除外)。
  // 关闭后保留位置和大小；已关闭的面板在总开关显示面板时一并恢复
  open(id: string, on: boolean): void;
  // 总开关：有面板藏着 → 全部显示；否则把打开着的非常显面板整组收起；两样都没有时不做任何事(出错停用的面板重试)。
  // 隐藏状态 = 存在被总开关收起的面板(状态里的 stowed)，或者目录里有关着的面板(用自己的收起按钮、快捷位键、open(id, false) 关掉的；
  // 有没有快捷位指向它都算)。
  // 全部显示 = 恢复被收起的那一组，关着的面板都打开，出错停用的重试；打开着的多过上限时照上限的规则显示：
  // 快捷位指向的面板占着位置，其余的只显示目录里靠前的。
  // 出错停用的面板(没被关掉、只是带着 error 停用着)不算藏着，别的面板显示着时照样整组收起
  toggleAll(): void;
  // 到面前：打开这块面板并按清单的 spawn 重新放到面前；不写 id = 显示着的面板都重新放。附着在头显或手上的面板位置不动
  summon(id?: string): void;
  // 回到清单的默认值：附着在哪、抬手才显示、宽度照清单，位置回到默认(留在空间里的按清单的 spawn 放到面前，附着的回到那个设备的默认位置)，
  // 锁定照清单的附着对象(在手上的锁着，别的不锁)；常显不动
  reset(id: string): void;
  // 改一块面板，只改给了的项。meters 夹在这块面板的 minMeters 和 maxMeters 之间；设为常显的面板被总开关收起着时显示出来。
  // anchor 变了时位置回到新附着对象的默认位置(world 是放到面前)；变成 left / right 时抬手才显示、锁着，宽度超过 0.3 米的缩到 0.3 米
  // (不小于 minMeters)——同一次调用中指定的 glance、locked、meters 按指定值生效
  set(id: string, patch: PanelPatch): void;
  lockAll(on: boolean): void;      // 全局锁
  bindings(): void;                // 在桌面上打开显示方的手柄按键绑定界面；未连接或显示方没有该界面时不执行任何操作
}

declare module '../src/shared/public/services.ts' {
  interface RemoteMap {
    panels: { state: PanelsState; calls: PanelsCalls };
  }
}
