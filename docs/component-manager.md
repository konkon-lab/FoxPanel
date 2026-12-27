# 组件管理

核心中负责组件管理的部分：哪些组件装着、开着、按什么顺序，各自的设置、密钥和数据存在哪，改动如何传达到面板页面、组件进程和主窗口。清单的字段见 [组件格式](components.md)，组件页的界面见 [主窗口](main-window.md)，从 npm 装组件见 [组件市场](market.md)。

## 源码

| 文件 | 内容 |
|---|---|
| `src/main/components/package.ts` | 包文件夹的读取与校验：一个组件或一个组合包，清单、数据文件、带不带代码；组件来源的类型 `InstallSource` |
| `src/main/components/sdk-range.ts` | 适用的程序版本：按版本范围判断包能否用于当前程序，不能用时给出原因 `UnusableReason` |
| `src/main/components/active.ts` | 在用与生效的判定 `Active`：按装着的组件和组件设置给出开着的组件、因服务版本不符而不加载的组件和原因、各服务生效的提供者、插槽所属的面板、组件当前的设置(不含 secret)；不读磁盘。组件管理的 `active` 每次取用时按现在的组件和设置新建一份 |
| `src/main/components/plans.ts` | 各运行环境的计划：按 `Active` 给出组件进程、面板页面、媒体页面、画布页面、主窗口要加载的内容，应用信息里的组件一栏，面板目录，动作声明的名单 |
| `src/main/components/rows.ts` | 推给主窗口的组件列表：装着的每个组件一行 `ComponentRow`，不能使用的包每个一项 `UnusableInstalled` |
| `src/main/components/store.ts` | 组件目录 `ComponentStore`：扫描各来源并写明每个组件的来源，按 id 查询，列出组合包和不能使用的包 |
| `src/main/components/zip.ts` | 以 zip 安装的组件 `ZipComponents`：解压检查、安装、卸载和删除组件目录里的文件夹 |
| `src/main/components/preinstalled.ts` | 预装组件：把随程序带的组件包和组合包装进组件项目 |
| `src/main/components/staging.ts` | 暂存文件夹 `Staging`：备好的内容以改名的方式整个换到目标位置，替换中断后放回旧文件夹；以 zip 安装和预装组件的安装共用 |
| `src/main/components/settings.ts` | 组件设置 `ComponentSettings` 的读取和收窄、设置值的检查、改动 `ComponentPatch` 的收窄和归并、打开一个组件时它依赖的组件、卸载后去掉选用它的记录、分组树的收窄(`readGroups`)、装着的组件列入分组树(`withIds`)、分组树里组合包的位置(`packedGroups`)、按组件顺序排(`sortByTree`) |
| `src/main/components/manager.ts` | `ComponentManager`：组件的 IPC、发布改动、开发文件夹监视、安装和卸载的流程 |
| `src/main/components/secrets.ts` | secret 的加密存储 `SecretStore` |
| `src/main/components/storage.ts` | 组件数据 `ComponentStorage` |
| `src/main/components/protocol.ts` | `fox://` 协议 |
| `src/main/components/project.ts`、`yarn.ts`、`snapshot.ts`、`market.ts` | 组件项目、在其中运行 yarn、运行之前的另存和失败时的恢复、npm 仓库，见 [组件市场](market.md) |
| `src/main/settings.ts` | 配置文件 `config.json` 的读写；`Config` 持有当前的设置，`update` 保存成功后生效并通知主窗口 |
| `src/main/datadir.ts` | 数据文件夹的目录浏览 |
| `src/shared/public/manifest.ts` | 清单、面板声明和设置项的类型 |
| `src/shared/manifest.ts`、`src/shared/schema.ts` | 清单和 `config` 声明的校验 |
| `src/shared/pack.ts` | 组合包的 `pack.json` 和包里各组件的检查 |
| `src/shared/public/components.ts` | `ComponentSettings`、`ComponentRow`、`PackInfo`、`ComponentPatch`、组件市场的类型 |
| `src/shared/public/main.ts` | 主进程组件的 ctx 的类型，其中有应用信息 `AppInfo`、面板目录的一项 `PanelInfo` |
| `src/shared/public/fox.ts` | 主窗口的主进程接口 `FoxApi`、应用设置、页面要加载的组件 `CodeComponent` |
| `src/shared/types.ts` | `PanelPlan`、面板页面取得的 `PanelPagePlan`、`MediaPlan`、`CanvasPlan`、IPC 通道名 |

## 数据文件夹

数据文件夹是 `%APPDATA%\FoxPanel\`(全部内容见 [总体结构](architecture.md#数据文件夹))。组件管理用到的部分：

| 路径 | 内容 |
|---|---|
| `config.json` | 全部设置：`{ "settings": { "language", "components", "app", "panels" } }`，组件管理用 `components` |
| `secrets.json` | 加密后的 secret |
| `components/<id>/` | 装 zip 得到的组件，文件夹名就是 id |
| `components/.staging/` | 解开、等确认的 zip(`new/`)，覆盖安装时挪开的旧版本(`old/`)和它原来的位置(`target`)；安装结束、放弃、程序启动时清除 |
| `components/package.json`、`yarn.lock`、`.yarnrc.yml`、`.yarn/`、`node_modules/` | 组件项目：组件包和组合包(预装组件、从市场装的)在 `node_modules/<包名>/` |
| `components/preinstalled-versions.json` | 每个预装的包上次是按哪个版本装的(包名 → 版本) |
| `component-data/<id>.json` | 组件数据(`ctx.storage`) |

这些 JSON 文件的保存和无法读取时的处理见 [总体结构](architecture.md#数据文件夹)。

## 组件的来源

| 来源 | `source` | 位置 | 怎么来的 |
|---|---|---|---|
| 文件夹 | `{ kind: 'zip' }` | `components/<id>/` | 装 zip |
| npm 包 | `{ kind: 'npm', name }`，`name` 是包名 | `components/node_modules/<包名>/` | 组件项目 `package.json` 的 `dependencies` 里列的包：预装组件、从市场装的 |
| 构建产物 | `{ kind: 'built' }` | 程序目录的 `dist/components/<id>/`、`dist/packs/<包文件夹>/` | 只在从源码运行时：预装组件不装进组件项目，直接读这里 |
| 开发文件夹 | `{ kind: 'dev', root }`，`root` 是登记的文件夹 | 任意位置，登记在设置的 `dev` 里 | 开发者模式下「从文件夹加载」 |
| 只在这次运行加载的 | `{ kind: 'session' }` | 启动时给出的文件夹 | 开发用的显示方，见「发布改动」 |

扫描按表里的次序读取各来源，优先级从低到高：同一个 id 在几个来源里都有时，取最后读取的一份。不能使用的一份不参与，例如构建产物缺失或清单无效时使用已安装的 npm 包。前四种来源的组件走同一套开关、顺序、设置。

每个组件只有一个来源，由扫描写进 `Installed.source`(`package.ts` 的 `InstallSource`)；读取一个包文件夹(`loadPackage`)不涉及来源。卸载、移除、列表里的包名和「开发中」均以该字段为准。

npm 包、构建产物、开发文件夹这三种来源里，一个包文件夹是一个组件(根目录有 `component.json`)，或一个组合包(根目录有 `pack.json`，见下面「组合包」)；组件目录里的文件夹只能是一个组件。

扫描(`ComponentStore.scan`)：

- `components/` 下名字以 `.` 开头的、`node_modules`、不是文件夹的都跳过；其余每个文件夹读 `component.json`，文件夹名要和清单的 id 一致。带 `pack.json` 的文件夹不加载，记成「暂不支持以 zip 安装组合包」。
- 包文件夹用 `package.ts` 的 `loadPackage` 读(只能放单个组件的文件夹用 `loadSingle`)：读出包根目录的清单后先按 `sdk` 判断是否适用于当前程序版本(见 [组件格式](components.md#适用的程序版本))，适用时才校验其余内容。组合包的 `pack.json` 或任何一个组件不合格时整个包不能使用，里面的组件一个都不加载。安装 zip、添加开发文件夹、安装预装组件、市场安装之后的复核、构建和打包脚本也用这两个函数读包，判断的标准和得到的原因相同。
- 清单里写了 `data` 的，把数据文件按 JSON 读进来(内容由清单 `renderer` 指定的服务校验，布局 JSON 是按键渲染组件)。
- 开发文件夹只在开发者模式开着时读。
- 不能使用的写一行错误日志；来源是文件夹、npm 包、开发文件夹的另列进 `ComponentStore.unusable`(见「不能使用的包」)。从源码运行时，组件全部由构建产物提供的 npm 包(安装版装进组件项目的预装包)不能使用时不列出、不写日志。

启动、装 zip、卸载、npm 操作、开发文件夹的增减和文件改动、开发者模式开关时扫描。改磁盘的操作失败时磁盘上可能只变了一部分，也扫描并发布一次。开关、顺序、设置、secret 的改动不扫描。

## 不能使用的包

`loadPackage` 对不能使用的包给出原因(`UnusableReason`，按 `kind` 区分)，不给拼好的句子，界面按语言组织文字(`components/_shared/window/unusable.ts`)：

| `kind` | 含义 | 附带 |
|---|---|---|
| `missing` | 没有写明适用的程序版本 | |
| `appOld` | 当前程序太旧 | `needs`：最低需要的程序版本 |
| `appNew` | 当前程序太新 | `range`：适用的版本范围 |
| `invalid` | 清单、组合包的成员或数据文件有误 | `errors`：每项一句 |

一个不能使用的包是一项 `UnusablePackage`：清单里的名称和版本(无法读取时名称用包名、文件夹名或 zip 的文件名，版本为 null)，包里各组件的 id(组合包是全部成员；组件目录里的文件夹在清单中读不出 id 时以文件夹名为准)，原因。

- 装着的列在 `ComponentList.unusable`(`UnusableInstalled`)，另带文件夹、npm 包名、是否为开发文件夹。
- 安装时选择的 zip、开发文件夹和市场的包不能使用时，操作的结果是 `{ ok: false, unusable }`(`InstallResult`、`ComponentPreview`)；其他失败是 `{ ok: false, error }`。
- 不能使用的组件仍算已安装(`ComponentStore.has`)：设置、密钥、数据、顺序和开关均保留。换成能用的版本后开关与此前一致，不按新装的处理；移除时才清理(见「卸载」)。从 npm 装的可以在市场页和依赖管理页直接更换为适用的版本。

## 组合包

组合包是带几个组件的一个包(格式见 [组件格式](components.md#组合包的-packjson)、[组件市场](market.md#组合包))。扫描时将包内每个组件视为独立组件：各有自己的 id、开关、设置、密钥和数据，`Installed.pack` 记录其所属的包，所在的文件夹是包文件夹里的子文件夹。

装着的组合包在 `ComponentStore.packs`，每个一条 `PackInfo`，随组件列表推给主窗口：

| 字段 | 内容 |
|---|---|
| `name` | 包的标识：npm 包是包名；构建产物和开发文件夹是包根目录 `package.json` 的 `name`，没有时是文件夹名 |
| `title` `description` `version` `license` | `pack.json` 的 `name`、`description`、`version`、`license` |
| `main` | 主组件的 id；没写 `main`，或主组件被别的来源的同 id 组件盖住时为 `null` |
| `ids` | 列表里算这个包的组件，按 `pack.json` 的顺序；被其他来源覆盖的不计入，成员全部被覆盖的包不列出 |
| `lead` | 领头的组件 id：`main`，为 `null` 时是 `ids` 的第一个 |

组件行的 `pack` 等于 `PackInfo.name`，当且仅当它的 id 在这个包的 `ids` 里。同一个标识读到两份时(npm 包和同名的构建产物)合成一条：名字、简介、版本、许可证取后读取的一份，`ids` 合并，后读取的一份里的组件在前。

**分组里的位置**(`settings.ts` 的 `packedGroups`)。包里领头的组件是 `PackInfo.lead`：主组件，没有主组件时是 `ids` 的第一个。组合包的位置以领头的组件在分组树 `groups` 里的位置为准，树的各层(顶层和各级分组)都这样规整：

- 包里别的组件紧跟在领头的后面，按 `pack.json` 的顺序。
- 每次扫描之后、每次 `groups` 改动归并时都这样规整并保存。主窗口发来的将子组件单独移至别处的 `groups`，保存结果仍将其置于领头组件之后。
- `groups` 里没有组合包这一层，包的成员就是相邻的几个组件 id；哪些组件归为一层由已安装的包决定，不写进配置。
- 移动组合包时包里各组件的组件顺序随之改变(见「组件顺序」)，开关和设置不变；换版本、重启后位置不变。

**安装、换版本、卸载**都以包为单位：

| 来源 | 装上 | 卸载 |
|---|---|---|
| npm 包 | 市场页、依赖管理页，见 [组件市场](market.md#安装换版本卸载)：安装前后各检查一次包里的组件和已装的是否重复(组件包的组件 id 属于装着的组合包时同样不装)，校验未通过时设置和安装前一样，换版本后缺少的组件按卸载清理 | 对包里任何一个组件的 `components:remove` 都卸掉整个包，包里每个组件按下面「卸载」一节清理 |
| 预装 | 见「预装组件」 | 同 npm 包；从源码运行时卸载不了 |
| 开发文件夹 | 「从文件夹加载」选包的根目录，包里的组件都排在顶层最后 | 对包里任何一个组件的卸载都是取消登记包的根目录 |
| zip | 不支持：解开后最外层或唯一的子文件夹里有 `pack.json` 时报「暂不支持以 zip 安装组合包」。zip 里是单个组件、id 属于装着的 npm 组合包时也不装(见「装 zip」) | |

一次装上或卸掉一个组合包只保存一次设置、发布一次改动(`ComponentManager.settle`)，卸掉的每个组件各发一条 `core/component-removed`。

## 预装组件

随程序带的一组组件。每个都在一个 npm 包里：单个组件的包是 `@konkon-lab/foxpanel-component-<名字>`(id 是 `yanuo.<名字>`)，构建在 `dist/components/<id>/`，里面有 `component.json`、入口文件和 npm 包的 `package.json`；组合包是 `@konkon-lab/foxpanel-pack-<名字>`，构建在 `dist/packs/<包文件夹>/`，里面有 `pack.json`、`package.json` 和各组件的子文件夹。列表是 `dist/components/preinstalled.json`(源文件 `components/preinstalled.json`)，组合包里的组件也逐个列在里面：

```json
[
  { "group": "keyboard", "ids": [
    "yanuo.shell-classic",
    { "group": "lang", "ids": ["yanuo.lang-zh"] }
  ] },
  "yanuo.some-component"
]
```

每一层的每一项是一个组件 id，或一个分组 `{ group, ids }`，分组的 `ids` 里也能再写分组。首次启动(分组树为空)时由这份列表得出分组树：各项的顺序和文件一致，分组的 id 和名字都取 `group`、成员是 `ids`(`readPreinstalled` 读出来，层数和别的规则同配置里的 `groups`)，只含装上了的组件(`ComponentStore.preinstalledGroups`)；此后由程序新装上的预装组件，分组树未列出的排在顶层最后。

打包后的程序启动时把它们装进组件项目(`installPreinstalled`，`src/main/components/preinstalled.ts`)：复制到 `components/node_modules/<包名>/`，经 `ComponentProject` 在 `package.json` 的 `dependencies` 里写上精确版本。不跑 yarn，不联网。之后它们和从市场装的包一样，在依赖管理页换版本、卸载。

`components/preinstalled-versions.json` 记录每个包上次安装的版本。逐个包看(先是各组合包，再是不在组合包里的预装组件；组合包整个包一起复制、记录一条)：

| 记录里 | 依赖清单里 | 处理 |
|---|---|---|
| 没有这个包 | 没有 | 装上，记下版本；新装上的组件里清单写了 `enabled: false` 的默认停用。组件目录里有同 id 的文件夹时记一行日志并删除(0.1.0-beta 的预装组件以文件夹形式存放；若保留，卸载包后它会重新出现，更新组合包时会被判为重复) |
| 没有这个包 | 有，装着的版本比程序带的旧 | 换成程序带的，记下版本 |
| 没有这个包 | 有，装着的版本不比程序带的旧 | 不动，记下版本 |
| 有，版本不比程序带的旧 | | 不动 |
| 有，程序带的版本更新 | 没有(用户已卸载) | 不重新安装，记下版本 |
| 有，程序带的版本更新 | 有，装着的版本比程序带的旧 | 换成程序带的，记下版本 |
| 有，程序带的版本更新 | 有，装着的版本不比程序带的旧 | 不动，记下版本 |

装着的一份不能使用时(原因见「不能使用的包」)不看版本高低，换成程序带的，记下版本，保证主窗口和键盘能打开。装着的一份是依赖清单里的包；清单里没有时，单个组件是组件目录里的同 id 文件夹(用户卸载包之后以 zip 安装的)，换上包之后删除该文件夹。用户已卸载、也没有以 zip 安装的不重新安装；组合包里的组件只随整个包安装，不看文件夹。

装上和更新都换整个文件夹：程序带的内容复制到 `node_modules/.staging/new/`，旧文件夹改名挪进 `.staging/old/`(它的位置写在 `.staging/target`)，新文件夹改名到包的位置，用完后删除 `.staging`。复制失败、旧文件夹被占用时记一行错误日志，旧版本保持完整，版本不记，下次启动重试；中途退出时包的位置是完整的旧文件夹、完整的新文件夹或不存在，下次启动时，不存在的把 `.staging/old/` 放回该位置，清除遗留的 `.staging`，再按上表处理。换文件夹之前删除 yarn 的安装记录(`ComponentProject.forgetLinks`，原因见 [组件市场](market.md#yarn-任务))。全部包处理完后写一次依赖清单，再写版本记录。

这份记录存在而无法读取时，另存为 `preinstalled-versions.json.bad`，按实际装着的重建后再按上表处理：依赖清单里有、装着的包，记装着的版本；包里的组件在组件目录里有同 id 文件夹的(用户以 zip 安装)，记程序带的版本，该文件夹保持不变；其余没有记录，按新的预装包装上(用户卸载过的也会重新出现)。依赖清单无法读取时的重建见 [组件市场](market.md#组件项目)。

版本按 npm 的规则比较：预发布版本低于同号的正式版。程序带的包不能使用、id 和文件夹名不一致、没有合格的 `package.json`、两处版本不一样时，记一行带原因的错误日志并跳过；组合包是不能使用、包名不是组合包的、`package.json` 和 `pack.json` 的版本不一样时跳过。

装上或换上一个预装的组合包时，组件项目里别的 npm 包提供着它里面的组件的，这些包在组合包换上之后从依赖清单和 `preinstalled-versions.json` 中移除，清单保存后再删除 `node_modules` 里它们的文件夹(无法删除时只记警告，不在清单里的文件夹不会被读取)，不按卸载清理：这些 id 的设置、密钥、组件数据和选用记录都不动，由组合包中的同 id 组件继续使用；分组树里的位置仍按组合包规整(见「组合包」)。组合包取代同 id 的组件包时，用户的数据因此保留。从 0.2、0.3 升级时必经此处：这两个版本的百炼、DeepSeek 各组件单独成包，由组合包取代。表里「不动」的几种情况(用户卸掉的组合包、装着的版本不比程序带的旧)不复制组合包，别的包也不拿掉。

`installPreinstalled` 返回新装上的组件 id：装上之前组件项目里没有的，包括用户卸载过的(更新组合包时，是新版本里增加的组件)。此前由这个包、由被取代的包或组件目录里同 id 的文件夹提供的不算，它们的开关不变；装着的组合包无法读出组件 id 时，视为全部已有。卸载过的组件在分组树里保留着位置，装上后位于原处。

所以：

- 用户卸载的预装组件不会被重新安装；用户换成旧版本的，程序带的版本不变、该版本能使用时一直保留。
- 程序升级后，带的版本比上次装的新的预装组件自动更新，别的不动。
- 组件的设置(`config.json`)、密钥(`secrets.json`)、组件数据(`component-data/<id>.json`)、rime 用户目录都在包的文件夹外面，换包的文件夹时不受影响。
- 新版本的列表里没有的组件留在组件项目里，照常加载；如需移除，须由用户自行卸载。

装进去的版本要在 npm 上有：组件项目里按精确版本写着它们，以后在市场装别的包、换版本时 yarn 要从仓库取到这些版本。发版流程在打包之前发布还没发布的版本，见 [打包和更新](release.md#预装组件发到-npm)。

### 从源码运行

未打包的程序(`npm start`)不把预装组件装进组件项目，直接读 `dist/components/<id>/` 和 `dist/packs/` 下的各组合包(预装列表里属于这些组合包的 id 不到 `dist/components/` 找)：重新构建后的改动下次启动就生效，不用升版本号、不用发布。这时：

- 它们不写进组件项目的依赖清单，列表里没有包名，依赖管理页只显示当前构建的版本；之前装着的同 id npm 包保留在数据文件夹里。
- 卸载不了(报「从源码运行时，随程序附带的组件不能卸载」)；开关、顺序、设置照常。
- 同 id 的已安装 npm 包不覆盖当前构建，重新构建并重启程序后即可看到源码改动；开发者模式登记的开发文件夹仍优先。安装版按组件项目里的包运行。

## 组件设置

`config.json` 里 `settings.components` 的字段(`ComponentSettings`)：

| 字段 | 类型 | 内容 |
|---|---|---|
| `off` | `string[]` | 关着的组件 |
| `config` | `{ 组件 id: { 设置键: 值 } }` | 各组件保存的设置值，不含 secret 和选用组件的设置项(`provider`) |
| `chosen` | `{ 键: 组件 id }` | 选用记录。键有四种：服务名(这个服务选用的提供者)、`slot:<插槽名>`(单选插槽选用的部件)、`skin:`(选用的皮肤)、`panel:<插槽名>`(几块面板都声明了这个插槽时，部件所装入的面板)。写进去的时候：改动 `choose`、保存选用组件的设置项(`provider`)；一次改动或安装让一个键下开着的组件(服务的提供者、单选插槽的部件、皮肤、声明同一个插槽的面板)从一个变成几个时，将原有组件记为选用(按最终保存的设置判断，安装后默认停用的组件不算，启用它时才记；启动时装入的预装组件同样如此，以这次新出现的组件均未启用时唯一的一个为原有组件；各处保存均经 `ComponentManager.save`)；改动 `none`、卸载被选用的组件时去掉。全部提供者都用的服务名(见「开着的组件」)没有选用记录，保存时移除 |
| `dev` | `string[]` | 登记的开发文件夹(绝对路径) |
| `devMode` | `boolean` | 开发者模式 |
| `groups` | `GroupItem[]` | 组件页的分组树：顶层各项的数组，每一项是组件 id 或分组 `{ id, name, items }`，`items` 里同样是组件 id 或分组，数组顺序是树里的顺序；组件顺序也由它得出(见「组件顺序」)。装着的组件均列在里面，保存时未列出的按 id 补在顶层最后；组合包中的组件排在领头组件之后(见「组合包」) |
| `folded` | `string[]` | 默认折叠的分组，写成 `u:<分组 id>`(`src/shared/groups.ts` 的 `groupKey`)；移除分组时一并清除 |
| `names` | `{ 组件 id: 显示名 }` | 用户起的显示名，没有时用清单的 `name` |
| `market` | `{ registry, scripts }` | 组件市场：仓库地址(只认 http / https，默认 `https://registry.npmmirror.com`)、是否执行包里的安装脚本(默认 `false`) |

读取时缺的项用默认值，格式不对的项丢掉。分组树的规则(`readGroups`)：分组的 id 是 1–32 个小写字母、数字和 `-`，全树不能重复；名字不能为空，最长 40 个字符；不合格的分组连同它的成员丢掉。一个组件只算第一次出现的位置(从上到下)。分组最多套 3 层(`src/shared/groups.ts` 的 `GROUP_DEPTH`)，更深的分组不成层，成员并入上一层的原位置。没有 `items` 的分组从 `ids` 读取成员(0.3 的配置文件的格式)，保存时一律写 `items`。显示名也最长 40 个字符。

**组件顺序**是分组树从上到下的次序(`src/shared/groups.ts` 的 `idsIn`、`settings.ts` 的 `sortByTree`)，不另行保存；只在这次运行加载的组件不在分组树里，排在最前。面板里部件和语言的先后、主窗口组件的加载次序、组件列表均按组件顺序。在组件页移动组件、组合包或分组，组件顺序随之改变。0.4 的配置文件另有一项 `order`(组件 id 的数组)，读取时把其中分组树未列出的组件依次补在顶层最后(`src/main/settings-v04.ts`)。

## 开着的组件

`Active.list` 按下面几步选出开着的组件，各运行环境只加载这些：

1. 不在 `off` 里的组件，按组件顺序排(见「组件顺序」)。
2. 同类里只用一个的组件仅保留被选用者：皮肤(清单有 `skin`，键 `skin:`)和挂进单选插槽的部件(清单 `slot` 是面板在 `panel.slots` 里写了 `single` 的插槽，键 `slot:<插槽名>`)。有选用记录(`chosen`)时仅保留记录中的组件，它关着、缺必需的服务或服务版本不符时这一类一个都不留；没有记录时开着的(必需的服务都有、服务版本相符的)唯一者即为选用者，不止一个时都不留。和组件顺序无关。
3. 必需的服务名是清单 `requires` 里没写 `optional` 的(`src/shared/manifest.ts` 的 `needsOf`)，每个都要有留下来的组件在 `provides` 里声明，否则这个组件不算开着。第 3 步重复执行，直到不再有组件被移除：提供者自己因为缺服务被移除时，依赖它的组件也移除(关掉输入法组件时，要 `keyboard` 的按键渲染不算开着，要 `keys` 的布局也不算，要 `keyboard` 的语言组件也不算)。可选的服务不参与。
4. 清单 `requires` 里写了版本范围(`version`)的服务，可选的也算，对照这个服务名生效的提供者(见下面「服务生效的提供者」一条)在 `provides` 里写的版本，不在范围内或没写版本的，使用方不算开着，也不改用别的提供者。没有生效的提供者、全部提供者都用(`every`)的服务名不判断。比较用 `src/shared/version.ts` 的 `fitOf`，与适用的程序版本相同。

次序：先执行第 1 步和第 3 步，之后每一轮依次看第 2 步里有选用记录的类、第 4 步、第 2 步里没有选用记录的类，取第一个有组件要移除的，把它要移除的组件一次全部移除，重新执行第 3 步，再开始下一轮，直到没有组件要移除。一次移除的组件按同一份列表判断，所以互相依赖成环时，结果同样与组件的先后无关。

因第 4 步移除的组件由 `Active.mismatches(id)` 给出原因，经组件行的 `mismatches` 交给主窗口；安装组件时不检查服务的版本，提供者更换为相符的版本、改用相符的提供者之后，组件随新的列表加载。

各运行环境拿到的列表：

| 运行环境 | 取哪些组件 | 每个组件给什么 |
|---|---|---|
| 面板页面(每块面板一份计划 `PanelPlan`，`panelPlans`) | 清单写了 `panel` 的组件各一块面板。根组件是它的 `panel.page`；`panel.slots` 里每个插槽名的部件是清单 `slot` 等于这个名字的组件(有 `page` 入口的，或没有 `page` 但清单写了 `data` 和 `renderer` 的)；服务是根组件和部件 `requires` 的服务(沿提供者的 `requires` 逐层取)里有 `page` 入口、不是部件的提供者 | 每个组件 `id`、`name`、`icon`、`config`，加上入口地址 `url`，或数据文件的内容 `data` 和画它的服务名 `renderer`；计划里另有面板 id、在用皮肤的地址 `skin`、够得着的远程服务名 `remotes`、出不出声 `sound`、桌面窗口能否取得键盘焦点 `focusable`、页面是否切成几块显示 `pieced` |
| 组件进程 | 有 `main` 入口的 | `id`、入口文件的绝对路径和修改时间、所在的组件进程(清单 `process`：公共的、同名共用的或独占的)、清单的 `requires`、`config`(自己的设置，含 secret)、`exposed`(必需的服务交出的设置) |
| 媒体页面(计划 `MediaPlan`，`mediaPlan`) | 清单写了 `media` 入口的 | `id`、`name`、`icon`、`config`、`url`；计划里另有 `remotes` |
| 画布页面(每页一份计划 `CanvasPlan`，`canvasPlan`) | 只有打开这一页的组件，入口是它经 `ctx.canvas.open` 指定的包内文件 | 同上 |
| 主窗口 | 清单的 `window` 入口 | `id`、`name`、`config`、`url` |

- 面板目录(`panelInfos`)：开着的组件里清单写了 `panel` 的，按组件顺序，每项是清单 `panel` 里摆放和尺寸的那些值；推给全部组件进程(见 [组件进程](component-process.md#面板页面))。
- 一个插槽名在几块开着的面板里都声明了时，这类部件只进选用的那一块(选用记录的键 `panel:<插槽名>`)，其余面板的这个插槽是空的；没有记录时这几块面板的这个插槽都是空的。只有一块面板声明时就是它。和组件顺序无关。组件详情注明部件当前显示于哪块面板，并可将其移至正在查看的面板(见 [主窗口](main-window.md))。
- 入口地址、图标、皮肤都是 `fox://component/<id>/<包内路径>`。面板页面、画布页面和媒体页面的入口、皮肤的地址后面带 `?t=<文件的修改时间>`：文件保存了，计划就变了。主窗口的入口地址不带。
- `config` 为清单默认值与已保存值的合并结果，仅包含清单中声明的项；保存的值类型不对时用默认值。页面拿到的不含 secret。
- 组件进程里的 `config` 只有组件自己的设置，secret 解密后填进去。
- 选用组件的设置项(`provider`)的值取自选用记录(`Active.selected`)：该服务选用的组件(装着、能选的，见 `isPick`)，没有记录时是生效的提供者，都没有时是空字符串；页面、组件进程、使用方的 `exposed`、组件页取得的设置里这一项都是这个值，所以一个服务选用的提供者全程序只有一个。同名提供者里有只在这次运行加载的组件时，交给页面和组件进程的值是它(`Active.configFor`，和生效的提供者一致)，组件页里仍显示选用记录中的组件(`Active.listedConfig`)。
- 组件进程里的 `exposed`(`plans.ts` 的 `mainComponents`)是「服务名 → 设置」：每个必需的服务名下，是这个服务生效的提供者(见下面「服务生效的提供者」一条)标注了 `expose` 的设置项，值是已补默认值的当前值，secret 解密后填进去(没设置的是空字符串)。提供者一项都没写 `expose` 的服务名不在里面；可选的服务不提供；页面获得的列表中不含此项。同一个 secret 在一次取列表里只解密一次(`ComponentManager.mainComponents`)。
- 提供者交出的设置变了，使用方的对应项随之更新，在组件进程里重载；提供者没写 `expose` 的设置变了，使用方的这一条不变、不重载(见 [组件进程](component-process.md#重载))。
- 服务名有两种用法，由装着的全部组件的清单定(停用的也算，`src/shared/manifest.ts` 的 `everyServices`，`Active.isEvery`)：有组件在清单 `requires` 里给它写了 `"every": true` 的是全部提供者都用的，开着的提供者均算正在提供，没有选用记录，也没有唯一生效的一个——不交出设置，不带进面板页面，选用它的设置项(`provider`)值为空并记一行错误日志；别的名字只用一个，按下一条定生效的提供者。
- 只用一个的服务生效的提供者(`Active.servingId`)：有选用记录(`chosen`)的服务名仅以记录中的组件为准，它不算开着时这个服务名没有生效的提供者，其他同名提供者不替代；没有记录时，开着的组件里清单 `provides` 有这个名字的唯一者即为生效提供者，不止一个时没有生效的。只在这次运行加载的组件(开发用的显示方)对它提供的名字直接生效，不写进选用记录。交出设置的、带进面板页面的服务提供者、远程服务生效的提供方、生效的显示方取的都是这一个。
- 远程服务的全部提供者(`Active.providers`)：开着的组件里清单 `provides` 有这个名字的，按组件顺序，不看选用记录。页面可访问的远程服务(`Active.remotesOf`)：这一页加载的组件清单 `requires` 里的名字合在一起，可选的也算(`src/shared/manifest.ts` 的 `wantsOf`)；每块面板的页面、每个组件的画布页面和媒体页面分别计算，随计划换。
- 应用信息里的组件一栏(`appComponents`)：装着的全部组件，按组件顺序，带开关、是否开着、清单 `provides` 里它正在提供的服务名(`serves`：只用一个的服务，它是生效的提供者；全部提供者都用的服务，它开着)，推给全部组件进程(见 [组件进程](component-process.md#应用信息和通用请求))。

## 改动

主窗口对组件的改动是一个 `ComponentPatch`，经 `components:set` 发来：

| `kind` | 字段 | 作用 |
|---|---|---|
| `on` | `id`、`on` | 开关一个组件；打开时连带打开它依赖的组件(见下) |
| `none` | `key` | 此类均不使用：`key` 是这一类在选用记录里的键，`skin:`(皮肤)或 `slot:<插槽名>`(挂进一个单选插槽的部件，键盘面板的是 `slot:candidates`、`slot:textfield`)；此类组件全部停用，删除选用记录。没有这一类组件时报「没有这一类组件」 |
| `configs` | `id`、`values` | 保存一项或几项设置；选用组件的设置项(`provider`)的值记进那个服务的选用记录(空字符串是去掉记录)，不存进 `config`；`values` 里有这种设置项、这个组件又开着时，连带打开它依赖的组件 |
| `choose` | `key`、`id` | 选用一个组件：`key` 是选用记录的键，记进选用记录并打开它，连带打开它依赖的组件，组件顺序不变；`id` 是空字符串时只移除这个键的记录。能选用的是装着的组件(只在这次运行加载的不算)：服务名下是清单 `provides` 里有这个服务的；`skin:` 是皮肤；`slot:<插槽名>` 是挂进这个单选插槽的部件；`panel:<插槽名>` 是清单 `panel.slots` 里写了这个插槽的面板，它的部件装进选用的面板。别的组件报「该组件不能作为 … 的选用项」。全部提供者都用的服务报「该服务的提供者全部都用，不需选用」，改动 `configs` 里选用它的设置项同样 |
| `devMode` | `on` | 开关开发者模式 |
| `market` | `market` | 组件市场的仓库地址(`http://`、`https://` 开头的)和安装脚本开关，两项都要有 |
| `groups` | `groups` | 整体替换分组树(按上面的规则收窄)，组件顺序随之改变；其中未列出的已装组件补在顶层最后，组合包中的组件规整至领头组件之后(见「组合包」)；`folded` 只保留树里仍有的分组 |
| `fold` | `key`、`folded` | 设置一个分组默认折叠或展开 |
| `name` | `id`、`name` | 显示名；空字符串 = 用清单的名字 |

`parsePatch` 按 `kind` 检查各字段的类型、收窄 `groups` 的内容，多余的字段丢弃；`applyPatch` 归并进设置；`ComponentManager.save` 在保存时规整选用记录和分组树(列入未列出的已装组件、组合包的位置)。`kind` 不认识、字段类型不对、组件不存在、设置项不存在、值不合格或配置文件无法写入时整个改动不生效，返回 `{ ok: false, error }`，运行日志记一行警告 `settings not saved: <原因>`(改动针对一个组件时记在该组件名下)。

**连带打开依赖**(`settings.ts` 的 `dependencyOwner`、`openDependencies`)。只有主窗口经 `components:set` 发来的这三种改动连带，并且只在该组件自己开着时：`on` 打开、`choose` 选用之后它是开着的；`configs` 保存 `provider` 设置项时若该组件停用，仅写入选用记录，之后在主窗口打开它时再连带。改动归并之后，在同一次保存里把依赖里关着的组件打开：

- 一个组件的依赖 = 每个必需的服务名(清单 `requires` 里没写 `optional` 的)的提供者，加上它每个 `provider` 设置项的服务选用的组件(选用记录里的)；这些组件的依赖也算，逐层往下。
- 只用一个提供者的服务，优先取仅本次运行加载的提供者，其次取选用记录指定的提供者。未指定且多个提供者已启用时，不按读取顺序选择其中一个，也不连带启用它们的依赖。仅一个已启用时，继续检查它的依赖。
- 使用全部提供者的服务(`every`)逐一检查已启用的提供者的依赖。仅本次运行加载的组件始终视为已启用，其开关保持不变。
- 两种服务均在只安装了一个提供者且该提供者未启用时连带启用它。
- 仅启用不停用：停用组件或更换所选组件时，已随之启用的组件保持启用。

键盘上「发送到」的开关不走 `components:set`：它是键盘操作 `output`，输入法组件收到后调 `ctx.app.setOn`，核心归并成一个 `on` 改动(`ComponentManager.apply`，见 [组件进程](component-process.md#应用信息和通用请求))。这条路只动目标一个组件的开关，不连带打开它依赖的组件。输入法组件只对装着的发送目标(清单 `provides` 里有 `output` 的组件)这样做；核心只让一个组件开关提供了它清单 `requires` 里写的服务的组件，`id` 是别的组件时不处理。

设置值按设置项的类型检查(`checkValue`)：

| 设置项 | 接受的值 |
|---|---|
| 开关 | `boolean` |
| 数字 | 有限的数，夹在 `min` / `max` 内，按 `step` 的小数位取整(未写 `step` 时取整数；`src/shared/util.ts` 的 `toStep`，步进器用同一个函数) |
| 下拉 | 选项里的字符串；写了 `custom` 或 `optionsFrom` 的收任意字符串 |
| 文字、音频设备、目录 | 字符串 |
| 选用组件(`provider`) | 空字符串(不选)，或一个能选的组件的 id(`isPick`)：装着的(只在这次运行加载的不算)、清单 `provides` 里有这一项的 `service`、不是这个组件自己。别的值整个改动不生效 |
| 表格 | 数组：每行只留声明的字段，不是字符串的格子记成空字符串 |
| 标签列表 | 数组：只留类型对的项(数字须为整数并在 `min` / `max` 内，文字不能为空)，重复的只留一个 |
| secret | 不经这里改，见「密钥」 |

组件收到的设置是清单的默认值叠上经同样检查的保存值，每一项都有、类型相符、在范围内，步长是整数的数字和标签列表里的数字均为整数(配置文件中写成小数的，数字取整、标签列表里的该项忽略)，因此默认值、范围和选项只写在清单里。预装组件经 `components/_shared/settings.ts` 按类型读取；类型不符、选项不认识、应为整数而不是整数时抛出：组件加载失败，原因显示在组件页并记进运行日志，不以默认值代替。截图翻译除识别的模型和线程数以外的各项另有一份默认值，由测试核对与清单一致(见 [截图翻译](screen-translate.md))。

目录设置的值是数据文件夹里的相对路径。主窗口的目录选择框经 `dir:list`、`dir:make` 列出和新建文件夹，`app:open-data-dir` 在资源管理器里打开；路径越出数据文件夹的都拒绝(`src/main/datadir.ts`)。

## 发布改动

每次改动保存之后(`ComponentManager.publish`)：

| 送到 | 内容 |
|---|---|
| 主窗口 | 新的组件列表(`components:list-event`)；主窗口要加载的组件变了时另发 `window:plan-event` |
| 面板页面 | 每块开着页面的面板：计划(`PanelPlan` 的 JSON)和页面加载的那份不同，或清单里的页面宽高变化时，只重载这一页；面板不在目录里了页面销毁；页面尺寸、帧率上限与清单同步。`fox://` 的响应不缓存，重载时获取的是新文件。界面语言和面板的深色不在计划里，变了经外观通知(`page:look-event`)送到每个面板页面、画布页面和媒体页面，页面不重载 |
| 画布页面 | 开着的每一页：打开它的组件停用了，或包里没有这个入口了，页面销毁；计划变了时只重载这一页 |
| 页面的登记 | 面板页面、画布页面和媒体页面能用的组件 id、可访问的远程服务名：计划变了时更新，随即重载该页 |
| 面板目录 | 变了推给全部组件进程 |
| 远程服务 | 按选用记录和在用的提供者重新确定每个名称的生效提供方(开关、选用变化时可能更换；全部提供者都用的服务，在用的均生效) |
| 应用信息 | 装着的组件、它们的开关有变化时，全部组件进程拿到新的一份 |
| 组件进程 | 按新的列表加载：只卸载、加载、重载变了的组件，见 [组件进程](component-process.md) |
| 媒体页面 | 计划变了就整页重载，不等待组件进程的列表解密 secret；没有要运行页面代码的组件时关闭 |

主窗口拿到的列表(`ComponentList`)是全部组件的行、装着的组合包(`packs`，见「组合包」)、不能使用的包(`unusable`)、组件进程的状态(`host`)。每一行(`ComponentRow`)除清单里的内容外，还有这些算出来的字段；其中的列表(`provides`、`slots`、`requires`、`mismatches`、`picks`)每一行都有，没有内容时为空：

| 字段 | 内容 |
|---|---|
| `form` / `of` | 形式(`panel`、`part`、`skin`、`data`、`window`、`service`，由清单的字段定，`shapeOf`，见 [组件格式](components.md#形式))；`of` 是部件挂进的插槽名、数据给的服务名，别的形式没有 |
| `label` | 部件的插槽、数据的名字：面板清单 `panel.slots` 里给那个插槽写的 `name`、提供那个服务的组件清单 `accepts` 里写的名字，多个组件均命名时取组件顺序最前者；无组件命名时不含此栏 |
| `single` | 同类里只用一个的组件(皮肤、单选插槽的部件)在选用记录里的键(`skin:`、`slot:<插槽名>`)；别的组件没有这一栏 |
| `on` / `active` | 开关 / 是否算开着(见「开着的组件」) |
| `code` | 带代码：有 `page`、`media`、`panel`、`window`、`main` 入口，或包里有 `.lua` |
| `dev` / `npm` | 来自开发文件夹 / 来自 npm 包(包名) |
| `pack` | 属于组合包时是包的标识(`PackInfo.name`)；别的组件没有这一栏 |
| `config` | 设置值，已补默认值 |
| `secrets` / `secretHints` | 各 secret 是否已设置 / 预览 |
| `contributes` | 清单里给服务的数据，没写时是空对象 |
| `requires` | 必需的每个服务(清单 `requires` 里没写 `optional` 的)：服务名、提供它的组件 id(正在提供的，不止一个时取组件顺序最前的；没有时依次取选用记录里的、开着的、装着的，按组件顺序)、它是否正在提供 |
| `mismatches` | 开着而因服务版本不符没有加载的组件：版本不符的每个服务一条(`ServiceMismatch`)，按清单里的次序，其他组件为空。每一条有服务名 `service`、生效的提供者的组件 id `provider`、原因 `reason`、组件接受的范围 `range`、服务是否可选 `optional`、可改用的提供者 `other`(装着的，停用的也算，版本在范围内、自己要的服务没有版本不符的，按组件顺序取第一个，给出组件 id 和它提供的版本；没有时、生效的提供者只在这次运行加载时为 `null`)。原因按 `kind` 区分，不给拼好的句子：`unversioned` 提供者没写版本；`old` 太旧，带提供的版本 `version` 和范围里最低的版本 `needs`；`new` 太新，带提供的版本 `version` |
| `error` | 主进程代码加载出错的原因；没有时是它的面板页面出错的原因(加载失败、页面的进程退出) |
| `picks` | 选用的组件，清单里每个 `provider` 设置项一条：服务名、选用的组件 id(这一项的值，是空字符串时为 `null`)、它是否开着(同 `active`) |
| `provides` | 提供的每个服务(清单 `provides` 里的)：服务名 `name`、本组件是否正在提供它 `serving`(只用一个的服务是它生效的提供者，全部提供者都用的服务是它开着)、在用的别的提供者有几个 `rivals`(有别的提供者而没有一个在提供时要用户选用) |
| `slots` | 面板的每个插槽(清单 `panel.slots` 里的)：插槽名 `name`、它在选用记录里的键 `key`(`panel:<插槽名>`)、挂进它的部件所装入的面板的组件 id `owner`(不装入任何面板时为 `null`) |

组件进程的状态、加载错误、面板页面的错误变化时，列表重新推给主窗口(`ComponentManager.hostChanged`)；推送之前的多次变化只推一次。

只在这次运行加载的组件(`ComponentManager` 的 `extra`：未打包的程序带 `FOXPANEL_PANELS=1` 启动时的开发用显示方 `dist/dev/display-desktop`，由 `src/main/dev.ts` 给出)不在这份列表里，也不在应用信息、市场、依赖管理里；它排在全部组件之前，不能停用，卸载被拒绝，不写进设置。它因服务版本不符不加载时没有组件行可写明原因，记一行警告(`not loaded: needs … or later, but … provides …`)，原因不变时不重复写。

## 安装和卸载

### 装 zip

1. `components:pick`：选一个 `.zip`，用 Windows 自带的 `tar.exe` 解到 `components/.staging/new/`。
2. `component.json` 要在最外层，或在唯一的子文件夹里；那里有 `pack.json` 时报「暂不支持以 zip 安装组合包」。校验清单；`page`、`media`、`panel.page`、`window`、`main`、`icon`、`skin` 指向的文件要在包里；`data` 指向的文件要是 JSON。组件的 id 属于装着的 npm 组合包(从市场装的、预装的；开发文件夹登记的不算)时报「<id> 属于已安装的组合包 <包名>，不能以 zip 安装；需先卸载该组合包」：组合包里的组件只随整个包安装和卸载，组件目录里再有一个同 id 的文件夹，这个包之后换版本会被判成和已装的组件重复。
3. 返回预览(`ComponentPreview`)：清单、是否带代码、已装的同 id 文件夹组件的版本。包不能使用时返回该包和原因，其他错误返回错误文字，两种情况都清除 `.staging`。
4. `components:install`：参数为 `true` 时把同 id 的旧文件夹改名挪进 `.staging/old/`，再把解开的文件夹改名为 `components/<id>/`；旧文件夹被占用而无法改名，或新文件夹换不上时报错，旧版本保持完整。为 `false` 时放弃。两种情况都清除 `.staging`。两次改名之间程序退出的，下次启动时在读取组件之前把旧版本放回 `components/<id>/`；无法放回时记一行警告，旧版本保留在 `.staging/old/`，下次启动再放回。替换前再次检查 id 是否属于已安装的 npm 组合包(覆盖选定后才安装组合包的情况)，属于时报同样的错、不装。

装上之后：

- 分组树未列出的组件排在顶层最后，已列出的(此前装过)位置不变。
- 安装时还没有这个 id 的组件：是皮肤、单选插槽的部件(`active.ts` 的 `singleOf`)、或清单写了 `enabled: false` 时默认停用，其他组件安装后即启用。
- 安装时这个 id 的组件装着(升级)，不论能否使用：开关不变，设置、secret、数据都保留。

从 npm 装的组件在装上之后走同样的规则，安装前的检查见 [组件市场](market.md)。

### 卸载

`components:remove` 按组件的来源处理：

| 来源 | 处理 |
|---|---|
| npm 包 | 删掉 `node_modules` 里这个包的文件夹，从组件项目的 `dependencies` 里拿掉；不跑 yarn，不联网。组合包里的组件：卸掉整个包，包里的组件一起卸 |
| 构建产物(从源码运行) | 卸载不了，报错 |
| 开发文件夹 | 只取消登记，不删文件夹，设置保留。组合包里的组件：取消登记包的根目录 |
| 文件夹 | 删掉 `components/<id>/` |

npm 包或文件夹卸掉之后，这个 id 没有别的来源还装着(不能使用的一份也算装着)时，删掉它的设置和数据：`config` 里的设置、`secrets.json` 里它自己的 secret(共用的不删)、`component-data/<id>.json`、`off` 里的 id。`names` 里的显示名、`groups` 里的成员 id 保留，再次安装时名称和位置不变。删除选用该组件的记录(`withoutComponents`)，别的组件的 `provider` 设置项的值随之更新。开发文件夹取消登记时什么都不删，选用它的记录也留着(`picks` 里视为未选择)；主窗口里对应设置项的下拉按未选择显示(宿主 `src/renderer/controls/fields.ts` 的 `shownValue`：选用的组件不在选项里——没装着、不提供这个服务——时显示成未选择)，记录不动，同一个 id 再登记上时恢复选用。做完后往总线发 `core/component-removed`(数据是组件 id)，替别的组件存了数据的组件据此清理。卸掉 npm 包后同 id 的文件夹组件还在时，设置、secret、数据保留给该组件。卸载的是市场组件(清单 `provides` 里有 `market`)、装着的组件里没有别的市场时，`market` 的两项恢复默认。

不能使用的包用 `components:remove-unusable` 移除：npm 包卸载，开发文件夹取消登记，组件目录里的文件夹删除。设置和数据按该项的组件 id 做相同的清理，组合包是全部成员；开发文件夹什么都不删。

哪些组件不能在界面上停用和卸载由组件页决定，见 [主窗口](main-window.md)。

## 开发者模式

- `devMode` 开着时读 `dev` 里登记的文件夹；关着时不读，登记保留。
- `components:dev-add`：选一个文件夹，其中的组件能加载(清单合格，清单 `data` 指向的文件是 JSON)才登记，分组树未列出时排在顶层最后；不能加载时报出原因。选的是组合包的根目录时，`pack.json` 和包里每个组件都合格才登记，包里的组件均列入分组树。
- 每个开发文件夹用 `fs.watch` 递归监视。文件有改动时等 300 毫秒(连续的保存合成一次)，扫描并发布(见「发布改动」)：清单、布局 JSON、面板和页面的入口文件、皮肤 css 保存后，使用它的面板(或媒体页面)的计划随之变化，这一页重载；主进程入口文件的修改时间变了的组件在组件进程里重载。
- 入口以外的文件(入口 `import` 的别的模块、图标)保存后计划不变，页面不重载；主窗口的入口地址里没有修改时间，改了主窗口入口(`window`)主窗口不会自动重载，需手动重载或停用后重新启用该组件(见 [写一个组件](develop.md))；主进程组件只看入口文件的修改时间(见 [组件进程](component-process.md#重载))。
- 监视不了的文件夹记一行警告日志。

## 密钥

清单里 `role: "secret"` 的设置项不进 `config.json`，存在 `secrets.json`：

| 项 | 规则 |
|---|---|
| 键 | `<组件 id>/<设置键>`；写了 `share` 的是 `share:<名字>/value`，几个清单各自声明的 secret 写了同一个名字时存的是同一份。`share` 仅决定存储位置，声明了同名 `share` 的组件各自读到这一份；没声明它的组件能否读取由设置项的 `expose` 决定 |
| 值 | 明文经 Electron `safeStorage`(Windows 上是 DPAPI)加密后的 base64 |
| 保存 | `components:secret`，值为空字符串时清除。加密后写入文件，写入成功才生效：系统加密不可用、写入失败、加密期间组件已被卸载时不保存并报错，已有的值和预览不变 |
| 预览 | 前 4 位 + `••••••` + 后 2 位，6 位及以下的全部遮住。预览只在内存里：启动时解密并生成预览，解密期间保存了新值或已清除的以改动为准，完成后将列表重新推送给主窗口 |
| 明文 | 只在主进程解密，填进声明它的主进程组件的 `ctx.config`；写了 `expose` 的另外填进清单 `requires` 了它所在组件提供的服务的主进程组件的 `ctx.exposed`(见「开着的组件」)。页面拿到的 `config` 里没有 secret |
| 显示明文 | `components:secret-reveal`：通过 Windows 安全验证(Windows Hello 的 PIN、指纹、面部)后才返回；没通过时返回原因代码(`VerifyError`) |
| 解密失败 | 换了系统用户、文件复制到其他电脑时无法解密，按没有设置处理(空字符串) |
| 卸载 | 删掉 `<组件 id>/` 开头的全部键 |

## 组件数据

`ctx.storage` 的数据由核心统一读写(`ComponentStorage`)，每个组件一个文件 `component-data/<id>.json`：

- 操作是 `get` / `set` / `delete` 一个键；键是非空字符串，值存成 JSON。`get` 没有这个键时得到 `null`。
- 一个组件的数据存成 JSON 后最长 1024 × 1024 个字符，超过时这次写入被拒绝。
- 页面经 `storage:call` 调用，组件进程经消息调用；各运行环境给每个组件的 `ctx.storage` 都固定成它自己的 id，所以主窗口、面板页面、媒体页面、画布页面、组件进程里同一个组件读写的是同一份。
- 主进程按窗口核对 `storage:call` 的组件 id：面板页面、画布页面和媒体页面只能用这一页加载的组件 id，别的 id 的调用被拒绝；主窗口不限。
- 组件 id 格式不对的调用被拒绝，不会拼成文件路径。
- 读过的文件留在内存里，写入时同步写回文件；卸载组件时删除该文件，连同无法读取时另存的 `.bad`。

## fox:// 协议

页面的全部文件都从 `fox://` 加载(`protocol.ts`)：

| 地址 | 对到 |
|---|---|
| `fox://host/<路径>` | 页面宿主的构建产物 `dist/host/<路径>`：`media.html`、`window/index.html`、共享库 `lib/` |
| `fox://<面板 id>.panel/<路径>` | 同一个目录 `dist/host/<路径>`：面板宿主页 `panel.html` 和它用的文件。主机名是「面板 id 加 `.panel`」，`.panel` 前面要是合格的组件 id；每块面板一个主机名，各是一个源 |
| `fox://<组件 id>.canvas/<路径>` | 同一个目录 `dist/host/<路径>`：画布宿主页 `canvas.html` 和它用的文件。`.canvas` 前面是打开画布页面的组件的 id；每个组件一个主机名，各是一个源 |
| `fox://component/<id>/<包内路径>` | 这个组件所在的文件夹(开发文件夹、npm 包或 `components/<id>/`；组合包里的组件是包里它的那个子文件夹)里的文件 |

- 协议登记为 standard、secure，支持 fetch 和 CORS。
- 地址的解析是纯函数 `resolveFox`：其他主机名、带用户名的地址、无法解码的路径均不予识别；`?` 和 `#` 后面的部分不看。
- 解析出的文件必须在对应的目录里面，越出目录的、组件没装的都回 404。
- 响应带 `Access-Control-Allow-Origin: *`(组件从 `fox://component` 加载，跨源导入宿主的共享库)和 `Cache-Control: no-store`。
- 组件文件的响应另带 `Content-Security-Policy`(只能取 `fox:`，不能嵌框架、开 worker、嵌插件)：它只在文件被当成文档或 worker 加载时起作用，`import` 的模块、样式、图片不受影响。

## IPC

`ComponentManager.registerIpc(ipc)` 处理的通道(名字在 `src/shared/types.ts` 的 `IPC`)，都经 `src/main/ipc.ts` 注册，参数都当 `unknown` 收窄后再用。哪种页面能调写在 `ipc.ts` 的 `POLICY` 里：`storage:call` 四种页面都能调(面板页面、画布页面和媒体页面限这一页加载的组件 id)，其余只有主窗口能调；别的页面调了得到错误(见 [总体结构](architecture.md#安全边界))。远程服务的 `relay:use`、`relay:call` 由 `ServiceRelay.registerIpc` 处理，主窗口以外的三种页面能调，服务名限这一页够得着的(见 [组件进程](component-process.md#远程服务))。这三种页面取自己的计划和外观的 `page:plan`、`page:look` 等通道(`PAGE_IPC`)和核心自己的其他通道(窗口控制、应用设置、日志、数据文件夹、更新等)在 `src/main/core-ipc.ts` 的 `registerCoreIpc` 注册，见 [面板页面](panel-page.md#计划和外观)。

| 通道 | 作用 |
|---|---|
| `window:plan` | 主窗口要加载的组件 |
| `components:list` | 组件列表 |
| `components:set` | 一个改动(`ComponentPatch`) |
| `components:pick` / `components:install` | 选 zip 并解开检查 / 确认安装或放弃 |
| `components:remove` / `components:remove-unusable` | 卸载 / 移除不能使用的包 |
| `components:secret` / `components:secret-reveal` | 保存或清除一个 secret / 显示明文 |
| `components:dev-add` | 登记一个开发文件夹 |
| `components:open-folder` | 在资源管理器里打开组件的文件夹，只打开扫描到的组件文件夹 |
| `components:host-restart` | 重新启动连续崩溃停下的组件进程 |
| `components:npm`、`market:search`、`market:info` | npm 包的安装和卸载、市场列表、包详情，见 [组件市场](market.md) |
| `storage:call` | 组件数据的读写 |

核心推给页面的事件：`components:list-event`(主窗口)、`window:plan-event`(主窗口)。面板页面的计划变了时核心直接让那一页重载，不发事件。
