# 打包和更新

从源码到安装包的各个环节：构建 `dist/`、下载输入法引擎和词库、构建本地合成服务的引擎、下载截图翻译识别文字用的运行库和字典、下载虚拟麦克风的驱动包、生成 Windows 安装包、打包组件、生成 SDK 类型包、发布一个版本的步骤，以及已安装的程序怎么检查和安装更新。脚本都在 `scripts/`，是 TypeScript，用 Node 直接运行。

环境：64 位的 Windows 10 或 11，Node.js 24 或更新(`package.json` 的 `engines`)，Git；除 npm 仓库外要能连 GitHub(`vendor:rime` 的下载、Electron 的程序文件)；`vendor:tts` 要带 C++ 工具集的 Visual Studio，并下载 CMake、Ninja、Vulkan SDK(见「本地合成服务的引擎」)；`vendor:ocr` 从 api.nuget.org 和 raw.githubusercontent.com 下载；`vendor:vbcable` 从 download.vb-audio.com 下载。细节见 [贡献指南](../.github/CONTRIBUTING.md#开发环境)。`npm install` 时的 `prepare`(`scripts/prepare.ts`)在有 `.git` 的仓库里把提交钩子的目录设成 `.githooks`，没有 `.git` 或没装 Git 时不执行任何操作、不报错。

| 命令 | 脚本 | 产物 |
|---|---|---|
| `npm run build` | `scripts/build.ts` | `dist/` |
| `npm start` | 先 `npm run build`，再 `electron .` | |
| `npm run vendor:rime` | `scripts/vendor-rime.ts` | `vendor/rime/` |
| `npm run vendor:tts` | `scripts/vendor-tts.ts` | `vendor/tts/` |
| `npm run vendor:ocr` | `scripts/vendor-ocr.ts` | `vendor/ocr/` |
| `npm run vendor:vbcable` | `scripts/vendor-vbcable.ts` | `vendor/vbcable/` |
| `npm run pack` | `npm run build`，再 `electron-builder --win --x64 --publish never` | `release/FoxPanel-Setup-<版本>.exe`、`.exe.blockmap`、`release/win-unpacked/` |
| `npm run publish:components` | `npm run build`，再 `scripts/publish-components.ts`，见「预装组件发到 npm」 | `release/components/<包名>-<版本>.tgz`，并发布到 npm |
| `npm run pack:component` | `scripts/pack-component.ts` | `release/components/` 下的 `.zip` 或 `.tgz` |
| `npm run build:sdk` | `scripts/build-sdk.ts` | `release/sdk/` |
| `npm run check` | `typecheck`(vue-tsc)、`lint`(ESLint)、`test`(node:test) | |
| `npm run smoke [-- --boundary]` | `npm run build`，再 `scripts/smoke.ts`：启动程序走一遍，见「冒烟检查」 | |

程序版本以 `package.json` 的 `version` 为准：安装包的文件名、SDK 类型包的版本都取它，组件适用的程序版本也与它比较。`package-lock.json` 里另有两处记录(最外层和 `packages[""]`)，用 `npm version <版本> --no-git-tag-version` 三处同步修改。

`dist/`、`release/`、`vendor/rime/`、`vendor/tts/`、`vendor/ocr/`、`vendor/vbcable/` 不进 git。

`vendor:rime`、`vendor:tts`、`vendor:ocr` 从 GitHub 仓库取单个文件(词库、许可证、字典)时，环境变量 `GITHUB_TOKEN` 有值就经 GitHub 的接口取并带上它，请求次数计入该令牌的额度；没有时直接从 `raw.githubusercontent.com` 取，GitHub 按 IP 限流，返回 429 时命令失败，稍后重新运行。令牌只发给 GitHub 的接口(`scripts/fetch-verified.ts` 的 `requestOf`)；发版工作流给这三项的是工作流的临时令牌。

## 构建

`scripts/build.ts` 先清空 `dist/`，各部分同时打包(写的目录互不相交)，目标都是 `es2023`。

| 产物 | 来源 | 打包方式 |
|---|---|---|
| `dist/main.js` | `src/main/main.ts` | esbuild，Node ESM，npm 依赖不打进去 |
| `dist/component-host.js` | `src/component-host/main.ts` | 同上 |
| `dist/xr-worker.js` | `src/xr/worker.ts` | 同上；VR 运行时的工作线程 |
| `dist/yarn-host.cjs` | `src/yarn-host/main.ts` | esbuild，CJS(要 `require` `yarn.cjs`) |
| `dist/preload.cjs` | `src/preload/preload.ts` | esbuild，CJS(沙箱里的 preload 只支持 CJS)；主窗口用 |
| `dist/preload-page.cjs` | `src/preload/page.ts` | 同上；面板页面、画布页面和媒体页面用，只有 `PageApi` |
| `dist/host/panel.html`、`canvas.html`、`media.html` | `src/panel/` | Vite |
| `dist/host/window/` | `src/renderer/` | Vite(`vite.config.ts`) |
| `dist/host/lib/` | 共享库 | 见下 |
| `dist/components/<id>/` | `components/<名字>/` | 见下 |
| `dist/packs/<包文件夹>/` | `components/<包文件夹>/`(根目录有 `pack.json`) | 预装的组合包，见下 |
| `dist/dev/<名字>/` | `dev/<名字>/` | 开发用的组件(显示方 `display-desktop`、眼睛图像探针 `eye-probe`、画布页面探针 `canvas-probe`)，打法和预装组件一样；不进预装列表，安装包不带 |
| `dist/icons/` | `resources/icon.png` | `scripts/icons.ts`(icon-gen) |
| `dist/THIRD_PARTY_LICENSES.txt` | 打进 `dist/` 的 npm 包各自文件夹里的许可证文件 | `scripts/licenses.ts`，见「随程序分发的第三方文件」 |

`dist/host/` 是 `fox://host/`、每块面板的 `fox://<面板 id>.panel/`、每个组件的画布页面的 `fox://<组件 id>.canvas/` 的根目录，面板页面、画布页面、媒体页面、主窗口都从它加载。

### 共享库

宿主页面和组件的页面代码 `import` 这些模块时不打进各自的文件，由页面的 import map 指到 `dist/host/lib/` 里的同一份(表在 `src/shared/libs.ts`)：

| 模块 | 文件 | 怎么来 | 哪些页面能用 |
|---|---|---|---|
| `vue` | `vue.js` | Vue 的浏览器 ESM 运行时，原样复制 | 面板页面、画布页面、媒体页面、主窗口 |
| `cordis` | `cordis.js` | 连同依赖打成一个文件 | 面板页面、画布页面、媒体页面、主窗口 |
| `naive-ui` | `naive-ui.js` | 连同依赖打成一个文件，`vue` 交由 import map 解析 | 主窗口 |
| `@lucide/vue` | `lucide-vue.js` | 同上 | 主窗口 |
| `@konkon-lab/foxpanel-window` | `window.js` | 转接模块：把宿主挂在 `globalThis` 上的对象转成模块导出(`src/shared/window-api.ts`) | 主窗口 |

四个页面(`panel.html`、`canvas.html`、`media.html`、`window/index.html`)的 import map 在各自打完后由脚本写进 HTML。import map 是内联脚本，它的 sha256 同时加进页面 CSP 的 `script-src`。

### 预装组件

`components/preinstalled.json` 列出的每个组件都打包，同时打 4 个：`components/<名字>/` → `dist/components/yanuo.<名字>/`。

| 源文件 | 产物 | 打包方式 |
|---|---|---|
| `src/page.ts` | `page.js` | Vite 库模式，ES 模块，压缩；样式由入口脚本注入 `<style>`。共享库交由 import map 解析，按面板页面的那张表 |
| `src/media.ts` | `media.js` | 媒体页面里的那份代码，打法同上，共享库按面板页面的那张表 |
| `src/panel.ts` | `panel.js` | 同上，面板的根组件；共享库按面板页面的那张表 |
| `src/canvas.ts` | `canvas.js` | 同上，画布页面里的那份代码(主进程代码用 `ctx.canvas.open('canvas.js', …)` 开，清单里不写)；共享库按面板页面的那张表 |
| `src/window.ts` | `window.js` | 同上，共享库按主窗口的那张表 |
| `src/main.ts` | `main.js` | esbuild，Node ESM；宿主交给组件进程的模块(`src/shared/libs.ts` 的 `HOST_LIBS`：`cordis`、`koffi`、`sherpa-onnx-node`、`node-llama-cpp`)不打进去，组件进程里用宿主那份；在开头添加一个 `require`，给打进去的 CommonJS 依赖用 |
| `src/worker.ts` | `worker.js` | esbuild，Node ESM；同一张名单里的模块不打进去 |
| `src/` 以外的文件 | 原样复制 | `component.json`、布局、皮肤、语言数据等；`node_modules/` 和 `package.json` 不复制(名单是 `scripts/pack-component.ts` 的 `SKIP`，和打包组件时一样) |

入口按源文件名认，名单在 `src/shared/entries.ts`。每个组件打包前和清单对照(`scripts/component-entries.ts` 的 `entryProblems`)：清单的各入口、图标、皮肤、数据指向的文件都要在产物里；`src/` 下名为 `page.ts`、`media.ts`、`panel.ts`、`window.ts`、`main.ts` 的文件清单里要写着对应的 `<名字>.js`。有不符的构建失败。单元测试(`test/entries.test.ts`)用同一个函数核对，并核对画布页面、工作线程由主进程代码引用，工作线程不按名字导入宿主提供的模块。`npm run pack:component` 打包前也核对清单指向的文件在不在。

每个预装组件的构建产物里还有一份 npm 包的 `package.json`：包名取组件文件夹里那份 `package.json` 写的(`@konkon-lab/foxpanel-component-<名字>`)，其余字段按清单生成(`scripts/pack-component.ts` 的 `packageOf`，见 [组件市场](market.md#打包时生成的-packagejson))。

`preinstalled.json` 也复制到 `dist/components/`。打包后的程序启动时把这里的组件装进数据文件夹的组件项目，见 [组件管理](component-manager.md#预装组件)。预装组件改了内容要升 `component.json` 的版本号：已安装的组件仅在程序附带的版本更新时替换，npm 上同一个版本号也不能重复发布。

`components/` 下根目录有 `pack.json` 的文件夹是组合包(预装的有 `bailian`、`deepseek`)，预装列表里仍逐个写它里面各组件的 id。它打到 `dist/packs/<包文件夹>/`，整个文件夹是一个 npm 包的内容：

| 源文件 | 产物 | 说明 |
|---|---|---|
| `pack.json` 列的每个子文件夹 | 同名的子文件夹 | 一个组件，打法和上表一样；子文件夹里不带 `package.json` |
| 根目录的文件(`pack.json`、许可证等) | 原样复制 | |
| 根目录下别的文件夹(`shared/`) | 不带 | 包里各组件共用的源码，已经打进各入口 |
| 根目录的 `package.json` | 生成的 `package.json` | 包名取它写的(`@konkon-lab/foxpanel-pack-<名字>`)，版本、说明取 `pack.json`，`foxpanel` 字段是组合包的摘要(`packPackageOf`) |

`pack.json` 或包里任一个组件不合格(组件的 `version` 和 `pack.json` 的不一样、id 重复、子文件夹里又是组合包)、包里有组件不在预装列表里时构建报错。

### 图标

`resources/icon.png`(1024 像素，圆外透明)缩到 `dist/icons/`：

| 文件 | 用处 | 尺寸(像素) |
|---|---|---|
| `icon.ico` | 窗口、任务栏、安装包 | 16、20、24、32、40、48、64、128、256 |
| `tray-<像素>.png` | 托盘，按显示缩放各一张 | 16、20、24、32、40、48、64 |
| `icon.png` | | 512 |

### 由脚本生成、提交在仓库里的文件

这几个脚本没有 npm 命令，源文件变化时手动运行 `node scripts/<名字>.ts`：

| 脚本 | 读 | 写 |
|---|---|---|
| `gen-openvr.ts` | `vendor/openvr/openvr_capi.h` | `src/xr/native/fntables.ts`：各接口函数表里的方法顺序和接口版本。换头文件后重新生成，`test/vr-abi.test.ts` 依据头文件核对它，和 `src/xr/native/` 的 `protos.ts`、`structs.ts` 里手写的函数原型、结构体、常量 |
| `gen-d3d.ts` | Windows SDK 头文件(参数可以指定 SDK 的 Include 版本目录，不写时从装着的最新版起查找，取第一个有该头文件的版本) | `src/native/vtables.ts`：用到的 COM 接口方法在虚表里的顺序。`test/d3d-abi.test.ts` 核对它(装着 Windows SDK 时与依据头文件生成的内容比对)，并核对显卡目录 `src/main/graphics-native.ts` 的接口 ID、常量和结构体。组件经 `components/_shared/d3d/vtables.ts` 用同一份 |
| `gen-tsf.ts` | Windows SDK 头文件(参数同上) | `components/windows-ime/src/tsf-slots.ts`：`IUnknown` 和 Windows 输入法组件用到的 TSF 接口的方法在虚表里的序号。`test/tsf-abi.test.ts` 核对它(装着 Windows SDK 时依据头文件比对) |
| `gen-ort.ts` | `vendor/onnxruntime/onnxruntime_c_api.h` | `components/screen-translate/src/ort-api.ts`：ONNX Runtime 的接口版本号和 `OrtApi` 函数表里的函数名顺序。换头文件(换运行库的版本)后重新生成，`test/ort-abi.test.ts` 依据头文件核对它和 `ort.ts` 里手写的函数原型，并核对 `scripts/vendor-ocr.ts` 下载的运行库的次版本号就是头文件的接口版本 |
| `gen-rime.ts` | `vendor/librime/` 的 `rime_api.h`、`rime_levers_api.h` | `components/ime/src/rime-api.ts`：librime 的 `RimeApi`、`RimeLeversApi` 函数表里的函数名顺序，`RimeModule` 的成员顺序。换 librime 的版本后重新生成，`test/rime-abi.test.ts` 依据头文件核对它和 `rime.ts` 用到的函数 |
| `gen-xr-protocol.ts` | `src/shared/xr-protocol.fbs` | `src/shared/xr-protocol.ts`：组件进程和 VR 运行时之间的消息的 FlatBuffers 读写代码。用官方的 `flatc`(按版本下载、核对 sha256，版本和依赖 `flatbuffers` 相同)生成。改了 `.fbs` 或换 `flatbuffers` 的版本后重新生成，`test/xr-channel.test.ts` 依据 `.fbs` 的 sha256 核对它 |
| `gen-pointer.ts` | | `components/steamvr/pointer.png`：VR 指针圆点，128 像素 |
| `gen-logo.ts` | `resources/icon.png` | `components/window-shell/src/logo.png`：主窗口侧栏的标志，192 像素 |

查找 Windows SDK 的头文件、取 COM 接口的虚表方法名、去除注释在 `scripts/c-headers.ts`，这些脚本和核对它们的测试共用。

## 许可证

- FoxPanel 自己的代码是 MIT：全文在根目录的 `LICENSE`，`package.json` 的 `license` 写 `MIT`；`LICENSE` 经 `build.files` 进安装包，安装后在安装目录的 `resources/app/` 下。
- 预装组件、开发用的显示方、示例的清单和 SDK 类型包写的也是 MIT。预装的小鹤双拼(`components/lang-xiaohe`)例外：方案文件带着 LGPL-3.0 的拼写规则，清单写 `LGPL-3.0-only`，许可证全文是组件文件夹里的 `LICENSE`，随组件包分发。
- 第三方文件分别遵循各自的许可证，见 `OPEN_SOURCE_LICENSES.md` 和下面一节。其中两项不是开源软件，按各自厂商的条款随程序分发：DirectML(微软的软件许可条款)、VB-CABLE(VB-Audio 的许可条款，捐赠软件)。
- 官方的 `rime.dll` 带着 GPL-3.0 的 librime-octagram：MIT 和它相容，再分发整个安装包时还要满足 GPL-3.0 的条件。换许可证时要保持和 GPL-3.0 相容，或改用不含此插件的 `rime.dll`(`scripts/vendor-rime.ts` 的 `SOURCES`)。

## 随程序分发的第三方文件

| 目录 | 内容 | 来源 |
|---|---|---|
| `vendor/rime/` | 输入法引擎、词库和许可证 | `npm run vendor:rime` 下载 |
| `vendor/librime/` | librime 的两个 C 头文件 `rime_api.h`、`rime_levers_api.h`(安装包不带 `.h`)和许可证 | 提交在仓库里，`npm run vendor:rime` 核对，缺少或不一致时下载 |
| `vendor/tts/` | 本地合成服务的引擎 `qwen.dll`(约 46 MB)、来源说明和许可证；模型不带 | `npm run vendor:tts` 从源码构建 |
| `vendor/ocr/` | 截图翻译识别文字用的 `onnxruntime.dll` 和用显卡时它要的 `DirectML.dll`(合计约 34 MB)、七个识别模型的字典、来源说明和许可证；识别模型不带 | `npm run vendor:ocr` 下载 |
| `vendor/onnxruntime/` | `onnxruntime_c_api.h`(安装包不带 `.h`)和 ONNX Runtime 的许可证 | 提交在仓库里 |
| `vendor/vbcable/` | 虚拟麦克风的驱动包 VB-CABLE(Pack 46，VB-Audio 的捐赠软件，不是开源软件)的全部 31 个文件(约 3.5 MB，安装程序是 `VBCABLE_Setup_x64.exe`)和来源说明 | `npm run vendor:vbcable` 下载 |
| `node_modules/sherpa-onnx-node/`、`node_modules/sherpa-onnx-win-x64/` | 本地识别服务的原生库(sherpa-onnx、ONNX Runtime，约 24 MB)；模型不带 | 程序的 npm 依赖 |
| `node_modules/node-llama-cpp/`、`node_modules/@node-llama-cpp/win-x64/` | 本地翻译服务的运行库(llama.cpp，只带处理器用的那份；CUDA、Vulkan、arm64 的二进制和 llama.cpp 的源码包在 `package.json` 的 `build.files` 里排除) | 程序的 npm 依赖 |
| `vendor/openvr/` | `openvr_api.dll`、`openvr_capi.h`、许可证 | 提交在仓库里 |
| `vendor/yarn/` | `yarn.cjs`(Yarn 4.18.1)、许可证 | 提交在仓库里，用途见 [组件市场](market.md) |
| `vendor/sherpa-onnx/` | `sherpa-onnx-node` 带进来、包里没有许可证文件的几项的许可证：sherpa-onnx(静态链接的几个 Apache-2.0 的库同用这一份)、ONNX Runtime、JSON for Modern C++ | 提交在仓库里 |
| `vendor/llama.cpp/` | `node-llama-cpp` 带进来、包里没有许可证文件的几项的许可证：llama.cpp(含 ggml)、它的二进制里静态带着的 cpp-httplib 和 JSON for Modern C++、reflink 的原生库 | 提交在仓库里 |

各项的许可证一览在仓库根的 `OPEN_SOURCE_LICENSES.md`(它也进安装包)。

npm 包的许可证全文：

- 放在 `node_modules/` 里随安装包分发的包(`dependencies` 和它们的依赖)，许可证文件在各自的文件夹里。两处例外：`sherpa-onnx-node`、`sherpa-onnx-win-x64` 的文件夹里没有许可证文件，sherpa-onnx、ONNX Runtime 和原生库里静态链接的各库的许可证在 `vendor/sherpa-onnx/` 下；`node-llama-cpp` 的包里带着 llama.cpp 和 ggml 的二进制(里面静态带着 cpp-httplib 和 JSON for Modern C++)，它依赖的 `@reflink/reflink`、`@reflink/reflink-win32-x64-msvc` 的文件夹里也没有许可证文件，这几项的许可证在 `vendor/llama.cpp/` 下。
- 打进 `dist/` 的包没有自己的文件夹，构建时汇总为 `dist/THIRD_PARTY_LICENSES.txt`：进安装包的每个代码文件(主进程的几个入口、共享库、宿主页面和主窗口、组件的各入口)都有一条打包记录，写明它由哪些文件组成(esbuild 的 metafile，Vite 打包的和原样复制的 Vue 写成同样的形状)；`dist/` 里有代码文件没有记录时构建失败。`scripts/licenses.ts` 从记录里找出实际带着代码的 `node_modules` 包，读各包最外层的 `LICENSE*`、`COPYING*`、`NOTICE*` 文件，按包名排好写成一份文本。开发用的组件(`dist/dev/`)不算。
- 包里没有许可证文件的(cordis、vdirs、css-render、@css-render/plugin-bem、@css-render/vue3-ssr，以及 `node_modules` 里的 lazy-val)，这份文本里只有包名、版本、`package.json` 写的许可证名和来源。`node_modules` 里的 @koromix/koffi-win32-x64(koffi 的原生库)自己没带许可证文件，全文是旁边的 `node_modules/koffi/LICENSE.txt`。

### 下载输入法引擎和词库

`scripts/vendor-rime.ts` 按固定版本从 GitHub 下载：

| 来源 | 版本 | 放到 `vendor/rime/` 下 |
|---|---|---|
| librime 官方 Windows 版(msvc x64) | 1.17.0 | `rime.dll` |
| librime 的依赖包 | 1.17.0 | `data/opencc/`(OpenCC 简繁数据) |
| 四叶草拼音 rime-cloverpinyin | 1.1.4 | `data/`(方案和词库，含 THUOCL 和搜狗网络流行新词) |
| rime-prelude | 提交 `082425e` | `data/default.yaml`、`key_bindings.yaml`、`punctuation.yaml`、`symbols.yaml` |
| rime-jaroomaji(日语罗马字) | 提交 `ff24623` | `data/jaroomaji.*.yaml`(方案和 mozc、JMdict、KANJIDIC2 词库) |
| rime-easy-en(英文单词) | 提交 `54a4a07` | `data/easy_en.schema.yaml`、`data/easy_en.dict.yaml` |
| libhangul | 提交 `23d2cd9` | `hanja.txt`(韩文汉字词库) |
| librime-predict 的联想数据 `predict.txt` | 发布 `data-1.0` | `predict/hant.txt`、`predict/hans.txt`(繁体、简体两份联想表) |

- 联想表由脚本生成(`scripts/predict-table.ts`)：`predict.txt` 每行为「上一个词、联想词、权重」，整理成一个词一行、联想词按权重从大到小最多 10 个、行按词的 UTF-8 字节排序，句首的联想不收。简体的一份先用 librime 依赖包里的 `opencc.exe`(配置 `t2s.json`，与 `rime.dll` 里的 OpenCC 同一版本)把整份文本转成简体，转换后写法相同的词合并，同一个联想词取最大的权重。`predict.txt` 本身不放进 `vendor/rime`。

- 许可证放在 `vendor/rime/licenses/`：
  - librime、rime-cloverpinyin、rime-prelude、OpenCC、THUOCL、rime-jaroomaji、mozc、rime-easy-en、rime-essay、rime-octagram-data(后两个是联想数据的语料)各一个文件，另有 JMdict / KANJIDIC2 的说明(CC BY-SA 4.0)和从 `hanja.txt` 开头注释取出的 libhangul 许可证。
  - `rime.dll` 里静态带着的插件和库(插件的提交写在 librime 发布包的 `version-info.txt` 里，库的版本是依赖包里的)：librime-lua、librime-predict、glog、leveldb、marisa-trie、yaml-cpp、Boost 各一个文件；`darts-clone.txt` 取自 librime 的依赖包；`Lua.txt` 取自 Lua 5.4.8 的 `lua.h` 末尾的注释。
  - `GPL-3.0.txt` 是 librime-octagram 的许可证文件(GPL 第 3 版全文)，LGPL-3.0 的几份数据引用的 GPL 也是这一份。
- 方案和词库的单个文件按完整的提交号取。三个发布包和这些文件下载后核对脚本里记着的字节数和 sha256，许可证核对 sha256，不一致时报错退出(许可证的报错里有下载到的值)。换版本时把新的字节数和 sha256 写进脚本。
- 三个发布包和方案、词库的下载不限总时长，30 秒没有回应或数据时算中断，从断点续传(与程序下载模型所用的代码相同，`components/_shared/download.ts`)。
- 压缩包用 Windows 自带的 `tar.exe` 解(能解 7z 和 zip)。
- 全部内容在临时目录中准备完毕，均成功后才整体替换 `vendor/rime/`；中途失败时 `vendor/rime/` 保持原样。
- librime 的两个 C 头文件和许可证按同一个版本标签取，放在 `vendor/librime/`(提交在仓库里)，核对脚本里记着的 sha256，已有且一致的不下载；`test/vendor-rime.test.ts` 核对仓库里的文件。
- 换 librime 的版本：改脚本里的 `LIBRIME`、`LIBRIME_BUILD`、插件的提交、发布包的字节数和各项 sha256，运行 `npm run vendor:rime` 和 `node scripts/gen-rime.ts`，再跑 `node --test test/rime-abi.test.ts test/vendor-rime.test.ts`。

这些文件怎么用见 [输入法](input-method.md)。

### 本地合成服务的引擎

`npm run vendor:tts`(`scripts/vendor-tts.ts`)从源码构建本地合成服务(见 [语音](voice.md#本地的合成服务))的引擎，放到 `vendor/tts/`：

| 放到 `vendor/tts/` 下 | 内容 |
|---|---|
| `qwen.dll` | qwentts.cpp 和它的计算库 ggml 编成的一个 DLL，带 Vulkan 后端；运行库静态链接，只依赖显卡驱动带的 `vulkan-1.dll` 和系统库 |
| `licenses/`、`NOTICE.txt` | 两份源码、YaRN、两份 Vulkan 头文件和模型的许可证，各自的来源 |
| `build.json` | 构建所用的输入：源码的提交、补丁的 sha256、工具的 sha256、CMake 选项。均未变化时再次运行不重新构建 |

- 要有 Git，和带 C++ 工具集的 Visual Studio 2022 或更新的版本(用装着的最新一个)。CMake、Ninja、Vulkan SDK 由脚本按固定版本下载(约 360 MB)，核对字节数和 sha256；Vulkan SDK 只拷贝文件，不写注册表和环境变量。源码、工具和中间文件在 `node_modules/.cache/foxpanel-tts`(约 2.4 GB)，保留以供下次使用，可以删除。编译约一分钟(24 线程)。
- 源码按完整的提交号取，各打一个补丁：
  - `scripts/vendor-tts.engine.patch`：缓存长度由 4096 设为 1024(单句无需更长缓存，省约 340 MB 显存)，缓存满了就结束；前两帧不许结束(否则偶尔无声输出)；版本号末尾带 `patch 1`，组件加载时认这个记号，非此版本的引擎不予使用。
  - `scripts/vendor-tts.ggml.patch`：释放最后一个模型时把 Vulkan 设备也销毁。不销毁时，显卡驱动为该设备保留的显存(测得最多约 1 GB)到进程退出才释放。
- 产物里带着本机的路径、多依赖了别的 DLL 时报错退出。全部准备完毕后才替换 `vendor/tts/`。

### 识别文字用的运行库和字典

`npm run vendor:ocr`(`scripts/vendor-ocr.ts`)把截图翻译组件(见 [截图翻译](screen-translate.md#识别文字))识别文字所需的文件下载到 `vendor/ocr/`：

| 放到 `vendor/ocr/` 下 | 内容 |
|---|---|
| `onnxruntime.dll` | ONNX Runtime 1.24.4 带 DirectML 的 Windows x64 版，处理器和显卡都用这一份，取自 NuGet 包 `Microsoft.ML.OnnxRuntime.DirectML` 1.24.4(官方的 GitHub 发布里没有带 DirectML 的包) |
| `DirectML.dll` | DirectML 1.15.4(上面那个包写明要的版本)，取自 NuGet 包 `Microsoft.AI.DirectML` 1.15.4；设置「显卡加速」打开时运行库从自己所在的文件夹加载它，关着时不加载。Windows 自带的版本通常过旧，见 [截图翻译](screen-translate.md#识别文字) |
| `dict/` | 七个识别模型的字典(一行一项，行号对着模型输出的类别)：`ppocrv6_dict.txt` 和韩文、俄文等六份 `ppocrv5_*_dict.txt` |
| `licenses/`、`NOTICE.txt` | ONNX Runtime 的许可证和它带着的第三方代码的声明、DirectML 的许可条款和第三方代码的声明(都取自各自的包)、Apache 许可证第 2 版全文(字典和识别模型的)，各项的来源 |

- 两个包按版本号取(约 12 MB、193 MB)，核对字节数和 sha256，下好的留在 `node_modules/.cache/foxpanel-ocr`；用 Windows 自带的 `tar.exe` 解压所需的几个文件，核对包里 `.nuspec` 写的版本号，解出的每个文件再各对一次 sha256。`vendor/ocr/` 里已存在且一致的不重复解压。
- 字典和 Apache 许可证按 PaddleOCR 仓库的完整提交号取，下载后核对 sha256。
- 全部备齐后，`vendor/ocr/` 里名单以外的文件予以删除：这个文件夹整个进安装包。
- 识别模型(检测模型和各种文字的识别模型，一组约 18–139 MB)不在这里，由用户在组件详情的「模型文件」一节下载到数据文件夹，文件名、字节数、sha256、地址在 `components/screen-translate/src/ocr-models.ts`。
- `onnxruntime.dll` 依赖 Visual C++ 运行库的 `MSVCP140.dll`、`MSVCP140_1.dll`、`VCRUNTIME140.dll`、`VCRUNTIME140_1.dll`，脚本不下载它们，安装包也不带：机器上没装 Visual C++ 2015–2022 运行库(x64)时运行库加载不了，组件详情的「模型文件」一节写着原因。
- DirectML 按微软的许可条款分发(`licenses/DirectML.txt`)，不是开源软件：只能随应用在 Windows 和 Xbox 上分发，不能单独提供。
- 换 ONNX Runtime 的版本：改脚本里的 `ORT`、`DIRECTML`(新的包写明要的版本)、字节数和各项 sha256，把同一个包里的 `build/native/include/onnxruntime_c_api.h` 和 `LICENSE`(换行改成 LF) 替换至 `vendor/onnxruntime/`，跑 `node scripts/gen-ort.ts`，再跑 `node --test test/ort-abi.test.ts test/vendor-ocr.test.ts`。

### 虚拟麦克风的驱动包

`npm run vendor:vbcable`(`scripts/vendor-vbcable.ts`)把虚拟麦克风用的驱动包 VB-CABLE 下载到 `vendor/vbcable/`：

| 放到 `vendor/vbcable/` 下 | 内容 |
|---|---|
| 驱动包里的 31 个文件 | VB-CABLE 驱动包 Pack 46 的全部文件，都在最外层、未作修改：安装程序 `VBCABLE_Setup_x64.exe`(64 位系统用，程序运行的是它)和 `VBCABLE_Setup.exe`、`VBCABLE_ControlPanel.exe`、各版本 Windows 的驱动(`.sys`)、安装信息(`.inf`)和签名(`.cat`)、两个图标、`readme.txt`(包里自带的说明和最终用户许可协议) |
| `NOTICE.txt` | 来源说明：产品和作者、驱动包的版本和地址、捐赠软件、许可条款的地址、产品页面 |

- 驱动包按固定的地址取(https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip ，约 1.3 MB)，核对字节数和 sha256，下好的留在 `node_modules/.cache/foxpanel-vbcable`。这个服务器常在 TLS 握手时断开连接：一次失败后等 5 秒重试，最多 12 次，没下完的部分留着续传。
- 用 Windows 自带的 `tar.exe` 解压全部文件，解出的文件名单和脚本里记着的不一致(多了或少了)时报错退出，每个文件再各对一次 sha256。`vendor/vbcable/` 里已齐全且一致的不重复下载。
- 全部备齐后，`vendor/vbcable/` 里名单以外的文件予以删除：这个文件夹整个进安装包。
- VB-CABLE 是 VB-Audio Software(Vincent Burel)的捐赠软件，不是开源软件，按 VB-Audio 的许可条款(https://vb-audio.com/Services/licensing.htm )分发：驱动包原样、完整地带，不改、不删其中的文件；让用户看得到它是 VB-Audio 的产品、是捐赠软件，并给出捐赠的入口(产品页面 https://vb-cable.com )。VB-CABLE A+B、VB-CABLE C+D 不带。
- 安装包装驱动(每个用户只做一次：全新安装时，或没带这一步的旧版本更新上来时)、卸载程序在卸载时卸掉驱动(`scripts/installer.nsh`，由 `build.nsis.include` 引入)：两处都是以 `--virtual-mic-driver=install` / `=uninstall` 启动程序，程序以管理员身份静默运行 `VBCABLE_Setup_x64.exe`(系统显示一次确认窗口)。已装着驱动时不装，做过一次之后的更新不再装；细节见 [虚拟麦克风](virtual-mic.md#安装包和卸载程序)。
- 驱动包自带的最终用户许可协议(`readme.txt`)写明：未经作者同意，不得把 VB-CABLE 的包并入别的软件的安装过程。VB-Audio 的许可条款(上面的地址，「VB-CABLE Distribution with another product」一节)给出了这份同意和条件：驱动包可以原样随免费或商业软件分发，也可以放进安装程序、静默安装，只要用户认得出它是 VB-Audio 的产品并有机会捐赠——文档、安装程序、网站或程序里至少写明来源、www.vb-cable.com 和它是捐赠软件。分发到用户认不出它、也无从捐赠的单位环境时，分发方要向 VB-Audio 购买许可。FoxPanel 这三样写在设置页、使用说明和 `OPEN_SOURCE_LICENSES.md` 里。许可条款有变时以 VB-Audio 的页面为准。
- 发版工作流默认运行 `npm run vendor:vbcable`、把驱动包带进安装包；仓库变量 `BUNDLE_VBCABLE` 设为 false 时不带，这样的安装包里设置页显示未附带驱动，系统里已装着 VB-CABLE 的照常使用。
- 换驱动包的版本：改脚本里的 `PACK`、字节数、sha256 和文件名单里各项的 sha256(包里的文件有增减时名单跟着改)，再跑 `node --test test/vendor-vbcable.test.ts`。

## 安装包

`npm run pack` 先构建，再由 electron-builder 按 `package.json` 的 `build` 打 Windows x64 的包。需先运行 `npm run vendor:rime`、`npm run vendor:tts`、`npm run vendor:ocr` 和 `npm run vendor:vbcable`：`vendor/` 整个进安装包，没有 `vendor/rime/` 的安装包里没有输入法引擎，没有 `vendor/tts/`、`vendor/ocr/` 的安装包里本地合成服务、截图翻译的文字识别用不了，没有 `vendor/vbcable/` 的安装包里装不了虚拟麦克风的驱动。

打包时 `build.afterPack` 的钩子 `scripts/exe-manifest.ts` 在 `FoxPanel.exe` 的清单中加入 `activeCodePage` 为 UTF-8 的声明(用 `resedit` 改写清单资源)：主进程、页面、组件进程的代码页均为 UTF-8，与系统的设置无关，原生库(librime 等)按代码页转换路径时，路径可含任意字符。Windows 10 1903 之前的系统忽略此项声明。从源码运行时用的是 `node_modules` 里未改动的 `electron.exe`，进程代码页随系统。清单已有此声明、或没有恰好一个 `application` 元素时钩子报错，打包失败。

| 配置 | 值 | 说明 |
|---|---|---|
| `appId` | `yanuo.foxpanel.app` | |
| `productName` | `FoxPanel` | |
| `directories.output` | `release` | |
| `asar` | `false` | 程序文件按普通文件夹放，`vendor/` 里的 dll 和 `yarn.cjs` 按普通路径读；SteamVR 应用清单里相对路径的启动命令也依赖此设置 |
| `electronLanguages` | `zh-CN`、`zh-TW`、`ja`、`ko`、`en-US` | 只带界面语言对应的 5 个 Chromium 语言包(共 55 个，其余约 46 MiB) |
| `files` | `package.json`、`LICENSE`、`OPEN_SOURCE_LICENSES.md`、`dist/**`(不含 `.map`、不含 `dist/dev/`)、`resources/**`、`vendor/**`(不含 `.h`、不含 `vendor/asr/`)；`node_modules` 里排除 `@node-llama-cpp` 的 arm64、CUDA、Vulkan 二进制和 `node-llama-cpp` 带的 llama.cpp 源码包 | 进安装包的文件 |
| `win.target` | `nsis` | |
| `win.icon` | `dist/icons/icon.ico` | |
| `nsis.oneClick` | `false` | 带安装向导 |
| `nsis.perMachine` | `false` | 向导里有一页选只给自己装(默认，装到 `%LOCALAPPDATA%\Programs\FoxPanel`)还是给所有用户装(要管理员权限) |
| `nsis.allowToChangeInstallationDirectory` | `true` | 可以选安装目录 |
| `nsis.shortcutName` | `FoxPanel` | |
| `nsis.artifactName` | `FoxPanel-Setup-${version}.exe` | |

产物是 `release/FoxPanel-Setup-<版本>.exe`、差分更新用的 `FoxPanel-Setup-<版本>.exe.blockmap` 和免安装的 `release/win-unpacked/`；配了更新源时还有 `release/latest.yml`(见「自动更新」)。命令里的 `--publish never` 让 electron-builder 只打包、不上传(不写时它在 CI 里、带 tag 时、脚本名叫 `release` 时会自动上传)。安装包没有签名。

`package.json` 的 `dependencies` 只列运行时从 `node_modules` 加载的包，由 electron-builder 连同它们的依赖放进安装包：`electron-updater`、`semver`(`dist/main.js`)，`cordis`(`dist/component-host.js`)，`koffi`(`dist/main.js`、`dist/component-host.js`、`dist/xr-worker.js`)，`flatbuffers`(`dist/component-host.js`、`dist/xr-worker.js`)，`pngjs`(`dist/xr-worker.js`，模拟模式存画面用)，和宿主交给组件进程的 `koffi`、`sherpa-onnx-node`、`node-llama-cpp`(`src/shared/libs.ts` 的 `HOST_LIBS`；其中的 `cordis` 用 `dist/host/lib/` 里的那份)。`test/package.test.ts` 核对这份名单和代码的导入一致。其余的包是 `devDependencies`，用到的代码已经打进 `dist/`：页面用的库(Vue、Naive UI 等)，和只有组件使用的 `node-osc`、`bonjour-service`、`@openpanel/sdk`；SteamVR 和截图翻译组件的 `main.js` 里也打进了 `pngjs`，不使用 `node_modules` 中的副本。

带环境变量 `FOXPANEL_PANELS=1` 启动打包后的程序没有效果：开发用的显示方不在安装包里，`src/main/dev.ts` 只在未打包时看这个变量。

卸载(electron-builder 的 NSIS 模板，`deleteAppDataOnUninstall` 用默认的 `false`)：

- 安装目录整个删掉。向导选目录时，路径里不含 `FoxPanel` 的会在后面加一层 `FoxPanel` 文件夹，包含的则作为安装目录，所以选一个名字里带 `FoxPanel` 的现成文件夹时，里面原有的文件在卸载和覆盖安装时一并删除。
- 数据文件夹 `%APPDATA%\FoxPanel` 不删，重新安装后可继续使用。
- SteamVR 里登记的应用清单保持不变(VR 运行时登记的，见 [组件进程](component-process.md#vr-运行时))。

### 预装组件的版本号

预装组件改了内容要升 `component.json` 的 `version`：已装的只在程序带的版本号更高时更新(见 [组件管理](component-manager.md#预装组件))，npm 上同一个版本号也发不了第二次。`components/_shared/` 的代码是内联进各组件的，改了它，用到的组件都算内容变了。组合包的版本号在 `pack.json`，包里各组件的 `component.json` 要写同一个版本：任一个组件或包里共用的源码(`shared/`)变了，`pack.json` 和各组件的版本一起升。内容变了而版本号没升的由发布脚本与 npm 上的同版本比对检出，见「预装组件发到 npm」。

同样的源码和 `package-lock.json` 构建出的预装组件是一样的；升级了打进组件的依赖，或换了 esbuild、Vite 的版本后，产物会变，这些组件同样要升版本号。

程序升次版本号时，仓库里全部组件和组合包的清单都要修改 `sdk`(见 [组件格式](components.md#适用的程序版本))，预装组件随之升版本号。漏改的由 `test/package-sdk.test.ts` 检出，构建也会失败。

## 组件打包

```bash
npm run pack:component <文件夹>…           # zip
npm run pack:component -- --npm <文件夹>…  # npm 包
```

`scripts/pack-component.ts` 对每个文件夹：

1. 读 `component.json`，检查 `sdk` 是否含仓库的程序版本，校验清单(与程序加载组件用同一个函数，`src/main/components/package.ts`)，不合格就报错。
2. 取文件夹最外层除 `src`、`node_modules`、`package.json` 以外的全部文件和文件夹。
3. 打包到 `release/components/`(同名的旧文件先删)：

| 形式 | 文件名 | 内容 |
|---|---|---|
| zip(默认) | `<id>.zip` | 上面那些文件，`component.json` 在最外层 |
| npm 包(`--npm`) | `<包名>-<版本>.tgz`(包名里的 `@` 去掉、`/` 换成 `-`) | 和 `npm pack` 一样的 tar.gz，文件在 `package/` 下，另加生成的 `package.json` |

- 文件夹是组合包(根目录有 `pack.json`)时只能加 `--npm`，不加时报「组合包不能打成 zip」。先校验 `pack.json` 和包里的每个组件；进包的是根目录的文件(`package.json` 除外)和 `pack.json` 列的各子文件夹(各自不带 `src`、`node_modules`、`package.json`)，根目录下别的文件夹不进包；`package.json` 由 `packPackageOf` 生成，文件名是 `<包名>-<pack.json 的版本>.tgz`。
- 不写文件夹时打包 `examples/` 下的全部组件。
- 一个文件夹失败不影响其余的，最后以退出码 1 结束。
- 打包用 Windows 自带的 `tar.exe`，不调用 npm。

zip 的安装见 [组件管理](component-manager.md)；npm 包的 `package.json` 怎么生成、怎么发布和安装见 [组件市场](market.md)；写组件的完整过程见 [写一个组件](develop.md)。

## SDK 类型包

`npm run build:sdk` 生成 `release/sdk/`，包名 `@konkon-lab/foxpanel-sdk`，只有类型：

- 类型合成两个文件：SDK 的入口 `types/index.d.ts`(源文件 `sdk/index.ts`)和主窗口模块 `types/window.d.ts`(源文件 `src/renderer/window-api.ts`)。`vue-tsc` 按 `sdk/build.tsconfig.json` 出各源文件的声明到临时的 `release/sdk-types/`(普通 `tsc` 读不了 `.vue`)，`dts-bundle-generator` 把每个入口用到的类型收进对应的文件，`vue`、`cordis` 的类型按包名导入；没有导出的内部类型留在文件里，不能按名字导入。
- 主窗口模块：`types/window-module.d.ts` 写 `declare module '@konkon-lab/foxpanel-window'`，内容取子路径 `@konkon-lab/foxpanel-sdk/window`；入口的声明开头引用它，所以装了 SDK 就能 `import` 这个模块。
- `package.json`：`version` 是程序版本，`type` 是 `module`，`exports` 有 `.` 和 `./window` 两个类型入口，`files` 是 `types`、`README.md`、`LICENSE`，`license` 是 `MIT`，`repository` 是程序的仓库，`publishConfig.access` 是 `public`；`peerDependencies` 里的 `cordis` 和程序用的版本一样，`vue` 是可选的(只有主窗口组件要)。
- `README.md` 是 `docs/sdk.md` 的副本，`LICENSE` 是仓库根的许可证；README 里指向其他文档的相对链接(`components.md`、`component-process.md` 等)在包里没有对应的文件，要看仓库的 `docs/`。
- 写完后核对，不符时命令失败：两个类型文件导出的名字与源文件一致；类型文件自身没有类型错误；一段按包名使用类型的组件源码(登记自己的远程服务、使用主窗口模块)通过类型检查，另一段的每处错误(没有登记的远程服务、主窗口模块没有的名字、参数类型不符)均报错。`CI` 工作流每次都执行这条命令。
- 发到 npm 用 npm 的可信发布(OIDC)，不用令牌：仓库变量 `PUBLISH_SDK` 是 `true` 时，发版工作流在建 release 之后 `npm publish`，正式版标 `latest`、测试版标 `beta`；来源证明(provenance)由可信发布自动带上。变量不是 `true` 时不发。
- 第一次要手动发：可信发布要在包已经存在后才能登记。维护者在本地 `npm run build:sdk`，在 `release/sdk/` 里用两步验证 `npm publish`；然后在包的 Settings → Trusted publishing 里登记 GitHub Actions：组织 `konkon-lab`、仓库 `FoxPanel`、工作流文件 `release.yml`，环境留空(正式版和测试版都能发)，在允许的操作中勾选 npm publish(不勾选时只能暂存，要到 npm 上批准)。登记后 2 天内要有一次成功的发布，否则失效。

SDK 的版本就是宿主接口的版本：组件在清单的 `sdk` 里写它的范围，打成 npm 包时照抄进 `peerDependencies`，装之前按程序版本检查，见 [组件市场](market.md)。类型的用法见 [SDK](sdk.md)。

## 自动更新

`src/main/updater.ts` 用 electron-updater 检查、下载、安装新版本。

更新源由 `package.json` 的 `build.publish`(electron-builder 的配置)确定。有更新源时，打包在安装包的 `resources/` 里生成 `app-update.yml`、在 `release/` 里生成 `latest.yml`；程序看有没有 `app-update.yml` 决定检查不检查。

| `build.publish` | 打包的结果 |
|---|---|
| `null` | 不生成这两个文件，程序不检查更新(状态 `unconfigured`) |
| `{ "provider": "github", "owner": "…", "repo": "…" }` | 生成；程序到这个仓库的 Releases 检查更新，仓库要是公开的 |
| 没写 | electron-builder 自动查找更新源：`package.json` 的 `repository` 或 git 的 `origin` 远程是 GitHub 仓库时按它生成，两者均不存在时不生成 |

仓库的 `build.publish` 是 GitHub 仓库 `konkon-lab/FoxPanel`：打出的安装包到它的 Releases 检查更新，仓库要是公开的，每个版本的 release 里要有安装包、`.blockmap` 和 `latest.yml`(发版工作流会上传，见「发布一个版本」)。打包后依据 `release/win-unpacked/resources/app-update.yml` 是否存在、其中的 `owner`、`repo` 是否正确进行核对。

什么时候检查：

- 设置里「自动检查更新」开着时，启动 10 秒后检查一次。
- 用户在设置页「更新与关于」点「检查更新」(`update:check`，主窗口的 `fox.updateCheck()`)。

| 状态 | 含义 |
|---|---|
| `idle` | 还没检查过 |
| `dev` | 开发版(未打包)，不检查 |
| `unconfigured` | 没有 `app-update.yml`，不检查 |
| `checking` | 检查中 |
| `latest` | 已是最新 |
| `available` | 有新版本，没下载(「后台下载更新」关着时)；带 `release` |
| `downloading` | 下载中；带 `release`、`percent`(0–100) |
| `downloaded` | 下好了，等用户点「重启并安装」；带 `release` |
| `error` | 失败；带 `message` |

状态的类型是 `src/shared/public/fox.ts` 的 `UpdateState`，按 `state` 区分的联合：只有表里写明的状态带对应的字段，读取前先判断 `state`。`release` 是新版本(`UpdateRelease`)：`version`、发布说明 `notes`(没有时是空数组)、发布日期 `date`、发布页 `url`(后两项没有时是 `null`)。

- 正在下载或已经下好时再检查不做任何事。
- 用户点「下载更新」(`update:download`，`fox.updateDownload()`)开始下载，状态立即变成 `downloading`(0%)；仅在状态是 `available` 时下载，其他状态下调用不起作用。「后台下载更新」关闭时，检查更新只给出新版本，不下载。
- 下好之后不自动安装：用户点「重启并安装」(`update:install`，`fox.updateInstall()`)才退出并安装；程序正常退出时也不装(`autoInstallOnAppQuit` 关着)，下次启动检查时继续使用已下载的文件。
- 点「重启并安装」：electron-updater 启动安装程序，退出之前发 `before-quit-for-update`，主窗口收到后这次关闭不询问、不关到托盘(`MainWindow.allowQuit`)，程序正常完成清理并退出。安装程序没启动起来时不退出，状态变成 `error`。
- 每次换状态都推给主窗口(`update:event`)，主窗口也可主动获取(`update:state`)。状态写一行运行日志，检查中和下载进度不写，失败记成 `warn`。

和更新有关的应用设置有三项，在设置页改：`autoCheck`(自动检查更新，启动时检查)、`autoDownload`(后台下载更新，发现新版本就下载)、`prerelease`(接收测试版，也检查预发布版本，默认开着)。后两项改了立刻生效；默认值见 [主窗口](main-window.md#应用设置)。

设置页的版本一行(`components/window-settings/src/UpdateRow.vue`)显示程序版本、更新状态和一个按钮：下好了是「重启并安装」，有新版本没下载是「下载更新」，其余是「检查更新」。`dev` 显示「开发版不检查更新」，`unconfigured` 显示「此版本不支持自动更新」，这两种状态下按钮不可点击；`error` 显示「更新失败」，原因在鼠标悬停的提示和运行日志里。状态与文案、按钮的对应在 `components/window-settings/src/update-view.ts`。设置页的其余部分见 [主窗口](main-window.md)。

检查到新版本时主窗口弹出新版本弹窗(`components/window-settings/src/UpdateDialog.vue`，盖在整个窗口上，占窗口宽和高的各 80%)：上中下三段。上面是新版本号，下一行是当前版本和发布日期，右边「在发布页查看」用浏览器打开这一版的发布页；中间是这一版的更新日志，内容较多时可在框内滚动；下面左边是下载进度或「新版本已下载」，右边是「跳过此版本」「稍后」和主按钮(有新版本没下载是「下载更新」，下载中是点不了的「重启并安装」，下好了是「重启并安装」)。点「稍后」、遮罩或按 Esc 关掉后，这次运行里同一个版本不再弹，下次启动还会弹；点「跳过此版本」后以后都不再为这个版本弹(记在设置组件的组件数据里，键 `skippedVersion`，`skipped.ts`；读出之前不弹，读取失败时按没有跳过处理并记一行警告)，出了更新的版本照常弹。两种关闭方式都不影响下载，版本一行仍可安装。

更新日志来自更新源给的发布说明(GitHub release 的说明，HTML)：主进程将其整理为若干条文字(`src/main/update-notes.ts`：小标题、列表项、段落，移除标签，最多 60 条、每条 500 字，发版时附在末尾的安装包校验值那一行忽略)，放在更新状态里 `release` 的 `notes`；`release` 里还有发布日期 `date`(更新源给的发布时间换成本地的年月日)和发布页 `url`(按 `app-update.yml` 的 `owner`、`repo` 和版本号拼接生成；读不到或格式不对时是 `null`，弹窗不显示该链接)；页面依据条目自行绘制，不把发布说明的 HTML 放进页面。发布说明里没有小标题、列表项、段落时，弹窗里写「此版本未提供更新日志」。

## 发布一个版本

版本分两种，依据版本号是否包含 `-` 区分：

| | 版本号和 tag | GitHub release | 谁会收到更新 |
|---|---|---|---|
| 正式版 | `0.2.0`，tag `v0.2.0` | 正式版，标成最新 | 所有人 |
| 测试版 | `0.2.0-beta.1`、`0.2.0-beta.2`…，tag `v0.2.0-beta.1` | 预发布 | 设置里「接收测试版」开着的人(默认开着；`allowPrerelease`) |

一个次版本号的第一个测试版(如 `0.5.0-beta.1`)发布后，同一个次版本号内不做不兼容的接口改动，包括清单格式、SDK、`@konkon-lab/foxpanel-window` 和 SDK 里定义的服务。确实要改时升次版本号(如 `0.6.0-beta.1`)：组件写的 `^0.5.0-beta.1` 也含 `0.5.0-beta.2`，版本号仍为 `0.5` 时，程序无法辨别按旧接口编写的组件。

打 tag 和推送由人工完成；推送 `v<版本>` 的 tag 后，发版工作流 `.github/workflows/release.yml` 打包、建 release、上传。

1. 工作区干净。正式版在 `master` 上；测试版可以在任何分支上。
2. 确定版本号：`npm version <版本> --no-git-tag-version`。写更新日志：正式版必须有 `changelog/<版本>.md`；测试版可以写 `changelog/<版本>.md`，不写时用正式版本号的那份(见下面第 7 步)。
3. 内容变了的预装组件升各自 `component.json` 的 `version`；程序升了次版本号时，全部组件修改 `sdk`(见「预装组件的版本号」)。`node scripts/publish-components.ts --dry-run`(先构建)列出哪些版本还没在 npm 上、哪些内容变了而版本号没升(见「预装组件发到 npm」)。
4. 在本地依次运行：`npm run vendor:rime`、`npm run vendor:tts`、`npm run vendor:ocr`、`npm run vendor:vbcable`、`npm run check`、`npm run smoke -- --boundary`、`npm run pack`，再 `node scripts/smoke.ts --exe release/win-unpacked/FoxPanel.exe`；看 `release/win-unpacked/resources/app-update.yml` 里的 `owner`、`repo` 是 `konkon-lab`、`FoxPanel`。
5. 把版本号、更新日志、预装组件的版本号的改动一起提交。
6. 打 tag `v<版本>`(和 `package.json` 的 `version` 一致)，推送提交和 tag。
7. 发版工作流的第一步 `prepare`(核对，不打包)：
   - tag 和 `package.json` 的版本不一致时中止。
   - 正式版的 tag 指向的提交不在 `master` 上就停下。
   - 发布说明(`scripts/release-notes.ts`)：取 `changelog/<版本>.md`；正式版没有这个文件就停下；测试版没有时取正式版本号的文件(`0.2.0-beta.1` 取 `0.2.0.md`)，前面注明是测试版，也没有时写「暂无更新日志」。
8. 第二步 `release`：正式版在 GitHub 的 `production` 环境里等审批，在 Actions 页面批准后继续执行；测试版用 `testing` 环境，不等。接着下载输入法引擎和词库、构建本地合成服务的引擎、下载识别文字用的运行库和字典、下载虚拟麦克风的驱动包(仓库变量 `BUNDLE_VBCABLE` 是 `false` 时不下载)、`npm run check`，仓库变量 `PUBLISH_COMPONENTS` 是 `true` 时把还没发布的预装组件发到 npm(见「预装组件发到 npm」)，然后 `npm run pack`，发布说明末尾附安装包的 SHA256，建 release：
   - 上传 `FoxPanel-Setup-<版本>.exe`、`.blockmap` 和 `release/` 里的更新信息文件。打包只生成 `latest.yml`，发版工作流复制一份为 `beta.yml`(没有 `latest.yml` 时终止)，开没开「接收测试版」的程序都能在这个 release 里获取所需的文件。更新信息文件里记着安装包的 sha512，安装包重新打过须一并更新；缺少时，已装的程序检查更新时得到的是失败。
   - 测试版标成预发布、不标最新；正式版标成最新。

需预先在 GitHub 上创建的：`production` 环境(Settings → Environments，审批人设成维护者)；`master` 的分支保护，`CI` 工作流通过才能合并。

### 待确定事项及确定后的修改位置

| 事项 | 定了之后改哪里 |
|---|---|
| SDK 类型包什么时候开始发 npm | 包已经准备好。准备发布时：npm 上建好组织 `konkon-lab`，按「SDK 类型包」一节手动发第一次并登记可信发布，再把仓库变量 `PUBLISH_SDK` 设成 `true`；之后每次发版都会一起发 |
| 安装包是否签名 | 签：在 `build.win` 里配证书后重新打包。不签：[使用说明](guide.md#安装)写明下载和运行时 Windows 的提示怎么继续，发布说明附安装包的 SHA256 |

### 预装组件发到 npm

安装包里带的每个预装的包(单个组件的组件包、组合包)的版本都要在 npm 上有：组件项目里按精确版本写着它们，yarn 无法获取时用户在市场里装不了别的包、也换不了版本。

`scripts/publish-components.ts`(`npm run publish:components` 先构建再跑它)：

- 读 `dist/components/` 下每个预装组件、`dist/packs/` 下每个组合包的包名和版本，到 `https://registry.npmjs.org` 查这个版本有没有。一个组合包是一项，排在它第一个组件在预装列表里的位置。
- 已经有的：下载这个版本的包文件，解开后和构建产物比全部文件(最外层的 `package.json` 不比，它由打包脚本按清单生成)。不一致即表示内容已变化而版本号没升，予以报告(组合包要升 `pack.json` 和包里各 `component.json` 的 `version`)，以退出码 1 结束。内容一样、但 npm 上这个版本不能用于当前程序的同样报告(没有写适用的程序版本，或范围不含当前版本，判断与市场相同，见 [组件市场](market.md#包的信息))：程序升次版本号后，全部预装组件都要升版本号重新发布，否则用户卸载后从市场装不回来。
- 构建产物的 `package.json` 没有写适用的程序版本，或范围不含当前版本时，写出包名和原因，以退出码 1 结束，不查 npm。
- 还没有的打成 `release/components/<包名>-<版本>.tgz`，`npm publish --access public`。
- 发布完确认镜像仓库(`registry.npmmirror.com`，程序默认的组件来源)里有全部预装组件的版本：缺少的请求同步，等 30 秒再查，最多查 20 次(约 10 分钟；各个包同时查询、同时请求，单次请求最长 20 秒，镜像没有响应时最多约 25 分钟)。npm 上刚发布的版本要过几分钟才能取得，在此之前的同步请求取不到它，所以每次查到缺少都重新请求。到时仍缺少的列出来，以退出码 1 结束；重新运行时，npm 上已有的版本不再发布，镜像里的仍全部确认一遍。查询和请求走镜像的源站 `registry-direct.npmmirror.com`，不经过 CDN(包信息在 CDN 上缓存 5 分钟)。
- `--dry-run` 只列出还没发布的和内容变了没升版本号的；`--check` 只检查，有其中任何一种就以退出码 1 结束；`--sync` 不发布，只确认镜像里有全部预装组件的版本。

仓库变量 `PUBLISH_COMPONENTS` 是 `true` 时，发版工作流在打包之前跑 `npm run publish:components`：有发布失败的、内容变了而版本号没升的、镜像里取不到的就停下，不打包。用 npm 的可信发布(OIDC)，不用令牌，做法和 SDK 类型包一样：

- 可信发布要在包已经存在后才能登记，所以每个包的第一个版本要手动发：本地 `npm login` 后 `npm run publish:components`。
- 然后在每个包的 Settings → Trusted publishing 里登记 GitHub Actions：组织 `konkon-lab`、仓库 `FoxPanel`、工作流文件 `release.yml`，环境留空，允许 npm publish。新加一个预装组件或组合包时也要这样做一遍。
- 变量不是 `true` 时工作流不发布、不比对，由发版人员自行确认。

## 冒烟检查

`npm run smoke` 先构建，再由 `scripts/smoke.ts` 把打包好的程序实际启动两次、经 Chrome 调试协议操作页面；已经构建过时可以直接 `node scripts/smoke.ts [--boundary]`。它不在 `npm run check` 里。

`node scripts/smoke.ts --exe <可执行文件>` 改为启动打包后的程序(`npm run pack` 之后的 `release/win-unpacked/FoxPanel.exe`)：启动参数里不带仓库根，只跑离屏方式那一次(安装包里没有开发用的显示方)，不能和 `--boundary` 一起用。进安装包的文件对不对(`files` 的筛选、`node_modules` 里的依赖、`vendor/` 的路径)由这一轮检查发现。

- 用仓库里装的 Electron 启动，`--user-data-dir` 指向系统临时目录下新建的 `foxpanel-smoke-…` 文件夹(每次启动各一个)，不影响日常使用的数据文件夹；调试端口由系统分配。
- 启动时带环境变量 `FOXPANEL_NO_TELEMETRY=1`，检查时启动的程序不发在线记录(见 [在线统计](telemetry.md#不发的情况))。
- 第一次是窗口方式：环境变量 `FOXPANEL_PANELS=1`，开发用的显示方把每块显示着的面板开成普通窗口，它的同时显示的上限设成 4。数据文件夹里预先放这些组件，均默认停用或放在开发文件夹里：时钟面板(`examples/panel-clock`)放进组件目录、先关着；一个只给检查用的侧栏页 `smoke.side-note`(由脚本生成的，带一项设置 `send`)放在一个开发文件夹里，开发者模式开着；三块只给检查用的面板(由脚本生成的，先关着)——`smoke.probe`(清单写了 `requires: { "panels": {} }`，页面里有一块能滚动的区域和一个按钮)和两块占位用的 `zsmoke.fill-a`、`zsmoke.fill-b`(组件顺序排在时钟后面，用于达到上限)。
- 第二次是离屏方式：不带 `FOXPANEL_PANELS`，带 `FOXPANEL_VR_SIM=<脚本>`，VR 运行时不连 SteamVR、跑模拟脚本(见 [SteamVR 悬浮面板](steamvr.md#模拟模式))，SteamVR 组件是生效的显示方、照常取用运行时；时钟(`examples/panel-clock`)和手腕时钟(`examples/panel-wrist`，附着在左手上、抬手才显示)两个示例的组件一开始就开着，所以有键盘、时钟、手腕时钟三块面板。模拟脚本里另有两只眼 5200 × 5200 的镜像纹理(左眼 RGBA、右眼 BGRA)，数据文件夹里装着构建好的眼睛图像探针(`dist/dev/eye-probe`，源码 `dev/eye-probe`，只有这次启动加载)：它经 `ctx.xr` 读回两只眼的整张图像各一次，把大小、全部字节的和、两角的颜色和是否取自同一帧发布为状态，由此覆盖大尺寸眼睛图像从显卡读回、分帧拷进共享内存、交给组件进程的整条链路(这一步约多用 430 MB 显存、1 GB 内存)。同样只在这次启动加载的还有画布页面探针(`dist/dev/canvas-probe`，源码 `dev/canvas-probe`)：它以自己的画布页面作为一个待命、不显示的悬浮层的来源，逐版更换颜色并请求重画(`CanvasFeed.repaint`)，由此覆盖重画请求从组件进程经核心、VR 运行时回到快照(`XrLayerState.repaint`)的整条链路。离屏渲染、帧交给运行时、D3D 复制和贴到悬浮层、组件的指点回页面这一段仅在这次启动中覆盖；查运行时写的记录(各悬浮层的画面、纹理大小、位置、显示和隐藏的时间)和各页面收到的鼠标事件；要一块能建 D3D11 设备的显卡。
- 启动时带两个开关(`--disable-backgrounding-occluded-windows`、`--disable-features=CalculateNativeWinOcclusion`)：窗口被其他窗口遮挡时页面照常算可见。未添加时面板的窗口被遮挡后，调试协议发的鼠标事件要等几秒才到页面，打字那几步会超时。
- 要先有 `vendor/rime`(`npm run vendor:rime`)，不需要 SteamVR。全新的数据文件夹要部署词库，约二十秒(最多等 120 秒)；整轮约两分钟。只能在 Windows 上跑：窗口在系统里显示没有是经 koffi 问 user32 的 `IsWindowVisible`。
- SteamVR 正在运行时：第一次启动里 SteamVR 组件(预装，默认开着)不是生效的显示方，处于待命状态：不取用 VR 运行时、不开面板页面，SteamVR 自己的配置不会被修改(见 [SteamVR 悬浮面板](steamvr.md#取用和连接))。第二次启动跑的是模拟脚本，也不连 SteamVR。
- 每一步打印「通过」或「失败」和原因。退出码：全部通过是 0，有步骤失败是 1，参数不认识是 2。
- 中途失败、程序自己退出、按 Ctrl+C 时也会结束程序、删掉临时文件夹；结束程序只按自己启动的那个进程号。

窗口方式的步骤：

| 步骤 | 查什么 |
|---|---|
| 启动程序 | `dist/main.js` 在，程序启动起来 |
| 连接主窗口、键盘面板 | 两个页面都出现，分别接入调试协议；面板页面只有键盘一块。媒体页面要有带 `media` 入口的组件开着才有，预装的(语音输入、语音合成)都关着 |
| 输入法部署期间键盘面板显示部署提示，提示文字随界面语言切换 | 部署提示盖着；在主窗口换两次界面语言，提示上的字跟着换(三种语言各不相同)；最后改回去。若部署在检查完成前结束，关掉再打开输入法组件让它重新部署，继续检查，最多 3 次 |
| 输入法部署完，键盘面板画出键区 | 部署提示收起(最多等 120 秒)，没有「输入引擎无法使用」的提示，键区里有键，页面上没有「缺少…组件」之类的提示 |
| 键盘面板打字选词 | 用鼠标事件依次点 n、i、h、a、o，候选第一个是「你好」；点空格后「你好」进输入框、候选栏改列联想词(均不高亮)；点第一个联想词后它接在「你好」后面；点清空按钮后输入框和候选栏均为空 |
| 换界面语言，键盘面板的文字和键盘状态跟着换 | 键盘面板文档和根元素的 `lang`、键盘状态里的界面语言都是当前的界面语言；在主窗口换两次界面语言，这三处和部件上的文字(日夜切换按钮的说明)跟着换，页面不重载；最后改回去 |
| 按日夜切换按钮，键盘面板的深色跟着换 | 点侧栏的日夜切换按钮，根元素和弹层的深色、设置里面板的深色一起换；再点一次换回来 |
| 关掉语言组件后键盘的语言列表少一项，再打开后恢复 | 在主窗口关掉日文语言组件，键盘状态里的语言列表少了它；再打开后它回来 |
| 停用输入法组件后部件被移除、外壳中显示缺件提示，重新启用后恢复 | 在主窗口关掉输入法组件：要它的组件都不算在用、不进键盘面板的计划，面板还在，经典外壳的候选栏、输入框、键区位置各显示一条缺件提示，不盖部署提示；这时换界面语言，提示的文字跟着换；再打开后部件回来、输入法部署完，再打一遍字 |
| 打开语音输入、保存识别服务，媒体页面出现，选中的识别服务一并启用，键盘状态中的语音输入变为可用 | 语音输入(`yanuo.asr`)和 DeepSeek 的识别服务(`yanuo.asr-deepseek`)预装时关着：一开始程序的页面里没有媒体页面，键盘状态里语音输入没接上(`canDictate` 是 false)。打开语音输入：没选识别服务，这两个组件里只有它自己打开；媒体页面出现，接上它，计划里有语音输入的 `media.js`；运行日志里有它写的 `no recognizer is selected`，键盘状态里语音输入还是没接上。把它的识别服务(`provider` 设置项)保存成 `yanuo.asr-deepseek`(它必需的 DeepSeek 组件预装时开着，没填密钥也登记)：同一次保存里这个识别服务打开、在用，组件列表里语音输入选用的(`picks`)是它；媒体页面重载，计划里是保存的值；运行日志里有 `using yanuo.asr-deepseek`(这时它才登记 `dictation`)，键盘状态里语音输入接上，键盘面板看到 `dictation` 生效的提供方是语音输入。键盘面板的页面全程没有重载。两个组件保持启用：后面的步骤要媒体页面和生效的语音输入，到「停用语音输入和识别服务」那一步才改回去 |
| 打开语音合成、保存合成服务，选中的合成服务及其必需组件一并启用，媒体页面的计划和键盘的发送目标列表随之更新 | 开始前在主窗口关掉 DeepSeek 组件(`yanuo.deepseek`，预装时开着；语音合成和 DeepSeek 的合成服务预装时关着)。打开语音合成(`yanuo.tts`)：没选合成服务，这三个组件里只有它自己打开；媒体页面重载，计划里有它的 `media.js`；键盘状态的发送目标名单(`outputs`)里它开着。把它的合成服务(`provider` 设置项)保存成 `yanuo.tts-deepseek`：同一次保存里这个合成服务和它必需的 DeepSeek 组件都打开、都在用，组件列表里语音合成选用的(`picks`)是它；媒体页面再重载，计划里是保存的值；运行日志里有语音合成写的 `using yanuo.tts-deepseek`(这时它才登记成发送目标)。键盘面板的页面全程没有重载。改回去之前等媒体页面把各组件的那份代码加载完：主窗口往语音输入开关麦克风的频道 `yanuo.asr/mic` 反复发一个记号(空串，媒体页面里按关麦克风处理)，媒体页面收到了才算——它按计划的顺序逐个加载，语音输入的那份排在语音合成的后面，它登记了这个频道时语音合成的那份已执行完毕。最后把三个组件的开关和这一项设置改回去。语音输入选中的识别服务也必需 DeepSeek 组件：它关着的那一段里识别服务停下、语音输入的登记被撤销，改回去之后键盘状态里语音输入需重新就绪 |
| 打开翻译、保存翻译服务，选中的翻译服务一并启用，translation 生效的提供方是翻译 | 翻译(`yanuo.mt`)和 DeepSeek 的翻译服务(`yanuo.mt-deepseek`)预装时关着，键盘面板看到 `translation` 没有生效的提供方。打开翻译：没选翻译服务，这两个组件里只有它自己打开，运行日志里有它写的 `no translator is selected`，`translation` 还是没有生效的提供方。把它的翻译服务(`provider` 设置项)保存成 `yanuo.mt-deepseek`：同一次保存里这个翻译服务打开、在用，组件列表里翻译选用的(`picks`)是它；运行日志里有 `using yanuo.mt-deepseek`，键盘面板看到 `translation` 生效的提供方是翻译(这时它才登记)。键盘面板和媒体页面全程没有重载。最后把两个组件的开关和这一项设置改回去 |
| 打开时钟示例的组件，时钟面板有自己的窗口，键盘面板没有重载 | 多出一个面板页面，有自己的源和窗口(窗口里是清单写的页面大小)，画出时间和日期，标题是组件的名字；键盘面板的页面没有重载 |
| 两块面板和主窗口各有自己的源，localStorage 互不相通 | 三个页面的源各不相同；一页写进 localStorage 的值另外两页读不到 |
| 改键盘侧栏页的设置只有键盘面板重载，改时钟的设置只有时钟面板重载 | 改检查用的侧栏页的一项设置：键盘面板重载、计划里是新的值，时钟面板不受影响；改时钟的「显示秒」：时钟面板重载并带上秒，键盘面板不受影响 |
| 开发文件夹里的文件保存后，只有用到它的键盘面板重载 | 往开发文件夹里检查用的侧栏页的入口文件末尾加一行：键盘面板自己重载，计划里它的入口地址换了；时钟面板不动 |
| 点时钟面板上的收起按钮，显示方隐藏它的窗口，键盘面板不受影响 | 页面先确认自己正被显示；点收起按钮(`ctx.panel.hide()`)后时钟的窗口在系统里不显示了，页面还在、没有重载、得到没在显示的通知；键盘面板的窗口照常显示、没有重载，时钟的组件还开着，运行日志里没有多出 warn 或 error；关掉再打开它的组件后窗口回来 |
| 关掉时钟的组件只有它的窗口消失，键盘面板没有重载，再打开后回来 | 关掉后面板页面只剩键盘一块，键盘面板没有重载、照常能打字；再打开后时钟的页面回来 |
| 经远程服务 panels 开关、收起和恢复、改宽度、改附着和抬手才显示、锁、到面前、达到上限，状态和窗口同步变化；在可滚动区域按住拖动时内容随之滚动 | 打开三块检查用的面板，从 `smoke.probe` 的页面里调远程服务 `panels`。每一小步等待三项结果一致：`panels` 的状态、各块面板的窗口在系统里显示没有、页面得到的显示通知。依次：五块都算打开、只显示前四块，第五块没开页面，都留在空间里、不用抬手；到上限时 `open`、`summon` 第五块不生效；改时钟的宽度(夹在清单的范围里)；时钟的附着对象换到头显、打开再关掉抬手才显示、换到左手(连带抬手才显示、锁上)、不认识的附着对象和不是布尔的抬手才显示不起作用、换到右手(同一次给的抬手才显示和宽度按给定值)，`reset` 回到清单的留在空间里、不用抬手、默认宽度，窗口全程显示着；关掉一块后第五块开得了；全局锁、单块锁能锁能解；时钟用自己的收起按钮收起后算关着，`summon` 把它打开；时钟再用收起按钮收起、键盘(1 号快捷位指向它)关掉，`toggleAll` 把两块都带回来(这时关着的第五块跟着算打开，排在上限之后、不显示)；没有面板处于隐藏状态时 `toggleAll` 整组隐藏(仍算打开)再恢复同一组，常显的不随之收起；参数不对、没有这块面板的调用不起作用。拖动滚动：在能滚动的区域里按住拖 60 像素，内容滚 60 像素、不算点击；拖 5 像素不滚；之后点按钮照常算点击。键盘面板和时钟面板全程没有重载 |
| 面板页面跳不到外站，开不了新窗口 | 两块面板的页面：开新窗口(外站的、自己这个地址的)开不成，程序的页面一个没多；把地址改到外站，地址不变、页面没有重载 |
| 主窗口各页都能点开 | 侧栏的每一项点开后选中的换成它、内容区画出标题，这一页期间没有新的报错 |
| 各页面没有报错 | 接过的每个页面的未捕获异常、未处理的 promise 拒绝、`console.error` |
| 运行日志里没有 error 级的行 | 主窗口读到的运行日志；warn 级的行列在这一步下面，不算失败。前面几步留下的有：语音输入、语音合成、翻译打开时还没选服务各一行(`no recognizer is selected`、`no synthesizer is selected`、`no translator is selected`)，语音合成那一步关掉 DeepSeek 组件时语音输入写的 `yanuo.asr-deepseek stopped` |
| 停用语音输入和识别服务，媒体页面关闭，键盘状态中的语音输入不可用 | 关掉语音输入和 DeepSeek 的识别服务，语音输入的 `provider` 设置项改回空的：带 `media` 入口的组件又都关着，媒体页面从程序的页面里消失；键盘状态里语音输入不可用，键盘面板看到 `dictation` 没有生效的提供方。这一步排在查报错的两步之后，单独进行对照检查：这一段里运行日志没有多出 error 级的行，接过的各页面(连同关掉的媒体页面)没有多出报错；warn 级的行不算。加了 `--boundary` 时排在边界的各步之后 |
| 结束程序，删掉临时文件夹 | 进程已退出，文件夹已删 |

加 `--boundary` 时在「停用语音输入和识别服务」之前多查页面的权限边界(见 [总体结构](architecture.md#安全边界))；这时语音输入开着，有媒体页面和生效的语音输入：

| 步骤 | 查什么 |
|---|---|
| 边界：面板页面和媒体页面的 window.fox 上没有组件管理、应用设置、更新、目录、市场的接口 | 键盘面板、时钟面板、媒体页面的 `window.fox` 上正好是 `PageApi` 的全部接口；点名的主窗口接口一个都没有，主窗口上都有 |
| 边界：开发用的显示方不出现在组件列表里 | 主窗口拿到的组件列表里没有它，卸载被拒绝 |
| 边界：键盘面板读写不了别的组件的数据 | 自己加载的组件的数据能读写；别的组件的数据读不到、改不了 |
| 边界：时钟面板和键盘面板读写不了对方组件的数据 | 各自用自己的根组件 id 能读写；用对方的 id 读不到、写被拒绝，对方的值没变 |
| 边界：键盘面板卸载不了组件 | 页面上没有卸载组件的接口，组件还在 |
| 边界：键盘面板只能开关发送目标 | 经远程服务 `keyboard` 发的键盘操作 `output` 能开关发送目标(清单 `provides` 里有 `output` 的组件)，对别的组件和没装的 id 不起作用 |
| 边界：键盘面板只能往自己组件的总线频道发，只收到登记了的自己组件的频道 | 自己组件的频道送到主窗口、自己收不到回声；`core/` 的频道和别的组件的频道送不出去；别的页面发的消息，键盘面板登记了的自己组件的频道才收到，别的组件的频道登记了也收不到；主窗口发的 `core/` 频道送不出去 |
| 边界：键盘面板只能用组件声明了的远程服务，主窗口用不了 | 键盘面板订阅、调用这一页的组件在清单里写了的远程服务不被拒绝；没写的名字被拒绝；主窗口上没有这两个接口 |
| 边界：键盘面板直接调远程服务 output、dictation(语音输入)、translation(翻译)，提供方均不执行 | 输入法组件的清单写了这三个名字(它的主进程部分用)，键盘面板这一页可访问。`output` 的提供者全部都用，页面的调用不指定提供方：`output.send` 不等结果的和等结果的各发一次，后者按失败回，原因里有「调用须指定提供方」，运行日志里没有发送目标发出这一句的行。`dictation`、`translation` 的调用交得到生效的提供方，提供方仅接受主进程组件发的调用。运行日志的对照在键盘面板看到 `dictation` 生效的提供方是语音输入之后取。`dictation.start`(等结果)：媒体页面记下它收到的总线消息，调用回来之后主窗口往语音输入开麦克风的频道 `yanuo.asr/mic` 发一个记号(空串，媒体页面里按关麦克风处理)；记号到了媒体页面，它前面没有 `true`(语音输入没有开麦克风)，运行日志里没有多出 warn 或 error。打开翻译(`yanuo.mt`)并把翻译服务保存成 `yanuo.mt-deepseek`，键盘面板看到 `translation` 生效的提供方是翻译之后调 `translation.translate`：按失败回，原因是「只收主进程组件的调用」；最后把这两个组件的开关和这一项设置改回去 |
| 边界：时钟面板无法访问未声明的远程服务 keyboard | 时钟面板的计划里只有它自己；订阅、调用 `keyboard`、`panels` 和别的名字都被拒绝；键盘面板照常能用 `keyboard` |
| 边界：没有声明 panels 的面板调不了它，声明了的才行 | 时钟面板订阅 `panels` 被拒绝，调 `open`、`toggleAll` 都被拒绝，键盘和时钟的窗口照常显示；检查用面板(清单写了 `panels`)发同样的 `open` 才把键盘面板收起 |
| 边界：键盘面板开不了麦克风 | 查到的权限状态是拒绝，打开时失败 |
| 边界：面板页面联不了网，嵌不了自己组件包里的网页 | 键盘面板和时钟面板直接取本机上临时开的一个 HTTP 服务取不到；把时钟组件包里的一个网页(它会去取同一个服务、开 WebSocket)嵌进页面，网页里的脚本未能执行；那个服务一个请求都没收到 |
| 边界：主窗口跳不到外站 | 把主窗口的地址改到外站后地址不变 |

离屏方式的步骤(第二次启动，带不带 `--boundary` 都跑)：

| 步骤 | 查什么 |
|---|---|
| 离屏方式：带模拟脚本启动程序，SteamVR 组件作为显示方，时钟和手腕时钟两个示例开着 | 程序启动起来。脚本：一开始给头的姿态和左手的指尖(指尖的射线一直斜着打在左手上那块面板的正中)；连上 3 秒后按总开关键显示面板；13 秒起右手指着键盘面板正中扣一下扳机，左手指着时钟面板正中扣一下扳机，再抓住时钟往右挪 0.3 米；20.5 秒起右手指着时钟面板正中，按住扳机往上抬 0.05 米再松开(VR 里没有滚轮，能滚动的区域按住拖动来滚)；22 秒时把左手抬到眼前，左手扣一下扳机，23 秒时右手指着手腕时钟正中扣一下扳机再移开，25.5 秒时放下左手；27 秒时结束 |
| 离屏方式：连接主窗口和离屏的键盘面板、时钟面板、手腕时钟面板 | 四个页面都出现；三块面板都没有被当成显示在普通窗口里；在页面里安装记录鼠标事件的监听，时钟页面上盖一块透明的、能滚动的区域 |
| 离屏方式：三块面板的帧各贴进自己悬浮层的纹理，分别指着正中扣扳机，各自的页面收到按下和松开；抓住时钟挪到一边；按住扳机往上拖，时钟页面里的内容往下滚；手腕时钟相对左手放，抬手才显示，左手的射线点不到它 | 模拟脚本跑完写出的记录里，每块面板：有读回的画面，纹理每边和清单写的(键盘 1400 × 490、时钟 480 × 200、手腕时钟 240 × 120，乘纹理倍数)差不超过 1 像素；读回的 PNG 尺寸一致，键盘的大半像素不透明、另两块画着东西；页面里接收到了落在正中的 `mousedown` 和之后的 `mouseup`，按下的次数键盘和手腕时钟各一次、时钟两次(多一次按住拖动)。键盘和时钟：悬浮窗口显示着，最后一次放它用的是绝对位置，只显示过一次、没隐藏过。手腕时钟：最后一次是相对 1 号设备(左手)放的，只在抬手之后显示一次、放下之后隐藏，跑完时隐藏着；右手指上来之前没有任何指点事件(左手的射线和扳机点不到它)。时钟的悬浮窗口比键盘的往右挪了 0.3 米(差不超过 0.05 米)；时钟页面上盖的一块透明的、能滚动的区域往下滚了(按住拖动经 SteamVR 组件的指点事件、核心的鼠标事件到页面的拖动滚动) |
| 离屏方式：眼睛图像探针读回两只眼 5200×5200 的整张图像(左眼 RGBA、右眼 BGRA)，内容、大小和帧号都对，运行时一帧里拷像素没有卡住 | 探针发布的状态(主窗口的 `stateList`)：读到了；每只眼的宽高、字节数(各 108160000)、全部字节的和、左上角和右下角的颜色都是模拟的图样(右眼的 BGRA 已换成 RGBA)；两只眼的帧号相同，各自正中的一行和整张图相同。运行日志里有镜像纹理的那一行(尺寸、格式、通道次序)，两只眼各有一行读回的用时，其中一帧里拷像素最久的不超过 100 毫秒 |
| 离屏方式：画布页面探针逐版更换颜色并请求重画，4 版的画面均进入悬浮层的纹理，停画后纹理里是最后一版的颜色 | 探针发布的状态(主窗口的 `stateList`)：4 版均完成，每版从发送到快照报出这次重画请求的画面不超过 10 秒。模拟脚本的记录里有探针的悬浮层的画面，每边和页面(64 × 64)差不超过 1 像素，正中的颜色和最后一版相同(每个通道差不超过 2) |
| 离屏方式：各页面没有报错，运行日志里没有 error，也没有面板页面的警告 | 四个页面的报错；运行日志没有 error 级的行，没有提到面板、帧、模拟、核对求交的 warn(一帧里拷眼睛图像超过 8 毫秒的那一行不算)，有模拟脚本跑完的那一行 |
| 离屏方式：结束程序，删掉临时文件夹 | 进程已退出，文件夹已删 |

脚本里不用启动程序的部分(命令行参数、调试协议的请求和事件、运行日志的分拣、步骤的打印和退出码、模拟脚本和它的记录的检查、读回画面的检查、窗口方式里显示方的设置和收起按钮、总开关相关步骤等的结果)的单元测试在 `test/smoke-cdp.test.ts`。
