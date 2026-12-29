# 面板页面

一块面板是一页网页：核心为它开一个页面，加载同一个宿主页(`src/panel/`)。宿主只建 Cordis 根上下文、给服务、加载根组件、把部件挂进根组件的插槽；画面全部来自组件。本文介绍页面的组成、计划和外观、组件的加载和挂载、公共样式，预装的键盘面板(经典外壳和它的部件)，以及运行音频的媒体页面、主进程组件自己开的画布页面。清单的 `panel` 字段、布局 JSON、皮肤的格式见 [组件格式](components.md)，`ctx` 上各服务的成员见 [SDK](sdk.md)，页面由谁打开、帧怎么交出去见 [组件进程](component-process.md#面板页面)。

## 页面

- 地址是 `fox://<面板 id>.panel/panel.html`(`fox://` 协议见 [组件管理](component-manager.md#fox-协议))。每块面板的主机名不同，各是一个源：localStorage、IndexedDB 互不相通，也和主窗口(`fox://host`)分开。这一页是哪块面板由核心按窗口识别，不看地址。
- 窗口由核心建(`src/main/panel-window.ts`)，显示方式由显示方决定：离屏窗口(画面是 GPU 共享纹理，一帧一帧交出去：显示方把这块面板当作悬浮层的来源时交给 VR 运行时，预装的 SteamVR 组件是这样；不然交给显示方)或普通窗口(开发用的显示方)。两种都在沙箱里，preload 是权限受限的那一份(`src/preload/page.ts` → `dist/preload-page.cjs`)，`window.fox` 上只有 `PageApi`(`src/shared/types.ts`)的 18 个接口。
- 页面登记为面板页面(`src/main/senders.ts`)：能调的 IPC 只有取计划和外观、换深色、请显示方收起自己、改自己的宽高、取这一页组件的状态、远程服务的订阅和调用、总线、组件数据、写日志，并且只能用这一页加载的组件的 id、频道和它们声明了的远程服务；无法获得任何权限，不能导航到别的地址、不能开新窗口(见 [总体结构](architecture.md#安全边界))。
- 内容安全策略(`src/panel/panel.html`)：脚本、样式、图片、字体只能来自页面自己和 `fox:`(图片、字体另外允许 `data:`，样式允许内联)；没有放行任何外站，页面无法访问外部地址；不能嵌框架(`iframe`)、不能开 worker、不能嵌插件。要联网的事放在组件的 `main` 部分。
- 共享库：页面的 import map 把 `vue`、`cordis` 映射至宿主提供的同一文件(名单在 `src/shared/libs.ts` 的 `PANEL_LIBS`，import map 由 `scripts/build.ts` 生成)。组件 `import` 这两个模块时获得与宿主相同的模块，别的依赖自行打包进入口。

宿主页里的元素和类名：

| 元素 | 作用 |
|---|---|
| `#root`(类 `fox-panel fox-theme`) | 根组件的元素，宽高是这一页的宽高：计划里的，根组件改了(`ctx.panel.resize`)就随之变化 |
| `#overlay`(类 `fox-theme`) | 弹层容器：固定铺满页面，盖在根组件之上，自身不响应鼠标事件 |
| `.fox-part.fox-<插槽名>`(带 `data-component="<id>"`) | 宿主给每个部件建的元素，放进根组件里对应的插槽元素 |
| `.fox-layer` | 弹层的一层 |
| `.fox-notice`、`.fox-notice.fox-failed` | 提示框；后一种是组件加载失败时宿主放的标记 |
| `html.fox-preview` | 页面显示在普通窗口里：页面底下垫棋盘格，可分辨透明区域 |

`document.title` 是根组件的名字(普通窗口的标题)。

## 计划和外观

页面启动时向核心获取两项数据(都经 `window.fox`)：

**计划**(`fox.plan()`，类型 `PanelPagePlan`)：这一页要加载什么，和这一页取计划时的状态。加载的内容(`PanelPlan`)由 `src/main/components/plans.ts` 的 `panelPlans` 按清单和在用的组件得出；页面的状态 `size`、`preview`、`visible` 由持有页面的 `src/main/panels.ts`(`planOf`)填写。

| 字段 | 内容 |
|---|---|
| `id` | 面板 id |
| `root` | 根组件：清单的 `panel.page`，铺满整页 |
| `parts` | 插槽名 → 这个插槽里的部件，按组件顺序。插槽名来自清单的 `panel.slots`；部件是在用的、清单 `slot` 等于插槽名的组件(有 `page` 入口的，或没有页面代码、清单写了 `data` 和 `renderer` 的部件，如只有布局 JSON 的布局组件) |
| `services` | 根组件和部件 `requires` 的服务(沿提供者的 `requires` 逐层取)里有 `page` 入口的提供者，按组件顺序。部件(清单写了 `slot`)除外：它的页面代码只在所属面板的插槽里加载，也不沿它的 `requires` 往下取 |
| `remotes` | 这一页够得着的远程服务名：这一页各组件清单 `requires` 写了的名字合在一起，可选的也算 |
| `skin` | 在用的皮肤 css 地址；没有皮肤时为 `null` |
| `sound` | 页面出不出声(清单的 `panel.sound`)；为真时宿主装按键音 |
| `focusable` | 桌面窗口能否取得键盘焦点。经典外壳设为 `false`：点键帽时焦点留在原来的窗口，窗口始终在别的窗口上面、不能最小化，能拖标题栏挪动 |
| `pieced` | 页面切成几块分别显示(清单声明了 `panel.pieces`)；服务组件在 `ctx.panel.pieced` 里读到，据此决定是否打开遮盖整页的弹层 |
| `size` | 这一页这一刻的宽高(CSS 像素)：清单 `panel` 里写的，或页面自己改成的(页面重载后保持不变) |
| `preview` | 页面显示在普通窗口里 |
| `visible` | 这块面板正被显示，即显示方让这一页画着(见下面的 `panel.visible`)。它变化时页面不重载 |

- 每个组件带 `id`、`name`、`icon`(地址)、`config`(已补默认值，不含 secret)，和入口地址 `url`(`fox://component/<id>/<入口>?t=<入口文件的修改时间>`)或数据文件的内容 `data` 加画它的服务名 `renderer`。
- 一个插槽名在几块在用的面板里都声明了时，这类部件仅装入选用的面板(选用记录的键 `panel:<插槽名>`)，其余面板的这个插槽是空的；没有记录时这几块面板的这个插槽都是空的。
- 加载的内容(整份 `PanelPlan` 的 JSON)或清单里的页面宽高变了，核心让这一页重载；别的面板的页面不动。组件的开关、顺序、设置、皮肤都在加载的内容里；入口和皮肤的地址带文件的修改时间，所以开发文件夹里保存入口文件或皮肤 css 之后，使用它的面板自动重载(入口 `import` 的别的文件、图标保存后不触发)。

**外观**(`fox.look()` 和之后的 `fox.onLook`，类型 `PageLook`)：深色还是浅色、界面语言。全部面板共用一份，存在核心设置的 `panels.dark` 和界面语言里；变了核心推给每个面板页面、画布页面和媒体页面，页面不重载：宿主换 `#root`、`#overlay` 的 `dark` 类和 `lang`，`ctx.panel.dark`、`ctx.i18n.locale` 随之变化。

## 加载顺序

`src/panel/main.ts`：

1. 取外观、这一页加载的组件的状态(`ctx.state`，`state:list`)和计划；取得计划后随即登记显示状态的通知(`fox.onVisible`)。
2. 有皮肤时把它的 `<link>` 加在公共样式之后；`#root` 的宽高与本页宽高一致(一开始是计划里的)；计划的 `sound` 为真时装按键音。
3. 给每个部件建好元素(这时还没放进页面)，根组件一加载就能从 `ctx.panel.parts(插槽名)` 看到有哪些部件。
4. 建 Cordis 根上下文，提供 `i18n`、`overlay`。
5. 开始加载 `services` 里的组件。它们不占插槽，用到它们服务的组件通过 `inject` 等待服务就绪。
6. 加载根组件，它的 `ctx.slot.el` 是 `#root`。
7. 挂部件(`src/panel/parts.ts`)：根组件里出现 `data-slot="<插槽名>"` 的元素时，把这个插槽的部件的元素放进去，第一次放进去时加载这个部件；根组件的内容每次变化后重新检查，到全部放好为止。所以根组件在等服务、延迟绘制插槽时部件仍可挂载，根组件重画换了插槽元素时部件的元素随之迁移、不重新加载。

**一个插槽里显示哪个部件**：一个插槽里可以有几个部件，同时显示几个、显示哪个由根组件决定(经典外壳的侧栏页由页签选)。别的组件要替根组件指定时用 `ctx.panel.select(插槽名, 组件 id)`，根组件读 `ctx.panel.selected(插槽名)`(响应式，未指定时为 `null`)：输入法组件的页面部分按当前语言指定键区(`layout`)用哪个布局，经典外壳据此显示。

**面板大小随内容调整**：部件用 `ctx.slot.prefer({ width?, height? })` 报自己想要的大小(收窄在 `parts.ts` 的 `partSize`)，根组件在 `ctx.panel.parts(插槽名)` 每一项的 `preferred` 里看到(响应式)，自己决定怎么排、要不要调 `ctx.panel.resize(宽, 高)` 改这一页的宽高。`resize` 经 `window.fox.resize` 交给核心，核心返回调整后的宽高，宿主据此修改 `#root` 的大小和 `ctx.panel.width` / `height`；核心那边窗口同步调整大小、显示方得到新的纹理像素(见 [组件进程](component-process.md#面板页面))。宽高记在核心的页面上：页面重载后还是改后的，页面关闭后重新打开时恢复为清单的宽高。

加载一个组件(`src/panel/services.ts` 的 `loadPlugin`)：从根上下文分出带 `id`、`config`、`storage`、`bus`、`log`、`relay`、`slot`、`panel`(面板页面里另有 `state`)的子上下文，`import()` 入口取默认导出，`ctx.plugin(入口, config)`。入口没有默认导出、导入或启动出错时：取消它登记的总线监听，往运行日志记一行 `page load failed: …`；根组件和部件另在自己的元素里放 `.fox-notice.fox-failed`(「⚠ 组件名」)，服务组件的元素不在页面里，只记日志。别的组件仍正常加载。宿主自己没有别的文字。

没有页面代码的部件(清单写了 `data` 和 `renderer`)没有入口，宿主替它生成一个插件：`inject` 只写清单 `renderer` 的该服务名，启动时调这个服务的 `mount(部件的上下文, 数据)`，由其绘制；服务没有 `mount` 时抛出 `service "<名>" cannot render data`，按加载出错处理。宿主不识别具体服务：只有布局 JSON 的布局组件写的是 `keys`，由按键渲染服务来画(见下面「按键渲染」)。

两种依赖未就绪的情况各往运行日志记一行 warn，来源是那个组件，均查一次。服务从这个组件加载时起 5 秒后查(部件在它的插槽元素出现时才加载)，插槽元素从开始挂部件时起 5 秒后查：

| 情况 | 日志 |
|---|---|
| 组件的插件还在等 `inject` 里的服务 | `waiting for service: <服务名>`，每个等待中的服务一行 |
| 根组件里始终不存在部件所需的插槽元素 | `not loaded: the panel has no element for slot <插槽名>` |

## 宿主给的服务

| 服务 | 范围 | 来源 |
|---|---|---|
| `i18n`、`overlay` | 根上下文上的全局服务，组件写进 `inject` | `i18n` 在 `src/panel/look.ts`，`overlay` 在 `src/panel/main.ts` |
| `id`、`config`、`storage`、`bus`、`log` | 每个组件一份 | `src/panel/services.ts`、`src/shared/component-services.ts` |
| `slot` | 每个组件一份：根组件的是 `#root`，部件的是它在插槽里的元素，服务组件的是一个不在页面里的元素 | `src/panel/slot.ts` |
| `panel` | 这一页的组件共用一份：面板 id、页面宽高和改宽高、深色、显示状态、各插槽的部件和这一刻用哪个、收起自己 | `src/panel/main.ts` |
| `relay` | 远程服务(只能用，不能提供)；这一页的组件共用一份订阅 | `src/panel/relay.ts` |
| `state` | 每个组件一份：它的主进程部分发布的状态(`ShallowRef<unknown>`，没有时为 `null`)；媒体页面、画布页面里没有 | `src/panel/main.ts`、`src/shared/state-refs.ts` |
| 组件提供的服务(如 `kb`、`keys`) | 服务组件在页面代码里 `ctx.provide`：`kb` 来自输入法组件，`keys` 来自按键渲染 | 各服务组件 |

各服务的成员见 [SDK](sdk.md)。

- `relay` 仅能访问计划 `remotes` 中的名称：订阅或调用别的名字被主进程拒绝，页面控制台里记一行错误。
- `storage` 读写的是主进程维护的组件数据(见 [组件管理](component-manager.md))；`log` 写进运行日志(见 [运行日志](logs.md))。两者均仅限用于这一页加载的组件。
- `bus`：消息在页面里的监听之间直接送达，同时经主进程转给组件进程和别的页面。发的频道、收的频道都要以这一页加载的某个组件 id 加 `/` 开头(另外能收核心的 `core/` 频道)；页面里有监听的频道向核心登记，核心只把登记了的频道送来(见 [总体结构](architecture.md#各部分之间怎么往来))。
- `state`：核心只把这一页加载的组件的状态发来(`state:event`)，页面加载时用 `state:list` 取一次当前的(取的期间推来的变化不被这一份盖掉)；媒体页面、画布页面调 `state:list` 被拒绝。见 [组件进程](component-process.md#总线组件数据日志状态栏组件的状态)。
- `panel.hide()`：核心替页面调远程服务 `panels` 的 `open(这块面板的 id, false)`，调用者是这块面板。没有显示方时无效。收起后视为关闭，位置和大小保留：按总开关显示面板时它将一并恢复；它的组件关掉再打开时也重新出现。
- `panel.onSignal(fn)`：显示方给这块面板的消息。显示方经 `PanelFeed.input({ kind: 'signal', data })` 发送，内容由显示方和面板约定；核心只看是不是普通数据和大小，经页面 IPC `page:signal-event`(preload 的 `onSignal`)交给面板页面，页面宿主原样交给已登记的回调，由组件自己收窄。画布页面不接收。手柄输入的事件用这条通道，约定是 SDK 的 `PadInput`(`sdk/pad.ts`)，收窄在 `components/_shared/pad.ts` 的 `readPad`。
- `panel.visible`：显示方让这一页画着。显示方停画时为假，页面不出帧；用它停掉定时器和动画。窗口方式下窗口最小化或被别的窗口完全遮住时它不变，页面由浏览器节流。留在空间里的面板等于正被显示着；附着在头显或手柄上的面板应显示但设备不可用、没抬手时显示方不停画，这时它也是真。初值取自计划的 `visible`，之后的变化由核心通知页面(`fox.onVisible`)：隐藏着加载或重载的页面从一开始就是假。

主进程按窗口核对上面每一条：不满足的调用不处理，运行日志里记一行警告。

## 拖动滚动

VR 里手柄只有左键，没有滚轮。宿主给每个面板页面都装了拖动滚动(`src/panel/drag-scroll.ts`，整个文档上的捕获阶段监听)：

- 能滚动的区域 = `overflow`(那个方向的)是 `auto` 或 `scroll`、并且内容比它自己大的元素。从按下的元素往外找第一个这样的元素。
- 在这样的区域里按住左键，指针沿能滚的方向移动超过 8 像素(`DRAG_START_PX`)之后算拖动：内容随指针移动(改 `scrollLeft` / `scrollTop`)，滚动至边界时停止。只能竖着滚的区域横着拖不算。
- 拖动过的那一次按下不算点击：松开后产生的 `click` 由宿主拦截，页面里别的监听都收不到。没拖过 8 像素就松开的照常是一次点击。
- 按下即触发的控件(监听 `mousedown` 的)无法拦截。放在能滚动的区域里的按钮要监听 `click`：键盘面板里常用语侧栏页能滚动，它的按钮监听 `click`；键区的键、候选监听 `mousedown`，所在的区域不滚动(`overflow: hidden`)，不受影响。
- 不是左键的按下不算；移动时左键已释放(在页面外面松开的)，这一次按下就结束。

普通窗口里(开发用的显示方)真鼠标的滚轮照常能用，拖动滚动也在。

## 插槽和部件

根组件在自己画的内容里用 `data-slot` 属性标出插槽，插槽名写在清单的 `panel.slots` 里。核心仅将其视为插槽名：在用的、清单 `slot` 写了这个名字的组件装进这个插槽。`panel.slots` 是 `{ "<插槽名>": {} }`，只放一个部件的插槽写 `"single": true`：这种插槽里只有选用的那一个部件(见 [组件管理](component-manager.md#开着的组件))；`"name"` 是给插槽起的名字(一个字符串，或按界面语言写)，界面上当挂进它的部件的类别。

- 每个部件在插槽里有自己的元素 `<div class="fox-part fox-<插槽名>" data-component="<id>">`，填满插槽，就是它的 `ctx.slot.el`。需要别的尺寸时由根组件在自己的样式里设置，例如经典外壳的侧栏按钮按内容大小：`.buttons > :deep(.fox-part) { width: auto; height: auto; }`(部件元素由宿主创建，`scoped` 样式要用 `:deep` 选中)。
- `ctx.panel.parts(插槽名)` 给出这个插槽里的部件(`id`、`slot`、`name`、`icon`、`el`、`preferred`)，按组件顺序；列表是固定的，`name` 随界面语言变化，`preferred` 随部件报的大小变化。根组件用它画页签、判断缺件，可以改部件元素的 `hidden`(比如只显示选中的那一页)。
- 清单的 `panel.slots` 里没写的插槽名，写这个名字的部件不进这块面板；写了而根组件里没有对应元素的，部件不加载并记一行日志。
- `ctx.slot.mount(render)` 返回的卸载函数先调 `render` 返回的清理函数，再清空元素。

## 弹层

`ctx.overlay.open(render, { cover, dismiss })` 每次在 `#overlay` 里新建一层(类 `fox-layer`)：

- 默认铺满页面；`cover` 写根组件里某个 `data-region` 的名字时，按那个元素的位置和大小覆盖该元素，弹层开着期间那个元素的大小变了就按它的位置和大小重新摆放(找不到这个区域时铺满页面)。
- `dismiss` 不是 `false` 时，在这一层的空白处按下鼠标就关闭。
- 返回的关闭函数先调 `render` 返回的清理函数，再移除这一层；重复调用没有影响。

VR 里没有原生的下拉框和右键菜单：离屏页面只交页面本身那一层的画面，原生弹出层不显示。要弹出来的东西用弹层画。

## 公共样式和按键音

`src/panel/style.css` 在所有组件之前加载：

- 颜色变量定义在 `.fox-theme`(浅色)和 `.fox-theme.dark`(深色)上，变量名见 [组件格式](components.md) 的「皮肤」；另有间隙 `--gap`(6px)，基础字号 14px。宿主按外观给 `#root` 和 `#overlay` 加 `dark` 类。
- 组件可用的类：`.card`(卡片)、`.key`(按键，按下时换底色并下沉 1px)、`.icon-btn`(44 × 44 的图标按钮)、`.fox-notice`(提示框)。
- 根组件和弹层里的 `<button>` 没有边框、内边距和底色，字体和文字颜色随外层。这份默认外观的优先级只有一个元素选择器，组件写一个类即可覆盖，不需要 `!important`；三个公共类在根组件和弹层里优先级相同，皮肤的 `.fox-theme .key` 在两处均生效。
- 页面背景是透明的，根组件没画到的地方在 VR 中呈透明。
- 字体按元素自己的 `lang` 属性选，根组件、弹层和画布页面里是同一套规则：

| `lang` | 字体 |
|---|---|
| `zh-Hans` | Noto Sans SC、Microsoft YaHei UI、Segoe UI |
| `zh-Hant` | Noto Sans TC、Microsoft JhengHei UI、Segoe UI |
| `ja` | Noto Sans JP、Yu Gothic UI、Meiryo UI、Microsoft YaHei UI、Segoe UI |
| `ko` | Noto Sans KR、Malgun Gothic、Microsoft YaHei UI、Segoe UI |
| 其他 | 外层元素的；`#root`、`#overlay` 自己是其他语言时与 `zh-Hans` 相同 |

- 宿主把 `<html>`、`#root`、`#overlay` 的 `lang` 设成界面语言。组件要让自己的内容用别的语言的字形时，在自己的元素上写 `lang`。皮肤在 `.fox-theme` 上写的字体不进入带这四种 `lang` 的元素，要一并更换时另写 `.fox-theme [lang='zh-Hans']` 这样的规则。

按键音在 `src/panel/click.ts`，计划的 `sound` 为真时才装：页面里任何没被禁用的 `<button>` 按下鼠标时响一声。波形在第一次按键时生成两段，普通键 45 毫秒、大键 60 毫秒，之后反复播放；每次播放速度在 0.94–1.06 倍之间随机，音量是 0.4(普通键)和 0.5(大键)。按钮带 `data-strong` 属性时用大键音。清单没写 `sound` 的面板，窗口是静音的。

## 皮肤

皮肤(清单写了 `skin` 的组件)只有一个 css 文件，没有代码。宿主把它的 `<link>` 加在公共样式之后，所以皮肤里同名变量和规则覆盖公共样式；css 里的图片、字体用相对路径，从 `fox://component/<id>/` 取。同时只有一个皮肤生效，它进每一块面板的页面；没有皮肤时使用公共样式的颜色。示例在 `examples/skin-warm/`。

## 键盘面板

键盘是预装的一块面板：根组件是经典外壳，候选栏、输入框、键区、侧栏页、侧栏按钮是挂进它插槽的部件，输入状态来自输入法组件。

| 组件 | 形式(部件写挂进的插槽) | 内容 |
|---|---|---|
| `components/shell-classic` | 面板 | 经典外壳：键盘面板的根组件，1400 × 490，五个插槽 |
| `components/candidates` | `candidates` | 候选栏，可展开 |
| `components/textfield` | `textfield` | 输入框和清空、复制、语音输入、发送按钮；输入串里读法已固定的部分(状态的 `compositionFixed`)加粗 |
| `components/keys` | 服务 | 按键渲染：提供 `keys` 服务，按布局 JSON 画键区和语言面板 |
| `components/ime`(页面部分) | 服务 | 输入法组件在面板页面里的部分：提供 `kb` 服务，输入法没部署好时覆盖一层提示，输入引擎无法使用时在顶部显示一条提示；不占插槽 |
| `components/layout-d68` | `layout` | D68 布局，只有 `layout.json`(五行)，清单写 `data: "layout.json"`、`renderer: "keys"`、`requires: { "keys": {} }` |
| `components/side-quick` | `sidepage` | 快捷设置 |
| `components/side-numpad` | `sidepage` | 小键盘 |
| `components/layout-t9` | `layout` | 九宫格键盘：没有布局文件，页面代码 `src/page.ts` 自己画键，`provides: { "t9-keys": {} }`，`requires: { "keyboard": {}, "keys": {} }` |
| `components/side-symbols` | `sidepage` | 特殊符号 |
| `components/side-phrases` | `sidepage` | 常用语，带设置 |
| `components/button-paste` | `sidebutton` | 粘贴 |
| `components/button-theme` | `sidebutton` | 日夜切换 |

除了经典外壳、日夜切换和 D68 布局，上面的部件都在清单写 `requires: { "keyboard": {} }`(布局通过 `keys` 间接依赖它)。常用语和九宫格键盘在 `src/page.ts` 里直接建元素，其余有页面代码的都用 Vue 渲染，共用 `components/_shared/vue.ts`(把一个 Vue 组件挂进插槽或弹层、取上下文、按界面语言取文字)；键盘上的文字在各组件的 `src/words.ts`，九宫格键盘的在 `src/page.ts`；退格、空格、语言键和模式键的读屏名字由按键渲染和九宫格键盘共用 `components/_shared/key-names.ts`。

### 输入状态和操作

面板页面不处理输入，只显示状态、发出操作。页面里的 `kb` 服务不是宿主的：输入法组件的页面部分(`components/ime/src/page.ts`)经远程服务 `keyboard` 读状态、发操作，把它包成 `kb` 提供给键盘上的部件。

```
输入法组件的主进程部分 ── publish(状态) ──▶ 核心的远程服务通道 ──▶ 订阅了 keyboard 的页面 ──▶ 输入法的页面部分 ──▶ ctx.kb.state
键盘上的部件 ctx.kb.act ──▶ 输入法的页面部分 ── tell('act') ──▶ 核心(检查本页能否访问 keyboard、填写调用者) ──▶ 输入法组件(收窄字段、处理)
```

- 用 `kb` 的部件在清单写 `requires: { "keyboard": {} }`、在插件写 `inject: ['kb']`。输入法组件关着时它们不在计划里，键盘面板还在(经典外壳没写 `requires`)，候选栏、输入框、键区的位置显示「缺少…组件」。
- 每次推送来的是整份状态。页面的远程服务(`src/panel/relay.ts`)逐个字段比较内容，只给内容变了的字段赋值，输入法的页面部分再把换了值的字段写进 `kb.state`，所以没变的字段不触发依赖它的计算和渲染；随后发 `kb/change` 事件。
- `kb.state` 始终是同一个响应式对象。输入法组件开着、但它的进程未运行(在重启)或 rime 在部署时，内容是空状态或 `status` 为 `deploying`：输入法的页面部分(`components/ime/src/veil.ts`)以弹层覆盖整页，显示「输入法部署中…」(文字跟界面语言，在 `components/ime/src/words.ts`)；覆盖期间无法点击下方按键。`status` 为 `failed`(rime 无法使用)时在面板顶部显示一条提示，不遮挡点击，仍可切换到其他语言。
- `ctx.kb.act` 交给宿主后立即返回，不等输入法处理完；同一页发的操作按先后送到。
- `ctx.kb.page(dir)` 不出页面：发 `kb/page` 事件，候选栏收到后翻页。
- `ctx.kb.candidateSlice(after, limit?)` 往后续取候选(状态里的 `candidatesNext` 不是 `null` 时候选没给全)，等输入法的结果。结果里的 `next` 仍是 `after` 时按已取完处理，交给部件的是 `null`(`external.ts` 的 `readSlice`)。
- `ctx.kb.setOutput(id, on)` 等于发 `{ kind: 'output', id, on }`。
- 输入法组件的清单 `requires` 里写着 `output`、`dictation`、`translation`、`keyboard-engine`，它的页面部分在这一页里，所以这一页的组件也可访问这四个名称。它们的提供方仅接受主进程组件发的调用：页面直接调发送、语音输入、翻译、外接输入引擎不起作用，发送、开始或停止语音输入、按键、选候选通过 `ctx.kb.act` 实现。
- 输入语言的字形：候选栏、展开的候选、输入框各自把输入语言(当前模式的 `lang`)写在自己元素的 `lang` 上，三处均按它选字体(繁体模式用繁体字体)；英文没有专用字体，用界面语言的。

状态的字段、操作的种类见 [SDK](sdk.md)，类型在 `sdk/keyboard.ts`；输入法组件怎么处理每个操作见 [输入法](input-method.md)。

### 经典外壳

`components/shell-classic/`，清单：

```json
{
  "id": "yanuo.shell-classic",
  "panel": {
    "page": "panel.js", "width": 1400, "height": 490, "fps": 60,
    "meters": 0.8, "minMeters": 0.4, "maxMeters": 1.6,
    "spawn": "low", "keep": true, "sound": true, "focusable": false,
    "slots": {
      "candidates": { "single": true, "name": { "zh-Hans": "候选栏", "en": "Candidate bar" } },
      "textfield": { "single": true, "name": { "zh-Hans": "输入框", "en": "Text field" } },
      "layout": { "name": { "zh-Hans": "键盘布局", "en": "Keyboard layout" } },
      "sidepage": { "name": { "zh-Hans": "侧栏页", "en": "Side pages" } },
      "sidebutton": { "name": { "zh-Hans": "侧栏按钮", "en": "Side buttons" } }
    }
  }
}
```

五个插槽的 `name` 各写了五种界面语言(上面只列两种)，组件列表里挂进这些插槽的部件按它显示类别。

画面(`src/Shell.vue`)从上到下：

- 候选栏插槽(高 52px)、输入框插槽(高 56px)。
- 主体，标着 `data-region="body"`：左边是键区插槽；右边 340px 宽，里面是侧栏页插槽和一条 52px 宽的竖栏，竖栏上面是页签，下面是侧栏按钮插槽。

外壳负责的四项功能：

- **页签**：依据 `ctx.panel.parts('sidepage')` 绘制，侧栏页多于一页时才显示。点页签选中那一页，其余侧栏页的元素设成 `hidden`；选过的那页不在了就回到第一页(`src/tabs.ts`)。页签图标是把组件的 svg 文件读成文字内联进来的，因此随文字颜色变化；没有图标的页签显示名字的第一个字，图标无法读取时同样如此，并记一行 `cannot read the tab icon of <组件 id>: …`(warn)。
- **缺件提示**：候选栏、输入框、键区的插槽里没有部件时，在插槽里放一条「缺少…组件」(`.fox-notice`，五种界面语言的文字在 `src/words.ts`)。
- **键区显示哪个布局**：键区的插槽里可以同时有几个布局(D68、九宫格……)。外壳显示 `ctx.panel.selected('layout')` 指定的布局(输入法按当前语言指定)，未指定或指定的布局不存在时显示第一个，其余的元素设成 `hidden`；规则和页签选侧栏页是同一个(`src/tabs.ts` 的 `activePage`)。外壳自己不读输入状态。
- **面板宽度随键区调整**：显示着的那个布局报了想要的宽度(`preferred.width`)时，键区的插槽即为该宽度，面板的宽度改成「留白 16 + 键区 + 间隔 10 + 右侧面板 340 + 留白 16」(`src/frame.ts` 的 `panelWidth`，样式里的这几个数也从那里来)；候选栏、输入框随面板宽度调整，右侧面板不变。没报时键区占满余下的宽度，面板回到清单的 1400。预装的 D68 布局不报；预装的九宫格键盘(`components/layout-t9/`)报「插槽的高度 × 1.67」，面板宽度变为 934：切到九宫格拼音时面板变窄，切回别的语言时恢复。

### 候选栏

`components/candidates/src/`：

- **候选目录**(`book.ts` 的 `CandidateBook`)：键盘状态里的候选是开头一段，`candidatesNext` 不是 `null` 时后面还有。目录从这一段起，排不满、翻到头时用 `kb.candidateSlice` 往后续取并拼接；状态里的候选换了一批就重建目录。候选栏的一行和展开后的一页分别记录翻页位置(翻过的各页的起点)，共用一份目录。
- **一行**(`Bar.vue`)：从当前起点起最多渲染 40 个候选，量出完整放得下几个，放不下的隐藏；在第一行时第一个候选高亮。这一行没排满、后面还有没取的候选时续取。点一个候选发 `select`。
- **联想词**(`ui.ts` 的 `predicting`、`bookOf`、`pick`)：键盘状态里没有候选而有联想词(`predictions`)时，目录是联想词的，不续取；均不高亮(空格不选它们)，点一个发 `predict`，带它的文字。有候选时列候选。
- **展开**(`More.vue`)：右端的按钮展开或收起。展开层盖住外壳的 `body` 区域(点空白处不关)，每次展开从第一页看起；按实际排版量出一页完整放得下几个，没排满时续取到排得满，排满后预取下一页。右侧的上下按钮翻页，往回翻回到翻过的那一页的起点；选了字就收起。
- 收到 `kb/page`：展开时翻一页，否则翻候选栏的一行；翻到已有候选的末尾、后面还有没取的时先续取再翻。
- 候选和联想词均清空时收起。续取失败记一行日志，视为已全部获取。

### 输入框

`components/textfield/src/TextField.vue`：

- 文字按字素排开；光标处显示输入串(带它自己的光标)，没有输入串时显示语音输入中的半句。光标始终滚动到可见范围内。
- 点在一个字的左半 / 右半，光标放到它前面 / 后面(`caret`)；点空白处放到末尾；按住拖动选中一段(`range`)；双击选中一个词。
- 右端四个按钮：清空(`clear`)、复制(`copy`)、语音输入(`dictate`，语音输入不可用时禁用)、发送(`send`，大键音)。

### 语音条和按住说话

语音输入有两种开始方式，样子不同；两者都读输入状态的 `dictationRun`(这一次语音输入，见 [输入法](input-method.md#语音输入))和 `kb.voice`(音量 `level`、自动结束的倒计时 `ending`：输入法组件的页面部分从远程服务 `dictation` 提供方的状态里收窄出的两项)。

**语音条**(点语音输入按钮，或跟随 VRChat 静音键开始；`dictationRun.hold` 为假)：

- 输入框一行替换为同样大小的语音条(`TextField.vue`)：收音时边框为强调色，整条是波形，右端只保留高亮的语音输入按钮，清空、复制、发送不显示。输入框里已有的文字期间不显示，结束后恢复。
- 候选栏(`Bar.vue`，`ui.ts` 的 `speechOf`)显示这一次识别出的文字：已说完的(`dictationRun.said`)为正常颜色，正在说的半句(`dictation`)为灰色，放不下时保持末尾可见。说完的句子同时已插入输入框。
- `kb.voice.ending` 不为 `null`(连续没有声音达到自动结束时间的一半)：波形变为灰色平线，边框变灰，右边写「N 秒后结束」(`left` 向上取整)，底边的细线宽度为 `left / span`；再有声音时恢复。
- `dictationRun.waiting` 为真(已停止，等结果)：三个圆点和「正在识别」，语音输入按钮不高亮、可以点它开始下一次；候选栏里尚无文字时显示「识别完成后文字进入输入框」。结果到齐(`dictationRun` 变为 `null`)后恢复输入框和候选。

**按住空格说话**(`dictationRun.hold` 为真)：

- 判断在 `components/_shared/space-hold.ts`(`spaceHold`，全键盘 `Keys.vue` 和九宫格共用)。可用的条件(`canHold`)：键盘设置 `holdToDictate` 开着(快捷设置里的「按住空格说话」，默认开)、语音输入可用且不在语音输入中、没有输入串和候选。不可用时空格和平常一样(有输入串时选第一个候选，按住连发)。
- 可用时空格按下不立即输入：按住满 0.4 秒(`HOLD_MS`)发 `dictateHold` 开始，期间不连发；不满即松开输入一个空格。松开只看 `document` 的 `mouseup`(VR 里是扳机松开)，指针移出空格不算。松开后发 `dictateHold` 结束。
- 期间空格保持按下的样子(类 `held`)，正上方是浮窗(`components/_shared/VoiceFloat.vue`，360 × 112，画在空格键的元素里、不接收点击，不经宿主的弹层：弹层会挡住整个键盘的点击)：收音时是波形和「松开结束」，松开后等结果时是三个圆点和「正在识别」，结果到齐后消失。输入框不变，半句显示在光标处，语音输入按钮高亮。
- 按住说话不自动结束。

波形是 `components/_shared/Wave.vue`(尺寸和计算在 `wave.ts`)：一排宽 4、间隔 4 像素的竖条，每 100 毫秒把此刻的音量加在右端、其余左移，高度 4–40 像素，竖条数随宽度而定；取不到音量(识别服务自己取得声音)时是平线。

### 按键渲染

`components/keys` 是服务组件，页面代码提供 `keys` 服务，三个方法：`mount(part, raw)` 校验布局 JSON(`raw`)、画进部件 `part` 的插槽，返回卸载函数——键区用按键渲染组件自己的上下文画(键盘状态、文案)，部件的上下文只用它的 `slot` 和 `log`，语言键的处理经属性 `langKey` 传给键区组件 `Keys.vue`；`langKey(key)` 是语言键按下时做的事(见下面的语言键)，`key` 是按下的那个键的元素；`voiceFloat(key)` 在空格键的元素里挂上按住说话的浮窗、返回卸载函数，自己画键的布局组件(九宫格)用它。只有布局 JSON 的布局组件在清单里写 `data`、`renderer: "keys"` 和 `requires: { "keys": {} }`，按键渲染没开时布局组件不生效，键区的位置显示「缺少键盘布局组件」。

布局 JSON 的格式和限制见 [组件格式](components.md)，校验在 `components/keys/src/layout.ts`。不合格时往运行日志记 `layout is invalid: …`，插槽里显示第一条原因。

画法(`components/keys/src/Keys.vue`)：

- 1u 取「可用宽度 ÷ 最宽一行的 u 数」和「可用高度 ÷ 行数」中的较小值，下限 16px，插槽大小变了重新算。键宽是 `units × 1u − 间隙`，整块键区在插槽里居中。
- `code` 键发 `{ kind: 'key', code, shift }`：`letter` 键的 `shift` 是 Shift 和 Caps 合起来的大小写，其他键的 `shift` 就是 Shift。`text` 键发 `{ kind: 'text' }`，不经过输入法。
- Shift 按一次作用于一个字符(打了一个 `letter`、`dual`、`text` 键后松开)，450 毫秒内连按两次锁定，锁定时再按一次解除。Caps 只影响字母(`letter` 键，和两个字符串是一对大小写的 `text` 键)，和 Shift 同时按下时相互抵消。
- 带 `repeat` 的键按住 420 毫秒后每 55 毫秒发一次，连发的 `key` 操作带 `repeat: true`，松开鼠标、移出键区或键区卸载时停。时长和做法在 `components/_shared/key-hold.ts`，和九宫格的退格共用。
- 当前语言有键帽(`keycaps`)时，字母键中间印键帽的字，左上角印拉丁字母，右上角印 Shift 的字；Shift 按下时中间和右上角对调。
- `pgup` / `pgdn` 调 `ctx.kb.page(-1)` / `ctx.kb.page(1)`。

语言键(`fn: "lang"`)按开着的语言数量变。按下后的行为仅由服务统一实现(`ctx.keys.langKey`，规则在 `src/lang-key.ts`)：按布局 JSON 画的键盘调它，自己画键的布局组件的语言键也调它(清单写 `requires: { "keys": {} }`、插件写 `inject: ['keys']`)，所以哪种键盘上语言键都是一个行为。

| 开着的语言 | 语言键 |
|---|---|
| 没有或一种 | 印当前语言的简称，不能按 |
| 两种 | 印「甲/乙」，当前的加深；按一下换成另一种 |
| 多于两种 | 印当前语言的简称和「▴」；按一下打开 / 关闭语言面板 |

语言面板(`LangPicker.vue`)是弹层，整页只有一个(键区的插槽里同时挂着几个布局时也是)：左边对齐所按的语言键，底边在语言键上沿上方 8px，列出开着的语言，多于 6 种时排成两列。点一行切到那种语言(模式沿用它上次用的)并关闭面板，点击面板外部亦关闭。

模式键(`fn: "mode"`)印当前语言各模式的字(模式的 `key`，按界面语言取)，用「/」隔开，当前的加深；按一下换到下一个模式。只有一种模式时不能按。

### 侧栏页和侧栏按钮

| 组件 | 做什么 |
|---|---|
| 快捷设置 | 五个开关：输入状态展示(`showTyping`)、自动送出(`autoSend`)、PIN 消息(`pinMessage`)、联想词(`predict`)、按住空格说话(`holdToDictate`)，各发一个 `settings` 操作；「发送到」列出装着的发送目标，点一下开关它的组件(一个都没装时不显示)；底部是「清除聊天气泡」(`clearOutputs`) |
| 小键盘 | 数字和 `=` `/` `*` `-` `+` `.` 直接插入(`text`)；Enter 发回车键 |
| 特殊符号 | 30 个聊天常用符号，点一下插入 |
| 常用语 | 设置 `phrases`(表格，每行一句)里的各句各一个按钮，点一下插入(`text`)；设置 `send` 启用时随后发送(`send`)。这一列能滚动，按钮在 click 时才插入 |
| 粘贴 | 发 `paste` |
| 日夜切换 | 读 `ctx.panel.dark`，按一下调 `ctx.panel.setDark`：全部面板一起换深色 / 浅色。它不用 `kb`，输入法关着时也在 |

各项设置的作用见 [输入法](input-method.md) 的「键盘设置」。

九宫格键盘(`components/layout-t9`)的键区：

- 中间三行三列是分词键和八个字母键，右上角印数字；字母键发这一组的第一个字母(`ABC` 发 `KeyA`，`DEF` 发 `KeyD`……)，分词键只在输入中才发。
- 左边一列是 20 个标点，直接插入：一屏四个，最前是「，。？！」，按住上下拖动显示其余的(、：；……“”（）～——《》@#&*)，右侧的细条标出滚动到的位置。这一列能滚动，其中的键在 `click` 时响应，拖动不插入标点。
- 输入法给出可选读法(键盘状态的 `spellings` 不为空)时，左边一列换为这些读法，输入串正在使用的读法加亮；点一个发 `spell` 操作，该音节固定为此读法，随后列出下一个音节的读法。选用一个读法、列出的读法变化、读法和标点互换时回到最前，其余的状态变化保持滚动到的位置。
- 右边一列是退格(按住连发)、重输(输入中发 Delete，清除未完成的输入串)、0。
- 最下面一行：语言键、`123`(数字页的开关：开着时中间九个键是 1–9，直接插入)、空格、模式键、回车。语言键按下交给按键渲染服务(`ctx.keys.langKey`)，和全键盘上的一个行为。
- 键区是公共的 `.card`，每个键是公共的 `.key`，底色、圆角、按下的样子随皮肤和深色模式变化；页面代码仅负责布局和文字。
- 键区的宽高比是固定的(宽 167、高 100)：按插槽的高度算出宽度，用 `ctx.slot.prefer` 报给外壳，键盘面板据此调整为恰好容纳它的宽度。中间九个键在 `src/page.ts` 开头的 `MAIN`(字母组和键位取自 `components/_shared/t9-keys.ts` 的对照表)，标点列在 `PUNCT`。

## 手柄输入面板

预装组件 `components/pad-input`(`yanuo.pad-input`，装上时关着)：一块手柄输入面板(清单声明了 `panel.pieces`)，长按左摇杆后使用手柄按键输入九宫格拼音。清单的 `requires` 里 `keyboard`(页面中使用 `kb`)和布局名 `t9-keys` 为必需，`panels` 为可选(读取已连接手柄的种类和是否处于手柄输入)。显示方的切分方式和跟随设备的方式见 [SteamVR 悬浮面板](steamvr.md#手柄输入)。

页面 600 × 340(纹理 2 倍)，包含四块，与清单的 `pieces` 一一对应：

| 块 | 页面上的范围 | 跟随 | 内容 |
|---|---|---|---|
| 输入栏 | `[0, 280, 416, 60]` | 头显，眼睛前下方 | 输入框中的文字和选中的候选(蓝色文字)、光标；超出宽度时仅显示末尾。没有启用九宫格语言、输入法正在部署或输入引擎无法使用时显示提示 |
| 左手按键牌 | `[0, 0, 160, 230]` | 左手柄外侧 | 扳机 GHI、Y ABC、X DEF、握把 JKL，「按摇杆 退出」 |
| 右手按键牌 | `[160, 0, 160, 230]` | 右手柄外侧 | 扳机 MNO、B TUV、A WXYZ、握把 PQRS，「推摇杆 选择」「按摇杆 删除」 |
| 轮盘 | `[320, 0, 280, 280]` | 右手柄内侧 | 8 格，0 为正上方，按顺时针编号；中央是正在拼写的拼音 |

规则(`src/flow.ts`，纯函数)：

- **按键**：输入按键牌上标示的内容。八个键向输入法发送九宫格的键位(`KeyG`、`KeyA`、`KeyD`、`KeyJ`、`KeyM`、`KeyT`、`KeyW`、`KeyP`，取自 `components/_shared/t9-keys.ts` 的对照表)；数字页插入按键牌上的数字(排列与手机九宫格一致：左手 4、2、3、5，右手 6、8、9、7)；按下右摇杆发送退格。按下的行变为蓝色。Index 手柄双手的面键均为 B、A。
- **右摇杆**：推向一格时选中该格(候选在输入栏中预览)，回中时确认；保持推动时可切换到其他格；推向空格子时忽略。
- **轮盘**：未拼字时为「，。？！」、发送(正下方，与首选候选的方向相反)、～、空格、123；拼字时第一批 7 个候选、左上为「更多」，之后每批 6 个、正左为「返回」，没有更多候选时左上为空；数字页为 1、0、.、:、发送、-、空格、拼音。选择候选、输入或删除字母后回到第一批。候选不足一批时页面用 `kb.candidateSlice` 续取。
- **语言**(`src/lang.ts`，由主进程部分执行)：是否处于手柄输入由显示方给出——远程服务 `panels` 的状态中 `pad` 为本组件的 id。九宫格语言是已启用的语言中布局名(`layoutName`)为 `t9-keys` 的，预装的是九宫格拼音，外接输入引擎给的也算。进入时，当前语言不是九宫格语言的切换到第一种，退出时若仍为九宫格语言则切回原来的语言。待切回的语言存在组件数据的 `previousLang` 键里，手柄输入期间组件重载、程序退出后仍可切回；该语言不在键盘的语言中时(程序启动后外接输入引擎尚未登记、语言已停用)继续保留，可用后切回，此间用户换成别的语言则作废。`panels` 的状态为 `null`(没有生效的显示方，或它尚未发布过状态)时按未处于手柄输入处理：显示方停止时手柄输入随之结束，切回原来的语言。主进程部分订阅 `panels` 之后才读取 `previousLang`，核心按次序处理一个进程发来的消息，订阅时立即回复当前状态(见 [组件进程](component-process.md#远程服务))，因此读出时该状态已送达，手柄输入期间重载不会提前切回。九宫格键盘(`t9-keys` 的提供者)未启用时手柄输入不算在用，长按左摇杆无效，组件详情里列出缺少的服务；在主窗口打开手柄输入时九宫格键盘一并打开。语言没有布局名可供清单声明，没有启用九宫格语言时手柄输入仍可进入，由输入栏提示需要启用。
- 输入法正在部署(键盘状态的 `status` 为 `deploying`)、输入引擎无法使用(`failed`)时由输入栏分别提示。输入法组件的整页遮盖和顶部提示在切成几块显示的面板上(`ctx.panel.pieced` 为真)不打开。
- 设置 `hints`(显示按键提示，默认开启)：关闭时不显示两块按键牌。

文件：`src/panel.ts`(根组件：接入 `kb`、`ctx.panel.onSignal`(收到的值用 `readPad` 收窄)，显示和隐藏时重置状态)，`src/flow.ts`(规则)，`src/view.ts`(画面，配色和尺寸在文件顶部)，`src/words.ts`(页面上的文字)，`src/state.ts`(远程服务 `panels` 的状态收窄为是否已连接和手柄的种类，以及本组件的面板是否处于手柄输入)。主进程部分 `src/main.ts` 将显示方的状态经 `ctx.state` 发布给主窗口部分(`src/host.ts`，没收到过时按未连接显示)，收到 `yanuo.pad-input/bindings` 时调用 `panels` 的 `bindings()`；主窗口部分 `src/window.ts` 在本组件的详情中添加「按键」一节(`src/KeysSection.vue`：双手的按键对照表、摇杆的用法、「打开绑定界面」——连接 SteamVR 后可用；手柄为 Vive 时开头显示说明)。测试 `test/pad-input.test.ts`。

## 媒体页面

媒体页面(`fox://host/media.html`，`src/panel/media.ts`)是一个不显示的窗口，用于运行组件的 `media` 入口：播放声音的、用麦克风的组件(预装的语音合成、语音输入)各有一个。Node 的组件进程不能播放音频和打开麦克风，这些事放在浏览器环境里做。

- 计划(`MediaPlan`，`src/main/components/plans.ts` 的 `mediaPlan`)：在用的组件里清单写了 `media` 入口的，按组件顺序加载。一个加载失败(已记进运行日志)不影响后面的。
- 和面板页面用同一份窄 preload 和 `src/panel/services.ts`：每个组件有 `id`、`config`、`storage`、`bus`、`log`、`relay`。根上下文上没有全局服务：没有插槽、弹层、`i18n`、`panel`。组件的页面部分和自己的主进程部分用 `ctx.bus` 通信。
- 生命周期(`src/main/pages.ts` 的 `MediaPage`)：有要加载的组件时才开窗口，一个都没有时关掉；计划(含各组件的设置)变了就重载页面。重载是整页的：别的组件的设置变了，这一页里每个组件的媒体页部分都重新加载，开着的麦克风、正在播放的声音随之停止，主进程部分不知道；需要恢复工作的组件让媒体页部分加载好时经总线报一次，由主进程部分重新开启所需功能(预装的语音输入组件这样做)。面板页面重载、有没有显示方都不影响它。窗口关掉了后台节流，隐藏时定时器和音频仍正常运行。
- 麦克风(`audio`)和摄像头(`video`)的权限分别判定，只允许这个窗口采集；同时申请两者时逐项检查。主窗口只能查询设备信息(设置里选设备用)，面板页面查不到也申请不到。`media` 请求和查询必须带明确的媒体类型，其余权限对哪个页面都一律拒绝(`src/main/senders.ts` 的 `limitPermissions`)。
- 窗口登记为媒体页面：能调的 IPC 只有取计划和外观、远程服务的订阅和调用、总线、组件数据、写日志；组件数据、日志、总线频道、远程服务的限制和面板页面一样，按这一页加载的组件算。可访问的远程服务按清单算，不分这个名字是组件的主进程部分还是页面部分在用：预装的语音输入组件清单写了 `recognizer`、`keyboard`、`osc`(它的主进程部分用)，它开着时媒体页面里的组件同样可访问 `keyboard` 和 `recognizer`；语音合成组件写了 `synthesizer`，它开着时媒体页面也可访问 `synthesizer`(合成服务、识别服务不收页面发的调用，键盘的识别结果仅接受生效的语音输入提供方的主进程部分发的)。
- 内容安全策略(`src/panel/media.html`)另外允许 `blob:` 脚本和 `blob:` / `data:` 媒体：语音输入组件的音频处理脚本(AudioWorklet)、语音合成组件播放的音频都是 `blob:` 地址。同样没有放行外站，不能嵌框架、不能开 worker。

播放和麦克风的具体流程见 [语音合成、语音输入、翻译](voice.md)。

## 画布页面

画布页面(`fox://<组件 id>.canvas/canvas.html`，`src/panel/canvas.ts`)是主进程组件用 `ctx.canvas.open(入口, 选项)` 开的离屏页面：只加载这个组件包里的一个入口，画出的帧交给它；它经 `ctx.xr` 把这一页当作悬浮层的来源(`{ canvas: 入口 }`)时，帧直接交给 VR 运行时。面板目录里没有它，没有窗口方式。谁能开、上限、保留期见 [组件进程](component-process.md#画布页面)，接口见 [SDK](sdk.md#画布页面ctxcanvas)。预装的截图翻译组件用它画译文(见 [截图翻译](screen-translate.md#译文页和悬浮层))。

- 每个组件的主机名不同，各是一个源，和面板页面、主窗口都分开；一个组件的几张画布页面同一个源。这一页是谁的由核心按窗口识别，不看地址。
- 计划(`CanvasPlan`，`src/main/components/plans.ts` 的 `canvasPlan`)：开它的组件 id、这个入口(地址带入口文件的修改时间，带这个组件的设置)、可访问的远程服务名(它清单 `requires` 里的)。计划变了核心让这一页重载；深色和界面语言变了只换外观。
- 宿主页里只有一个元素 `#root`(类 `fox-canvas fox-theme`)：铺满整页，底是透明的，即入口的 `ctx.slot.el`。没有弹层容器、插槽和部件、按键音、拖动滚动。
- 入口拿到 `CanvasContext`：`id`、`config`、`storage`、`bus`、`log`、`relay`、`slot`，全局服务只有 `i18n`。没有 `panel`、`overlay`，也没有别的组件在面板页面里提供的服务(`kb`、`keys`)。
- 和面板页面用同一份窄 preload、同一份内容安全策略(无法访问外部地址，不能嵌框架、不能开 worker)和 `src/panel/services.ts`；页面登记为画布页面(`src/main/senders.ts`)：能调的 IPC 只有取计划和外观、远程服务的订阅和调用、总线、组件数据、写日志，都只能用开它的组件的 id、频道和它声明了的远程服务。换深色、收起自己、改自己的宽高是面板页面才有的。
- 入口文件：预装组件的 `src/canvas.ts` 由构建打成 `canvas.js`(`scripts/build.ts`)，主进程部分用 `ctx.canvas.open('canvas.js', …)` 开。入口不写在清单里，装 zip 时不检查它在不在包里：写错的在开的时候得到 `failed`(`no such entry`)。
- 页面只在画面变了时出帧，停画期间不出帧。要知道「这一版内容画好了」的组件让页面经总线回执，并在收到回执后用把手的 `repaint()` 让页面重画一帧：带着这一版的那一帧可能在回执之前就交出去了。页面是悬浮层的来源时，快照里该层的 `repaint` 不小于返回的编号，即表示重画的一帧已在纹理里。

## 源码

| 文件 | 内容 |
|---|---|
| `src/panel/panel.html`、`main.ts` | 面板页面宿主：取计划和外观、根上下文、根组件、弹层、字体和深色 |
| `src/panel/canvas.html`、`canvas.ts` | 画布页面宿主：取计划和外观、根上下文、加载指定的入口 |
| `src/panel/look.ts`、`slot.ts` | 面板页面宿主和画布页面宿主共用：页面的外观和 `i18n` 服务(`followLook` 把界面语言和深色写到元素上)，组件自己的元素 `ctx.slot` |
| `src/panel/parts.ts` | 部件怎么挂进根组件的插槽；组件加载失败时放的标记(`markFailed`) |
| `src/panel/drag-scroll.ts` | 拖动滚动：判断和计算是纯函数，`watchDrag` 绑定鼠标事件，`installDragScroll` 安装到页面文档 |
| `src/panel/services.ts` | 面板页面、画布页面和媒体页面共用的组件服务和组件加载、等服务的日志 |
| `src/panel/relay.ts` | 页面里的远程服务：订阅、调用、状态按字段更新 |
| `src/panel/style.css`、`click.ts` | 公共样式、按键音 |
| `src/panel/media.html`、`media.ts` | 媒体页面 |
| `src/preload/page.ts` | 面板页面、画布页面和媒体页面的 preload(`PageApi`) |
| `src/main/panels.ts`、`panel-window.ts` | 核心持有的面板页面和画布页面、页面窗口的适配 |
| `src/main/page-bus.ts` | 总线在页面一侧的登记和投递 |
| `src/main/states.ts`、`src/shared/state-refs.ts` | 组件的状态：核心记着各组件最新的一份并发给读得到的页面；页面一侧每个组件一个响应式的值(主窗口也用) |
| `src/main/pages.ts` | 媒体页面窗口 |
| `src/main/senders.ts`、`src/main/ipc.ts` | 各窗口是哪种页面的登记、权限和页面限制；页面 IPC 的注册和每个通道谁能调 |
| `sdk/keyboard.ts` | 输入状态、操作、语言、键盘设置、页面 `kb` 服务的类型(输入法组件的约定) |
| `components/ime/src/page.ts`、`veil.ts`、`empty.ts` | 输入法组件的页面部分(`kb` 服务)、输入引擎不能用时的提示、空状态 |
| `components/_shared/` | 预装页面组件共用的代码(Vue 挂载、图标、侧栏按钮、键位判断) |
