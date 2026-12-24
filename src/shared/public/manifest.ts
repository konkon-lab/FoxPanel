// 组件看得到的类型：组件清单 component.json 校验后的样子、设置项的声明。

import type { Text } from './base.ts';

export type SettingValue = string | number | boolean;

export interface SettingBase {
  key: string;
  label: Text;                                  // 名字(meta.description)
  description?: Text;                           // 名字下面的一行说明(meta.hint)
  visible?: Record<string, SettingValue[]>;     // 这些设置等于这些值时才显示
  expose?: true;                                // 此项供清单 requires 中声明了本组件所提供服务的主进程组件读取(meta.expose)
}

// 下拉、分段按钮的一个选项
export interface SettingOption {
  value: string;
  label: Text;   // 名字(meta.description)，未填写时为 value
  sub?: Text;    // 名字旁的小字(meta.sub)，仅下拉的选项可填写
}

// 下拉的选项另外取自一个 list 设置的各行：value / label / sub 为该表格中的列，sub 列显示为选项旁的小字
export interface OptionsFrom {
  setting: string;
  value: string;
  label: string;
  sub?: string;
}

export type SettingDef =
  | SettingBase & { type: 'toggle'; default: boolean }
  | SettingBase & {
    type: 'select'; default: string; options: SettingOption[];
    custom?: boolean;             // 也能直接输入选项以外的值
    radio?: boolean;              // role: radio，画成分段按钮
    optionsFrom?: OptionsFrom;
  }
  | SettingBase & { type: 'number'; default: number; min?: number; max?: number; step?: number; slider?: false }   // 数字框
  | SettingBase & { type: 'number'; default: number; min: number; max: number; step?: number; slider: true }       // role: slider，画成滑块
  | SettingBase & { type: 'text'; default: string }
  | SettingBase & { type: 'list'; default: Record<string, string>[]; fields: { key: string; label: Text }[] }   // 多行表格，每行几个文字字段
  | SettingBase & { type: 'tags'; item: 'number' | 'string'; default: (number | string)[]; min?: number; max?: number }   // 数字或文字的列表
  | SettingBase & { type: 'audioOutput' | 'audioInput'; default: '' }                                          // 音频设备 deviceId，空 = 系统默认
  | SettingBase & { type: 'directory'; default: string }                                                     // 数据文件夹里的一个文件夹(相对路径，/ 分隔)
  | SettingBase & { type: 'provider'; service: string; default: '' }   // 选用一个提供 service 这个服务的组件：值为另一个已安装组件的 id，空 = 未选择
  | SettingBase & { type: 'secret'; share?: string };   // share：同名的 secret 几个组件共用一份

// 一节设置：title 没有时第一节叫「基础设置」
export interface ConfigSection {
  title?: Text;
  keys: string[];
}

// 组件的形式，界面上当类别显示，由清单写了哪些字段定：面板、挂进插槽的部件、皮肤、只给某个服务数据的、主窗口页面、服务
export const COMPONENT_FORMS = ['panel', 'part', 'skin', 'data', 'window', 'service'] as const;
export type ComponentForm = typeof COMPONENT_FORMS[number];

// 组件的形式；of 是部件挂进的插槽名、数据给的服务名
export interface ComponentShape {
  form: ComponentForm;
  of?: string;
}

// 面板第一次出现时附着在哪：固定于空间、附着于头显、附着于左手、附着于右手
export const PANEL_ANCHORS = ['world', 'head', 'left', 'right'] as const;
export type PanelAnchor = typeof PANEL_ANCHORS[number];

// 面板第一次出现的位置：正前方、前下方、右前方
export const PANEL_SPAWNS = ['front', 'low', 'side'] as const;
export type PanelSpawn = typeof PANEL_SPAWNS[number];

// 面板的纹理倍数：纹理像素 = 页面像素 × 倍数
export const PANEL_SCALES = [1, 1.5, 2] as const;
export type PanelScale = typeof PANEL_SCALES[number];

// 切成几块显示的面板里一块所跟随的设备：头显、左手、右手
export const PIECE_ANCHORS = ['head', 'left', 'right'] as const;
export type PieceAnchor = typeof PIECE_ANCHORS[number];

// 切成几块显示的面板的一块：显示方将页面切分为若干块，各块跟随一个设备，正面朝向眼睛
export interface PanelPiece {
  rect: [number, number, number, number];   // 页面上的范围：左、上、宽、高(CSS 像素)
  anchor: PieceAnchor;                      // 跟随的设备
  at: [number, number, number];             // 中心在该设备坐标系中的位置(米；X 向右、Y 向上、Z 向后)
  meters: number;                           // 宽度(米)：页面是清单里的宽度时的，页面修改自身宽度时等比变化
}

// 组件提供的一块面板(清单的 panel 字段，已补默认值)
export interface PanelDecl {
  page: string;               // 根组件入口(ES 模块)，组件包内的相对路径
  width: number;              // 页面宽高(CSS 像素)
  height: number;
  scale: PanelScale;          // 纹理倍数
  fps: number;                // 帧率上限
  meters: number;             // 默认宽度(米)
  minMeters: number;          // 用户能缩放到的宽度范围(米)
  maxMeters: number;
  anchor: PanelAnchor;
  spawn: PanelSpawn;
  glance: boolean;            // 附着在手上时只在正面朝向眼睛时显示
  keep: boolean;              // 收起后页面不关
  sound: boolean;            // 页面出声(按键音)
  focusable: boolean;         // 桌面窗口可以取得键盘焦点；为假的窗口点它不改变桌面的前台，始终在别的窗口上面、不能最小化
  slots: string[];            // 根组件有哪些插槽(名字)
  single: string[];           // slots 里只放一个部件的那些插槽(清单里写 { "single": true })
  names: Record<string, Text>;   // 起了名字的插槽：插槽名 → 名字(界面上当挂进它的部件的类别)
  pieces: PanelPiece[];       // 页面切成的各块：声明了的面板不在平常显示的面板里，何时显示由显示方定；未声明时为空数组
}

// 提供的一个服务：version 是服务接口的版本，与组件的版本无关；未写时没有声明版本
export interface Offer {
  version?: string;
}

// 对一个服务的依赖：默认为必需，没有提供者时组件不加载；optional 表示没有提供者也能工作；
// every 表示这个组件使用该远程服务的全部提供者，这个服务名因此不需选用；
// version 是接受的服务版本范围，生效的提供者的版本不在范围内或没有声明版本时组件不加载，可选的服务同样如此；不与 every 同时声明
export interface Need {
  optional?: true;
  every?: true;
  version?: string;
}

export interface Manifest {
  id: string;
  name: Text;
  version: string;
  author: string;
  license: string;
  description?: Text;
  repository?: string;                            // 存储库地址(http / https)
  bugs?: string;                                  // 问题反馈地址(http / https)
  page?: string;                                  // 面板页面里的代码的入口(ES 模块)，组件包内的相对路径
  media?: string;                                 // 媒体页面入口：运行于隐藏的媒体页面中(播放声音、使用麦克风)
  panel?: PanelDecl;                              // 提供的面板；写了它的组件形式为面板
  window?: string;                                // 主窗口入口：登记页面、给主窗口提供服务、往插槽放内容
  main?: string;                                  // 主进程入口
  process?: string;                               // main 运行的进程：own = 独立进程；其他名称 = 填写同一名称的组件共用一个进程；未填写 = 运行于公共进程
  icon?: string;                                  // 图标(svg)，组件包内的相对路径
  slot?: string;                                  // 部件：挂进面板清单 panel.slots 里这个名字的插槽，要有 page 或 data
  data?: string;                                  // 没有页面代码的部件的数据(JSON)，组件包内的相对路径；由 renderer 这个服务来画
  renderer?: string;                              // 画 data 的服务名(清单 requires 里必需的)
  skin?: string;                                  // 皮肤 css，组件包内的相对路径
  contributes: Record<string, unknown>;           // 给服务的数据：服务名 → 数据(格式由提供那个服务的组件校验)；服务名要写在 requires 里；未写时为空对象
  accepts?: Record<string, Text>;                 // 别的组件在 contributes 里给本组件提供的服务的数据叫什么：服务名 → 名字(界面上当那些组件的类别)
  settings: SettingDef[];                         // config 里的全部设置项
  sections: ConfigSection[];                      // 设置的分节
  enabled: boolean;                               // 安装后默认启用；false 表示默认停用，需在组件页启用
  provides: Record<string, Offer>;                // 提供的服务：服务名 → 接口的版本；布局组件写的是给语言组件依赖的布局名；未写时为空对象
  requires: Record<string, Need>;                 // 用到的服务：服务名 → 是否必需、接受的版本；声明后方可访问该远程服务；未写时为空对象
}
