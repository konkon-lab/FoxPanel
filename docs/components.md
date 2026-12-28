# 组件格式

FoxPanel 的面板、面板里的部件(候选栏、输入框、键盘布局、侧栏页、侧栏按钮)、皮肤、语言、服务(发送目标、语音输入、翻译、语音合成都是服务)都是组件。预装组件与第三方组件没有区别：都在主窗口 组件 页里装、开关、排序、改设置、卸载。

## 组件包

```
俄文键盘.zip
├─ component.json   清单
├─ layout.json      (清单里写到的文件：panel.js、page.js、layout.json、skin.css、rime/ …)
├─ icon.svg         图标(可选)
└─ LICENSE
```

`component.json` 也可以放在 zip 里唯一的子文件夹中(直接压缩一个文件夹的情况)。`npm run pack:component <文件夹>` 先校验清单再打成 `release/components/<id>.zip`。几个组件一起发布的组合包见 [组合包的 pack.json](#组合包的-packjson)。

开发时在主窗口 设置 → 常规 打开「开发者模式」，再到 组件 页的「安装组件」菜单里用「从文件夹加载」选组件文件夹；清单、布局 JSON、面板和页面的入口文件、皮肤 css、主进程入口保存后自动生效，主窗口入口要手动重载(见 [写一个组件](develop.md))。

## component.json

```json
{
  "id": "yanuo.layout-ru",
  "slot": "layout",
  "name": { "zh-Hans": "俄文键盘", "en": "Russian keyboard" },
  "description": { "zh-Hans": "ЙЦУКЕН 布局" },
  "version": "1.0.0",
  "author": "yanuo",
  "license": "MIT",
  "sdk": "^0.5.0-beta.1",
  "provides": { "full-keys": {} },
  "requires": { "keys": {} },
  "data": "layout.json",
  "renderer": "keys"
}
```

清单没有类别字段：组件是什么由它写了哪些字段定(见「形式」)。

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | `作者.名字`，只用小写字母、数字和 `-`。同 id 再装一次 = 升级(开关、设置、secret、组件数据都保留) |
| `name` | 是 | 名字：一个字符串，或按界面语言 `{ "zh-Hans", "zh-Hant", "ja", "en", "ko" }`(缺的依次用简体中文、英文、第一个) |
| `version` | 是 | `x.y.z` |
| `author` `license` | 是 | |
| `sdk` | 是 | 适用的程序版本，见「适用的程序版本」。组合包里的组件不写，写在包的 `pack.json` 里 |
| `description` | | 说明，写法同 `name` |
| `icon` | | 图标 svg(侧栏页的页签、组件页里显示)，用 `currentColor` 画线条 |
| `page` | | 面板页面里的代码的入口(ES 模块，见「代码」)：部件和服务组件的页面部分，要和 `slot` 一起写(部件)，或清单有 `provides`(在面板页面里提供服务)。`slot` 和 `provides` 都写时是部件：页面代码只在插槽里加载，别的组件 `requires` 它提供的名字不会把它带进那个组件所在的面板页面。面板的根组件入口写在 `panel.page`，主窗口里的代码写在 `window` |
| `media` | | 媒体页面入口(ES 模块)：跑在隐藏的媒体页面里，能播放音频、打开麦克风或摄像头；哪种组件都能写 |
| `panel` | | 提供一块面板，见「面板」；哪种组件都能写 |
| `window` | | 主窗口入口(ES 模块)，哪种组件都能写：登记主窗口的页面、给主窗口组件提供服务、往主窗口的插槽放内容(仪表盘卡片、组件详情里的一节) |
| `main` | | 主进程入口(ES 模块，跑在组件进程里) |
| `process` | | `main` 跑在哪个组件进程：`"own"` = 自己一个进程，不和别的组件共用；别的名字(小写字母、数字和 `-`)= 写了同一个名字的组件共用一个进程，互相能 `inject` 对方的服务对象；未填写时使用公共进程。`own` 是留给独立进程的写法，几个组件都写 `"own"` 时各自一个进程、不会合在一起，如需共用，须另行指定进程名。要和 `main` 一起写(见 [组件进程](component-process.md)) |
| `slot` | | 部件挂进的插槽名(小写字母、数字和 `-`)：面板清单 `panel.slots` 里起的名字。写了的组件是部件，要有 `page` 或 `data` |
| `data` | | 没有页面代码的部件的数据(JSON 文件)，交给 `renderer` 写的服务来画；要和 `slot`、`renderer` 一起写，不和 `page` 一起写。键盘布局的布局 JSON 写在这里 |
| `renderer` | | 画 `data` 的服务名，要是清单 `requires` 里写了的；面板页面等这个服务，调它的 `mount(部件的上下文, 数据)`。预装的按键渲染是 `keys` |
| `skin` | | 皮肤 css |
| `contributes` | | 给服务的数据：`{ "<服务名>": 数据 }`，键是服务名(小写字母、数字和 `-`)。核心只转交，数据的格式由提供那个服务的组件校验。写在这里的服务名须同时写在 `requires` 里，必需与否由那里定：写成可选的，没有在用的组件提供时这个组件照常加载，数据不起作用。语言的数据写在 `keyboard` 下(见「语言」；不合格的语言在输入法组件的日志里报出并跳过)，记用量的组件的币种和单位写在 `usage` 下(见 [用量和费用](usage.md#声明和记账))，仪表盘上的快捷设置卡写在 `dashboard` 下(见 [主窗口](main-window.md#仪表盘)) |
| `accepts` | | 提供服务的组件给扩展点起的名字：`{ "<服务名>": 名字 }`，说明别的组件在 `contributes` 里给这个服务的数据叫什么。名字的写法同 `name`，服务名要在自己的 `provides` 里 |
| `config` | | 设置，Schema 声明(见下)，组件页按它生成表单 |
| `enabled` | | `false` 表示安装后默认停用(例如需先填写 API Key 的组件)，默认 `true` |
| `repository` `bugs` | | 存储库、问题反馈的网址(http / https)，组件详情里显示成按钮 |
| `provides` | | 提供的服务：`{ "<服务名>": {} }`(服务名用小写字母、数字和 `-`)，哪种组件都能写；布局写的是给语言依赖的布局名。服务名下可写服务接口的版本 `version`。见「服务」 |
| `requires` | | 用到的服务：`{ "<服务名>": {} }`，哪种组件都能写。默认为必需，没有在用的组件提供时这个组件不加载；没有提供者也能工作的写 `{ "optional": true }`，全部提供者都用的写 `{ "every": true }`，两项可以同时写；只接受某些版本的写 `{ "version": "<版本范围>" }`。声明后才能使用该名称的远程服务。必需的服务的提供者在设置项上写了 `expose` 的那些项，主进程组件按 `ctx.exposed["<服务名>"]` 读(见「交出设置和共用密钥」)。见「服务」 |

文件路径都是组件包里的相对路径，不能有 `..`。最外层只认上表里的字段，写了别的字段报错「未知字段 <名字>」。`panel`、`slot`、`skin`、`contributes`、`page`、`media`、`window`、`main`、`provides`、`config` 一样都没写时报「清单无有效内容：panel、slot、skin、contributes、page、media、window、main、provides、config 至少须声明一项」。

所有组件均可停用，停用后造成的功能缺失由用户自行负责。

### 适用的程序版本

`sdk` 是版本范围，按 npm 的写法，写在包根目录的清单里：单个组件写在 `component.json`，组合包写在 `pack.json`，整包只写一次。常用的写法见 [写一个组件](develop.md#适用的程序版本)。

安装、加载和打包组件时先看 `sdk`，再检查清单的其余内容，因此版本不适用时只报版本，不报不认识的字段。不适用的包不能安装，装着的不加载(见 [组件管理](component-manager.md#不能使用的包))：

| 情况 | 结果 |
|---|---|
| 范围含当前的程序版本 | 适用。测试版(如 `0.5.0-beta.2`)按版本次序比较 |
| 范围不含当前的程序版本 | 当前版本低于范围里最低的版本时，程序太旧；其余为程序太新，只适用于更早程序的范围(如 `^0.4.0`)也是 |
| 没写或留空 | 没有写明适用的程序版本，不能使用 |
| 不是版本范围，或范围不含任何版本 | 清单错误 |
| 范围含当前的程序版本，又含 0.5.0-beta.1 之前的，例如 `>=0.4.0`、`*`、`<0.6.0` | 清单错误：那些程序不认识带 `sdk` 的清单 |
| 组合包里的组件写了 `sdk` | 清单错误，整个包不能使用 |

### 形式

界面上显示的类别是由清单的字段推出的形式(`src/shared/manifest.ts` 的 `shapeOf`，结果是 `{ form, of? }`)。从上往下取第一条符合的：

| 形式 `form` | 是什么 | 由哪些字段定 | `of` | 界面上的名字从哪来 | 同时开 |
|---|---|---|---|---|---|
| `panel` | 面板：一块 VR 里的网页面，入口是面板的根组件 | 写了 `panel` | | 界面自带的文案 | 多个；各有各的页面 |
| `part` | 部件：挂进面板的一个插槽 | 写了 `slot`(要有 `page`，或 `data` 加 `renderer`) | 插槽名 | 面板清单 `panel.slots` 里给那个插槽写的 `name` | 单选的插槽(面板给它写了 `single`)仅放入被选用的部件，也可以都不用；别的插槽多个，可排序 |
| `skin` | 皮肤 | 写了 `skin` | | 界面自带的文案 | 选用的那一个，也可以都不用 |
| `data` | 数据：只给某个服务数据 | 写了 `contributes`，没有 `main`、`page`、`media`、`window` 入口，不提供服务 | `contributes` 的第一个服务名 | 提供那个服务的组件清单 `accepts` 里给它写的名字 | 多个，可排序 |
| `window` | 主窗口页面：侧栏入口和一整页(见 [主窗口](main-window.md)) | 有 `window` 入口，并且不提供服务，或没有 `main`、`page`、`media` 入口 | | 界面自带的文案 | 多个，按顺序排 |
| `service` | 服务：给声明 `requires` 的组件用。可以只有设置，在设置项上写 `expose` 交给使用方(比如阿里云的 API Key 和地址、DeepSeek 的 API Key)；也可以带代码，用 `ctx.provide` 提供服务对象：`main` 在组件进程(如 OSC、用量)，`page` 在用到它的面板页面(如按键渲染)，`window` 在主窗口 | 其余的 | | 界面自带的文案 | 多个 |

- 部件和数据的名字由开这个扩展点的组件起：面板在 `panel.slots` 里给插槽写 `name`，提供服务的组件在 `accepts` 里给别的组件贡献的数据写名字。几个组件都给同一个插槽、同一个服务起了名字时取组件顺序最前的；无组件命名时组件列表的对应行不显示名称(`label`)。
- 预装的键盘面板(经典外壳)有五个插槽：候选栏 `candidates`、输入框 `textfield`(这两个是单选的)、键盘布局 `layout`、侧栏页 `sidepage`、侧栏按钮 `sidebutton`。语言是只给 `keyboard` 服务数据的组件，输入法组件在 `accepts` 里把这种数据叫「语言」；语言可以全关(全关时直接打字母)。布局可以同时开几个，键区显示当前语言用的那个。
- `accepts` 不合格(不是对象、名字格式不对、服务名不在清单的 `provides` 里)时报 `accepts 应为 { 服务名: 名字 }，且服务名须在清单的 provides 中`。
- 写了 `slot` 的组件是部件：挂进清单 `panel.slots` 里写了这个插槽名的面板(面板自己起名的插槽也一样能挂部件)。一个插槽名在几块在用的面板里都写了时，这些部件仅装入被选用的面板(选用记录的键 `panel:<插槽名>`)，无记录时不装入任何面板；和组件顺序无关。
- 同类里只用一个的组件是皮肤(清单有 `skin`)和挂进单选插槽的部件(面板在 `panel.slots` 里给那个插槽写了 `single`)：有选用记录时仅记录中的组件在用，它关着时这一类没有在用的；无记录时唯一已启用者即为在用者，不止一个时都不在用。和组件顺序无关(见 [组件管理](component-manager.md#开着的组件))。
- 没有页面代码的部件在清单里写 `data`(数据文件)和 `renderer`(画它的服务名，须为 `requires` 里必需的服务)。只有布局 JSON 的布局组件由按键渲染组件来画：`"data": "layout.json"`、`"renderer": "keys"`、`"requires": { "keys": {} }`。校验报的错：`data 与 renderer 须同时声明`；`data 为无页面代码部件的数据，不能与 page 同时声明`；`renderer 应为清单 requires 中声明的必需服务名`。
- `slot` 校验报的错：`slot 应为插槽名(小写字母、数字和 -)`；`声明 slot 的组件须提供 page 入口或 data 数据文件`；`data 须与 slot 同时声明`；`皮肤不挂载到插槽，skin 与 slot 不能同时声明`；`page 为面板页面代码：须与 slot 同时声明(部件)，或清单声明 provides(在面板页面中提供服务)；主窗口代码应声明于 window`。
- `contributes` 校验报的错：键不是服务名、或整个不是对象时报 `contributes 应为 { 服务名: 数据 }`；有服务名没写在 `requires` 里时报 `contributes 中的服务名须同时写在 requires 中`。
- **布局和语言**：布局组件在 `provides` 里写一个布局名，说的是它是哪一类键盘——预装的 D68 是全键盘 `full-keys`，预装的九宫格键盘是 `t9-keys`。语言组件在 `requires` 里写它用的那一类；外接输入引擎的组件(清单 `provides` 里有 `keyboard-engine`)也一样，它给的语言都用那一类。布局可以同时开几个：键区显示当前语言所需的布局，切换语言时随之更换；同一个名字有几个布局在用时，用的是这个名字被选用的布局(布局名是服务名，规则和别的服务一样：有选用记录时是记录中的布局；没有记录、在用的不止一个时没有生效的，要这个名字的语言不出现在语言列表里)。在组件页里布局组件的详情上选用。语言要的布局名没有在用的布局提供时，这种语言不算在用、不出现在语言列表里；语言的数据写在 `contributes` 的 `keyboard` 下，`requires` 里另写 `"keyboard": {}`，提供它的输入法组件关着时语言组件同样不算在用；`requires` 里一个布局名都没写的语言不加载，输入法在运行日志里记一行错误。
- **`t9-keys` 的键位**：九宫格的键比字母少，布局名同时约定八个字母键各发给输入法哪个键位，布局、语言和别的按键来源(手柄输入)按它配合：`ABC` 发 `KeyA`、`DEF` 发 `KeyD`、`GHI` 发 `KeyG`、`JKL` 发 `KeyJ`、`MNO` 发 `KeyM`、`PQRS` 发 `KeyP`、`TUV` 发 `KeyT`、`WXYZ` 发 `KeyW`，即各组的第一个字母。提供 `t9-keys` 的布局按它发键，`requires` 它的语言按它解释输入串。数字、分词键和重输键不属于约定。预装组件共用的对照表在 `components/_shared/t9-keys.ts`。
- 把面板显示出来的显示方是提供 `panels` 的服务组件：`provides` 里写 `panels`，见 [SDK](sdk.md#显示方ctxpanels-和远程服务-panels)。

### 面板

清单里写 `panel` 字段的组件提供一块面板，面板 id 就是组件 id。清单可以只有这一块面板；部件、带主进程代码的服务组件也可以另外写一块(写了 `panel` 的组件形式都是面板)。

```jsonc
"panel": {
  "page": "panel.js",            // 必填：根组件入口(ES 模块，默认导出 Cordis 插件)，组件包内的相对路径
  "width": 480, "height": 320,   // 必填：页面宽高(CSS 像素)，各是 64–4096 的整数
  "scale": 1,                    // 纹理倍数 1 / 1.5 / 2：纹理像素 = 页面像素 × scale；小字多的面板用 2
  "fps": 30,                     // 帧率上限，1–60 的整数
  "meters": 0.5,                 // 默认宽度(米)
  "minMeters": 0.1, "maxMeters": 2,   // 用户能缩放到的宽度范围(米)
  "anchor": "world",             // 第一次出现时附着在哪：world(留在空间里) / head(头显) / left / right(左手 / 右手的手柄)
  "spawn": "front",              // 第一次出现的位置：front(正前方) / low(前下方) / side(右前方)
  "glance": false,               // 抬手才显示：附着在手上时只在正面朝向眼睛时显示；anchor 是 left / right 时默认 true
  "keep": false,                 // 收起后页面不关(页面里的状态留着)
  "focusable": true,             // 桌面窗口可取得键盘焦点；设为 false 时点它不改变桌面的前台，窗口始终在别的窗口上面，仍可用鼠标操作
  "sound": false,                // 页面出声：按钮按下有按键音；false 时页面静音
  "slots": { "items": { "name": { "zh-Hans": "条目", "en": "Items" } }, "title": { "single": true } },   // 根组件有哪些插槽：{ 插槽名: {} }，只放一个部件的写 "single": true，"name" 是插槽的名字(写法同清单的 name，界面上当挂进它的部件的类别)；默认没有，不加载任何部件
  "pieces": [                    // 声明后即为手柄输入面板(见下)；默认没有
    { "rect": [0, 280, 416, 60], "anchor": "head", "at": [0, -0.22, -0.65], "meters": 0.33 }
  ]
}
```

**手柄输入面板**：声明了 `pieces` 的面板不与其他面板一同显示，仅在显示方的手柄输入期间显示(SteamVR 组件：长按左摇杆，由设置 `padPanel` 指定；见 [SteamVR 悬浮面板](steamvr.md#手柄输入))。显示方将页面切分为 1–8 块，每块声明：`rect` 是页面上的范围(左、上、宽、高，CSS 像素，须位于页面内)，`anchor` 是跟随的设备(`head` / `left` / `right`)，`at` 是该块的中心在该设备坐标系中的位置(米，X 向右、Y 向上、Z 向后，各在 ±1 米以内)，`meters` 是该块的宽度(0.05–3 米，页面是清单里的宽度时的；页面修改自身宽度时各块等比变化)；每块的正面朝向眼睛。手柄输入的按键和右摇杆由显示方经 `PanelFeed.input({ kind: 'signal', data })` 发送，页面用 `ctx.panel.onSignal` 接收并自行收窄(约定是 `sdk/pad.ts` 的 `PadInput`)(见 [SDK](sdk.md#ctxpanel))；一页包含全部各块，块之间的空白区域透明。预装的是 `components/pad-input`。

校验(`src/shared/manifest.ts` 的 `parsePanel`)：写了的值不合格一律报错，不自动替换为合格的值。

| 报错 | 规则 |
|---|---|
| `panel 应为对象` | |
| `panel.page 应为组件包内的相对路径` | 不能是绝对路径、不能有 `..`；安装时还查这个文件在不在 |
| `panel.width 和 panel.height 应为 64–4096 的整数` | |
| `panel.scale 只能是 1、1.5、2` | |
| `panel 的纹理(宽 × 高 × scale²)不能超过 4194304 像素` | 1400 × 490 开 2 倍是 274 万 |
| `panel.fps 应为 1–60 的整数` | |
| `panel.minMeters ≤ panel.meters ≤ panel.maxMeters，都在 0.05–3 米` | 没写 `minMeters`、`maxMeters` 时范围是 0.1–2 米；默认宽度在这之外时范围放到默认宽度(`meters: 0.08` 不用另写 `minMeters`) |
| `panel.anchor 只能是 world / head / left / right`、`panel.spawn 只能是 front / low / side` | |
| `panel.glance 应为 true / false`(`keep`、`sound`、`focusable` 同) | |
| `panel.slots 应为 { 插槽名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "single": true(仅放一个部件)和 "name"(插槽名称)` | 值是对象，里面只认 `single`(只能写 `true`)和 `name`(一个字符串，或按界面语言写) |
| `panel.pieces 应为 1–8 块的数组，每块为 { rect: [左, 上, 宽, 高](位于页面内), anchor: head / left / right, at: [x, y, z](各在 ±1 米以内), meters: 0.05–3 }` | `rect` 是整数，宽高至少为 1；每块仅支持这四个键 |

- 核心按 `width`、`height`、`scale`、`fps`、`sound`、`slots` 创建页面。`focusable` 控制桌面窗口能否取得键盘焦点：设为 `false` 的窗口点它不改变桌面的前台，始终在别的窗口上面，不能最小化，能拖标题栏挪动、能关闭；适合屏幕键盘这类不该从别的窗口拿走焦点的面板。摆放选项 `meters`、`minMeters`、`maxMeters`、`anchor`、`spawn`、`glance`、`keep` 由显示方处理。预装的 SteamVR 组件支持这些摆放选项，开发用的显示方把它们记进布局。见 [SteamVR 悬浮面板](steamvr.md#附着的面板)。
- `anchor`、`glance` 是面板第一次进显示方的布局时的取值，之后以布局里记的为准(经远程服务 `panels` 的 `set` 改，`reset` 回清单的值)。`head` 面板随头显移动，`left` / `right` 面板随对应手柄移动、初始为锁定状态、该手的射线无法指向它(用另一只手指和点)；`glance` 为真时手垂下不显示，面板的正面转向眼睛才显示。附着的面板未调整过位置时在设备上的默认位置：头显前方 0.45 米、下方 0.25 米；手柄靠手腕、朝手背的一侧。手上的面板要小：宽度 0.3 米以内，页面也小、字要大(示例 [`examples/panel-wrist/`](../examples/panel-wrist))。
- 面板进面板目录时(组件装上、打开)即视为打开，随显示方的总开关一同显示；如需隐藏某块面板，在组件页停用其组件。面板用自己的收起按钮(`ctx.panel.hide()`)收起后，按总开关显示面板时一同恢复显示；它的组件关掉再打开时也重新出现。清单里没有控制「装上后先不显示」的项。
- 面板里没有原生的下拉框、右键菜单和键盘焦点，VR 中仅支持指向点击和按住拖动；页面不能联网(放在组件的 `main` 部分)。见 [写一个组件](develop.md#二写一块面板)。

预装的键盘面板(经典外壳)的清单见 [面板页面](panel-page.md#经典外壳)。它不写 `requires`：输入法关着时键盘面板还在，由它在空插槽里显示缺件提示。

### 服务

`provides` 和 `requires` 都是对象，键是服务名。`provides` 的每个服务名下写这个服务的说明，`requires` 的每个服务名下写对它的要求，没有要写的时为 `{}`：

```json
"provides": { "board": { "version": "1.2.0" } },
"requires": { "aliyun": {}, "usage": { "optional": true }, "lyrics": { "version": "^1.2.0" } }
```

`provides` 的说明仅有 `version` 一项，是服务接口的版本，`x.y.z` 格式，可带预发布后缀(如 `1.0.0-beta.1`)，与组件自身的 `version` 无关；不写时没有声明版本。报的错：不是对象、服务名不合格、有不认识的键、`version` 不是字符串时报 `provides 应为 { 服务名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "version"(服务接口的版本，如 "1.0.0")`；版本号写法不对时报 `provides 中 <服务名> 的 version 应为 x.y.z 格式`。由程序的 SDK 约定的服务(`output`、`synthesizer` 等，见 [SDK](sdk.md))两边均不写 `version`，其约定随程序的版本变化，由清单的 `sdk` 说明。

`requires` 的要求有三项，不需要时不写：`"optional": true`(没有提供者也能工作)、`"every": true`(用这个远程服务的全部提供者)、`"version"`(接受的版本范围，npm 的写法，常用的写法见 [写一个组件](develop.md#服务的版本))。`optional` 可以和另外两项同时写。报的错：

| 情况 | 错误 |
|---|---|
| 数组写法、不认识的键、`optional` 或 `every` 的值不是 `true`、`version` 不是字符串 | `requires 应为 { 服务名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "optional": true(没有提供者也能工作)、"every": true(全部提供者都用)和 "version"(接受的版本范围，如 "^1.2.0")` |
| 同一个服务名下写了 `every` 和 `version` | `requires 中 <服务名> 的 every 与 version 不能同时声明` |
| `version` 是空白或不是版本范围 | `requires 中 <服务名> 的 version 应为版本范围(如 ^1.2.0)` |
| 范围不含任何版本 | `requires 中 <服务名> 的范围 <范围> 不含任何版本` |

- `provides`：这个组件提供的服务。带代码的在同一个运行环境里用 `ctx.provide` 给出服务对象，跨进程、跨页面用的在主进程代码里用 `ctx.relay.serve` 登记成远程服务(见 [SDK](sdk.md#远程服务ctxrelay))。同名的远程服务有几个提供者在用时，被选用者生效(记录在配置文件的选用记录中；没有记录时没有生效的)，其余已登记者处于待命；几个提供者同时都要用的接口(使用方在 `requires` 里给它写 `"every": true`，如 `output`)，登记均生效，由使用方用 `ctx.relay.every` 读全部提供方的名单、指定组件调用。别处定的接口也写在这里：发送目标写 `output`，语音输入写 `dictation`，翻译写 `translation`(输入法组件定的键盘扩展点，见 [SDK](sdk.md#输入法组件规定的三个接口))；合成服务写 `synthesizer`，识别服务写 `recognizer`，翻译服务写 `translator`(平台 SDK 里的三份能力约定，任何功能都能用，见 [SDK](sdk.md#合成服务的约定synthesizer)、[识别服务](sdk.md#识别服务的约定recognizer)、[翻译服务](sdk.md#翻译服务的约定translator))。
- 必需的服务(`{}`)：没有在用的提供者时，这个组件整个不算在用，哪个运行环境都不加载它。这一条沿着提供者传下去：提供者自己因为缺服务不算在用时，要它的组件也不算。组件页的详情里列出每个必需的服务有没有在用的提供者。
- 可选的服务(`{ "optional": true }`)：没有提供者时仍加载，代码里按服务不在的情况处理(远程服务的状态是 `null`，同一个运行环境里的服务用 `ctx.get(名字)` 拿到的是 `undefined`)。
- 全部提供者都用的服务(`{ "every": true }`)：这个组件用 `ctx.relay.every` 使用这个远程服务的全部提供者。这个标记和是否必需无关，不可缺少时单独写，没有提供者也能工作时连同 `"optional": true` 一起写。用法属于服务名、全程序一致：装着的组件里有一个写了 `every`(停用的也算)，这个服务名在用的提供者就均生效，没有选用记录，不能写成选用它的设置项(`role: "provider"`)，别的组件给它写的 `version` 不起作用。
- 写了版本范围的服务(`{ "version": "^1.2.0" }`)：对照这个服务生效的提供者在 `provides` 里写的版本，不在范围内时这个组件整个不算在用，提供者没写版本时同样如此。不换用别的提供者。同时写了 `optional` 的也一样：没有提供者时加载，有而版本不符时不加载。同名的提供者有几个而没有选用记录时没有生效的，不判断版本。安装组件时不检查服务的版本，提供者更换为相符的版本后组件自动加载。
- 面板页面、画布页面、媒体页面里的组件仅能访问清单 `requires` 里写了的远程服务，必需、可选均可，按整页算：这一页的组件里有一个写了某个名字，这一页的组件均可访问它。主进程组件按组件算：本组件的清单没写的名字，`ctx.relay.use` 抛出异常；没给它写 `every` 的名字，`ctx.relay.every` 抛出异常。

键盘和语音相关的预装组件的写法：

| 组件 | 提供 | 必需 | 可选 |
|---|---|---|---|
| 候选栏、输入框、四个侧栏页、粘贴按钮 | | `keyboard` | |
| 按键渲染 | `keys` | `keyboard` | |
| D68 布局 | `full-keys` | `keys` | |
| 九宫格键盘 | `t9-keys` | `keyboard`、`keys` | |
| 拼音、英文、日文、韩文、小鹤双拼 | | `full-keys`、`keyboard` | |
| 九宫格拼音 | | `t9-keys`、`keyboard` | |
| 输入法组件 | `keyboard` | | `output`(`every`)、`dictation`、`translation`、`keyboard-engine`、`components` |
| Windows 输入法 | `keyboard-engine` | `full-keys` | `keyboard` |
| 手柄输入 | | `keyboard`、`t9-keys` | `panels`、`components` |
| SteamVR 组件 | `panels` | | |
| 聊天框 | `output` | `osc` | |
| 语音合成 | `output` | | `synthesizer`、`dashboard` |
| 语音输入 | `dictation` | | `recognizer`、`keyboard`、`osc` |
| 键盘翻译 | `translation` | | `translator`、`dashboard` |
| 截图翻译 | | | `translator`、`panels`、`components` |
| 本地的合成服务、识别服务、翻译服务 | `synthesizer`、`recognizer`、`translator` 各一个 | | `components` |
| 百炼的合成服务、识别服务、翻译服务 | `synthesizer`、`recognizer`、`translator` 各一个 | `aliyun` | `usage` |
| DeepSeek 的合成服务、识别服务、翻译服务 | `synthesizer`、`recognizer`、`translator` 各一个 | `deepseek` | `usage` |
| 阿里云、DeepSeek | `aliyun`、`deepseek` | | |

- 输入法组件关着时，必需 `keyboard` 的组件不加载，经典外壳在空缺位置显示缺件提示。日夜切换按钮只用 `ctx.panel`，不写依赖。
- 合成服务、识别服务、翻译服务是在设置里选用的，写成可选。
- 往组件详情里放内容的组件把 `components`(组件管理提供)写成可选：组件管理关着时不放，其余功能不受影响。
- 阿里云的 API Key 和接入域名、DeepSeek 的 API Key 写了 `expose`(见「交出设置和共用密钥」)。

带代码的组件(有 `panel` / `page` / `media` / `window` / `main`，或包里带 `.lua`)安装时会提示：可在本机运行任意程序，请仅安装来源可信的组件。

### 设置(config)

`config` 是 Schema 节点的 JSON(`type` / `dict` / `list` / `inner` / `meta`)。一节是一个 `object`，多节用 `intersect`；节的 `meta.description` 是节标题，不写时第一节叫「基础设置」。各节的键合在一起存成一层，不能重名。

```json
"config": {
  "type": "intersect",
  "list": [
    {
      "type": "object",
      "dict": {
        "label": { "type": "string", "meta": { "description": "文字", "default": "Hi" } },
        "count": { "type": "number", "meta": { "description": "次数", "hint": "每次发几条", "default": 3, "min": 1, "max": 5, "step": 1 } },
        "loud": { "type": "boolean", "meta": { "description": "大写", "default": false } },
        "voice": {
          "type": "union",
          "list": [{ "type": "const", "value": "a", "meta": { "description": "A" } }, { "type": "const", "value": "b", "meta": { "description": "B" } }],
          "meta": { "description": "音色", "default": "a" }
        },
        "apiKey": { "type": "string", "meta": { "description": "API Key", "role": "secret" } }
      }
    },
    {
      "type": "object",
      "meta": { "description": "高级设置" },
      "dict": {
        "ports": { "type": "array", "inner": { "type": "number", "meta": { "min": 1, "max": 65535 } }, "meta": { "description": "目标端口", "default": [], "visible": { "loud": true } } }
      }
    }
  ]
}
```

| 节点 | 控件 | meta |
|---|---|---|
| `boolean` | 开关 | `default` |
| `number` | 步进器(− 数字 +)，按 `step` 加减，按 `min` / `max` 夹住；保存的值按 `step` 的小数位取整，未写 `step` 时是整数 | `default`、`min`、`max`、`step` |
| `number` + `role: "slider"` | 滑块，要写 `min` 和 `max` | 同上 |
| `string` | 文字框 | `default` |
| `string` + `role: "secret"` | 密钥：系统凭据加密保存，主窗口只显示前 4 位和后 2 位(预览只在内存里)，明文只交给主进程组件 | `share`：密钥存在哪。几个清单各自声明的 secret 写了同一个名字时存的是同一份，各自读到这一份，卸载时不删；未声明的组件能否读取由 `expose` 决定(见「交出设置和共用密钥」) |
| `string` + `role: "audioOutput"` / `"audioInput"` | 音频设备下拉，值是 deviceId，空 = 系统默认 | |
| `string` + `role: "provider"` | 选用一个组件：下拉里是装着的、清单 `provides` 里有 `service` 那个服务的组件(不列这个组件自己)，值是组件 id，空 = 没选。值不存在这个组件自己的设置里：读写的是 `service` 那个服务的选用记录(配置文件里的「服务名 → 选用的提供者」)，一个服务选用的提供者全程序只有一个，几个组件各有 `service` 相同的这种设置项时(预装的翻译组件和截图翻译组件都有「翻译服务」)，显示和保存的是同一个值，在一处改，别处随之改变；组件拿到的值是选用记录里的组件，没有记录时是那个服务生效的提供者，都没有时是空，即使填写 `default` 也不生效。选中的组件算这个组件的依赖：这个组件开着时在主窗口保存这一项，选中的组件连同它必需的服务在同一次保存里启用；停用时仅写入选用记录，之后在主窗口打开它时一起启用。换了选中的组件，前一个不自动关；选中的组件被卸载时选用记录去掉。组件详情的提示条、依赖图都按选中的组件画(规则见 [组件管理](component-manager.md#改动)) | `service`(必填，服务名) |
| `string` + `role: "directory"` | 「目录：名字」按钮，点开在数据文件夹里选文件夹(不用系统资源管理器)；值是相对数据文件夹的路径，`/` 分隔 | `default` |
| `union`(成员都是 `const`) | 下拉，只收 `list` 里的值；`const` 的 `meta.description` 是选项名，`meta.sub`(可选)是显示在选项名旁的小字，两者均可按语言分写 | `default`；`custom: true` 也能直接输入别的值；`optionsFrom: { setting, value, label, sub? }` 选项另外取自一个表格的各行：`setting` 是那个表格设置的键，`value` / `label` 是当选项值和选项名的列，`sub`(可选)是显示成选项旁小字的列(那一格留空时小字显示「自动」) |
| `union` + `role: "radio"` | 分段按钮；选项的 `meta.sub` 和 `optionsFrom` 的 `sub` 均不能写，写了时清单不合格 | 同上 |
| `array`，`inner` 是 `object`(字段都是带 `meta.description` 的 `string`) | 多行表格，值是 `{ 字段: 文字 }[]` | `default` 行 |
| `array`，`inner` 是 `number` / `string` | 标签列表：输入后回车添加，点叉删除，重复的不加；数字只收整数 | `default`；`inner.meta` 的 `min` / `max` 限制数字 |

每个设置项的 `meta`：

- `description`：名字，必填；`hint`：名字下面的一行说明。写法都可以是字符串或按语言分的对象。
- `visible: { 设置键: 值 或 [值…] }`：这些设置等于这些值时才显示(只影响显示，值照样保存)。
- `expose: true`：把这一项交给清单 `requires` 里写了本组件所提供服务的主进程组件读，哪种设置项都能写(见「交出设置和共用密钥」)。只能写 `true`，写别的值报错 `<位置>.meta.expose 只能写 true`；有设置项写了它而清单没有 `provides` 时报错 `config 中的 <键> 声明了 expose，清单须声明 provides`。

没有设置的组件不写 `config`，组件页不显示设置这一节。

- 页面组件在 `ctx.config` 里拿到设置(已补默认值，不含 secret)。
- 主进程组件的 `ctx.config` 只有组件自己的设置(已补默认值，含解密后的 secret)。

### 交出设置和共用密钥

`expose` 与 `share` 的作用不同：

| | `expose` | `share` |
|---|---|---|
| 作用 | 读取范围：把本组件的一项设置交给别的组件 | 存储位置：几个清单各自声明的密钥存成一份 |
| 写在哪 | 任何设置项的 `meta`，清单要有 `provides` | `role: "secret"` 的设置项的 `meta`，值是一个名字(小写字母、数字和 `-`) |
| 谁读得到 | 清单 `requires` 里把本组件所提供服务写成必需的主进程组件，按 `ctx.exposed["<服务名>"]` 读 | 声明它的每个组件的主进程部分，各自在自己的 `ctx.config` 里读 |
| 没写时 | 这一项只有本组件读得到 | 密钥按「组件 id / 设置键」单独存，卸载这个组件时删掉 |

- 交出的项里密钥是解密后的明文，没填时是空字符串；别的项是已补默认值的当前值。
- 只交给主进程组件：页面里的组件、把这个服务写成可选的组件无法获取。同一个服务名有几个提供者在用时，仅以生效的提供者为准(即被选用者；没有选用记录时没有生效的，无法获取)。读法和各种情形见 [SDK](sdk.md#读别的组件交出的设置ctxexposed)。
- `share` 不把设置交给别的组件：未在清单中声明该密钥的组件无法读取。

编写向其他组件提供密钥的服务组件时，用 `expose`：清单写 `provides`，密钥那一项写 `"role": "secret"` 和 `"expose": true`；用它的组件在清单写 `requires`。预装的阿里云组件(`provides: { "aliyun": {} }`)的两项设置是这样写的，DeepSeek 组件(`provides: { "deepseek": {} }`)的 `apiKey` 同样：

```json
"config": {
  "type": "object",
  "dict": {
    "apiKey": { "type": "string", "meta": { "description": "API Key", "role": "secret", "share": "aliyun-bailian", "expose": true } },
    "domain": { "type": "string", "meta": { "description": "接入域名", "default": "dashscope.aliyuncs.com", "expose": true } }
  }
}
```

示例里的 `share` 只决定密钥存在哪(卸载组件后密钥仍保留)，向使用方提供依赖 `expose`；做这样的服务组件不必写 `share`。百炼的三个组件清单的 `requires` 里写 `"aliyun": {}`，主进程代码里读 `ctx.exposed.aliyun` 的 `apiKey`、`domain`。

## 键盘布局 JSON

```json
{
  "rows": [
    [
      { "id": "yo", "text": ["ё", "Ё"] },
      { "id": "1", "code": "Digit1", "dual": ["1", "!"] },
      { "id": "back", "code": "Backspace", "icon": "back", "units": 2, "repeat": true }
    ],
    [
      { "id": "shift", "fn": "shift", "icon": "shift", "units": 2.25 },
      { "id": "gap", "spacer": true, "units": 0.5 },
      { "id": "q", "code": "KeyQ", "letter": "q" }
    ]
  ]
}
```

最多 12 行，每行最多 40 个键。每个键必须有 `code`、`text`、`fn` 之一(只能一个)，或是 `spacer`：

| 字段 | 说明 |
|---|---|
| `id` | 行内不重复 |
| `units` | 宽度，默认 1，最大 20；1u 按最宽一行和行数，在插槽里放得下的最大值算 |
| `code` | 发给输入法的键位，同浏览器 `KeyboardEvent.code`：`KeyA`–`KeyZ`、`Digit0`–`Digit9`、`Backquote` `Minus` `Equal` `BracketLeft` `BracketRight` `Backslash` `Semicolon` `Quote` `Comma` `Period` `Slash` `Space` `Backspace` `Delete` `Tab` `Enter` `Home` `ArrowLeft` `ArrowRight` `ArrowUp` `ArrowDown` |
| `text` | `[平时, Shift]`：直接插入这段文字，不经过输入法，每个字符串 1–8 个字符。两个是一对大小写字母时，Caps 也会换大写 |
| `fn` | `shift`(按一次作用于下一个字符，连按两次锁定)、`caps`、`pgup` / `pgdn`(候选翻页)、`lang`(切换语言)、`mode`(切换模式) |
| `letter` | 配合 `code`：印这个字母，Shift / Caps 换大写；当前语言有键帽时印键帽 |
| `dual` | 配合 `code`：`[平时, Shift]` 两个字符串印在键上，每个 1–8 个字符 |
| `label` | 功能键上的字；`icon`：`back` / `shift` 图标 |
| `repeat` | 按住连发 |
| `spacer` | 空位，只占宽度 |

布局组件也可以不用布局文件：清单写 `page`、不写 `data` 和 `renderer`，页面代码自己在插槽里画键，经 `kb` 服务发按键(清单写 `requires: { "keyboard": {} }`)，键的大小、颜色、分页均由组件自行决定；按住连发也由组件自己做，连发的每一次按键操作写 `repeat: true`(见 [SDK](sdk.md#操作))；键区比插槽窄或宽时用 `ctx.slot.prefer` 把想要的宽度报给外壳，面板宽度随之调整。预装的九宫格键盘 [`components/layout-t9/`](../components/layout-t9) 是这样做的(`provides: { "t9-keys": {} }`，页面代码在 `src/page.ts`)，预装的九宫格拼音 [`components/lang-t9/`](../components/lang-t9)(`requires: { "t9-keys": {} }`)用它：切到九宫格拼音时键区换成九宫格、面板变窄，切到别的语言时换回全键盘。

## 皮肤

`skin.css` 在面板页面的公共样式之后加载，进每一块面板的页面；图片、字体用相对路径。可以改这些颜色变量，也可以写任意 CSS：

```css
.fox-theme { --panel: #f6efe4; --key: #efe3d1; --accent: #c0632b; }
.fox-theme.dark { --panel: #1e1915; --key: #3a3029; }
.fox-theme .key { border-radius: 10px; }
```

| 变量 | 用在 |
|---|---|
| `--panel` | 面板底色 |
| `--surface` | 卡片(候选栏、输入框、侧栏页) |
| `--key` `--key-down` | 按键、按下的按键 |
| `--line` `--edge` | 分隔线、按键下沿 |
| `--text` `--sub` | 文字、次要文字 |
| `--accent` `--accent-soft` | 强调色、浅强调底 |
| `--track` `--track-on` | 页签底槽、选中的页签 |
| `--switch-off` `--knob` | 关着的开关、开关圆钮 |

`.fox-theme` 是面板页面的根元素和弹层容器都带的类，`.fox-theme.dark` 是深色(全部面板共用一个开关)。字体按元素的 `lang` 选，更换字体的写法见 [面板页面](panel-page.md#公共样式和按键音)。

## 语言

```json
{
  "id": "yanuo.lang-xiaohe",
  "name": "小鹤双拼",
  "version": "1.0.0",
  "author": "yanuo",
  "license": "LGPL-3.0-only",
  "sdk": "^0.5.0-beta.1",
  "requires": { "full-keys": {}, "keyboard": {} },
  "contributes": {
    "keyboard": {
      "short": "鹤",
      "lang": "zh-Hans",
      "schema": "xiaohe",
      "modes": [
        { "id": "simplified", "key": "简", "switches": { "zh_simp_s2t": false }, "label": { "zh-Hans": "简体", "en": "Simplified" } },
        { "id": "traditional", "key": "繁", "switches": { "zh_simp_s2t": true }, "lang": "zh-Hant", "label": { "zh-Hans": "繁体", "en": "Traditional" } }
      ]
    }
  }
}
```

语言的数据写在清单 `contributes` 的 `keyboard` 下，交给提供 `keyboard` 服务的输入法组件；输入法组件把清单 `contributes` 里有 `keyboard` 的组件当语言组件。清单的 `requires` 里写 `keyboard` 和这种语言用的键盘布局的名字(全键盘是 `full-keys`)，见上面「布局和语言」。rime 方案文件放组件包的 `rime/` 文件夹(可以有子文件夹，如 `lua/`)。方案可以用内置词库(四叶草拼音、OpenCC 等)，只带方案文件。

`contributes.keyboard` 的字段：

| 字段 | 说明 |
|---|---|
| `schema` | rime 方案 id，`rime/` 或内置数据里要有 `<schema>.schema.yaml`；`engine` 为 `hangul` 时不用 |
| `engine` | `rime`(默认)或 `hangul`(内置韩文拼字) |
| `short` | 语言键上的简称，1–4 个字，默认取名字的第一个字(名字有多种语言时取简体中文的，没有就取第一种) |
| `lang` | 文字语言(BCP 47)，用来选字体，如 `ja`、`ko`、`zh-Hant` |
| `modes` | 模式列表，模式键按顺序轮流切换；不写就是只有一种 |
| `enter` | 输入中按回车：`raw` 上屏字母(默认)，`rime` 交给方案处理 |
| `latin` | `true` = 拼音文字(像英文单词)：大写字母也进输入串，空格、数字、符号先上屏再原样插入 |
| `keycaps` | 字母键上另外印的字：`{ "a": ["あ"], "s": ["さ", "ざ"] }`，第二个是 Shift 时的字；`engine` 为 `hangul` 时不写就印两套式字母 |

模式的字段：

| 字段 | 说明 |
|---|---|
| `id` | 必填，同一个语言里不重复 |
| `label` | 必填，写法同 `name` |
| `key` | 模式键上的字，一个字符串，1–2 个字；默认取 `label` 的第一个字(`label` 有多种语言时各取各的) |
| `schema` | 这个模式换用的方案 |
| `switches` | 选方案后设的 rime 开关，如 `{ "simplification": true }` |
| `direct` | `true` = 不经过输入法，直接打字母 |
| `output` | 不出候选，上屏输入串：`composition` 原样，`katakana` 换成片假名 |
| `predict` | 上屏后在候选栏给出联想词，值是查哪份联想表：`hans` 简体中文，`hant` 繁体中文；不写则这个模式没有联想词 |
| `lang` | 这个模式的文字语言，默认用语言的 `lang` |

输入法组件同步语言文件时的检查(未通过检查的语言被跳过并记入运行日志)：`rime/` 里的文件不能和内置词库、程序自己的配置(`default.custom.yaml`、内置方案的 `*.custom.yaml`)或别的语言的文件同名。语言装上或卸载后 rime 会重新部署，期间键盘显示部署中；开关和排序不用重新部署。rime 记住的用户词(`*.userdb`)卸载后保留。

## 代码

`panel.page`(面板的根组件)、`page`(页面)、`media`(媒体页面)和 `main`(主进程)入口都是 ES 模块，默认导出一个 Cordis 插件。宿主给的服务、事件、操作见 [sdk.md](sdk.md)。

- 面板的根组件铺满整页，用 `data-slot="<插槽名>"` 标出插槽(名字要写在清单的 `panel.slots` 里)，用 `data-region="<名字>"` 标出给弹层盖的区域。经典外壳的插槽是 `candidates` / `textfield` / `layout` / `sidepage` / `sidebutton`，主体区域是 `body`。
- 根组件用 `ctx.panel.parts(插槽名)` 知道插槽里有哪些部件(画页签、显示缺件提示)。
- 发送目标、语音输入、翻译和合成服务、识别服务、翻译服务是服务组件：清单的 `provides` 里写 `output`、`dictation`、`translation`、`synthesizer`、`recognizer`、`translator`，主进程代码里用 `ctx.relay.serve` 登记并发布状态，只收主进程组件发来的调用；只往输入框送字的用 `ctx.relay.use('keyboard').tell('insert', 文字)`。
- 面板页面里用输入状态的组件(候选栏、输入框、侧栏页、侧栏按钮、带 `page` 的布局)在清单写 `requires: { "keyboard": {} }`，在插件写 `inject: ['kb']`。
- 要播放音频、打开麦克风的组件再写一个 `media` 入口：它跑在**媒体页面**(隐藏窗口，没有插槽)，和自己的 `main` 部分用 `ctx.bus` 通信。
- 主进程代码要把一段 HTML 画成纹理自己用时开**画布页面**：`ctx.canvas.open('<包里的入口文件>', { width, height, scale, fps })`，那个入口也是 ES 模块、默认导出 Cordis 插件。它不写在清单里(清单没有对应的字段)，装 zip 时不检查它在不在包里；包中缺少该文件时打开的页面状态为 `failed`。见 [sdk.md](sdk.md#画布页面ctxcanvas)。

## 组合包的 pack.json

几个组件可以放在一个组合包里一起发布：整个包一起安装、更新、卸载，包里的每个组件照常单独开关和设置。组合包只能是 npm 包(包名 `foxpanel-pack-<名字>`，见 [组件市场](market.md#组合包))，不能装成 zip。包的根目录有 `pack.json`，每个组件在一个子文件夹里：

```json
{
  "name": { "zh-Hans": "某某云", "en": "Some Cloud" },
  "description": "某某云的合成服务和翻译服务，共用一个密钥",
  "version": "1.0.0",
  "author": "me",
  "license": "MIT",
  "sdk": "^0.5.0-beta.1",
  "components": ["account", "tts", "mt"],
  "main": "account"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | 是 | 包的名字，字符串或按界面语言的对象 |
| `description` | | 包的简介，写法同 `name` |
| `version` | 是 | `x.y.z`；包里每个组件的 `component.json` 要写同一个 `version` |
| `author` `license` | | 非空字符串 |
| `sdk` | 是 | 整个包适用的程序版本，写法见「适用的程序版本」；包里各组件的 `component.json` 不写 |
| `components` | 是 | 各组件所在的子文件夹名，不能为空，顺序是界面上显示的顺序。每项是一段文件夹名(字母或数字开头，后面可以有字母、数字、`.`、`_`、`-`)，不分大小写地不重复 |
| `main` | | 主组件所在的子文件夹名，要是 `components` 里的一项 |

最外层不认识的字段报错。包里的规则(`src/shared/pack.ts`)：

- 每个子文件夹是一个普通的组件，`component.json` 的写法和单独发布时一样，只是不写 `sdk`；各组件的 id 互不重复。
- 组合包不能嵌套：子文件夹里不能再有 `pack.json`。
- `pack.json` 或任何一个组件不合格时整个包不合格，一个组件都不加载。

`main` 决定包在组件页里的样子(见 [主窗口](main-window.md#组合包))：

- 写了 `main`：包的标题行就是主组件(它的名字、状态和开关)，其余组件作为子组件列在下面，显示各自清单里的 `name`。别的组件的设置里选用子组件时，下拉里显示的是主组件的名字。子组件的 `name` 写它在这个包里是什么(如「语音合成」「翻译」)，无需包含包名。
- 没写 `main`：标题行是包的 `name`，包里的组件平级列在下面。

主组件和子组件之间没有额外的关系：停用主组件不会停用子组件，子组件要主组件提供的服务时照常在清单 `requires` 里写。

## 存放位置

- 组件：预装组件和从市场装的在 `%APPDATA%\FoxPanel\components\node_modules\<包名>\`(组合包里的组件在包文件夹的子文件夹里，见 [组件市场](market.md))；zip 装的在 `components\<id>\`
- 设置：`%APPDATA%\FoxPanel\config.json`；secret：`secrets.json`(加密)
- 面板页面自己存的东西(localStorage、IndexedDB)：每块面板一个源，互不相通；画布页面按开它的组件各一个源；需随组件保存的数据放入 `ctx.storage`
- 语言的 rime 文件：`%APPDATA%\FoxPanel\rime\data\`
- 组件自己的数据(`ctx.storage`)：`%APPDATA%\FoxPanel\component-data\<id>.json`

设置、secret、组件数据的文件存在而无法读取时，原文件另存一份 `<文件名>.bad`，分别按默认设置、没有 secret、没有数据继续(见 [总体结构](architecture.md#数据文件夹))。

组件目录、设置、secret、组件数据的规则见 [组件管理](component-manager.md)。
