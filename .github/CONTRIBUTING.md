# 贡献指南

感谢你愿意为 FoxPanel 出一份力！报告问题、提建议、写组件、改代码、完善文档，都是对项目的帮助。

动手之前，请花几分钟读完这份指南。

## 行为准则

参与讨论和贡献时，请遵守 [行为准则](CODE_OF_CONDUCT.md)，保持尊重与友善。

## 如何贡献

### 优先考虑以组件实现

核心做加载器、配置存取、安全边界、特权能力的 API、公共底座，以及 VR 运行时(和 SteamVR 的连接、每帧调度、设备姿态、悬浮层的合成、手柄动作)；面板怎么摆、怎么交互，以及截图翻译、游玩空间这些功能，仍由组件提供。想加的功能如果能写成组件，就不用改核心：按照 [写一个组件](../docs/develop.md) 完成并发布到 npm 后，其他用户即可在主窗口的市场页安装。只有组件做不到、需要核心提供新能力时，才需要改这个仓库。

组件分层，只往下依赖(见 [总体结构](../docs/architecture.md#五层))：功能层(键盘和它的扩展、截图翻译和游玩空间这样的独立功能)、能力层(翻译服务、合成服务、识别服务)、接入层(一家云服务的密钥和接入地址)、平台服务层(显示方、OSC、用量、在线统计、主窗口)、核心。同一层之内按层约定：不同的功能之间、扩展彼此之间互不依赖，功能只经它开出的扩展点使用扩展，扩展可以使用它所扩展的功能自己的服务(键盘的远程服务 `keyboard`、页面里的 `kb`、`full-keys` 这样的布局名)；能力层、接入层的组件同层互不依赖；平台服务层只有逐条登记的几处同层依赖。翻译服务、合成服务、识别服务的约定在 SDK 里，任何功能都能用；一种能力全程序只选用一家，用它的功能各在自己的设置里放一个选用组件的设置项(`role: "provider"`)，读写的是同一条选用记录。

### 报告 Bug

在 [Issues](https://github.com/konkon-lab/FoxPanel/issues) 里用「报告 Bug」模板新建一个，尽量写清楚：

- 出了什么问题，你期望的结果是什么
- 复现的步骤
- 系统版本、FoxPanel 版本、头显和 SteamVR 版本，装了哪些第三方组件
- 截图，或主窗口「日志」页里相关的几行

### 提交功能建议

请遵循「先讨论，后开发」：

1. 在 Issues 里用「功能建议」模板写清楚想要什么、在什么场景下用、解决什么问题。
2. 和维护者、其他人一起讨论可行性和做法。
3. 达成一致后再开始写代码。

这样可以避免花了很多时间写完，才发现和项目的方向不合、拉取请求无法合并。

## 开发流程

- **修 Bug**：Issue 里已经确认过的 Bug，可以直接修好提交拉取请求，在描述里写上 `Closes #编号`。
- **新功能**：先走完上面的讨论。然后 Fork 本仓库，从 `master` 建一个分支(如 `feature/xxx`)，写完后向本仓库的 `master` 提交拉取请求，按模板说明改了什么、为什么改、怎么验证的。
- 依赖的安装脚本要在 `package.json` 的 `allowScripts` 里经批准后才会执行(按版本记录)。加了或升级了带安装脚本的依赖，`npm approve-scripts --allow-scripts-pending` 会列出来，确认可信后 `npm approve-scripts <包名>`，不需要的 `npm deny-scripts <包名>`，改动一起提交。
- 提交前请确认 `npm run check` 通过；改了预装组件的内容，须提升其版本号；用户能感知的变化，在下一个版本的更新日志里添加一条记录(见下面的「更新日志」)。

## 开发环境

- 64 位的 Windows 10 或 11。
- Node.js 24：脚本和测试是 TypeScript，由 Node 直接运行。
- Git：`npm install` 在克隆下来的仓库里把提交钩子指到 `.githooks`
- 除 npm 仓库外要能连 GitHub：`npm run vendor:rime` 从 github.com 和 raw.githubusercontent.com 下载输入法引擎、词库和联想数据(约 150 MB)；Electron 的程序文件在第一次 `npm start` 或 `npm run smoke` 时才下载。连不上时可以设 `ELECTRON_MIRROR` 换 Electron 的下载地址，设 `NODE_USE_ENV_PROXY=1` 加 `HTTPS_PROXY` 让 `vendor:rime` 走代理。

```bash
git clone https://github.com/konkon-lab/FoxPanel.git
cd FoxPanel
npm install
npm run vendor:rime
npm start
```

源码版和安装版用同一个数据文件夹(`%APPDATA%\FoxPanel\`)，同时只能开一个：安装版开着时 `npm start` 只会把它的窗口置顶。如果需要数据分离，请使用：`npm start -- --user-data-dir=<文件夹>`。

源码运行时，预装组件优先使用当前 `dist/components/`、`dist/packs/` 构建产物，数据文件夹里安装的同 id npm 包不覆盖它；开发者模式登记的文件夹仍优先。修改源码后需要完全退出程序再 `npm start`，关到托盘不算退出。

本地的合成服务(「本地语音」)的引擎从源码构建：`npm run vendor:tts` 编到 `vendor/tts/`，要有带 C++ 工具集的 Visual Studio 2022 或更新的版本，第一次另外下载约 360 MB 的工具。源码、工具和中间文件留在 `node_modules/.cache/foxpanel-tts`(约 2.4 GB)，可以删，再构建时重新下载。不使用该组件时可不构建，启用时加载模型会失败；执行 `npm run pack` 前须完成构建。模型由用户在程序里下载。

截图翻译组件识别文字用的运行库和字典也不在仓库里：`npm run vendor:ocr` 下载到 `vendor/ocr/`(两个包合计约 205 MB，来自 api.nuget.org，字典和许可证来自 raw.githubusercontent.com，下载的文件保存在 `node_modules/.cache/foxpanel-ocr`)。不使用该组件时可不下载，组件详情会列出缺少的文件；执行 `npm run pack` 前须下载。识别模型由用户在程序里下载。

虚拟麦克风的驱动包 VB-CABLE(VB-Audio 的捐赠软件，不是开源软件)同样不在仓库里：`npm run vendor:vbcable` 下载到 `vendor/vbcable/`(约 1.3 MB，来自 download.vb-audio.com)。没有它时程序里装不了驱动，系统里已装着 VB-CABLE 的照常使用。虚拟麦克风在核心里的结构、驱动的安装和许可见 [docs/virtual-mic.md](../docs/virtual-mic.md)。

## 代码约定

### 代码

- 全部用 ES 模块(`import` / `export`)。
- 源码一律 TypeScript，严格模式；只用可擦除语法，不用 enum、namespace、构造参数属性。
- 禁止 `any`。外部输入(IPC 参数、进程消息、远程调用的参数和结果、别的组件发布的状态、OSC 值、配置文件、组件清单)用 `unknown` 接收再收窄，收窄用的小函数在 `src/shared/util.ts`。
- 相对导入写完整的 `.ts` 扩展名。
- promise 必须 `await`、`.catch()`，或用 `void` 标明不关心结果。
- 组件看得到的类型只在 `src/shared/public/` 定义，核心用相对路径从那里导入，不导入 `sdk/`；组件之间的约定各占 `sdk/` 的一个文件，提供服务的在文件里用声明合并登记；`sdk/index.ts` 只有再导出，增减公开的名字时改 `test/sdk-exports.json` 的名单(分工见 [总体结构](../docs/architecture.md#五层))。
- 核心内部由主进程、preload、页面共用的类型和 IPC 通道名在 `src/shared/types.ts` 定义。页面发来的 IPC 都经 `src/main/ipc.ts` 注册，加通道时在策略表里加一条，写明能调用的页面和第一个参数的核对方式；核心自己的通道在 `src/main/core-ipc.ts` 处理，组件管理和远程服务的在各自的 `registerIpc` 里。
- 主进程里的逻辑文件不导入 electron：建窗口、复制句柄、计时做成注入项，测试里用假对象。真的 `BrowserWindow` 只出现在 `window.ts`、`pages.ts`、`panel-window.ts` 这几个很薄的文件里(面板窗口标题栏的逻辑在 `title-bar.ts`)。导入 electron 的只有 `src/main/` 的入口 `main.ts` 和适配文件 `window.ts`、`pages.ts`、`panel-window.ts`、`desktop.ts`、`components/protocol.ts`，和 `src/preload/` 的 `preload.ts`、`page.ts`；起进程、对话框、系统加密、更新源由 `main.ts` 注入。名单在 `eslint.config.js` 的 `ELECTRON`。
- 主进程的逻辑文件不直接用全局计时器、`Date.now()` 和 `performance.now()`，计时和当前时间由依赖给出(`src/main/clock.ts` 的 `Clock`)，测试用 `test/manual-clock.ts` 的 `ManualClock` 推进；`npm run lint` 检查，入口、适配文件和 `clock.ts` 除外。
- 组件只经 `ctx.xr` 用 SteamVR，不自己加载 OpenVR、不自己建悬浮层(`test/component-ids.test.ts` 检查源码里没有 `openvr_api`)。调 OpenVR、D3D11 的函数原型和结构体只在 VR 运行时的 `src/xr/native/`；它们由 `test/vr-abi.test.ts`、`test/d3d-abi.test.ts` 依据头文件核对，改了要跑这两个测试。COM 调用、koffi 的公共部分、`scripts/gen-d3d.ts` 生成的 COM 方法名表和矩阵运算各只有一份源文件(`src/native/` 的 `com.ts`、`ffi.ts`、`vtables.ts`，`src/shared/xr-mat.ts`)，VR 运行时和主进程直接导入，组件经 `components/_shared/` 的 `d3d/com.ts`、`ffi.ts`、`d3d/vtables.ts`、`mat.ts` 用它们；改了这几个源文件，内联了它的预装组件也要升版本号。打开别的进程、复制和关闭句柄只经 `src/native/handles.ts`(VR 运行时、主进程和组件进程共用)。TSF 虚表的序号由 `scripts/gen-tsf.ts` 生成，`test/tsf-abi.test.ts` 核对；librime 函数表的顺序由 `scripts/gen-rime.ts` 从 `vendor/librime/` 的头文件生成，`test/rime-abi.test.ts` 核对。组件里虚表、函数表的序号按名字取，不写数字。组件的工作线程只经 `components/_shared/worker-link.ts` 创建和停止：线程收到关闭请求后释放原生库并自行退出，不直接终止(`test/worker-link.test.ts` 检查创建的位置)。
- 主窗口和页面里的 `fox` 经 `src/shared/util.ts` 的 `plainApi` 包一层，参数先转成普通数据(响应式代理过不了 contextBridge)；宿主里用 `window.fox` 时也取这一份。
- 预装组件的对话框用 `components/_shared/window/` 的 `DialogFrame.vue`(外框)或 `DialogBox.vue`(标题、正文和底部按钮)，不自己写卡片的样式。naive-ui 弹窗(`<n-modal>`)里的第一个元素用 `div`：它的焦点锁只把 div 当成弹窗内容，别的标签做根时里面的输入框得不到焦点(`test/window-modals.test.ts` 检查)。
- 核心里不放某一种组件专属的代码，功能由组件提供；预装组件和别的组件用同一套接口。
- 组件的源码和清单里不写别的组件的 id，核心的源码和 `components/_shared/` 里不写任何组件的 id；确实要写的地方登记在 `test/component-ids.test.ts` 的 `ALLOWED` 里。
- 各部分源码的相对导入有范围，由 `npm run lint` 检查(`eslint.config.js` 的导入边界)：组件导入自己的文件、`components/_shared/`、所在组合包的 `shared/` 和 `INLINED` 登记的几个核心模块；示例只导入自己的文件；`components/_shared/` 和核心不导入组件；核心不导入 `sdk/`，`sdk/` 只从 `src/shared/public/` 导入核心的类型。
- 组件的代码取远程服务的把手时直接写 `ctx.relay.use('名字')`(`every`、`serve` 相同)，不把 `ctx.relay` 另存到变量，名字写进清单；`test/remote-names.test.ts` 按入口核对。
- 组件只依赖下面的层，和同一层里允许的范围(五层和四条规则见 [总体结构](../docs/architecture.md#五层))，`test/layers.test.ts` 按清单检查；新增预装组件时在 `test/layers.ts` 登记它所在的层。要翻译、合成、识别的功能直接用 SDK 里的 `translator`、`synthesizer`、`recognizer`，不经过别的功能组件；清单里放一个 `role: "provider"` 的设置项来显示和更改选用的那一家。
- 预装组件各是一个 npm 包，改了内容要升它的版本号：已装的只在程序带的版本更新时才换，npm 上同一个版本号也不能发第二次。改了 `components/_shared/` 里的代码，或 `INLINED` 登记的核心模块，内联了它的预装组件都要升。
- 每个组件的 `component.json`、每个组合包的 `pack.json` 用 `sdk` 写适用的程序版本，须含 `package.json` 当前的版本，`test/package-sdk.test.ts` 检查；组合包里各组件的清单不写。
- 几个组件一起发布的组合包是 `components/<包文件夹>/`：根目录有 `pack.json`(格式见 [组件格式](../docs/components.md#组合包的-packjson))和写包名的 `package.json`(`@konkon-lab/foxpanel-pack-<名字>`)，每个组件一个子文件夹，包内共用的源码放 `shared/`。包里各 `component.json` 的 `version` 和 `pack.json` 的一样，任一个组件或 `shared/` 变了就一起升；`components/preinstalled.json` 里仍逐个写各组件的 id，同一包的组件位于同一组且相邻排列，主组件在前。
- 组合包的子组件在清单里只写它在包里是什么(如「语音合成」)；主窗口里显示组件名字时用 `components/_shared/window/packs.ts` 的函数(选用处 `chosenName`，平铺列出处 `listedName`)，不自行拼接。
- API key 等密钥只用 safeStorage 加密保存，不写明文、不提交。
- 麦克风(`audio`)和摄像头(`video`)权限分别判定；只有媒体页面能采集，主窗口只能查询设备信息，媒体类型缺失或不认识时拒绝。

### 注释和文档

- 中文，简短，说明下面的函数或代码块具体做什么、常量的含义和单位。
- 只写代码做什么，不写它是怎么一步步写成的。
- 用到的依赖和许可证来源写在 [OPEN_SOURCE_LICENSES.md](../OPEN_SOURCE_LICENSES.md)。改写自 GPL 项目的代码只放在许可证同为 GPL 的那个组件里(带 `LICENSE`、`NOTICE`)，不进核心、`components/_shared/` 和别的组件。
- 用麦克风说话输入文字的功能统一叫「语音输入」，实现它的组件叫「识别服务」；注释、文档、界面文案、提交信息里都用这个叫法。

### 提交

```
feat/fix/ui：简短标题

-描述1
-描述2
```

- 类型只用 `feat`(新功能)、`fix`(修问题)、`ui`(界面)，后接全角冒号。
- 标题不超过 20 个字，细节写到描述里；标题下面空一行。
- 描述每行以 `-` 开头，写这次提交的代码做了什么。

`npm install` 会把提交钩子指到 `.githooks`：`commit-msg` 检查上面的格式，`pre-commit` 跑 `npm run check`。

## 更新日志

每个版本一个文件：[`changelog/<版本>.md`](../changelog)，如 `changelog/0.2.0.md`。

- 文件里直接写这个版本的变化，不用再写版本号和日期标题。
- 按 `## 新增`、`## 调整`、`## 修复`、`## 说明` 分组，没有的组不写；停止支持的功能和写法、升级时要注意的事写在「说明」里。
- 只写用户能感知到的变化，一条一个短句，不展开解释；有对应的 Issue 时在句末写上 `(#编号)`。
- 推送 `v<版本>` 的 tag 时，发版工作流把这个文件的内容原样写进 GitHub release 的说明。
- 正式版(如 `0.2.0`)必须有自己的文件，没有就不发布；测试版(如 `0.2.0-beta.1`)可以不写，这时用 `0.2.0.md` 并注明是测试版，也没有就写「暂无更新日志」。版本号和发版的步骤见 [打包和更新](../docs/release.md#发布一个版本)。
- `package.json` 当前的版本是正式版时，它的文件必须存在，单元测试会检查。

## 命令

| 命令 | 作用 |
|---|---|
| `npm start` | 打包并启动 |
| `npm run build` | 打包到 `dist/` |
| `npm run vendor:rime` | 下载输入法引擎、词库和联想数据到 `vendor/rime/` |
| `npm run vendor:tts` | 从源码构建本地合成服务的引擎到 `vendor/tts/` |
| `npm run vendor:ocr` | 下载截图翻译识别文字用的运行库和字典到 `vendor/ocr/` |
| `npm run vendor:vbcable` | 下载虚拟麦克风的驱动包 VB-CABLE 到 `vendor/vbcable/` |
| `npm run typecheck` | 类型检查(vue-tsc，含 .vue) |
| `npm run lint` | ESLint |
| `npm test` | 单元测试(node:test，直接跑 .ts) |
| `npm run check` | 以上三项 |
| `npm run test:coverage` | 单元测试并统计覆盖率，结果写到 `coverage/lcov.info`；CI 跑它并传到 Codecov |
| `npm run smoke [-- --boundary]` | 冒烟检查：使用临时数据文件夹实际启动程序并执行一轮操作，加 `--boundary` 多查页面的权限边界 |
| `npm run pack` | 生成 Windows 安装包 `release/FoxPanel-Setup-<版本>.exe`，只打包不上传；打包时在 `FoxPanel.exe` 的清单中声明进程代码页为 UTF-8(`scripts/exe-manifest.ts`) |
| `npm run publish:components` | 构建，把还没发布的预装组件和组合包的版本发到 npm，并确认镜像仓库里能取得；内容变了而版本号没升的、镜像里取不到的报错 |
| `npm run pack:component [-- --npm] [文件夹…]` | 把组件文件夹打成 zip，加 `--npm` 打成 npm 包(组合包只能打成 npm 包)；不写文件夹就打包 `examples/` 下全部 |
| `npm run build:sdk` | 生成组件 SDK 类型包 `release/sdk/` 并核对；CI 也运行它 |

打包、发布和冒烟检查的细节见 [docs/release.md](../docs/release.md)。

不用 SteamVR 也能调试面板：带环境变量 `FOXPANEL_PANELS=1` 跑 `npm start`，每块打开的面板显示成一个普通窗口，各终端的写法见 [docs/develop.md](../docs/develop.md)。

## 关于重构

FoxPanel 由个人开发者维护，现有的架构和代码风格优先照顾开发速度和维护者自己的工作流，不是为大型团队协作设计的。

每个人对「最佳实践」都有自己的看法，但为了把精力留给真正的问题，这里不接受只停留在风格或理论层面的重构争论。如果你认为某处设计确实有严重问题，欢迎提出，但请带上：

1. **具体的问题**：它在什么场景下造成了什么实际的麻烦。
2. **能落地的方案**：完整、可执行的改法，而不只是「应该换成某某架构」。
3. **可衡量的收益**：比如快了多少、少了多少维护成本。

缺少这些的重构类 Issue 和拉取请求会被直接关闭。

## 最后

再次感谢你的理解和付出！
