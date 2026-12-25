# 总体结构

FoxPanel 是可拔插的桌面组件平台，Electron 应用：任何组件都能提供自己的面板，键盘和输入法是预装的一块面板。核心做加载器、配置存取、安全边界、特权能力的 API、公共底座，以及 VR 运行时(和 SteamVR 的连接、每帧调度、设备姿态、悬浮层的合成、手柄动作)；面板怎么摆、怎么交互，以及截图翻译、游玩空间这些功能，仍由组件提供。面板、把面板显示进 VR 的显示方、输入法、发送目标、OSC 收发、主窗口的每一页都是组件。本文介绍面板相关概念、核心与组件的分工、组件代码运行于哪些进程和页面、它们之间怎么往来、源码放在哪。

## 面板和显示方

| 概念 | 是什么 | 归谁 |
|---|---|---|
| 面板 | VR 里的一块网页面。组件在清单里写 `panel` 字段就提供一块，一个组件最多一块，面板 id 就是组件 id | 声明归组件；组件在用，面板就在面板目录里 |
| 面板目录 | 在用的组件声明的全部面板(名字、图标、像素尺寸、默认宽度等)，纯数据 | 核心从清单算，推给主进程组件(`ctx.panels.list`) |
| 面板页面 | 核心为一块面板开的页面，地址 `fox://<面板 id>.panel/panel.html`，加载面板页面宿主 | 核心(`src/main/panels.ts`、`src/panel/`) |
| 根组件 | 铺满面板页面的那个组件，入口是清单的 `panel.page` | 组件 |
| 部件 | 挂进根组件插槽(`data-slot`)的组件：清单 `slot` 写了那个插槽名的组件(键盘面板的插槽是 `candidates`、`textfield`、`layout`、`sidepage`、`sidebutton`) | 组件；核心只把名字当插槽名 |
| 显示方 | 把面板页面显示出来并处理交互的主进程组件，提供远程服务 `panels`：各面板是否打开、位置(留在空间里，或附着在头显、手柄上)、宽度、是否锁定均由显示方管理(它的布局，存在它自己的组件数据里)；同时显示几块、快捷位指向哪块面板、手柄上的选项是它自己的设置。同名的提供者里只有一个生效(以选用记录为准；无记录时，唯一在用的提供者生效)，其余处于待命：不开页面、不显示。预装一个：SteamVR | 组件 |
| 面板外观 | 深色 / 浅色，全部面板共用一个开关 | 核心设置 `panels.dark` |

三层开关相互独立：组件开关(核心的 `config.json`) → 面板打开 / 收起(显示方的布局) → 页面在不在、画不画(核心按显示方的要求)。面板进目录时算打开，随显示方的总开关一同显示；如需隐藏某块面板，在组件页停用其组件。程序里没有单独管理面板的界面。

- 核心不主动开面板页面：生效的显示方通过 `ctx.panels.open(面板 id)` 请求核心打开，核心离屏渲染这一页。预装的 SteamVR 组件经 `ctx.xr` 用 VR 运行时：它写「这块悬浮层显示那块面板」，页面的帧由核心直接交给 VR 运行时贴上去，不进组件进程；组件管每块面板留在空间里还是随头显、手柄移动(附着在手上的可以抬手才显示)，把手柄的指点换成页面的鼠标事件，用手柄抓住移动和缩放(见 [SteamVR 悬浮面板](steamvr.md))。
- 页面的生命周期不依附于显示方：显示方的进程退出或它停用时页面停画并保留一段时间，保留期内再次打开时复用原页面，页面里的状态还在(见 [组件进程](component-process.md#面板页面))。
- 键盘是其中一块面板：经典外壳是根组件，候选栏、输入框、键区、侧栏是部件，输入状态来自输入法组件提供的远程服务 `keyboard`(见 [面板页面](panel-page.md#键盘面板))。
- 写一块面板见 [写一个组件](develop.md#二写一块面板)。

## 核心和组件

核心是主进程(`src/main/`、`src/xr/`)加上各运行环境里的宿主代码(`src/component-host/`、`src/panel/`、`src/renderer/`)，只有六块：

| 部分 | 内容 | 源码 |
|---|---|---|
| 加载器 | 扫描和校验清单、把预装组件装进组件项目、安装和卸载、开发文件夹监视；开关、顺序、按 `provides` / `requires` 解析依赖，在主窗口打开一个组件时连带打开它依赖的组件；把组件装进组件进程、面板页面、画布页面、媒体页面、主窗口这几种运行环境，组件变了重载、进程崩了重启 | `src/main/components/`、`src/shared/manifest.ts` |
| 配置的存取 | 读写 `config.json`，当前的设置由 `Config` 持有：改动整份保存，成功后生效并通知主窗口；组件的设置按清单的 Schema 补默认值、校验、夹在范围内 | `src/main/settings.ts`、`src/main/components/settings.ts`、`src/shared/schema.ts` |
| 安全边界 | 见「安全边界」 | `src/main/senders.ts`、`src/main/ipc.ts` |
| 特权能力的 API | 只有 Electron 主进程能做的事：窗口、面板页面(离屏渲染、把帧交给开它的组件或 VR 运行时)、主题和缩放、托盘、原生对话框、打开文件夹或网址、数据文件夹的目录浏览、剪贴板、以管理员身份重启、退出、更新程序本体、Windows 安全验证、页面渲染用哪块显卡、虚拟麦克风(把主进程组件送来的声音写进系统里的一支虚拟麦克风，别的程序把麦克风选成它就录得到；驱动由安装包在每个用户首次安装或更新时安装一次，用户自行卸载程序时一并卸载，也可在设置页点「安装」，见 [虚拟麦克风](virtual-mic.md#安装包和卸载程序))。只提供能力：界面在组件，是否使用、如何使用这些能力由组件决定。虚拟麦克风驱动有三项行为不经组件，由核心和安装脚本决定：安装包安装驱动，卸载程序卸载驱动，安装驱动后将系统的默认播放设备和默认录音设备恢复为安装前的设备 | `src/main/window.ts`、`panels.ts`、`panel-window.ts`、`desktop.ts`、`datadir.ts`、`updater.ts`、`graphics.ts`、`virtual-mic/` |
| VR 运行时 | 和 SteamVR 的连接、每帧调度、设备姿态、悬浮层的合成、手柄动作、组件的逐帧通道(`ctx.xr`)；跑在主进程的一个工作线程里，第一个组件取用时才起，意外退出后隔 5 秒重起，一分钟里退出 3 次就停下，状态栏显示一项，点击重启；组件的取用跨重起和重启一直有效，运行时起来时宿主替组件重新取用 | `src/xr/`、`src/main/xr-thread.ts` |
| 公共底座 | 每个运行环境的 Cordis 根上下文和宿主服务；运行环境之间的总线、组件数据、远程服务的通道；应用信息和主进程组件的通用请求(开关一个组件、剪贴板)；运行日志的内存缓冲和分发；界面语言和面板外观；共享库；崩溃转储 | `src/main/relay.ts`、`app.ts`、`page-bus.ts`、`logs.ts`、`src/shared/component-services.ts` |

核心里没有输入法、没有键盘的页面、状态和操作、没有发送目标、语音输入、翻译和语音合成、没有面板的摆放和布局、没有 OSC、没有主窗口的页面，也不认识任何一个组件或面板的 id。键盘的状态和操作由输入法组件经远程服务 `keyboard` 发布和接收，发送目标、语音输入、翻译是它定的三个远程服务(约定的类型都在 `sdk/keyboard.ts`，核心的源码不引用它)，合成服务、识别服务、翻译服务是 SDK 里的三份能力约定(`sdk/speech.ts`、`sdk/dictation.ts`、`sdk/translation.ts`)，不属于哪一个功能，要用的功能都能用；远程服务的状态和参数、清单 `data` 指的数据文件(布局 JSON)、清单 `contributes` 里给各服务的数据这些内容核心只转交，格式由对应的组件校验。

其余都是组件。预装组件源码放在 `components/`(id 为 `yanuo.<文件夹名>`)，列表、默认顺序和默认分组在 `components/preinstalled.json`。它们各是一个 npm 包(`@konkon-lab/foxpanel-component-<文件夹名>`)；百炼和 DeepSeek 的各四个组件是两个组合包(`components/bailian/`、`components/deepseek/`，npm 包 `@konkon-lab/foxpanel-pack-<文件夹名>`，一个包带几个组件、一起安装更新卸载，见 [组件格式](components.md#组合包的-packjson))。这些包安装包里带一份，启动时装进数据文件夹的组件项目，之后和从市场装的包一样能关、能卸载、能在依赖管理页单独换版本(见 [组件管理](component-manager.md#预装组件))。

默认分组的次序(和层的对应见「五层」)：底座、键盘、独立功能、提供能力的组件、主窗口。键盘的 `keyboard` 组里直接放外壳和部件，侧栏 `sidebar`、语言 `lang`、扩展 `extension` 是它的三个子分组；独立功能在 `feature` 组，能力层和接入层的组件在 `provider` 组。

| 分组 | 预装组件 | 做什么 |
|---|---|---|
| base | `ime`、`keys`、`steamvr`、`osc`、`usage`、`telemetry` | 底座：输入法和键盘流程、按键渲染、显示方(SteamVR 悬浮面板)、OSC 收发、用量账本，别的组件使用它们提供的服务；在线统计(见 [在线统计](telemetry.md))也在这一组，没有组件使用它 |
| keyboard | `shell-classic`、`candidates`、`textfield`、`layout-d68`、`layout-t9` | 键盘面板的根组件(经典外壳)、候选栏、输入框、D68 布局、九宫格键盘 |
| keyboard / sidebar | `side-quick`、`side-numpad`、`side-symbols`、`side-phrases`、`button-paste`、`button-theme` | 侧栏页(快捷设置、小键盘、特殊符号、常用语)和侧栏按钮(粘贴、日夜切换) |
| keyboard / lang | `lang-zh`、`lang-en`、`lang-ja`、`lang-ko`、`lang-t9`、`lang-xiaohe` | 拼音、英文、日文、韩文、九宫格拼音、小鹤双拼 |
| keyboard / extension | `chatbox`、`tts`、`asr`、`mt`、`windows-ime`、`pad-input` | 键盘的扩展，接在键盘开出的扩展点上：VRChat 聊天框，语音合成、语音输入、翻译(各用 provider 组里选用的一家来做)，Windows 输入法(外接输入引擎，装上时关着)，手柄输入(长按左摇杆后使用手柄按键输入九宫格拼音，一块手柄输入面板，装上时关着，见 [面板页面](panel-page.md#手柄输入面板)) |
| feature | `playspace`、`screen-translate` | 独立功能，不依赖键盘：游玩空间(用手柄挪动和旋转游玩空间、切换高度，装上时关着，见 [游玩空间](playspace.md))，截图翻译(框选画面、识别文字并翻译，翻译用 provider 组里选用的翻译服务，带一块面板，装上时关着，见 [截图翻译](screen-translate.md)) |
| provider | `aliyun`、`tts-bailian`、`asr-bailian`、`mt-bailian`、`deepseek`、`tts-deepseek`、`asr-deepseek`、`mt-deepseek`、`tts-local`、`asr-local`、`mt-local` | 百炼组合包(百炼的密钥和接入域名，和它的合成服务、识别服务、翻译服务)，DeepSeek 组合包(DeepSeek 密钥和它的三个服务)，本地的合成服务、识别服务、翻译服务 |
| console | `window-shell`、`window-dashboard`、`window-components`、`window-market`、`window-packages`、`window-deps`、`window-logs`、`window-settings` | 主窗口的外壳和各页 |

### 五层

整个程序分五层，上面的层只依赖下面的层；同一层之内能依赖什么按层约定(第 2 条)：

| 层 | 是什么 | 有哪些 |
|---|---|---|
| 功能层 | 用户开关的功能。功能的开关只管这个功能自己 | 键盘：输入法、按键渲染、外壳、候选栏、输入框、布局、侧栏、语言。键盘的扩展：聊天框、语音合成、语音输入、翻译、Windows 输入法、手柄输入，接在键盘开出的扩展点上。独立功能：截图翻译、游玩空间 |
| 能力层 | 按同一份约定提供一种能力的组件，不知道谁在用它 | 翻译服务 `translator`、合成服务 `synthesizer`、识别服务 `recognizer`，各有百炼、DeepSeek 和本地的三家 |
| 接入层 | 一家云服务的密钥和接入地址，这一家的三个能力组件共用 | 阿里云组件 `yanuo.aliyun`、DeepSeek 组件 `yanuo.deepseek`，各是所在组合包的主组件；本地的能力组件没有这一层 |
| 平台服务层 | 全程序只有一份的服务 | SteamVR 显示方(`panels`)、OSC、用量、在线统计，主窗口的外壳和各页 |
| 核心 | 上面六块：加载器、配置的存取、安全边界、特权能力的 API、VR 运行时、公共底座。不认识任何组件和功能 | 远程服务的通道、总线、组件数据、媒体页面 |

四条规则：

1. **只往下依赖。**组件清单的 `requires` 和选用组件的设置项(`role: "provider"`)里的服务名，其提供者在下面的层，或在同一层里第 2 条允许的范围内，不在上面的层：能力层的组件不引用功能，接入层的组件不引用能力层的组件，平台服务层的组件不使用上面三层提供的服务。
2. **同一层之内能依赖什么，按层约定。**
   - 功能层：不同的功能(键盘、截图翻译、游玩空间)互不依赖，一个功能自己的组件之间可以依赖。功能可以开出扩展点：键盘开出的是输入法组件定的四个远程服务——发送目标 `output`、语音输入 `dictation`、翻译 `translation`、外接输入引擎 `keyboard-engine`(约定在 `sdk/keyboard.ts`)——和键盘面板的插槽，别的面板的插槽同理。功能只经扩展点使用扩展，不认识它们。扩展属于它所扩展的功能：除了实现扩展点，还可以使用这个功能自己的服务(远程服务 `keyboard`、页面里的 `kb` 服务、`full-keys` 这样的布局名)；扩展彼此之间互不依赖。
   - 能力层、接入层：同层的组件互不依赖。
   - 平台服务层：同层之间只有逐条登记在 `test/layers.ts` 的几处依赖，如主窗口的一页使用另一页提供的服务；此外互不依赖。
3. **能力的约定属于平台的 SDK，不属于哪一个功能。**`translator`、`synthesizer`、`recognizer` 的状态和方法写在 `sdk/translation.ts`、`sdk/speech.ts`、`sdk/dictation.ts` 里，任何功能都能用。语音合成、语音输入、翻译三个组件是键盘的扩展，各用其中一种能力来实现键盘的一个扩展点；截图翻译直接用 `translator`，不经过翻译组件。
4. **一种能力全程序只选用一次。**选用的结果是配置文件里的选用记录(服务名 → 选用的提供者，一个服务名一条)。用到一种能力的每个功能都在自己的设置里放一个选用组件的设置项(`role: "provider"`)，这些设置项读写的是同一条记录：在一处改，别处显示的随之改变。在用的提供者恰好一个、没有记录时它就是选用的，不必选择。

第 1、2 条由 `test/layers.test.ts` 按预装组件的清单检查。清单里没有层这个字段：各预装组件在哪一层、键盘有哪些扩展和扩展点、平台服务层的每一处同层依赖，均登记在 `test/layers.ts`；新增预装组件，或平台服务层新增同层依赖时在这里登记。第三方组件不受这项检查约束。

接口的类型按提供它的一方存放：

- **核心给组件的**在 `src/shared/public/`：基础类型、清单、组件目录、远程服务和组件数据、页面组件、主进程组件、VR 运行时、主窗口组件的 `ctx`，和主窗口的主进程接口 `FoxApi`。核心自己也从这里导入。
- **组件之间的约定**各占 `sdk/` 的一个文件：键盘、按键渲染、显示方、手柄输入、OSC、用量、合成服务、翻译服务、识别服务、主窗口的四个服务。提供服务的约定在自己的文件里用声明合并把服务并入对应的服务表(远程服务 `RemoteMap`，`ctx` 上的服务 `PageServices`、`MainServices`、`WindowServices`)，核心定义的服务表里只有核心给的成员。
- **SDK 的入口** `sdk/index.ts` 只有再导出。公开的名字和服务表的成员登记在 `test/sdk-exports.json`，增减时随之修改。

核心不导入 `sdk/`，`sdk/` 只从 `src/shared/public/` 导入核心的类型，均由 ESLint 的导入边界检查。

预装组件的默认分组和层的对应：`keyboard` 组(含三个子分组)和 `feature` 组是功能层，`provider` 组是能力层和接入层(组合包里主组件在前)，`console` 组是平台服务层里主窗口的部分；`base` 组放别的组件普遍依赖的几个——平台服务层的显示方、OSC、用量、在线统计，和键盘里提供 `keyboard`、`keys` 的输入法、按键渲染。

接口的两种角色：

| 角色 | 怎么写 | 例子 |
|---|---|---|
| 使用接口的组件 | 清单的 `requires` 里写接口名(没有也能工作的写 `"optional": true`)，主进程代码里用 `ctx.relay.use` 或 `ctx.relay.every` | 输入法组件用 `output`、`dictation`、`translation`、`keyboard-engine`；语音合成组件用 `synthesizer`，语音输入组件用 `recognizer`，翻译组件和截图翻译组件用 `translator` |
| 实现接口的组件 | 清单的 `provides` 里写接口名，主进程代码里用 `ctx.relay.serve` 登记 | 聊天框和语音合成(`output`)、语音输入(`dictation`)、翻译(`translation`)、Windows 输入法(`keyboard-engine`)，百炼、DeepSeek 和本地的合成服务(`synthesizer`)、识别服务(`recognizer`)、翻译服务(`translator`) |

同一个接口有几个组件实现时，服务名有两种用法，全程序一致：

- 只用一个，`ctx.relay.use`：仅使用生效的提供者(同名提供者中被选用者)，其余处于待命。输入法组件对语音输入、翻译、外接输入引擎，语音合成、语音输入、翻译、截图翻译组件对合成服务、识别服务、翻译服务，核心对显示方是这样。前三个组件在所选提供者就绪(已登记并发布状态)后，才登记自己实现的那个扩展点。
- 全部都用，`ctx.relay.every`：读全部提供方的名单，逐个指定调用，使用方的清单在 `requires` 里给它写 `"every": true`。输入法组件对发送目标是这样。

选用组件的设置项(`role: "provider"`)的值就是那个服务的选用记录，所以同一种能力不会在两个功能里各用一家。只用一个的服务，哪个登记生效只看选用记录和在用的提供者。核心仅负责通道，这些名字里它只认识 `panels`(`test/core-neutral.test.ts` 检查)：显示方是核心定的约定，核心按它找生效的显示方来开面板页面。

## 组件的形式和内容

组件是一个带 `component.json` 清单的文件夹。清单没有类别字段，组件的形式由其填写的字段决定。界面上显示的类别是由字段推出的形式(`src/shared/manifest.ts` 的 `shapeOf`)：面板(写了 `panel`)、部件(写了 `slot`)、皮肤(写了 `skin`)、数据(只在 `contributes` 里给某个服务数据)、主窗口页面(有 `window` 入口，并且不提供服务或没有别的代码入口)、服务(其余的)，见 [组件格式](components.md#形式)。部件和数据的名字由开放该扩展点的组件命名：面板在清单 `panel.slots` 里给插槽写 `name`，提供服务的组件在清单 `accepts` 里给别的组件贡献的数据写名字。

一个组件可以同时带下面几种内容：

| 内容 | 清单字段 | 是什么 | 怎么生效 |
|---|---|---|---|
| 纯数据 | `data` 加 `renderer`、`skin`、`contributes` | 没有页面代码的部件的数据(布局 JSON)、皮肤 css、给服务的数据(语言：模式、rime 方案和词库) | 不运行代码：`data` 的数据交给 `renderer` 写的服务画(布局 JSON 交给按键渲染)，皮肤 css 由面板页面加载，`contributes` 里的数据交给提供那个服务的组件(语言交给输入法组件) |
| 页面代码 | `panel.page`、`page`、`media`、`window` | ES 模块，默认导出 Cordis 插件 | 跑在面板页面、媒体页面或主窗口里(浏览器环境) |
| 主进程代码 | `main` | ES 模块，默认导出 Cordis 插件 | 跑在组件进程里(Node，完整权限) |

各运行环境加载什么由清单的字段决定，画布页面的入口由打开它的组件指定(`src/main/components/plans.ts`)：

| 运行环境 | 加载 |
|---|---|
| 面板页面(每块面板一页) | 这块面板的根组件(`panel.page`)；清单 `panel.slots` 里各插槽的部件(清单 `slot` 写了这个插槽名的组件的 `page`，没有 `page` 的部件是清单 `data` 的数据和画它的服务名 `renderer`)；它们要用的服务的提供者的 `page`；在用的皮肤的 css |
| 媒体页面 | 清单写了 `media` 入口的组件的那份代码 |
| 画布页面 | 打开它的组件经 `ctx.canvas.open` 指定的包内入口，仅加载这一个组件 |
| 组件进程 | 有 `main` 的组件 |
| 主窗口 | 清单写了 `window` 入口的组件的那份代码 |

语言组件不由核心加载：输入法组件从应用信息(`ctx.app.info.components`)里读取已安装的目录和清单、在用的顺序。

只加载「在用」的组件：没被关掉；皮肤和挂进单选插槽(面板清单 `panel.slots` 里写了 `single` 的)的部件仅计入被选用者(有选用记录时以记录为准；无记录时以唯一已启用者为准，不止一个时都不算；和组件顺序无关)；`requires` 里的每个服务都有在用的组件在 `provides` 里声明(提供者自己因为缺服务不算在用时，要它的组件也不算)；`requires` 里写了版本范围的服务，生效的提供者声明的版本在范围内。各运行环境获得的列表中每个组件包含的内容，见 [组件管理](component-manager.md#开着的组件)。

组件内核是 [Cordis](https://github.com/cordiverse/cordis)(锁定 `cordis@4.0.0-rc.12`)：每个运行环境有一个根 `Context`，每个加载的组件是 `root.extend({ 这个组件自己的服务 }).plugin(入口, 设置)` 得到的一个 fiber，卸载 = `fiber.dispose()`，组件登记的监听和服务随之清理。宿主给组件的服务见 [SDK](sdk.md)，从零写一个组件见 [写一个组件](develop.md)。

## 进程和页面

```
主进程(dist/main.js)
├─ 组件进程(utilityProcess，dist/component-host.js)
│   ├─ 共用进程：没写 process 的主进程组件都在这一个里
│   ├─ 独立进程：清单写 "process": "own" 的组件各一个(预装的输入法、Windows 输入法、SteamVR、游玩空间、截图翻译、在线统计，本地的识别服务、翻译服务、合成服务)
│   └─ 具名进程：清单的 process 写了同一个进程名的组件共用一个
├─ VR 运行时(工作线程，dist/xr-worker.js)：有主进程组件经 ctx.xr 取用时才有
├─ yarn 进程(utilityProcess，dist/yarn-host.cjs)：从 npm 装、卸组件时才有
├─ 主窗口          fox://host/window/index.html
├─ 面板页面        fox://<面板 id>.panel/panel.html(每块开着的面板一页；离屏窗口)
├─ 画布页面        fox://<组件 id>.canvas/canvas.html(主进程组件自己开的离屏窗口，一个入口一页)
└─ 媒体页面        fox://host/media.html(隐藏窗口)
```

| | 是什么 | 宿主代码 | 细节 |
|---|---|---|---|
| 主进程 | 装配各部分、注册 IPC、开窗口、起组件进程 | 入口 `src/main/main.ts`，核心的装配 `src/main/core.ts`，核心自己的通道 `src/main/core-ipc.ts`，各部分之间的协调 `src/main/coordinator.ts` | 本篇 |
| 组件进程 | 跑主进程组件；Cordis 根上下文和 `ctx.relay`、`ctx.app`、`ctx.panels`、`ctx.canvas`、`ctx.xr`、`ctx.virtualMic`、`ctx.storage`、`ctx.bus` 等服务 | `src/component-host/`(入口 `main.ts`)，宿主端 `src/main/components/host.ts`、`hosts.ts` | [组件进程](component-process.md) |
| 面板页面 | 一块面板的根组件、插槽里的部件、弹层；VR 里看到的每块面板各是这样一页 | `src/panel/main.ts`，核心一侧 `src/main/panels.ts`、`panel-window.ts` | [面板页面](panel-page.md) |
| 画布页面 | 主进程组件用 `ctx.canvas` 开的离屏页面：只跑这个组件包里的一个入口，画出的帧交给它，它的悬浮层以 `{ canvas }` 为来源时交给 VR 运行时；面板目录里没有它 | `src/panel/canvas.ts`，核心一侧和面板页面同一份 | [面板页面](panel-page.md#画布页面)、[组件进程](component-process.md#画布页面) |
| 媒体页面 | 组件的 `media` 入口：播放音频、打开麦克风或摄像头；没有插槽 | `src/panel/media.ts` | [面板页面](panel-page.md#媒体页面)、[语音合成、语音输入、翻译](voice.md) |
| 主窗口 | 无边框窗口；宿主只做主题、加载组件、跳转和文案表，外壳和各页都是组件 | `src/renderer/` | [主窗口](main-window.md) |

- 面板页面不由核心主动打开：生效的显示方经 `ctx.panels.open` 让核心开，没有显示方时一页都不开。未打包的程序带环境变量 `FOXPANEL_PANELS=1` 启动时加载开发用的显示方(`dev/display-desktop/`，仅用于开发和自动检查；判断在 `src/main/dev.ts`)，它对 `panels` 直接生效、不看选用记录(此时 SteamVR 组件处于待命)，把每块显示着的面板开成一个普通窗口，见 [写一个组件](develop.md#不用-steamvr-调试面板)。
- 画布页面由开它的组件经 `ctx.canvas.open` 让核心开，仅该组件所在的进程可以打开；一个组件最多 2 页，全部组件最多 8 页。
- 媒体页面在有组件要它时才开，没有时关掉。
- 输入法的 rime 引擎在输入法组件进程里的工作线程，见 [输入法](input-method.md)。
- 页面没有 Node 权限，preload 把主进程的 IPC 封装成 `window.fox`。主窗口用 `src/preload/preload.ts`(接口 `FoxApi`)；面板页面、画布页面和媒体页面使用精简版 `src/preload/page.ts`(接口 `PageApi`，各页面能调用的通道见「安全边界」的「IPC」一条)。等待结果的调用均经 `src/preload/invoke.ts`：主进程一侧出错时，页面得到的错误文字与主进程抛出的相同，不带 Electron 加的「Error invoking remote method」前缀和错误的名称。`FoxApi` 是组件看得到的类型，定义在 `src/shared/public/fox.ts`；`PageApi` 和全部 IPC 通道名(`IPC`、`PAGE_IPC`)定义在 `src/shared/types.ts`。
- 能调哪些由主进程决定：每个窗口建好、加载地址之前登记成主窗口、媒体页面、面板页面或画布页面(`src/main/senders.ts`)，页面发来的 IPC 都经 `src/main/ipc.ts` 注册，每个通道哪几种页面能调写在它的 `POLICY` 里，见「安全边界」。
- 主进程和组件进程之间用 `parentPort` 传消息，格式在 `src/shared/host-protocol.ts`。
- VR 运行时的工作线程和主线程之间只走一个专用的 `MessagePort`(主线程建 `MessageChannel`，经 `workerData.port` 交给线程)，消息格式在 `src/shared/xr-thread.ts`；组件进程和运行时之间逐帧的数据走每个组件一段的共享内存，取用和放掉经主线程转交，见 [组件进程](component-process.md#vr-运行时)。

### VR 运行时

主进程的一个工作线程(`src/xr/`，入口 `worker.ts`)连 SteamVR、跑每帧循环、合成悬浮窗口；主进程组件经 `ctx.xr` 取用它。

| 文件 | 内容 |
|---|---|
| `runtime.ts` | 取用了的组件、连接(按取用计数：有组件取用时每 3 秒探测一次，全部放掉 2 秒后还没人取用时断开；断开后隔探测间隔再连)、每帧循环、指令的执行、要哪些页面的帧 |
| `clients.ts` | 每个取用了的组件一段不命名的共享内存(约 1.4 MB)和快照事件(复制进它的进程)；读它写的期望状态和指令，写快照和事件；看它的进程是否退出(主线程转告、进程句柄有信号)、心跳是否停顿(5 秒不变) |
| `eyes.ts` | 眼睛图像的读回：排队和在途字节数的上限、同一帧各块的快照、每帧限量地在原生内存之间拷进一段单独的共享内存、把段的句柄交给组件的进程(见 [组件进程](component-process.md#vr-运行时的通道)) |
| `layers.ts` | 悬浮窗口和内容来源(页面的帧、上传的图像)；悬浮窗口在 SteamVR 里的键是「应用键:组件 id:组件给的键」，超过 100 字节截断并接完整键的哈希 |
| `spaces.ts` | 站立、原始、锚定三种空间的换算；锚定空间的基准由运行时(`Runtime`)持有、跨连接沿用，SteamVR 退出或没在运行时清除 |
| `actions.ts`、`app.ts` | 合成各组件包 `vr/` 里的动作声明，写数据文件夹的 `xr/`；应用清单的登记和认领本进程 |
| `backend.ts`、`native.ts`、`fake.ts` | 原生能力的接口、原生实现(`native/` 下是 OpenVR、D3D11 的声明)、不碰原生库的实现 |
| `sim.ts` | 模拟模式(`FOXPANEL_VR_SIM=<脚本>`)：假的 SteamVR 加真的显卡设备，结束时存各悬浮窗口的画面和状态；脚本写了 `eyes` 时两只眼各有一张带内容的镜像纹理 |

- 帧循环不回事件循环：主线程的消息都走 `workerData.port` 这一个端口，连着时每帧先等合成器(`WaitFrameSync`，出错或超时的那一帧用高精度计时器按刷新率补、下一帧再试，连续 30 次都不成时改用计时器，之后每 5 秒再试一次、最多等一帧的时长，成了就回到它；头显刚连上、合成器还没出画面时等帧会一直超时)，再用 `receiveMessageOnPort` 取完消息、跑一帧；没连着时回到事件循环，每秒查看一次各组件(进程是否退出、心跳)。
- 每帧：取事件和姿态 → 读各组件的期望状态 → 激活动作集 → 执行指令(同一帧写的动作集已激活) → 复制页面的帧 → 核对悬浮窗口 → 求交、眼睛图像的读回(开始排着的、看 GPU 做完没有、拷不超过 8 MB 的像素、交出拷完的) → 写快照和事件、叫醒组件(要每帧快照的每帧叫，别的只在有事件时叫)。组件写的期望状态最早下一帧生效。
- 页面的帧只留最新一帧，同一帧隔 30 ms 再复制一次后还给主线程；第二次复制完成时，层的情况里报出这一帧属于哪次重画请求(`repaint`)，新的请求的第一帧复制满两次后才换下一帧；没有显示着或待命的悬浮窗口用一个页面时，它的帧来了就还；页面没了(`gone`)时手里的帧都还(正在复制的复制完再还)。主线程只在收到还帧或线程退出后释放帧，线程收尾时不逐帧还。
- 组件放掉、进程退出、断开时收回它的悬浮窗口；它预览着游玩空间时先还原工作副本并收起预览。
- 心跳 5 秒没变的组件算停顿(电脑睡眠后唤醒、进程无响应)：到心跳再变为止没有悬浮窗口、不激活动作集、不写连着时的快照，取用和其余各项保持不变；心跳再变后的下一帧按它最新的期望状态重建悬浮窗口。
- 帧循环里 SteamVR 的调用失败、显卡设备丢失时断开，按探测间隔重连；动作清单变了时断开并马上重连。没接住的错误收尾后以非 0 退出，由主线程重起。
- 日志以 `vr:` 开头：属于某个组件的记在该组件名下，其余用宿主的身份。

### 主进程的启动和退出

入口 `src/main/main.ts` 只负责 electron 和原生接口的接入：把核心要用的系统能力列成一张表(`src/main/platform.ts` 的 `Platform`：路径、窗口、进程、剪贴板、加密、句柄复制、更新源、时钟等)交给 `createCore(platform)`，另处理单实例、以管理员身份重启、崩溃记录、只装卸驱动的启动方式。核心的装配在 `src/main/core.ts`，不导入 electron，启动和停止的次序由 `test/core.test.ts` 以假的系统能力检查。

`main.ts` 的 `boot()` 依次做：

1. 开崩溃转储(只存本地)。
2. `createCore`：读 `config.json`(`src/main/settings.ts`)，选定显卡(须在程序就绪之前)。
3. 打开诊断摘要(`diagnostics.json`)，子进程退出和未捕获的异常写进运行日志和诊断摘要。
4. 程序就绪后，设置了以管理员身份运行而当前实例没有管理员权限时，以管理员身份启动新实例并退出；用户拒绝 UAC 时以普通权限继续。
5. 调用核心的 `start()`。

`start()` 依次做：

1. 创建面板页面、组件管理、远程服务、应用信息、组件进程、VR 运行时的适配、虚拟麦克风、更新各部分并相互连接，最后创建它们之间的协调(`coordinator.ts`)。
2. 主题遵循设置，为会话设置限制(权限白名单、取消下载)。
3. 组件管理启动：把预装组件装进组件项目(从源码运行时不装，直接读构建产物)、准备组件项目、扫描组件目录；按在用的组件算出面板目录。
4. 注册 `fox://` 协议的处理，虚拟麦克风开始查看系统里的麦克风，按当前的组件起组件进程。
5. 注册 IPC(核心自己的 `registerCoreIpc`、组件管理的 `ComponentManager.registerIpc`、远程服务的 `ServiceRelay.registerIpc`)，开主窗口，有组件需要时开媒体页面。
6. 每 2 秒把 CPU、内存和组件上报的状态栏项推给主窗口；开着自动检查更新时 10 秒后检查一次。

程序是单实例的，再次启动只把主窗口显示到前面；正在退出时再次启动的，退出后自动重新启动。主窗口关掉(不是关到托盘)就退出：停定时器、托盘、组件管理、媒体页面、虚拟麦克风、组件进程、VR 运行时、面板页面；各组件进程先卸载完组件(最多等 5 秒，见 [组件进程](component-process.md)，卸载时仍可使用 VR 运行时)，运行时的线程再收尾(最多等 3 秒)，之后销毁面板页面，程序才结束。

### fox:// 协议和共享库

页面和页面组件都从 `fox://` 加载(`src/main/components/protocol.ts`)：`fox://host/<路径>`、`fox://<面板 id>.panel/<路径>` 和 `fox://<组件 id>.canvas/<路径>` 都是 `dist/host/` 下的宿主页面和共享库(每块面板、每个开画布页面的组件用自己的主机名，各是一个源)，`fox://component/<id>/<路径>` 是组件文件夹里的文件，规则见 [组件管理](component-manager.md#fox-协议)。

宿主和组件用同一份库：页面的 import map 把模块名指到 `dist/host/lib/` 下的文件，组件打包时不把它们打进去(`src/shared/libs.ts`)。

| 运行环境 | 共享的模块 |
|---|---|
| 面板页面、画布页面、媒体页面 | `vue`、`cordis` |
| 主窗口 | `vue`、`naive-ui`、`@lucide/vue`、`cordis`、`@konkon-lab/foxpanel-window` |
| 组件进程 | `cordis`、`koffi`、`sherpa-onnx-node`、`node-llama-cpp`(`src/shared/libs.ts` 的 `HOST_LIBS`；模块解析钩子指到程序自带的那份，工作线程里解析不到，按主线程传来的地址加载) |

`@konkon-lab/foxpanel-window`(`src/renderer/window-api.ts`，导出的名字在 `src/shared/window-api.ts`)是主窗口给组件的宿主数据和函数：`store`、`fox`、`t`、`nav`、`windows` 等。别的依赖由组件自己打进入口文件。

### 组件变了之后

在主窗口打开或选用一个组件、保存它选用组件的设置项(`role: "provider"`)时，同一次保存里连带打开它依赖的组件：清单 `requires` 里各服务的提供者，和它在设置里选中的组件，逐层往下。只在这个组件自己开着时连带；主进程组件发起的开关(`ctx.app.setOn`)只动目标一个；换了选中的组件，前一个不自动关(规则见 [组件管理](component-manager.md#改动))。

开关、排序、改设置、安装、卸载之后，组件管理(`src/main/components/manager.ts`)保存配置，重新算出各运行环境要加载的组件，各运行环境只动变了的部分，程序不重启：

- 面板页面：每块面板各有一份计划(根组件、各插槽的部件、服务、皮肤、可访问的远程服务，连同各自的设置和入口文件的修改时间)，哪一页的计划变了只重载那一页；面板不在目录里了，它的页面销毁。界面语言和深色不在计划里，变了不重载，页面外观随之更新。
- 媒体页面：自己的计划有变化才整页重载。
- 组件进程：只卸载、加载、重载变了的组件，进程不重启。
- 主窗口：只有某些组件的设置变了时只重新加载这几个组件，组件增减、顺序或入口变了时整页重新加载。
- 面板目录变了推给全部组件进程(`ctx.panels.list`)；远程服务按选用记录和在用的提供者重新确定每个名称的生效提供方(显示方也是这样换的)；装着的组件、界面语言有变化时，全部组件进程收到一份新的应用信息(`ctx.app.info`)。

送到各处的内容见 [组件管理](component-manager.md#发布改动)，各运行环境如何响应变化见 [面板页面](panel-page.md#计划和外观)、[组件进程](component-process.md#重载)、[主窗口](main-window.md#加载组件)。

## 各部分之间怎么往来

**远程服务**(`ctx.relay`，`src/main/relay.ts`)。跨运行环境用的服务：提供方是清单 `provides` 里有这个名字的主进程组件，它用 `ctx.relay.serve(名字, 实现)` 登记，发布一份状态、接收调用；使用方在清单的 `requires` 里写这个名字，在任何组件进程或页面里用 `ctx.relay.use(名字)` 读状态、发调用，没写时不能使用。核心只管通道，不看状态和参数的内容：

- 一个名字生效的提供者只有一个：配置文件的选用记录(服务名 → 选用的提供者)里有这个名字时仅以记录中的组件为准，它不在用时这个名字没有提供方，其他同名提供者不替代；没有记录时，在用的提供者恰好一个就是它，不止一个时没有生效的。选用记录在用户选用时写(改动 `choose`、保存 `role: "provider"` 的设置项)；一次改动让一个名字在用的提供者从一个变成几个时，将原提供者记为选用(见 [组件管理](component-manager.md#组件设置))。生效的提供者开着但未完成登记(加载出错、它的进程停着)时，其他提供者不替代，这个名字没有提供方。核心把每个登记生效没有告诉提供方(只发给登记所在的进程)，提供方从 `serve` 返回的把手上读(`active`)和订阅(`watch`)：待命的提供方发布的状态 `use` 的订阅方看不到，没指定提供方的调用到不了它，显示方靠它决定连不连设备、开不开面板页面。
- 状态只发给订阅了这个名字的组件进程和页面，连同生效的提供方是哪个组件(`Remote.provider`)；核心保留最新状态，供后订阅者获取。没有生效的提供方(组件关着、进程没在跑)时状态是 `null`。
- 调用附带核心填写的调用者(`Caller`：哪个主进程组件、哪块面板的页面、哪个组件的画布页面，或媒体页面)，提供方据此决定是否接受。等结果的调用默认等 15 秒，主进程组件取把手时最长可设为 60 秒(`waitMs`)，超时未返回则以失败返回；不等结果的按到达的先后交给提供方。参数有大小上限，结果没有，原样交回。
- 主进程组件还能用 `ctx.relay.every(名字)` 订阅这个名字的全部提供方：拿到登记了的提供方和各自的状态，按组件 id 指定调用哪一个。名单按组件顺序排，不看选用记录；仅订阅了该名称的进程发出的指定调用可以送达；别的组件订阅不订阅，都不改变哪个登记生效。这样的名字在清单 `requires` 里写 `"every": true`：装着的组件里有一个写了，它的登记就均生效，没有选用记录(见 [组件管理](component-manager.md#开着的组件))。
- 页面仅能访问本页组件在清单 `requires` 中声明的名称(可选的也算)，只能用生效的那个提供方；主窗口不接远程服务。

预装的输入法组件提供 `keyboard`：发布键盘状态(`KeyboardState`)，接收按键等操作、插入文字、识别结果。键盘上的部件经输入法组件的页面部分提供的 `kb` 服务用它，语音输入组件在自己的进程里直接用，见 [输入法](input-method.md)。发送目标、语音输入、翻译是输入法组件定的三个远程服务 `output`、`dictation`、`translation`：发送目标通过 `every` 全部使用，语音输入和翻译各用生效的那个；外接输入引擎 `keyboard-engine` 也是它定的，生效的提供方给键盘添上自己的输入语言(预装的 Windows 输入法组件)；合成服务 `synthesizer`、识别服务 `recognizer`、翻译服务 `translator` 是 SDK 里的能力约定，语音合成、语音输入、翻译、截图翻译四个组件均用 `use` 调用生效的提供者(见「五层」)。这七个接口的提供方都仅接受主进程组件的调用，不执行页面发起的调用，见 [语音合成、语音输入、翻译](voice.md)。显示方提供 `panels`：发布每块面板打开没有、显示没有、常显、锁、宽度(`PanelsState`)，收打开、关掉、整组收起、到面前、改宽度和锁等调用(见 [SDK](sdk.md#显示方ctxpanels-和远程服务-panels))；面板页面的 `ctx.panel.hide()` 由核心替它调这个服务。消息的格式和各种失败见 [组件进程](component-process.md#远程服务)。

**应用信息和通用请求**(`ctx.app`，`src/main/app.ts`)。核心把程序版本、是不是安装包里的程序、界面语言、装着的全部组件(开关、在不在用、生效着提供的服务名、清单)合成一份 `AppInfo`，发生变化时推送给全部组件进程。主进程组件要核心做的事也经它：开关一个组件(只能开关提供了自己清单 `requires` 里写的服务的组件)、读写系统剪贴板。

**总线**(`ctx.bus`，`src/shared/component-services.ts`)。`send(频道, 数据)` 先送给本运行环境里的监听，再经主进程转给别的运行环境：全部组件进程和主窗口都收；面板页面、画布页面和媒体页面只收自己登记了的频道(页面里有监听的频道由宿主自动登记，`src/main/page-bus.ts`)。核心自己只发一个通知：`core/component-removed`，数据是卸载完的组件 id。这三种页面发的、登记收的频道都必须以这一页加载的某个组件 id 加 `/` 开头(登记另外放行 `core/` 的频道)，所以它们发不了 `core/` 的频道，也听不到别的组件的频道(语音输入的麦克风音频、合成的语音都走各自组件的频道)；主窗口和主进程组件不限。页面发的一条消息：频道名最长 200 个字符，数据只能是普通数据、存成 JSON 不超过 256 KB，`core/` 的频道主窗口也发不了。

**组件自己的状态**(`ctx.state`，`src/main/states.ts`)。主进程组件用 `ctx.state.set` 发布一份自己的状态，核心记着最新的一份，只发给同一个组件在主窗口和面板页面里的部分(`ctx.state.value`，面板页面限加载了它的那几页；媒体页面、画布页面没有)；组件卸载完、进程退出时清空。主窗口不接远程服务，组件的界面靠它看主进程部分的情况，见 [组件进程](component-process.md#总线组件数据日志状态栏组件的状态)。

**组件数据**(`ctx.storage`)。组件进程和各种页面(主窗口、面板页面、画布页面、媒体页面)里的读写都交给主进程，存成数据文件夹的 `component-data/<id>.json`。面板页面、画布页面和媒体页面只能读写这一页加载的组件的数据。

**面板页面和帧**(`ctx.panels`，`src/main/panels.ts`)。核心把面板目录推给全部组件进程；生效的显示方开面板页面、发指点事件、停画和恢复，页面的帧交给开它的组件，或者(开它的组件把它当作悬浮层的来源时)交给 VR 运行时，见 [组件进程](component-process.md#面板页面)。

**虚拟麦克风**(`ctx.virtualMic`，`src/main/virtual-mic/`)。核心把系统里各支虚拟麦克风的状态推给全部组件进程；主进程组件把声音一段段送来(48 kHz 单声道 16 位 PCM)，核心收窄后排队、混音，写进驱动在运行的那一支。主窗口经三个 IPC 通道读情况、恢复录音音量、安装驱动。预装的使用方是语音合成组件，见 [虚拟麦克风](virtual-mic.md)。

**运行日志**。宿主和组件写的每一行进主进程的内存缓冲，再推给主窗口和各组件进程，见 [运行日志](logs.md)。

**状态栏项**。主进程组件用 `ctx.status.set` 上报，主进程按组件顺序汇总后和 CPU、内存一起推给主窗口(校验在 `src/main/status.ts`)。

## 组件之间只经声明的服务往来

每个组件只认识核心的 API 和它在清单里声明的服务，不认识别的组件的 id、总线频道、源码和数据格式。卸载或替换组件时，用到它的地方要么照常工作(同一个服务有另一个提供者)，要么相应部分不显示。组件 id 这一条由 `test/component-ids.test.ts` 检查：组件的源码和清单里只出现自己的 id，核心的源码和共用的代码里一个都没有，确实要写的地方逐条登记在它的 `ALLOWED` 里。源码的导入范围由 ESLint 检查(`eslint.config.js` 的导入边界，配置本身由 `test/lint-boundaries.test.ts` 用样例核对)：组件仅导入自己的文件、`components/_shared/`、所在组合包的 `shared/` 和登记的几个核心模块。

- **要用别的组件的功能就声明服务。**提供方在清单写 `provides`，在代码里 `ctx.provide(名字, 对象)`(同一个运行环境里用)或 `ctx.relay.serve(名字, 实现)`(跨运行环境用)；使用方在清单的 `requires` 里写服务名(没有在用的提供者时不加载；没有也能工作的写 `"optional": true`)，在插件写 `inject`、可有可无的服务用 `ctx.inject`，远程服务用 `ctx.relay.use`(几个提供方都要用、或者要指定其中一个时用 `ctx.relay.every`)。组件提供的服务的接口类型在 `sdk/`，核心给组件的在 `src/shared/public/`。远程服务名的声明由 `test/remote-names.test.ts` 按入口核对：代码里用到的名字在清单里，登记的名字在 `provides` 里。
- **要读别的组件的设置也经服务。**一个组件的设置仅组件本身可读取；提供方在要交出的设置项上写 `expose`(清单要有 `provides`)，使用方在清单 `requires` 那个服务名，主进程代码里读 `ctx.exposed["<服务名>"]`，获得的仅为标注了 `expose` 的设置项(见 [SDK](sdk.md#读别的组件交出的设置ctxexposed))。
- **总线频道只在同一个组件的几部分之间用**(主进程部分、页面部分、主窗口部分)，频道名以组件 id 开头，如 `yanuo.asr/pcm`。
- **汇总页按服务和登记的内容拼，不按 id 找组件。**仪表盘、组件详情、设置页各开一个登记接口，由提供某个功能的组件自己把内容放进去；仪表盘和组件详情的登记表由这两个组件经服务交出，宿主不知道有哪些页面、各页能放什么，见 [主窗口](main-window.md)。
- **组件仅从 `@konkon-lab/foxpanel-sdk`(类型)和 `@konkon-lab/foxpanel-window`(主窗口的宿主数据和函数)获取核心提供的内容**，不引用 `src/` 下的源码。预装组件和 `components/_shared/` 另可导入登记的几个核心模块——`src/shared/` 的存盘文件的读写 `data-file.ts`、时间窗内的出错次数 `fault-window.ts`、分组树 `groups.ts`、组合包里组件显示的名字 `names.ts`、矩阵运算 `xr-mat.ts`，`src/native/` 的 COM 调用 `com.ts`、koffi 的公共部分 `ffi.ts`、COM 方法名表 `vtables.ts`——打包时内联进组件，运行时和核心没有往来；名单是 `eslint.config.js` 的 `INLINED`，由 `npm run lint` 检查。
- **`components/_shared/` 放几个预装组件共用的代码**：界面零件、按 Schema 画控件的工具、Vue 挂载工具、媒体页面里的麦克风采集，以及接口提供侧的辅助代码——`ime-services.ts` 把一个组件登记成发送目标、语音输入、翻译，`keyboard-engine.ts` 登记成外接输入引擎，`speech.ts`、`recognition.ts`、`translation.ts` 登记成合成服务、识别服务、翻译服务(都只按 SDK 里的约定写，不引用使用这个接口的组件)，`chosen.ts` 使语音合成、语音输入、翻译这类组件随所选提供者登记和注销，`exposed.ts` 读别的组件交出的设置，`settings.ts` 读组件自己的设置(不合格时抛出)，`pad.ts` 是手柄输入的键名、方向数和事件的收窄(显示方和手柄输入面板共用)，`t9-keys.ts` 是布局名 `t9-keys` 约定的键位(九宫格键盘和手柄输入共用)，`key-hold.ts` 是键区的按住连发、`key-names.ts` 是键的读屏名字(均由按键渲染和九宫格键盘共用)；它们在打包时内联进各组件。组合包里各组件共用的代码放在包文件夹的 `shared/` 下(百炼三个组件的接口代码在 `components/bailian/shared/`，DeepSeek 三个组件的在 `components/deepseek/shared/`)，同样在打包时内联，不进包。

Cordis 的服务对象只在同一个运行环境里能 `inject`(每个组件进程、每个页面各有自己的根上下文)。跨运行环境用别的组件的功能走远程服务(`ctx.relay`)；同一个组件的几部分之间走自己的总线频道。同一块面板里的根组件、部件和服务组件的页面部分在同一个根上下文里，互相能 `inject`；不同面板的页面之间只能走远程服务。

预装组件声明的服务：

| 服务 | 提供者 | 在哪里 | 谁在用 |
|---|---|---|---|
| `keys` | `yanuo.keys` | 键盘面板的页面 | 只有布局 JSON 的布局组件(清单写 `renderer: "keys"`、`requires: { "keys": {} }`，宿主把它包成等 `keys` 的插件、把数据交给 `keys.mount`)；九宫格键盘(`requires`，在页面里 `inject` `keys`) |
| `full-keys` | `yanuo.layout-d68` | 没有服务对象：布局名(全键盘)。布局组件在 `provides` 里写自己是哪一类键盘，同名的用选用的那个(规则和别的服务名一样) | 预装的拼音、英文、日文、韩文、小鹤双拼五种语言和 Windows 输入法组件(`requires`)：输入法按当前语言要的布局名告诉面板键区用哪个布局 |
| `t9-keys` | `yanuo.layout-t9` | 没有服务对象：布局名(九宫格)。页面代码自己画键 | 预装的九宫格拼音、手柄输入(`requires`) |
| `keyboard` | `yanuo.ime` | 远程服务：提供方在独立的组件进程；它的页面部分在键盘面板的页面里把它包成 `kb` 服务 | 候选栏、输入框、按键渲染、侧栏页、粘贴按钮、九宫格键盘(`requires`，在页面里 `inject: ['kb']`)；手柄输入(`requires`，在面板页面里 `inject` `kb`，在组件进程里 `ctx.relay.use('keyboard')`)；语音输入、Windows 输入法(可选，在组件进程里 `ctx.relay.use('keyboard')`) |
| `output` | `yanuo.chatbox`、`yanuo.tts` | 远程服务：发送目标，登记了的同时都在用 | 输入法组件(可选，清单里写 `every`，`ctx.relay.every('output')`) |
| `keyboard-engine` | `yanuo.windows-ime` | 远程服务：外接输入引擎，同名的提供者里选用的那个生效 | 输入法组件(可选，`ctx.relay.use('keyboard-engine')`) |
| `dictation` | `yanuo.asr` | 远程服务：语音输入，同名提供者中被选用者生效；语音输入组件在所选识别服务就绪后才登记 | 输入法组件(可选) |
| `translation` | `yanuo.mt` | 远程服务：翻译，同名提供者中被选用者生效；翻译组件在所选翻译服务就绪后才登记 | 输入法组件(可选) |
| `synthesizer` | `yanuo.tts-bailian`、`yanuo.tts-deepseek`、`yanuo.tts-local` | 远程服务：合成服务，把一句文字合成音频；可以同时开着几个 | 语音合成组件(可选，`ctx.relay.use('synthesizer')`)，调生效的那一家 |
| `recognizer` | `yanuo.asr-bailian`、`yanuo.asr-deepseek`、`yanuo.asr-local` | 远程服务：识别服务，接收逐帧音频(状态中声明不需要音频的除外)，识别结果写在发布的状态里；可以同时开着几个 | 语音输入组件(可选，`ctx.relay.use('recognizer')`)，调生效的那一家 |
| `translator` | `yanuo.mt-bailian`、`yanuo.mt-deepseek`、`yanuo.mt-local` | 远程服务：翻译服务，把一句文字翻译成给的目标语言；可以同时开着几个 | 翻译组件、截图翻译组件(可选，`ctx.relay.use('translator')`)，调生效的那一家 |
| `panels` | `yanuo.steamvr` | 远程服务：提供方在独立的组件进程 | 面板页面的 `ctx.panel.hide()`(核心替页面调)；要读面板状态、开关面板的组件在清单写 `requires: { "panels": { "optional": true } }` |
| `osc` | `yanuo.osc` | 共用的组件进程 | 聊天框(`requires`)、语音输入(可选)，见 [OSC 服务](osc.md) |
| `aliyun` | `yanuo.aliyun` | 没有服务对象：密钥和接入域名两项设置写了 `expose`，使用方在 `ctx.exposed.aliyun` 里读 | 百炼三个组件(`requires`) |
| `deepseek` | `yanuo.deepseek` | 没有服务对象：密钥这一项设置写了 `expose`，使用方在 `ctx.exposed.deepseek` 里读 | DeepSeek 三个组件(`requires`) |
| `usage` | `yanuo.usage` | 共用的组件进程(记账)、主窗口(账本) | 百炼和 DeepSeek 的六个组件记用量(清单里可选，代码里 `ctx.get('usage')`，没有提供者时不记)；组件详情的用量一节和仪表盘的费用卡片由用量组件自己登记 |
| `telemetry` | `yanuo.telemetry` | 没有服务对象：组件自己按间隔发在线记录 | 没有 |
| `components` | `yanuo.window-components` | 主窗口 | 依赖管理、依赖图(`requires`)；打开组件详情的仪表盘、市场、日志、设置(可选)；往组件详情里放内容的日志、输入法、用量、在线统计、截图翻译、手柄输入组件和本地的合成、识别、翻译服务(可选) |
| `settings` | `yanuo.window-settings` | 主窗口 | 往设置页登记配置的组件 |
| `dashboard` | `yanuo.window-dashboard` | 主窗口 | 往仪表盘放卡片的用量组件，在清单 `contributes` 里声明快捷设置卡的键盘翻译、语音合成(均可选) |
| `market` | `yanuo.window-market` | 主窗口 | 组件管理的「从市场安装」(可选) |

## 安全边界

- **密钥**：清单里 `role: "secret"` 的设置用系统凭据(Electron safeStorage)加密后存 `secrets.json`，不进 `config.json`；主窗口仅获得前 4 位和后 2 位的预览，查看明文需通过 Windows 安全验证；明文只在主进程解密后交给主进程组件(`src/main/components/secrets.ts`)：声明该密钥的组件，和它写了 `expose` 时清单 `requires` 了那个组件所提供服务的组件。
- **页面的身份**：主窗口、媒体页面、面板页面(离屏的和普通窗口里的)、画布页面在窗口建好、加载地址之前登记是哪一种，面板页面记录其所属面板，画布页面记着它是哪个组件开的(这一页加载的组件只有它)，媒体页面、面板页面和画布页面还记着这一页加载的组件 id 和这些组件可访问的远程服务名，计划变化时随之更新；窗口销毁时注销。登记表是 `src/main/senders.ts` 的 `Senders`，四种页面的登记和收尾在 `src/main/coordinator.ts` 的 `adopt`、`restarted`、`dropped`：主窗口和媒体页面由窗口的事件触发(`senders.ts` 的 `attach`，页面限制也由它加上)，面板页面和画布页面由 `src/main/panels.ts` 触发。下面的 IPC、权限、组件 id、总线频道、远程服务的限制都按它判断，没登记的窗口什么都调不了。
- **窄 preload**：面板页面、画布页面和媒体页面的 `window.fox` 上只有 `PageApi` 的接口，组件管理、应用设置、更新、目录、市场、窗口控制的接口这三种页面上均不提供(`src/preload/page.ts`)。
- **每块面板一个源**：面板页面的主机名是 `<面板 id>.panel`，画布页面的是 `<组件 id>.canvas`，各块面板、各组件的画布页面和主窗口的 localStorage、IndexedDB 互不相通。页面的地址只能是核心拼的宿主页，组件不能给地址(画布页面的组件给的是包里入口文件的相对路径，由宿主页加载)。
- **IPC**：每个通道只处理名单里那几种页面、并且是页面主框架发来的消息(`src/main/ipc.ts` 的 `POLICY`，按 `IPC` 和 `PAGE_IPC` 的键列全；每一条写明能调用的页面 `kinds` 和第一个参数的核对方式 `first`：组件 id、发往的总线频道、登记接收的总线频道、远程服务名，不核对的写 `null`)。组件管理、应用设置和界面语言、更新、窗口控制、目录浏览、市场、打开外部链接、读日志、虚拟麦克风(读情况 `virtualMic`、恢复录音音量和安装驱动 `virtualMicAct`；推送 `virtualMicEvent` 哪种页面都不能往里发)只有主窗口能调；取计划和外观、登记总线频道、远程服务的订阅和调用只有媒体页面、面板页面和画布页面能调；换深色、请显示方收起自己、改自己的宽高只有面板页面能调；取组件的状态(`state:list`)只有主窗口和面板页面能调，面板页面只拿到这一页加载的组件的(`readsState`)；发总线消息、组件数据、写日志四种页面都能调。不处理时 `invoke` 的调用方得到错误、`send` 的消息丢掉，运行日志里记一行警告 `ipc <通道> refused: …`(同一个通道的同一个原因 10 秒一行)。
- **组件 id 和总线频道**：媒体页面、面板页面和画布页面读写组件数据、写日志时只能用这一页加载的组件 id；发总线消息的频道、登记收的频道都必须以这一页加载的某个组件 id 加 `/` 开头(登记另外放行核心的 `core/` 频道)；主窗口不限(`ownsComponent`、`ownsChannel`、`hearsChannel`)。页面发的总线消息里频道名不合格的、`core/` 的、太大的、带普通数据以外的值的不转发(`src/main/page-bus.ts`)；这几种拒绝各自 10 秒记一行警告，警告的多少不随页面给的频道名变。
- **远程服务**：媒体页面、面板页面和画布页面只能订阅、调用这一页的组件在清单 `requires` 里写了的名字(`usesRemote`，可选的也算)；一个组件的清单写了某个名字，该页的全部组件均可访问。提供方须在清单 `provides` 中声明该名称、在用且位于发出消息的进程中。每次调用带着核心填的调用者：主进程组件发的是核对过的组件 id，面板页面发的是面板 id，画布页面发的是开它的组件 id，媒体页面发的只有页面的种类。方法名只收字母、数字、下划线、`$` 组成、不以数字开头、最长 64 个字符的；参数只收普通数据(普通对象、数组、基本类型、二进制缓冲)，存成 JSON 不超过 64 KB；不合格的不转给提供方，记一行警告(同一个调用方同一个原因 10 秒一行)。订阅全部提供方、指定提供方的调用只有组件进程能发。是否接受页面发来的调用由提供方根据调用者决定：发送目标、语音输入、翻译、外接输入引擎和合成服务、识别服务、翻译服务这七个接口的提供方仅接受主进程组件发的调用。核心替主进程组件开关组件时仅限提供了它清单 `requires` 里写的服务的组件，并且只动那一个组件的开关(主窗口里打开组件时连带打开依赖的规则不用在这条路上)。
- **权限**：按白名单给，默认拒绝(`limitPermissions`)。`media` 中的麦克风(`audio`)和摄像头(`video`)分别授权：两者都只允许媒体页面采集，媒体页面和主窗口可以查询设备信息；主窗口不能打开麦克风或摄像头。采集请求的 `mediaTypes` 中每一种都要获准，同时申请音频和视频时也逐项检查；查询按 `mediaType` 判定，媒体类型缺失、为空或不认识时拒绝。剪贴板、HID、串口、USB、蓝牙等其余权限都不给。
- **面板页面只有显示方能开**：`ctx.panels.open` 仅接受当前生效的显示方、并且它就在发消息的那个进程里；开了之后对这一页的操作(收帧、还帧、指点、停画、关掉)仅接受打开该页面的组件。同时存在的面板页面最多 12 个。
- **画布页面只有开它的组件能开**：`ctx.canvas.open` 只认发消息的那个进程里在用的、有 `main` 入口的组件，开的是它自己包里的文件(入口路径是包内的相对路径、只有一种写法)；宽高、纹理倍数、帧率不合格的不开；一个组件最多 2 页，全部组件最多 8 页。开了之后对这一页的操作只认开它的那个组件。
- **虚拟麦克风**：只有主进程组件能送声音(页面的 `window.fox` 上没有这个接口)；组件进程转来的调用只认这个进程加载的组件发的，编号、麦克风、采样由核心收窄，不合格的不收；一个组件最多同时有 256 段、排 2 分钟的采样，组件卸载、重新加载或进程退出时它排着的都丢掉。主窗口发来的操作同样由核心收窄。驱动的安装有两个时机：用户在设置页点「安装」；安装包在每个用户首次安装、或从不含此步骤的旧版本更新时，以 `--virtual-mic-driver=install` 启动程序执行一次(执行过即记录在当前用户的注册表中，不论结果；安装包未附带驱动包时不执行，系统中已有该驱动时不安装)。两处执行同一段代码：确认系统中未安装该驱动、核对安装程序的数字签名(状态有效、签名证书的主题与记录的一致)之后，以管理员身份运行 VB-Audio 自己的安装程序，系统显示确认窗口，选择「否」则不安装。驱动的卸载仅在用户自行运行卸载程序时执行(`--virtual-mic-driver=uninstall`，同样核对签名、由系统显示确认窗口)：系统中已安装该驱动即卸载，不区分由谁安装；安装包更新时运行的旧卸载程序不处理驱动。程序附带该开关启动时不打开窗口、不加载组件，完成后退出(见 [虚拟麦克风](virtual-mic.md#安装包和卸载程序))。
- **页面限制**：全部窗口里的页面都不能导航到别的地址(重新加载当前地址可以)、不能被重定向、页面里的子框架不能加载任何地址、不能开新窗口、不能嵌 webview、选不到蓝牙设备、WebRTC 不发 UDP 包(`lockDown`)；页面发起的下载一律取消。
- **面板页面、画布页面和媒体页面的联网**：内容安全策略只放行页面自己和 `fox:`，没有外站，页面里 `fetch`、WebSocket、图片、脚本都取不了外面的地址；不能嵌框架、不能开 worker、不能嵌插件。组件文件的响应另带一条内容安全策略(只能取 `fox:`、不能嵌框架)，被当成文档或 worker 加载时也联不了网。要联网的事放在组件的 `main` 部分。WebRTC 是此项限制中尚未完全封闭的一处：UDP(含 STUN)已经关掉，经 TCP 连 TURN 服务器和它带出的域名查询无法拦截。
- **组件文件**：`fox://component/<id>/` 只读得到这个组件文件夹里的文件；清单里的路径不能是绝对路径、不能有 `..`。
- **组件数据**：按组件 id 分文件，每个组件最多 1 MB；卸载时连同它的设置、它自己的密钥一起删掉(上限在 `src/main/components/storage.ts`，卸载时的清理在 `src/main/components/manager.ts`)。
- **数据文件夹**：目录浏览、新建文件夹、打开文件夹的路径都限制在数据文件夹里(`src/main/datadir.ts`)；打开组件文件夹只认登记过的。
- **网址**：`openExternal` 只放行 http / https。
- **外部输入**：IPC 参数、进程消息、组件上报的状态栏项和登记项、配置文件、清单都按 `unknown` 接收再收窄；页面带 CSP，默认只放行自身和 `fox:`。
- **带代码的组件不加沙箱**：主进程代码有完整的 Node 权限，上面这些是纵深防御，不是对第三方组件的沙箱；它们让「只有页面代码的面板组件」成为权限确实很小的一类。同一块面板里的根组件和部件在同一个 JS 环境里，互相没有隔离。带代码的组件(有 `panel` / `page` / `media` / `window` / `main`，或包里有 `.lua`)安装时提示能运行任意程序。
- **崩溃转储**只存在数据文件夹的 `Crashpad/`，不上传。
- **诊断摘要**由宿主保存在 `diagnostics.json`，最多 128 条，保留七天。主进程组件可以通过 [诊断接口](sdk.md#ctxdiagnostics) 订阅，宿主不发送网络请求。
- **在线记录**由预装组件 `yanuo.telemetry` 发，核心里没有上报的代码；一条记录里有什么、怎么关见 [在线统计](telemetry.md)。

其中面板页面和媒体页面的 `window.fox` 上有哪些接口、各块面板的源、面板页面读写别的组件的数据、调组件管理的 IPC(卸载组件)、经键盘操作开关不是发送目标的组件、往别的频道发总线消息、登记别的组件的频道、用组件没声明的远程服务、键盘面板的页面直接调发送目标、语音输入、翻译、开麦克风、联网和嵌自己组件包里的网页，主窗口用远程服务，以及面板页面和主窗口跳到外站、开新窗口，由 `npm run smoke -- --boundary` 在运行中的程序里检查(见 [打包和更新](release.md#冒烟检查))；页面的身份、IPC、组件 id 和总线频道、权限、页面限制各条的单元测试在 `test/senders.test.ts`、`test/ipc.test.ts`、`test/page-bus.test.ts`，面板页面和画布页面的在 `test/panels.test.ts`、`test/panel-window.test.ts`、`test/panelpage-canvas.test.ts`，`fox://` 的在 `test/fox-url.test.ts`，远程服务的在 `test/relay.test.ts`，核心的源码不带键盘约定的在 `test/core-neutral.test.ts`。

## 数据文件夹

数据文件夹是 Electron 的 `userData`(Windows 上是 `%APPDATA%\FoxPanel`)，组件经 `ctx.dataDir` 拿到路径。

| 路径 | 内容 | 谁写 |
|---|---|---|
| `config.json` | `{ "settings": { language, components, app, panels } }`：界面语言、组件的开关、设置和分组树(组件顺序由它得出)、应用设置、面板外观(`panels.dark`)。无法读取时使用默认设置 | 核心，`src/main/settings.ts` |
| `components/` | 组件项目(yarn)：组件包(预装组件、从市场装的)在 `node_modules/`，zip 装的组件在 `<id>/` | 核心，见 [组件管理](component-manager.md)、[组件市场](market.md) |
| `component-data/<id>.json` | 组件自己的数据(`ctx.storage`)。SteamVR 组件的面板布局在它的 `layout` 键里 | 核心 |
| `secrets.json` | 加密的密钥 | 核心 |
| `rime/` | rime 用户目录 | 输入法组件，见 [输入法](input-method.md) |
| `tts-local/` | 下载的模型(`models/`)、自己设计的音色(`voices/`)、从参考音频取出的数据(`timbres/`)、已生成但尚未保存的候选音色(`takes/`) | 本地的合成服务，见 [语音](voice.md#本地的合成服务) |
| `mt-local/` | 下载的模型(`models/`) | 本地的翻译服务，见 [语音](voice.md#本地的翻译服务) |
| `asr-local/` | 下载的模型(`models/`) | 本地的识别服务，见 [语音](voice.md#本地的识别服务) |
| `screen-translate/` | 下载的识别模型(`models/`)，开启「保存测距失败的截图」时保存的图像(`failures/`) | 截图翻译组件，见 [截图翻译](screen-translate.md#识别文字) |
| `usage.json` | 用量账本 | 用量组件，见 [用量和费用](usage.md) |
| `logs/` | 日志文件(目录可在日志组件的设置里改) | 日志组件，见 [运行日志](logs.md) |
| `diagnostics.json` | 诊断摘要 | 核心，`src/main/diagnostics.ts` |
| `Crashpad/` | 崩溃转储 | Electron |
| `xr/` | 合成的动作清单 `actions.json` 和各种手柄的绑定 `bindings_<种类>.json`，SteamVR 应用清单 `app.vrmanifest` | 核心，VR 运行时 |

`config.json`、`secrets.json`、`diagnostics.json`、`component-data/` 下的文件、`usage.json`、组件项目的 `package.json` 和 `preinstalled-versions.json` 都经 `src/shared/data-file.ts` 整份读写(组件经 `components/_shared/data-file.ts` 用同一份)：

- 读取(`readDataFile`)：只有文件不存在才算没有内容。文件存在而无法读取、不是 JSON 或内容不是对象时，把它另存为 `<文件名>.bad`，记一行警告(日志里没有文件内容)，按没有内容继续；之后的保存不影响这份副本。组件项目的两个文件按实际装着的包重建，见 [组件市场](market.md#组件项目)、[组件管理](component-manager.md#预装组件)。
- 写入(`replaceFile`)：写到 `<文件名>.tmp` 后替换原文件，写到一半退出时原文件不受影响；无法替换时(原文件正被别的程序开着)直接写入原文件。

随程序带的文件在程序目录(组件经 `ctx.appDir` 拿到)：`vendor/rime`(输入法引擎和词库)、`vendor/openvr`(`openvr_api.dll`)、`vendor/yarn`(`yarn.cjs`)、`vendor/tts`(本地合成服务的引擎)、`vendor/ocr`(截图翻译识别文字用的运行库和字典)、`vendor/vbcable`(虚拟麦克风的驱动包 VB-CABLE，VB-Audio 的捐赠软件，原样带着；发版时默认带着，仓库变量 `BUNDLE_VBCABLE` 设为 false 时不带，没有它时程序里装不了驱动，系统里装着的照常用)。SteamVR 的应用清单由 VR 运行时写在数据文件夹的 `xr/` 里(`src/xr/app.ts`)。组件自己的动作声明和默认绑定在组件文件夹的 `vr/` 里(见 [SDK](sdk.md))。打进 `dist/` 的 npm 包的许可证全文在 `dist/THIRD_PARTY_LICENSES.txt`。

## 目录结构

```
src/
├─ main/               主进程
│   ├─ main.ts           入口：electron 和原生接口的接入、单实例、以管理员身份重启、崩溃记录、只装卸驱动的启动方式
│   ├─ core.ts           核心的装配：创建各部分并相互连接，依次启动和停止
│   ├─ platform.ts       核心要用的系统能力的接口
│   ├─ clock.ts          时钟：当前时间和计时的接口
│   ├─ core-ipc.ts       核心自己的通道：总线、组件状态、页面的计划和外观、窗口控制、应用设置、日志、数据文件夹、更新、虚拟麦克风、VR 运行时的重启
│   ├─ coordinator.ts    各部分之间的协调：四种页面的登记和收尾、外观和总线消息发给页面、组件变化后各部分的更新次序、媒体页面和组件进程的加载、状态栏的汇总
│   ├─ senders.ts        各窗口是哪种页面(主窗口、媒体页面、面板页面、画布页面)的登记表、组件 id 和总线频道的归属、权限白名单、页面限制、会话的限制
│   ├─ ipc.ts            页面 IPC 的注册和策略表
│   ├─ window.ts         主窗口(无边框、主题和缩放、关闭处理、托盘)
│   ├─ relay.ts          远程服务的通道
│   ├─ payload.ts        远程调用的参数和总线消息的大小
│   ├─ app.ts            应用信息和主进程组件的通用请求
│   ├─ panels.ts         面板页面和画布页面：按页面 id 持有页面、把帧交给开它的组件或 VR 运行时、保留期
│   ├─ xr-thread.ts      VR 运行时的工作线程在主线程一侧的适配：起线程、转交取用和放掉、重起和停下
│   ├─ panel-window.ts   页面窗口和标题栏的适配(BrowserWindow、user32)
│   ├─ title-bar.ts      不取得焦点的面板窗口的标题栏(挪窗口、关窗口)
│   ├─ page-bus.ts       总线在页面一侧的登记和投递
│   ├─ states.ts         组件自己的状态：记着最新的一份，发给主窗口和加载了它的面板页面
│   ├─ status.ts         组件上报的状态栏项
│   ├─ diagnostics.ts    诊断摘要 diagnostics.json 的记录和订阅
│   ├─ pages.ts          媒体页面
│   ├─ settings.ts       config.json 的读写，当前的设置 Config
│   ├─ settings-v04.ts   0.4 的配置文件的换算：保存在组件配置中的核心设置、单独保存的组件顺序
│   ├─ logs.ts           运行日志的内存缓冲
│   ├─ datadir.ts        数据文件夹的目录浏览
│   ├─ desktop.ts        托盘、管理员权限、CPU 和内存、Windows 安全验证
│   ├─ graphics.ts       页面渲染的显卡选择：保存的设备标识对到当次的 LUID，设置启动参数
│   ├─ graphics-native.ts  经 DXGI 枚举硬件显卡的适配
│   ├─ updater.ts        检查和安装更新
│   ├─ update-notes.ts   新版本的发布说明整理为文字条目
│   ├─ paths.ts          把相对路径限制在给定的文件夹里、Windows 自带程序的完整路径
│   ├─ dev.ts            只在这次运行加载的组件文件夹(开发用的显示方)
│   ├─ virtual-mic/      虚拟麦克风：virtual-mic.ts(查麦克风、接缓冲、续写的节拍、两份状态)、router.ts(组件调用的收窄)、feed.ts(续写)、
│   │                    layout.ts(声音缓冲的布局)、mics.ts、port.ts、backend.ts(一种驱动的接口)、system.ts(本机使用的后端)、
│   │                    cable.ts 和 cable-install.ts(VB-CABLE 的后端和安装)、driver-setup.ts(只装卸驱动的启动方式)、
│   │                    defaults.ts(安装前后系统的默认设备)、soft-line.ts、render.ts(软件线和送进播放端点)、
│   │                    audio-client.ts、endpoints.ts(WASAPI 的流、音频端点)
│   └─ components/       组件目录(store)、包文件夹的读取和校验(package)、适用的程序版本(sdk-range)、在用和生效的判定(active)、
│                        各运行环境的计划(plans)、组件管理(manager)、组件管理的列表(rows)、组件设置(settings)、密钥(secrets)、
│                        组件数据(storage)、预装组件(preinstalled)、fox:// 协议(protocol)、组件进程的宿主端(host、hosts，各项能力接入它的接口 part)、
│                        组件项目(project)和其中 npm 组件的安装(yarn、snapshot、market)、zip 组件(zip)、替换文件夹用的暂存(staging)
├─ component-host/     组件进程(入口 main.ts；link.ts 是和核心之间的连接；app.ts、state.ts、logs.ts、relay.ts、pages.ts、virtual-mic.ts、diagnostics.ts、xr.ts 是 ctx.app、ctx.status 和 ctx.state、ctx.logs、ctx.relay、ctx.panels 和 ctx.canvas、ctx.virtualMic、ctx.diagnostics、ctx.xr；owned.ts 记录组件占用的资源；served.ts 记录组件登记的远程服务和它被用着没有)
├─ xr/                 VR 运行时的工作线程(入口 worker.ts；native.ts 是原生实现，native/ 是 OpenVR、D3D11 的声明、OpenVR 的函数表、设备和眼睛的图像；矩阵运算在 shared/xr-mat.ts)
├─ native/             COM 调用、koffi 的公共部分和生成的 COM 方法名表 vtables.ts(VR 运行时、主进程和组件共用)；handles.ts 打开别的进程、复制和关闭句柄(组件进程也用)
├─ yarn-host/          跑 yarn 的进程
├─ preload/            window.fox：preload.ts 给主窗口，page.ts 给面板页面、画布页面和媒体页面，invoke.ts 是两者等待结果的 IPC 调用
├─ panel/              面板页面、画布页面和媒体页面的宿主
├─ renderer/           主窗口的宿主
└─ shared/             各处共用的类型、IPC 通道名、清单和 Schema 的校验、进程间消息格式、共享库表；public/ 是核心给组件的类型
sdk/                   组件 SDK 的类型(@konkon-lab/foxpanel-sdk)：入口 index.ts(只有再导出)，组件之间的约定各一个文件——键盘 keyboard.ts、按键渲染 keys.ts、显示方 panels.ts、
                       手柄输入 pad.ts、OSC osc.ts、用量 usage.ts、合成服务 speech.ts、翻译服务 translation.ts、识别服务 dictation.ts、主窗口的服务 window-*.ts
components/            预装组件
├─ preinstalled.json     预装列表、默认顺序、默认分组
├─ <名字>/               component.json，src/page.ts、media.ts、panel.ts、canvas.ts、window.ts、main.ts、worker.ts(各入口)
├─ _shared/              预装组件共用的界面零件和工具；panels/ 是显示方共用的面板布局状态机和远程调用的收窄，media/ 是媒体页面里的麦克风采集，
│                        ime-services.ts、keyboard-engine.ts、speech.ts、recognition.ts、translation.ts 是发送目标、语音输入、翻译、外接输入引擎和合成服务、识别服务、翻译服务这几个接口的提供侧(只接受主进程组件的调用，由 caller.ts 的 processOnly 对整份实现统一判断)，
│                        translator-client.ts 是翻译服务的使用侧，chat-translate.ts 经 OpenAI 兼容的对话接口翻译，chosen.ts 随所选提供者登记和注销，download.ts 下载模型这类大文件，model-runner.ts 是本地模型的加载和释放，
│                        data-file.ts 是存盘文件的读写(转出核心的 src/shared/data-file.ts)，fault-window.ts 是时间窗内的出错次数(转出核心的 src/shared/fault-window.ts)，mat.ts 是矩阵运算(转出核心的 src/shared/xr-mat.ts)，d3d/ 是 COM 对象的调用 com.ts 和方法名表 vtables.ts(转出核心的 src/native/ 下的同名文件，本地合成服务读显存用)，
│                        bitmap.ts 是位图的类型和每像素的字节数，ffi.ts 是 koffi 的公共部分(转出核心的 src/native/ffi.ts，仅供主进程代码导入，工作线程不能导入)，
│                        worker-link.ts 是工作线程的连接和停止过程，worker-koffi.ts 在工作线程里加载程序自带的 koffi，t9-keys.ts 是九宫格的键位，key-hold.ts 是键区的按住连发，key-names.ts 是键的读屏名字
├─ bailian/              组合包(pack.json)：account/(阿里云)、tts/、asr/、mt/ 四个组件，shared/ 是它们共用的代码
└─ deepseek/             组合包：account/(DeepSeek)、tts/、asr/、mt/ 四个组件，shared/ 是它们共用的代码
dev/                   开发用的组件：display-desktop(把面板显示成普通窗口的显示方)、eye-probe(读回眼睛图像的探针，冒烟检查用)、canvas-probe(核对画布页面重画请求的探针，冒烟检查用)，不进预装列表和安装包；
                       虚拟麦克风的探针 audio-probe.ts、cable-probe.ts、mic-e2e.ts、audio-capture.ts(直接用 Node 跑，见 virtual-mic.md)
examples/              示例组件
scripts/               构建、打包、生成代码、冒烟检查的脚本，npm 的 prepare，许可证的收集，预装组件的发布
resources/             程序图标
vendor/                随程序带的输入法引擎和词库、OpenVR、yarn、本地合成服务的引擎、识别文字用的运行库和字典、虚拟麦克风的驱动包；
                       librime/、onnxruntime/ 是 librime 和 ONNX Runtime 的 C 头文件(生成代码和测试读取，头文件不进安装包)及许可证，
                       sherpa-onnx/、llama.cpp/ 是随 npm 包附带的原生库的许可证
test/                  单元测试(node:test)
dist/                  构建产物：main.js、xr-worker.js、component-host.js、preload.cjs、preload-page.cjs、yarn-host.cjs、
                       host/(宿主页面、lib/ 共享库、window/ 主窗口)、components/<id>/、packs/<包文件夹>/、dev/<名字>/、icons/、
                       THIRD_PARTY_LICENSES.txt(打进产物的 npm 包的许可证全文)
release/               安装包、组件包、SDK 类型包
```

构建、打包和更新见 [打包和更新](release.md)。
