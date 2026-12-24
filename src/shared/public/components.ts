// 组件看得到的类型：组件的配置、组件管理的列表和改动、组件市场、组合包。

import type { Text } from './base.ts';
import type { ComponentForm, ConfigSection, Manifest, SettingDef } from './manifest.ts';

// 组件：已停用的组件、各组件的设置、开发者模式加载的文件夹、分组树、折叠的分组、改过的显示名、组件市场
export interface ComponentSettings {
  off: string[];
  config: Record<string, Record<string, unknown>>;
  // 选用记录：键 → 选用的组件 id。键是服务名(选用的提供者)、「skin:」(皮肤)、「slot:<插槽名>」(单选插槽的部件)、
  // 「panel:<插槽名>」(几块面板有同名插槽时，部件装入的面板)
  chosen: Record<string, string>;
  dev: string[];
  devMode: boolean;
  groups: GroupItem[];              // 组件树顶层的各项，装着的组件均列在树里；从上到下的次序即组件顺序
  folded: string[];               // 默认折叠的分组 key(u:分组 id)
  names: Record<string, string>;    // 组件 id → 显示名
  market: MarketSettings;
}

// 组件市场：下载组件的仓库、是否执行包里的安装脚本
export interface MarketSettings {
  registry: string;
  scripts: boolean;
}

// 组件包的摘要：package.json 的 foxpanel 字段
export interface MarketSummary {
  id: string;
  form: ComponentForm;      // 组件的形式
  of?: string;              // 部件挂进的插槽名、数据给的服务名
  name: Text;
  description?: Text;
  code: boolean;            // 带代码
  provides?: string[];
  requires?: string[];      // 必需的服务名(可选的不列)
}

// 市场里一个组合包的内容
export interface MarketPack {
  name: Text;
  description?: Text;
  main: string | null;        // 主组件的 id；没有主组件时为 null
  components: MarketSummary[];   // 包里各组件的摘要，顺序同 pack.json
}

// 市场里一个包的内容，取自 package.json 的 foxpanel 字段：组件包是一个组件，组合包是包和包里的各组件
export type MarketContent =
  | { kind: 'component'; component: MarketSummary }
  | { kind: 'pack'; pack: MarketPack };

// 市场列表里的一个组件包或组合包
export interface MarketItem {
  name: string;               // npm 包名
  version: string;            // 要安装的版本：最新版；它不适用于当前程序时是较早的适用版本，没有适用的版本时仍是最新版
  reason: UnusableReason | null;   // version 不能用于当前程序的原因，能用时为 null
  description: string;
  date: string;               // version 的发布时间
  publisher: string;
  downloads: number;          // 最近一个月的下载量
  repository: string;
  content: MarketContent;     // version 的内容
}

// 仓库里的一个版本，reason 是不能用于当前程序的原因，能用时为 null
export interface MarketVersion {
  version: string;
  reason: UnusableReason | null;
}

// 不能安装一个版本的原因：包里 id 为 ids 的组件已由别的来源安装(duplicate)；不能用于当前程序(unusable)；
// 发布不满一天(fresh)，until 是可以安装的时间(ISO)，仓库没有给出发布时间时为 null
export type MarketBlock =
  | { kind: 'duplicate'; ids: string[] }
  | { kind: 'unusable'; reason: UnusableReason }
  | { kind: 'fresh'; until: string | null };

// 一个组件包或组合包的详情
export type MarketPackage = {
  name: string;
  version: string;            // 当前查看的版本；没有指定时优先取适用于当前程序的
  versions: MarketVersion[];  // 发布满一天、没有弃用的各版本，新的在前
  license: string;
  readme: string;
} & (
  // 不能安装 version 的原因，能安装时为 null；version 的内容，没有合格的 foxpanel 字段时为 null
  | { blocked: null; content: MarketContent }
  | { blocked: MarketBlock; content: MarketContent | null }
);

// 组件项目中 npm 包的变更：安装(或更换版本)、卸载
export type NpmOp = { op: 'add'; name: string; version: string } | { op: 'remove'; name: string };

// 分组：items 是成员，顺序即组件树里的顺序；成员是组件或分组，分组最多套 GROUP_DEPTH 层(src/shared/groups.ts)
export interface ComponentGroup {
  id: string;
  name: string;
  items: GroupItem[];
}

// 分组树里的一项：组件 id，或一个分组
export type GroupItem = string | ComponentGroup;

// 组件管理里的一行
export interface ComponentRow {
  id: string;
  form: ComponentForm;                      // 形式(界面上作为类别显示)：由清单字段决定
  of?: string;                              // 部件挂进的插槽名、数据给的服务名
  label?: Text;                             // 该插槽或该类数据的名称(由开放此扩展点的组件命名)；未命名时缺省
  single?: string;                          // 同类里只用一个的组件(皮肤、单选插槽的部件)：它在选用记录里的键
  name: Text;
  version: string;
  author: string;
  license: string;
  description?: Text;
  icon?: string;                            // fox:// 地址
  folder: string;
  active: boolean;                          // 已启用：处于开启状态，必需的服务齐备，服务的版本均在清单写的范围内；皮肤和单选插槽的部件还须为选用的组件
  on: boolean;                              // 开关
  code: boolean;                            // 带代码：清单里写了任一代码入口(page、media、panel.page、window、main)，或包里有 Lua 脚本
  dev: boolean;                             // 开发者模式从文件夹加载的
  npm?: string;                             // 从 npm 装的：包名
  pack?: string;                            // 属于组合包：包的标识(PackInfo.name)
  settings: SettingDef[];
  sections: ConfigSection[];                 // 设置的分节
  config: Record<string, unknown>;          // 已补默认值
  secrets: Record<string, boolean>;         // secret 是否已设置
  secretHints: Record<string, string>;      // secret 的预览(前 4 位和后 2 位)；没设时为空
  error?: string;                           // 主进程组件加载出错
  contributes: Record<string, unknown>;     // 清单里给服务的数据：服务名 → 数据，由提供那个服务的组件校验；没有时为空对象
  repository?: string;
  bugs?: string;
  // 提供的每个服务(清单 provides)：serving = 本组件正在提供它(只用一个的服务是它生效的提供者，全部提供者都用的服务是它在用)；
  // rivals = 在用的别的提供者有几个(有而没有一个 serving 时要用户选用)
  provides: { name: string; serving: boolean; rivals: number }[];
  // 面板的每个插槽(清单 panel.slots)：key = 选用记录里的键；owner = 挂进该插槽的部件所装入的面板的组件 id，不装入任何面板时为 null
  slots: { name: string; key: string; owner: string | null }[];
  requires: { name: string; id: string | null; on: boolean }[];    // 要用的服务：提供它的组件和它是否在用
  mismatches: ServiceMismatch[];            // 开着而因服务版本不符未加载的组件：版本不符的每个服务一条；其他组件为空
  picks: { name: string; id: string | null; on: boolean }[];       // 选用的组件(清单的 provider 设置项)：服务名、选中的组件(没选时为 null)和它是否在用
}

// 组件要用的一个服务版本不符：生效的提供者提供的版本不在组件清单写的范围内
export interface ServiceMismatch {
  service: string;           // 服务名
  provider: string;          // 生效的提供者的组件 id
  reason: MismatchReason;
  range: string;             // 组件接受的版本范围
  optional: boolean;         // 服务是可选的：没有提供者时组件能加载
  // 可改用的提供者：装着的(停用的也算)、版本在范围内的另一个组件，和它提供的版本；没有时为 null
  other: { id: string; version: string } | null;
}

// 服务版本不符的原因：提供者没有声明版本(unversioned)；version 是提供的版本，比范围低(old)，needs 是范围里最低的版本；其余不在范围内的(new)
export type MismatchReason =
  | { kind: 'unversioned' }
  | { kind: 'old'; version: string; needs: string }
  | { kind: 'new'; version: string };

// 一个包不能使用的原因：没有写明适用的程序版本(missing)；当前程序太旧(appOld)，needs 是最低需要的程序版本；
// 当前程序太新(appNew)，range 是适用的范围；内容有误(invalid)，errors 每项一句
export type UnusableReason =
  | { kind: 'missing' }
  | { kind: 'appOld'; needs: string }
  | { kind: 'appNew'; range: string }
  | { kind: 'invalid'; errors: string[] };

// 不能使用的一个包：单个组件或组合包
export interface UnusablePackage {
  name: Text;                // 清单里的名称；无法读取时是包名、文件夹名或 zip 的文件名
  version: string | null;    // 清单里的版本；无法读取时为 null
  ids: string[];             // 包里各组件的 id(组合包是全部成员)，无法读取的不在里面
  reason: UnusableReason;
}

// 装着而不能使用的一个包
export interface UnusableInstalled extends UnusablePackage {
  folder: string;
  dev: boolean;              // 开发者模式从文件夹加载的
  npm?: string;              // 从 npm 装的：包名
}

// 组件进程：无主进程组件 / 运行中 / 退出后等待重启 / 连续崩溃已停下
export type HostStatus = 'idle' | 'running' | 'restarting' | 'crashed';

// 已安装的一个组合包
export interface PackInfo {
  name: string;             // 包的标识：npm 包名；从文件夹读的包是它 package.json 里的包名，没有时是文件夹名
  title: Text;              // pack.json 的 name
  description?: Text;
  version: string;
  license?: string;
  main: string | null;      // 主组件的 id；没有主组件时为 null
  ids: string[];            // 包里装着的组件的 id，顺序同 pack.json
  lead: string;             // 领头的组件 id：主组件，没有主组件时是 ids 的第一个
}

export interface ComponentList {
  rows: ComponentRow[];
  packs: PackInfo[];
  unusable: UnusableInstalled[];
  host: HostStatus;
}

// 选定 zip 后的预览：用户确认后安装
export type ComponentPreview =
  | { ok: true; manifest: Manifest; code: boolean; replaces: string | null }   // replaces = 已装的旧版本
  | { ok: false; cancelled: true }
  | { ok: false; error: string }
  | { ok: false; unusable: UnusablePackage };

export type ComponentResult = { ok: true } | { ok: false; error: string };

// 安装组件的结果：包不能使用时给出该包和原因，其他失败给出错误文字
export type InstallResult = ComponentResult | { ok: false; unusable: UnusablePackage };

// 主窗口对组件的改动
export type ComponentPatch =
  | { kind: 'on'; id: string; on: boolean }
  | { kind: 'configs'; id: string; values: Record<string, unknown> }   // 保存一项或几项设置
  | { kind: 'choose'; key: string; id: string }                   // 选用一个组件并启用它：key 为选用记录中的键；id 为空串 = 移除这个键的记录
  | { kind: 'devMode'; on: boolean }
  | { kind: 'market'; market: MarketSettings }
  | { kind: 'groups'; groups: GroupItem[] }                       // 分组树整个换掉
  | { kind: 'fold'; key: string; folded: boolean }
  | { kind: 'name'; id: string; name: string }                    // 空字符串 = 用清单里的名字
  | { kind: 'none'; key: string };                               // 该类均不启用：key 为皮肤、单选插槽在选用记录中的键
