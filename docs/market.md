# 组件市场

组件可以发布到 npm，在主窗口的「市场」页搜索、安装、更新、卸载。用户的电脑上不用装 Node：程序自带 Yarn，在 Electron 的 utilityProcess 里跑。本文介绍 npm 包的格式、数据文件夹里的组件项目、安装流程、市场页和安全规则。

zip 安装、从文件夹加载、开关、顺序和设置见 [组件管理](component-manager.md)；打包命令见 [打包和更新](release.md)。

| 文件 | 作用 |
|---|---|
| `src/shared/market.ts` | 组件包和组合包的包名、关键词、`package.json` 的 `foxpanel` 字段 |
| `src/shared/pack.ts` | 组合包的 `pack.json`、包里各组件的检查 |
| `src/shared/version.ts` | 版本号比较、版本范围的判断 |
| `src/main/components/market.ts` | 读 npm 的搜索结果和包信息 |
| `src/main/components/project.ts` | 组件项目 `ComponentProject`：包所在的文件夹、依赖清单的读写、移除一个包 |
| `src/main/components/yarn.ts` | 写 yarn 的配置，排队运行 yarn 和卸载，安装失败或复核不合格时恢复到安装之前 |
| `src/main/components/snapshot.ts` | 另存与恢复 `Snapshot`：运行 yarn 之前把组件项目里它会改动的内容整份另存，需要时逐个文件对照着恢复 |
| `src/main/components/sdk-range.ts` | 按包写的 SDK 版本范围判断能否用于当前程序 |
| `src/yarn-host/main.ts` | 在 utilityProcess 里跑 `yarn.cjs` 的入口(构建成 `dist/yarn-host.cjs`) |
| `src/main/components/manager.ts` | npm 操作的 IPC、装之前的检查、装之后的校验 |
| `src/main/components/store.ts`、`package.ts` | 扫描 `node_modules` 里的组件包和组合包；读一个包文件夹 |
| `components/window-market` | 市场页、组件来源和安装脚本两项设置 |
| `components/window-packages` | 依赖管理页(换版本、全部更新) |
| `vendor/yarn/yarn.cjs` | Yarn 4.18.1 单文件，许可证在同一目录 |

## 包的格式

npm 包有两种：组件包带一个组件，组合包带几个组件(见下面「组合包」)。

组件包即一个 npm 包，根目录有 `component.json`(格式见 [组件格式](components.md))和它指向的文件。

| 规则 | 说明 |
|---|---|
| 包名 | `foxpanel-component-<名字>` 或 `@作者/foxpanel-component-<名字>`；名字以小写字母或数字开头，后面可以有小写字母、数字、`.`、`_`、`~`、`-` |
| `keywords` | 含 `foxpanel-component`，市场据此检索 |
| `version` | 和 `component.json` 的 `version` 一样(市场页比较已装组件清单中的版本与包的最新版本，比已装的新才视为可更新) |
| `sdk` | 写在 `component.json` 里，适用的程序版本范围(见 [组件格式](components.md#适用的程序版本))；没有写明或不含当前程序版本的包不能安装 |
| `peerDependencies` | `@konkon-lab/foxpanel-sdk` 的版本范围，和清单的 `sdk` 一样(SDK 版本即程序版本)。市场在下载之前按它判断，规则与 `sdk` 相同(`sdk-range.ts` 的 `checkSdk`)；没有这一项的版本不能安装。装完后再按清单的 `sdk` 判断一次 |
| `foxpanel` | 市场用的摘要，见下表；没有或不合格的包不出现在市场里，也装不上 |
| `dependencies` | 主进程代码用到的 npm 依赖 |

`foxpanel` 字段：

| 键 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 组件 id，要和包里 `component.json` 的 `id` 一致 |
| `form` | 是 | 形式：`panel`、`part`、`skin`、`data`、`window`、`service` 之一，由清单的字段决定(见 [组件格式](components.md#形式)) |
| `of` | | 部件挂进的插槽名、数据给的服务名；别的形式没有 |
| `name` | 是 | 名字，字符串或按界面语言的对象 |
| `description` | | 简介，写法同 `name` |
| `code` | | `true` = 带代码(有 `page` / `media` / `panel.page` / `window` / `main` 入口，或包里有 `.lua`) |
| `provides` `requires` | | 提供的、必需的服务名，均为数组(可选的服务不写进摘要) |

代码文件要是构建好的：

- 页面代码和主窗口代码跑在浏览器环境，只能 `import` 宿主共享的库(面板页面、画布页面和媒体页面是 `vue`、`cordis`；主窗口另有 `naive-ui`、`@lucide/vue`、`@konkon-lab/foxpanel-window`)，别的依赖打进文件。
- 主进程代码跑在组件进程里，可以 `import` 包的 `dependencies`(从组件项目的 `node_modules` 解析)；`cordis`、`koffi`、`sherpa-onnx-node`、`node-llama-cpp` 指向程序自带的版本。

### 打包时生成的 package.json

`npm run pack:component -- --npm <文件夹>`(`scripts/pack-component.ts`)按清单生成包里的 `package.json`。组件文件夹里有 `package.json` 时以其为基础(可以写 `name`、`dependencies`、`keywords`、`repository` 等)，下面这些字段由脚本写：

| 字段 | 值 |
|---|---|
| `name` | 文件夹里 `package.json` 的 `name`；没有时是 `foxpanel-component-<id 里的 . 换成 ->`。不合包名规则时报错 |
| `version` | 清单的 `version` |
| `type` | `module` |
| `description` | 清单的 `description`(没有时用 `name`)的简体中文 |
| `keywords` | `foxpanel-component` 加上文件夹里原有的 |
| `author` `license` | 清单的 `author`、`license` |
| `files` | 文件夹最外层除 `src`、`node_modules`、`package.json` 以外的全部 |
| `peerDependencies` | 原有的加上 `"@konkon-lab/foxpanel-sdk"`，值照抄清单的 `sdk` |
| `foxpanel` | 由清单生成的摘要 |
| `repository` `bugs` | 文件夹里没写时用清单的 |

`private`、`devDependencies`、`scripts` 不进包。发布由作者自己 `npm publish <生成的 .tgz>`。

### 组合包

组合包是带几个组件的一个 npm 包：整个包一起安装、换版本、卸载，包里的每个组件各有自己的 id，单独开关和设置。

```
foxpanel-pack-hello/
├─ pack.json        包的清单
├─ package.json
├─ LICENSE
├─ account/         一个组件：component.json 和它指向的文件
├─ tts/
└─ mt/
```

| 规则 | 说明 |
|---|---|
| 包名 | `foxpanel-pack-<名字>` 或 `@作者/foxpanel-pack-<名字>`，名字的写法同组件包 |
| `keywords` | 含 `foxpanel-component`，和组件包是同一个关键词 |
| `pack.json` | 在包的根目录，格式见 [组件格式](components.md#组合包的-packjson)；包名是组合包的而根目录没有 `pack.json`，或包名是组件包的而带着 `pack.json` 时装不上 |
| 包里的组件 | `pack.json` 的 `components` 列的每个子文件夹是一个普通的组件，根目录有 `component.json`；清单的 `version` 要和 `pack.json` 的一样，各组件的 id 互不重复 |
| 不能嵌套 | 子文件夹里不能再有 `pack.json` |
| `version` | 和 `pack.json` 的 `version` 一样 |
| `sdk` | 写在 `pack.json` 里，整包一份；包里各组件的清单不写 |
| `peerDependencies` `dependencies` | 同组件包，`peerDependencies` 里 SDK 的范围和 `pack.json` 的 `sdk` 一样；`dependencies` 是包里各组件的主进程代码共用的 |
| `foxpanel` | 组合包的摘要，见下表 |

`pack.json` 或任何一个组件不满足上面的规则时整个包不合格，包里的组件一个都不加载(`src/shared/pack.ts` 的 `parsePack`、`packMembers`)。各组件构建后的代码不引用别的子文件夹里的文件，共用的源码在构建时打进各自的入口。

组合包的 `foxpanel` 字段(`parsePackSummary`)：

| 键 | 必填 | 说明 |
|---|---|---|
| `pack.name` | 是 | 包的名字，字符串或按界面语言的对象 |
| `pack.description` | | 包的简介，写法同上 |
| `pack.main` | | 主组件的 id，要是 `components` 里的一个 |
| `components` | 是 | 包里每个组件的摘要(组件包 `foxpanel` 字段的那些键)，顺序同 `pack.json`；不能为空，id 不能重复 |

`npm run pack:component -- --npm <组合包文件夹>` 打成 npm 包(组合包不能打成 zip)：

- 进包的是根目录的文件(`pack.json`、许可证等，`package.json` 除外)和 `pack.json` 列的各子文件夹；子文件夹里的 `src`、`node_modules`、`package.json` 不进包；根目录下别的文件夹(放共用源码的)不进包。
- 生成的 `package.json` 以根目录的 `package.json` 为基础，写法和组件包的一样，不同的是：`name` 没写时是 `foxpanel-pack-<文件夹名的小写>`，`version`、`description`、`author`、`license` 和 SDK 的范围取 `pack.json` 的，`foxpanel` 是组合包的摘要(`scripts/pack-component.ts` 的 `packPackageOf`)。

## 组件项目

数据文件夹的 `components/` 同时是一个 yarn 项目：

```
components/
├─ package.json     { name: "foxpanel-components", private: true, type: "module", dependencies }
├─ .yarnrc.yml      yarn 的配置
├─ yarn.lock
├─ .yarn/           yarn 的缓存(cache/)、全局文件夹(global/)和安装状态(install-state.gz)；安装任务期间另有 .staging/，放任务之前另存的一份
├─ node_modules/    组件包和组合包(预装组件、从市场装的)和它们的依赖
├─ preinstalled-versions.json    每个预装的包上次是按哪个版本装的
└─ a.clock/ …       zip 装的组件(每个一个文件夹)
```

- `package.json` 的 `dependencies` 即已安装的组件包和组合包(包名 → 版本)：预装组件由程序在启动时写进来(见 [组件管理](component-manager.md#预装组件))，其余是从市场装的。程序里只由 `ComponentProject` 读写它(`dependencies()`、`write()`)，各包按名字排序，与 yarn 写出的次序一致。
- 程序启动时和每次运行 yarn 之前补齐 `package.json`(只保留 `dependencies`)和 `.yarnrc.yml`，内容没有变化时不写；没有 `yarn.lock` 时建一个空的。这几个文件只经界面改。
- `package.json` 存在而无法读取时，另存为 `package.json.bad`，`dependencies` 按 `node_modules/` 里装着的组件包和组合包(包名合规则、和所在文件夹一致的，见 `package.ts` 的 `installedPackages`)重建并写回，记一行警告。

`.yarnrc.yml` 的内容：

| 项 | 值 | 说明 |
|---|---|---|
| `nodeLinker` | `node-modules` | 依赖装成普通的 `node_modules` |
| `enableScripts` | 设置里的「允许安装脚本」，默认 `false` | 是否执行包里的 `postinstall` 等脚本 |
| `enableTelemetry` | `false` | |
| `enableGlobalCache` | `false` | 缓存放在项目里 |
| `cacheFolder` `globalFolder` | `./.yarn/cache`、`./.yarn/global` | |
| `logFilters` | 过滤 `YN0002`、`YN0086` | 不报宿主 SDK 没装(组件项目里不装 `@konkon-lab/foxpanel-sdk`，版本范围由程序在装之前检查) |
| `npmPreapprovedPackages` | 装过的预装组件的包名(`preinstalled-versions.json` 里记着的) | yarn 默认不装发布不满一天的版本；预装组件的版本随程序提供、可能是当天发布的，列在这里不受这条限制。没有预装组件时不写 |
| `npmRegistryServer` | 设置里的「组件来源」 | |
| `unsafeHttpWhitelist` | 仓库的主机名 | 只在仓库是 `http://` 地址时写 |

扫描组件时(`ComponentStore.scan`)，除了 `components/<id>/` 这些文件夹，还按 `dependencies` 里的每个包名读 `node_modules/<包名>/`(`package.ts` 的 `loadPackage`)：根目录有 `pack.json` 的是组合包，读出包里的全部组件；否则读 `component.json`，是一个组件。不合格的组合包整体列为不能使用(见 [组件管理](component-manager.md#不能使用的包))。同一个 id 有几处时的优先级：开发文件夹 > 源码运行时的有效构建产物 > npm 包 > 组件目录里的文件夹。`.` 开头的文件夹和 `node_modules` 本身不作为组件读取。

npm 装的组件在组件列表里带着包名(`ComponentRow.npm`)，组合包里的组件另带所属的包(`ComponentRow.pack`，包的信息在 `ComponentList.packs`，见 [组件管理](component-manager.md#组合包))；其余的(读文件、组件进程加载、开关、顺序、设置、密钥)和文件夹组件一样按 id 处理。

## yarn 任务

`Yarn.add(包名, 版本, 复核)` 跑 `yarn add`，成功后调用复核的函数，返回它的结果：

- 用 `utilityProcess.fork` 启动 `dist/yarn-host.cjs`，参数是 `yarn.cjs` 的路径和 yarn 的参数，工作目录是组件项目，输出连接为管道。
- 一次只跑一个任务，后续任务排队；复核、恢复都完成之后才开始下一个。
- 一次安装是一个完整的事务，失败时整份恢复，不联网、不运行 yarn。yarn 在链接阶段删除、更换这个包用到的 npm 包，再处理包自己的文件夹，没有安装记录 `node_modules/.yarn-state.yml` 时删除并重写全部包的文件夹，所以另存的是组件项目里它会改动的全部内容，不只是这一个包。
- 运行之前另存(`snapshot.ts` 的 `Snapshot`)：整个 `node_modules/`(含安装记录，其中预装组件用的 `.staging` 除外)、`package.json`、`yarn.lock`、yarn 的安装状态 `.yarn/install-state.gz` 复制到 `.yarn/.staging/copy/`，文件的修改时间随复制保留；全部复制完成后才写下标记文件 `.yarn/.staging/complete`。复制用异步接口，不阻塞主进程。无法另存(磁盘已满、文件被独占打开)时不运行 yarn，直接报错。
- yarn 失败(退出码不是 0、超时)或复核抛出异常时恢复：逐个文件与另存的一份对照，缺少的和不同的(大小或修改时间)写回，多出的删除，相同的保持不变。被占用而没有被改动的文件不影响恢复；没有改动的文件修改时间不变，对应的组件不重载；安装记录一同恢复，与各文件夹一致；yarn 的安装状态记录各包的安装脚本是否已运行(记录为已运行的不运行)，一同恢复后，下一次安装时新版本用到的 npm 包的安装脚本仍会运行；此前没有装的包，它的文件夹、依赖清单和 `yarn.lock` 里的条目都不存在。异常仍交给调用方。恢复完成、或安装通过复核之后删除 `.yarn/.staging`(标记最先删除)。
- 恢复时一个文件无法写回或删除的，继续处理其余文件，各处的位置和原因逐条记错误日志，错误文字里列出前 3 处和总数；另存的一份保留，下一个任务(安装或卸载)开始之前再恢复一次，仍无法恢复时该任务不执行并报同样的错。
- 安装任务没有结束时程序退出的，下次启动时(`Yarn.recover`，在装预装组件和扫描之前)处理：有标记的同样整份恢复，并记一行警告；没有标记的(复制途中退出，yarn 尚未运行)直接清除。
- 安装记录写明各文件夹装着哪个包的哪个版本，yarn 不写入记录中已有的版本。不经 yarn 更换包的文件夹时(预装组件的安装)先删除这份记录(`ComponentProject.forgetLinks`)，下一次运行 yarn 时重写全部包的文件夹。
- 一个任务最长 10 分钟，超时则终止进程。
- 输出逐行写进运行日志，来源是 `market`；带错误的行记成 `warn`。
- 失败时的错误信息：最后 20 行输出里说明原因的行(`YN0001`、`YN0035`、`YN0082`、`YN0016`，或带 `Error`)；没有这样的行时是最后 20 行；没有输出时是退出码。

环境变量在程序自己的环境上加 `YARN_ENABLE_PROGRESS_BARS=0`、`YARN_ENABLE_COLORS=0`、`YARN_ENABLE_HYPERLINKS=0`；允许安装脚本时再加 `ELECTRON_RUN_AS_NODE=1`(脚本里的 `node` 是 yarn 指向的程序本体，借助此变量以 Node 方式运行)。

`yarn-host` 入口：utilityProcess 的进程在脚本执行完毕后不会自动退出，入口每 50 毫秒看一次，等 yarn 设好最终退出码(运行期间是占位的 42)、除了输出管道和定时器无其他待处理任务时主动退出；设好退出码后最多再等 60 秒。

## 安装、换版本、卸载

主窗口经三个 IPC 通道操作(`src/shared/types.ts`)：

| 通道 | 参数 | 作用 |
|---|---|---|
| `market:search` | `refresh` | 市场列表；`true` = 不用缓存 |
| `market:info` | 包名、版本(可选) | 一个包的信息 |
| `components:npm` | `{ op: 'add', name, version }` 或 `{ op: 'remove', name }` | 装上(或换版本)、卸载；失败的原因写进运行日志(来源 `market`) |

装上或换版本(`ComponentManager.npmAdd`)：

1. 包名不是组件包也不是组合包的直接拒绝。
2. 从设置里的仓库读这个版本的信息，与 `market:info` 是同一个函数(`ComponentManager.npmInfo`，见下面「包的信息」)。它不能安装时(`blocked` 不为 `null`)不下载：不能用于当前程序的，结果带该包和原因，与复核时包不能使用的结果相同；和已安装的组件重复、发布不满一天的报错。
3. 和已安装的组件重复的判断是 `ComponentStore.duplicates`。组合包：摘要里任何一个组件的 id 已经由别的 npm 包或组件目录里的文件夹(zip 装的)提供着时算重复，被开发文件夹覆盖的也算。同一个包换版本不算；开发文件夹、只在这次运行加载的组件、源码运行时的构建产物不算，它们按优先级覆盖包中的同 id 组件。组件包：它的组件 id 已经由别的 npm 组合包提供着时算重复；和 zip 装的文件夹、别的组件包同 id 时正常安装，npm 包覆盖文件夹。
4. 跑 `yarn add <包名>@<版本>`(`Yarn.add`)。
5. 读取装好的包本身复核(`ComponentManager.installed`)。下面任何一条成立时恢复到安装之前并报错，换版本时保留此前的版本：文件夹里不是所选的版本；包不能使用(组件包的 `component.json`，组合包的 `pack.json` 和每个组件；结果带该包和原因)；包名和内容不一致(只有组合包带 `pack.json`)；包里各组件的 id 和 `foxpanel` 字段写的不一致；按包里的清单再次按第 3 条检查，有重复的。复核通过之后才重新扫描，按装上的组件规整设置(选用记录、分组里组合包的位置)；没通过时配置文件和装之前一样。组件项目里有文件被占用、无法恢复时，错误里写明位置和原因，下一次安装或卸载之前、下次启动时继续恢复(见 [yarn 任务](#yarn-任务))；此前没有装的包不在依赖清单里，残留的文件夹不会被加载。
6. 装上的组件排在分组树的顶层最后，分组树已列出的(此前装过)位置不变。之前没有装过这个 id 的组件(不能使用的一份也算装过)时，皮肤、单选插槽的部件(键盘面板的候选栏、输入框)和清单写了 `"enabled": false` 的默认停用。
7. 换版本后，上一个版本里有、这个版本里没有的组件按卸载清理(见下)；上一个版本不能使用时相同。

安装时不检查组件要用的服务的版本，摘要里也只有服务名：先装使用方还是先装提供者均可，版本相符后使用方自动加载(见 [组件管理](component-manager.md#开着的组件))。

一次安装只保存一次设置、发布一次改动，组合包里的组件不逐个触发重载。换版本失败时，此前的版本仍然装着，它的开关、设置、密钥和数据均保持不变。

卸载(`npmRemove`)：不跑 yarn，直接删掉 `node_modules` 里这个包的文件夹、从 `dependencies` 中移除(`ComponentProject.drop`，由 `Yarn.drop` 排在 yarn 的任务之后；文件夹无法删除时依赖清单不变)，重新扫描。不联网；`yarn.lock` 里它的那一条到下一次跑 yarn 时清除。包里的每个组件，id 没有别的来源时，删掉它的设置、密钥和组件数据，经总线通知各组件；还有同 id 的组件(组件目录里的文件夹、开发文件夹，不论能否使用)时，设置和数据保留给该组件。组合包整体卸载，没有只卸其中一个组件的操作。不能使用的包同样清理，包里各组件的 id 取自扫描的结果(`ComponentStore.packageIds`)，组合包是全部成员。

组件页里卸载一个 npm 包的组件(组合包里任何一个组件的卸载都是卸整个包)、移除一个不能使用的 npm 包，同样采用此流程。

跑 yarn(装上、换版本)时它要取到依赖清单里的每一个包：预装组件的版本都发布在 npm 上，第一次跑时 yarn 把它们下载进缓存。

安装、卸载完成后只重新加载变了的组件，程序不重启，见 [组件管理](component-manager.md)和 [组件进程](component-process.md)。

## 市场的数据

`Market`(`src/main/components/market.ts`)读两处：

| 内容 | 从哪读 |
|---|---|
| 列表(搜索) | 固定用 npm 官方 `https://registry.npmjs.org`(镜像大多不支持搜索接口)；开发时环境变量 `FOXPANEL_NPM` 可指向本机的测试仓库 |
| 包的信息和版本、下载 | 设置里的「组件来源」 |

每次请求最长等 15 秒。

### 列表

1. `GET /-/v1/search?text=keywords:foxpanel-component&size=250`，一次最多 250 个包。
2. 排除包名既非组件包也非组合包的项。
3. 逐个读最新版的 `package.json`(`/<包名>/<版本>`，同时 8 个)，取适用的程序版本和 `foxpanel` 字段：组件包的按一个组件的摘要读，组合包的按组合包的摘要读。
4. 最新版不能用于当前程序时再读这个包的全部版本(同样从 npm 官方)，有适用的较早版本时列出其中最新的一个；没有时列出最新版，并带原因。最新版的 `foxpanel` 字段没有或不合格、又没有适用的较早版本的不列。
5. 按月下载量从多到少排。

结果在内存里缓存 10 分钟。每一项(`MarketItem`)：

| 字段 | 说明 |
|---|---|
| `name` | npm 包名 |
| `version` `date` | 要安装的版本(见第 4 条)和它的发布时间 |
| `reason` | 这个版本不能用于当前程序的原因(`UnusableReason`，见 [组件管理](component-manager.md#不能使用的包))，能用时为 `null` |
| `description` | 包的简介 |
| `publisher` | 发布者的 npm 用户名 |
| `downloads` | 最近一个月的下载量 |
| `content` | 这个版本的内容(`MarketContent`，见下) |

包的内容取自 `foxpanel` 字段，分两种，按 `kind` 区分：

| 写法 | 说明 |
|---|---|
| `{ kind: 'component', component }` | 组件包：`component` 是组件的摘要(`MarketSummary`) |
| `{ kind: 'pack', pack }` | 组合包：`pack`(`MarketPack`)是包的名字 `name`、简介 `description`、主组件的 id `main`(没有时为 `null`)、各组件的摘要 `components` |

### 包的信息

`market:info` 返回 `MarketPackage`：

| 字段 | 说明 |
|---|---|
| `versions` | 各版本(`MarketVersion`：版本号 `version`、不能用于当前程序的原因 `reason`)，新的在前：排除标记为 `deprecated` 的和发布不满一天的(没有发布时间的也算不满) |
| `version` | 这次看的版本：指定的；没指定时是 `latest` 标签的版本，它不在 `versions` 里时是 `versions` 的第一个。这个版本不能用于当前程序时，改取 `versions` 里最新的适用版本；没有适用的版本时保持不变 |
| `blocked` | 不能安装 `version` 的原因(`MarketBlock`，见下)，能安装时为 `null` |
| `content` | 这个版本的内容(`MarketContent`)，没有合格的 `foxpanel` 字段时为 `null`；`blocked` 为 `null` 时总有值 |
| `license` | 许可证 |

不能安装的原因按 `kind` 区分，几种都符合时取排在前面的：

| 写法 | 说明 |
|---|---|
| `{ kind: 'duplicate', ids }` | 包里的组件和已安装的组件重复(判断见 [安装](#安装换版本卸载)的第 3 条)：`ids` 是重复的组件 id |
| `{ kind: 'unusable', reason }` | 不能用于当前程序，或内容不合格：`reason` 是 `UnusableReason` |
| `{ kind: 'fresh', until }` | 发布不满一天：`until` 是可以安装的时间(ISO)，仓库没有给出发布时间时为 `null` |

一个版本能否用于当前程序，先看 `peerDependencies` 里 `@konkon-lab/foxpanel-sdk` 的范围(`checkSdk`，没写的不能用)，再看 `foxpanel` 字段，次序和原因的种类与读包文件夹时相同；`foxpanel` 字段没有或不合格的原因是内容有误。范围用 npm 的标准写法(`src/shared/version.ts` 的 `fitOf`，`semver` 库)，预发布版本参与比较：`^0.5.0` 不含 `0.5.0-beta.1`，`^0.5.0-beta.1` 含 `0.5.0` 而不含 `0.6.0-beta.1`。

「发布满一天」和 yarn 的 `npmMinimalAgeGate` 默认值(1 天)一致：不满一天的版本 yarn 本身同样不安装。

## 市场页

预装的主窗口页面组件 `components/window-market`(页面 id `market`，侧栏里排在「组件」和「依赖管理」之间)。它提供主窗口服务 `market`(`components/window-market/src/place.ts`)：`open()` 打开市场页，`open(包名)` 另将搜索框填为该包名。组件页的「从市场安装」用它。

- 标题行：刷新(不用缓存重新读列表)。
- 左栏筛选：形式(面板、部件、皮肤、数据、主窗口页面、服务，只列搜索结果里有的)、状态(未安装 / 已安装 / 可更新)、纯数据(不带代码)，每项后面是搜索之后的数量。
- 搜索：显示名、包名、发布者、简介里有这段字，不分大小写；搜索框的文字是页面里的位置，切到别的页面再回来时保留。排序：按下载量、按更新时间、按名称。
- 列表上方一行写着卡片数和下载用的仓库主机名；无法读取列表时显示错误。
- 卡片：名字、已安装 / 可更新 / 不能使用标记(装着而不能使用的包只标「不能使用」)、发布者、版本(列表里的 `version`；可更新时是「已装版本 → 该版本」)、更新时间(多久以前)、简介(`foxpanel.description`，没有时用包的简介)、形式的名字(部件是插槽的名字、数据是那种数据的名字：已装的同类组件起了名字时用那个名字，没有时是「部件 · 插槽名」「数据 · 服务名」)、纯数据标记、月下载量。
- 状态按装着的 npm 包算：组件列表里有这个包名才算已安装，列出的版本适用于当前程序且比已装的新即为可更新(预发布版本低于同号的正式版)；安装版的预装组件也是装着的包。装着而不能使用的包(`ComponentList.unusable`)也算已安装，列出的版本适用且与已装的不同时可更新，因此能直接更换为适用的版本(`components/_shared/window/unusable.ts` 的 `canUpdate`)。zip 装的同 id 组件算未安装，从市场装上后以 npm 的为准；源码运行时预装组件使用当前构建，同 id 的 npm 包会保留在组件项目里但不覆盖构建产物。
- 不适用于当前程序的包照常列出：有较早的适用版本时列出该版本；没有时列出最新版，未安装的、装着而不能使用的在卡片上写明原因。
- 按钮：未安装是「安装」(没有适用的版本时不能点)，可更新是「更新」，已安装是「打开」(经 `components` 服务打开组件详情，不能使用的包打开组件页的「不能使用」；组件管理没有启用时没有这个按钮，卡片上的名字也不能点)。
- 组合包一张卡片(数据是 `components/window-market/src/cards.ts` 的纯函数)：图标是包，标题是包名，简介是包的简介(没有时用 npm 包的)；中间是成员表，每行组件名和形式的名字，主组件那行标「主组件」，超过 5 个时列前 4 个、再一行「另有 N 个」；形式的位置是「组合包 · N 个组件」，全部成员都不带代码才有纯数据标记。左栏类别新增一项「组合包」，组合包也算进它含的各种形式(各类别的数量加起来会多于「全部」)；搜索同时匹配成员名称。状态按包算，规则同上。「打开」跳到主组件的详情，没有主组件时跳到组合包页。

点「安装」或「更新」先读包的信息，弹确认框：名字(组合包是包名)、包名、许可证、发布者、「版本」下拉、要替换的已装版本；组合包再列出所选版本里的每个组件和形式。

「版本」下拉列出包信息的 `versions`，默认是卡片上的版本；不适用于当前程序的版本附原因，不能选。改选后按所选版本重新读取包的信息，读取期间不能安装；读取失败时显示错误，仍为此前的版本。最新的版本不适用、所选的是较早的适用版本时，写明最新的版本号和它不适用的原因(`earlierText`)。

下面的提醒只显示最前面符合的一条；能否安装和原因取自包信息的 `blocked`(文字在 `components/window-market/src/block-text.ts`)，页面不另作判断：

| 情况 | 提醒 | 能否安装 |
|---|---|---|
| 和已安装的组件重复(`duplicate`) | 列出这些组件：组合包要先卸载它们，组件包要先卸载该组件所属的组合包 | 否 |
| 不适用于当前程序(`unusable`) | 原因(没有写明适用的程序版本、需要的程序版本、适用的范围)和处理办法(程序太旧时更新程序，其他情况等待作者更新)；适用而 `foxpanel` 字段不合格时说明这个版本不是 FoxPanel 组件(组合包：不是合格的组合包) | 否 |
| 发布不满一天(`fresh`) | 什么时候之后才能装；仓库没有给出发布时间时说明无法确认已发布满一天 | 否 |
| 组合包里有带代码的组件 | 其中几个组件含有代码，可在本机运行任意程序，请仅安装来源可信的组件 | 能 |
| 组件包带代码 | 含有代码，可在本机运行任意程序，请仅安装来源可信的组件 | 能 |

组件页的「安装组件」菜单(依赖管理页的「手动添加」是同一个菜单)在市场组件开着时新增「从市场安装」一项，点击后跳转至市场页。

依赖管理页(`components/window-packages`)对 npm 装的组件用 `market:info` 读各版本：「目标版本」下拉列出这些版本，不能用于当前程序的附原因、不能选(已装的版本除外)，「修改」和「应用更改」对换了版本的行发 `components:npm` 的 `add`；适用的最新版本比已装的新时标为可更新，「全部更新」将这些组件更新至该版本。已装的是仓库中最新的版本时标为最新；有更新的版本而都不适用时两者都不标；一个组合包是一行，读一次版本、发一次改动。不能使用的包也各占一行，能更换为适用的版本：适用的最新版本与已装的不同即标为可更新。页面的其余部分见 [主窗口](main-window.md)。

## 设置

两项设置由宿主保存一份，存在 `config.json` 的 `settings.components.market`，在市场组件(`yanuo.window-market`)的详情里改(`components/window-market/src/source-rows.ts`)，改动立即保存：

| 键 | 默认 | 说明 |
|---|---|---|
| `registry` | `https://registry.npmmirror.com` | 组件来源：npmmirror、npm 官方(`https://registry.npmjs.org`)，或自己填的地址 |
| `scripts` | `false` | 允许安装脚本。关着时要编译原生模块的组件装不上，自带预编译文件的库(如 koffi)不受影响 |

改动经 `components:set` 的 `market` 交给宿主。仓库地址须以 `http://`、`https://` 开头，别的地址不保存，原因显示在这一行说明的位置；配置文件里的地址不合格时用默认值。停用市场组件不影响这两项；卸载市场组件(装着的组件里不再有提供服务 `market` 的)时两项恢复默认。0.4 的这两项保存在市场组件的配置里，读取配置文件时移到上述位置(`src/main/settings-v04.ts`)。

## 安全

- 带代码的组件在安装前有提醒：可在本机运行任意程序，请仅安装来源可信的组件。以 zip 安装和从市场安装的确认使用同一套文案(`components/_shared/window/locales.ts`)。
- `components:npm` 只接受合规则的包名和仓库版本列表里有的版本，不能用它装 `git:`、`file:`、`http:` 写法的来源。
- 安装脚本默认不执行。
- 发布不满一天的版本不装，防止装到账号被盗后发出的版本。
- 装完用包里的清单再次校验(组合包是 `pack.json` 和每个组件的 `component.json`)，不合格或 id 不一致时恢复到安装之前。
- 组合包里的组件和已装的组件重复时整个包不装，不会静默替换其他包或 zip 装的同 id 组件；组件包和 zip 也不能覆盖装着的组合包里的组件。
- yarn 的缓存和全局文件夹都在组件项目里；遥测关着。
- 组件项目里不装 `@konkon-lab/foxpanel-sdk`(它只有类型)；组件能用的宿主模块只有「包的格式」里列的共享库。
