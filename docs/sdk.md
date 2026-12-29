# FoxPanel 组件 SDK

组件的代码都是 [Cordis](https://github.com/cordiverse/cordis) 插件：入口是 ES 模块，默认导出 `{ name, inject, apply(ctx, config) }`。宿主把服务挂在 `ctx` 上。

- **页面代码**跑在面板页面里(浏览器环境)，获得 `PageContext`：面板的根组件(清单的 `panel.page`)铺满这块面板的页面，部件和服务组件的 `page` 跑在使用它们的面板的页面里。每块面板一页，各有自己的 Cordis 根上下文。
- **主进程代码**(`main`)跑在组件进程里(Node，完整权限)，获得 `MainContext`。主进程组件默认共用一个进程(清单写 `"process": "own"` 的单独一个，写了同一个进程名的共用一个)；某个组件变了只卸载、重新加载它(和依赖它服务的组件)，进程不重启，所以停用时需释放自身创建的原生资源，koffi 的命名类型重新加载时已存在，先用 `koffi.type(名字)` 取；崩溃后 1 秒自动重启，1 分钟内连续崩溃 3 次后停止。细节见 [组件进程](component-process.md)。
- 清单写了 `media` 入口的组件，那份代码跑在**媒体页面**(隐藏窗口)：能播放音频(`setSinkId` 选设备)、打开麦克风或摄像头，没有插槽和弹层，用 `ctx.bus` 和 `main` 部分通信；要加载的组件或它们的设置变了时整页重载(见 [面板页面](panel-page.md#媒体页面))。
- 主进程组件用 `ctx.canvas` 开的**画布页面**(离屏页面，只跑本组件包里的一个入口，帧交给本组件，本组件把它当作悬浮层的来源时交给 VR 运行时)中的代码获得 `CanvasContext`，见「画布页面：ctx.canvas」。
- 面板页面、媒体页面、画布页面、主窗口的浏览器权限按白名单给：剪贴板、HID、串口、USB、蓝牙都拒绝，麦克风(`audio`)和摄像头(`video`)分别授权，只有媒体页面能采集(主窗口只能查询设备信息)；不能跳到别的地址、开新窗口、嵌 webview、下载文件。面板页面、媒体页面和画布页面还不能联网(无法访问外部地址，不能嵌 `iframe`、开 worker)，要联网的事放在 `main` 部分。键盘面板里粘贴和复制用 `ctx.kb.act` 的 `paste` / `copy`(作用于输入框)；打开网址只有主窗口组件能做(`@konkon-lab/foxpanel-window` 的 `fox.openExternal`，仅接受 http / https)。见 [总体结构](architecture.md#安全边界)。

清单、布局、皮肤、语言的格式见 [components.md](components.md)。

## 类型

类型在 npm 包 `@konkon-lab/foxpanel-sdk` 里(只有类型，版本号和程序一样)，装进组件项目：

```bash
npm i -D @konkon-lab/foxpanel-sdk cordis@4.0.0-rc.12
```

写主窗口组件、要用 `@konkon-lab/foxpanel-window` 时再加 `vue`。从源码使用时，`npm run build:sdk` 生成 `release/sdk/`，以 `npm i -D <源码目录>/release/sdk` 安装后效果相同。

```ts
import type { CanvasContext, MainContext, PageContext } from '@konkon-lab/foxpanel-sdk';
// 主窗口组件：安装 SDK 后即具备该模块的类型，运行时由主窗口提供
import { fox, store, t } from '@konkon-lab/foxpanel-window';
```

## 写法

```js
export default {
  name: 'me.hello',            // 一般写组件 id
  inject: ['kb'],              // 用到的全局服务：宿主的 overlay、i18n，组件提供的 kb、keys、osc 等
  apply(ctx, config) {
    // ctx.effect(() => 返回清理函数)：组件卸载时自动清理；ctx.on 的监听也会自动解绑
  },
};
```

- 宿主共享 `vue`(页面)和 `cordis`(两边)：可直接 `import { ref } from 'vue'`、`import { Context } from 'cordis'`。其他依赖自行打包进入口。
- 主窗口和页面里交给宿主的值(总线消息、组件数据、远程服务的参数、设置)由宿主先逐层转成普通数据再发出，`reactive`、`ref` 里的对象和数组可以直接传；二进制缓冲和它的视图原样发出。Map、Set 不转，照样不收。
- `config` 和 `ctx.config` 是组件自己的设置(已补默认值)；页面无法获取 secret，主进程可获取解密后的 secret。别的组件交出的设置在主进程组件的 `ctx.exposed` 里(见「读别的组件交出的设置」)。
- 面板页面宿主的 `overlay`、`i18n` 和组件提供的服务(如 `kb`、`keys`、`osc`、`usage`)是全局服务，要写进 `inject`(可选依赖使用 `ctx.get(名字)` 或 `ctx.inject`)；`id`、`slot`、`panel`、`config`、`storage`、`bus`、`state`、`relay`、`log`，以及只有主进程组件有的 `exposed`、`dataDir`、`appDir`、`app`、`panels`、`canvas`、`xr`、`virtualMic`、`status`、`logs`、`diagnostics` 是给每个组件单独的，可直接使用。
- 插件 `inject` 里的服务始终不可用时，组件不启动；加载 5 秒后仍在等待的，运行日志里每个服务记一行 `waiting for service: <服务名>`(来源是这个组件)。等待服务的组件不阻塞后续组件。

## 提供和使用服务

服务组件(清单 `provides` 里写了服务名的组件)可以带主进程代码，用 Cordis 的 `ctx.provide(名字, 对象)` 提供服务，名字写进清单的 `provides`。用它的组件在清单写 `requires`(没有开着的提供者时不加载)，在插件写 `inject`；Cordis 等服务出现后才调 `apply`。

```js
// 提供
export default { name: 'me.clock', apply(ctx) { ctx.provide('clock', { now: () => Date.now() }); } };
// 使用
export default { name: 'me.user', inject: ['clock'], apply(ctx) { ctx.log(String(ctx.clock.now())); } };
// 可选服务：ctx.inject 创建子插件，服务可用时才生效
ctx.inject(['osc'], sub => { sub.effect(() => sub.osc.on('/avatar/parameters/MuteSelf', v => { … })); });
```

服务对象只在提供它的那个运行环境里能 `inject`：共用的组件进程、每个独立的组件进程(`"process": "own"`)、每块面板的页面、每个画布页面、媒体页面、主窗口各有自己的 Cordis 根上下文。面板页面里只加载这块面板的根组件、它插槽里的部件，和这些组件 `requires` 的服务里有 `page` 入口的提供者(部件除外，它只在自己的插槽里加载)。独立进程里的组件无法 `inject` 共用进程里的服务(如 `osc`)。跨运行环境使用别的组件的功能通过远程服务实现(下一节)；同一个组件的几部分之间用 `ctx.bus`。

### 读别的组件交出的设置(ctx.exposed)

服务组件可以没有代码、只有设置(如预装的阿里云、DeepSeek 组件，各自保存一个密钥)。一个组件的设置仅组件自身可读取；要把其中几项交给用它的组件，两边各写一处：

- **提供方**在那几项设置的 `meta` 里写 `"expose": true`，清单 `provides` 里写服务名(格式见 [组件格式](components.md#交出设置和共用密钥))。
- **使用方**在清单 `requires` 里写这个服务名，主进程代码里按 `ctx.exposed["<服务名>"]["<设置键>"]` 读。

```js
// 使用方(清单 requires: { "my-cloud": {} })；提供 my-cloud 的组件在 apiKey 这一项上写了 "expose": true
const apiKey = ctx.exposed['my-cloud']?.apiKey;
if (typeof apiKey !== 'string') throw new Error('service "my-cloud" does not expose "apiKey"');
// apiKey 是解密后的明文；用户还没填时是空串
```

| 情形 | `ctx.exposed` 里 |
|---|---|
| 提供者没在用(没装、关着、它自己缺必需的服务) | 使用方不加载(`requires` 的规则)，不涉及读取 |
| 提供者一项设置都没写 `expose` | 没有这个服务名，`ctx.exposed["<服务名>"]` 是 `undefined` |
| 提供者写了 `expose` 的项 | 都在 `ctx.exposed["<服务名>"]` 里：密钥是解密后的明文，别的项是已补默认值的当前值；没写的项不在 |
| 写了 `expose` 的密钥没填、解密不了 | 该项为空串 |
| 同一个服务名有几个提供者在用 | 仅包含生效(选用)的提供者交出的项，忽略其他提供者；没有选用记录时没有生效的，没有这个服务名 |
| 清单里写成可选的服务 | 不给，没有这个服务名 |
| 面板页面、画布页面、媒体页面、主窗口里的组件 | `ctx` 上没有 `exposed` 这个成员；需要这些值的逻辑放在 `main` 部分 |

- 交出的内容由其他组件的清单决定，类型是 `unknown`，自行收窄。无法读取所需项时抛出异常：组件加载失败，原因显示在组件页、记进运行日志(`load failed: …`)；不得改用默认值继续运行。
- `ctx.exposed` 在组件加载时确定，之后不变。提供者交出的设置改了，或生效的提供者换成另一个、交出的内容不一样时，使用方卸载后重新加载，获得新的设置；提供者没写 `expose` 的设置改了，使用方不重载。
- 类型是 `MainContext` 的 `exposed`。预装组件用 `components/_shared/exposed.ts` 的 `exposedText(ctx, 服务名, 设置键)` 读文字项。

## 远程服务(ctx.relay)

远程服务是跨进程、跨页面用的服务：提供方是一个主进程组件，它发布一份状态、接收调用；使用方在任何组件进程或面板页面、画布页面、媒体页面里读状态、发调用。宿主仅负责通道，不看状态和参数的内容。主窗口组件没有 `ctx.relay`。

```js
// 提供(主进程组件；清单 provides 里要有 "clock")
const serving = ctx.relay.serve('clock', {
  // 第一个参数是宿主填的调用者，其余参数是对方发来的，以 unknown 接收并自行收窄
  set(caller, offset) { if (typeof offset === 'number') apply(offset); },
  now: () => Date.now(),
});
serving.publish({ offset: 0 });          // 发布状态(整份)
serving.active;                          // 这个登记生效着没有；同名提供者中选用的不是它时处于待命状态
serving.watch(active => { … });          // 生效没有变了回调(登记时不调)，返回取消函数
serving.used;                            // 被用着没有：生效着，并且有在用的组件清单 requires 里写了 "clock"
serving.watchUsed(used => { … });        // used 变了回调(登记时不调)，返回取消函数
// 使用(清单 requires 里要有 "clock")
const clock = ctx.relay.use('clock');
clock.state;                             // 最新的状态；没有提供者、或它还没发布过时为 null
clock.provider;                          // 生效的提供方的组件 id；没有时为 null
clock.watch(state => { … });             // 状态到了、生效的提供方换了回调(登记时不调)，返回取消函数
clock.tell('set', 3600);                 // 不等结果
const t = await clock.call('now');       // 等结果，默认最多等 15 秒
// 用全部提供方(只有主进程组件能用)：同一名称由多个组件实现，需全部使用或指定其中之一
const all = ctx.relay.every('clock', { waitMs: 30000 });   // 这个把手发的 call 最多等 30 秒
all.list;                                // [{ component, state }]，登记了的提供方，按组件顺序
all.watch(list => { … });                // 名单或哪个提供方的状态变了回调(登记时不调)
all.tell('a.clock', 'set', 3600);        // 指定组件，不等结果
await all.call('a.clock', 'now');        // 指定组件，等结果
```

| 成员 | 说明 |
|---|---|
| `use(name, options?)` | 使用生效的提供方，返回 `{ state, provider, watch, call, tell }`。`name` 要写在本组件清单的 `requires` 里(见「谁能用」)，主进程组件没写时抛出异常。用于只用一个的服务；全部提供者都用的服务(见「谁能提供」)取到的 `state`、`provider` 一直是 `null`，`call` 失败，取把手时运行日志里记一行警告。同一个组件对同一个名字多次 `use` 获得的是同一个对象；组件卸载时自动退订。`options` 见下面的 `waitMs` |
| `state` | 最新的状态。刚 `use` 时是 `null`，宿主随即补发当前状态；没有生效的提供者、它还没发布过时也是 `null`。页面里是 Vue 响应式的，新状态只给内容变了的字段赋值 |
| `provider` | 生效的提供方的组件 id，没有生效的提供方时是 `null`；刚 `use` 时是 `null`，和状态一起补发。页面里是 Vue 响应式的 |
| `watch(fn)` | 生效的提供方每次发布状态、生效的提供方换了(含登记上还没发布、没了)时回调，参数是状态，登记时不调。回调里读 `provider` 已经是新的；同一个提供方再发布一次也会回调，要分辨提供方换没换，需自行保存上一次的 `provider` 进行比较。每次发布各回调一次，按发布的先后，内容和上一份一样的也回调 |
| `call(method, ...args)` | 等结果。方法名或参数不合格、没有提供者、提供方没有这个方法或出错、提供方已停止、生效的提供方换了、等待超时(默认 15 秒)未返回时失败 |
| `tell(method, ...args)` | 不等结果，交给宿主后立即返回。同一个组件进程或页面发的按发出的先后送到提供方；无法投递时丢弃 |
| `every(name, options?)` | 只有主进程组件有：用这个名字的全部提供方。本组件的清单须在 `requires` 里给它写 `"every": true`，没写时抛出异常。返回 `{ list, watch, call, tell }`。`list` 是登记了的提供方 `{ component, state }[]`，按组件顺序(不看选用记录)，刚调时是空的；没发布过状态的那一项 `state` 是 `null`。`call`、`tell` 的第一个参数是组件 id，不在名单里时等结果的失败、不等结果的调用被丢弃 |
| `every` 的 `watch(fn)` | 名单变了(提供方增减、顺序变了)、哪个提供方发布了状态时回调，参数是名单，登记时不调。名单里的提供方每次发布各回调一次，按发布的先后，内容和上一份一样的也回调；别的提供方发布、顺序变了时，未变化的项按原样再次提供，所以按状态里的内容分辨是不是新的(比如带一个只增的序号) |
| `every` 的 `call` | 指定给一个提供方的等结果的调用，在这些时候失败：该提供方取消登记或再登记了一次、它的组件关了或它的进程停了、本组件所在的进程不订阅全部提供方了、等待超时未返回。生效的提供方换了不影响它 |
| `options.waitMs` | 这个把手发的 `call` 等多久(毫秒)。只有主进程组件有：宿主将其限制在 15–60 秒，不写是 15 秒；页面里的 `use` 没有选项，页面发的调用都等 15 秒。同一个组件对同一个名字再取一次把手时，后一次给的对这个名字起作用，没给时沿用之前的；`use` 和 `every` 的把手分别记录。提供方在超时之后才回的结果被丢弃，运行日志里记一行警告(来源是提供方) |
| `serve(name, impl)` | 只有主进程组件有：登记成提供方，返回把手 `{ active, watch(fn), used, watchUsed(fn), publish(state), close() }`，组件卸载时自动取消登记。`impl` 是一个普通对象，方法是它自己的属性 |
| 把手的 `active` | 这个登记生效着。只用一个的服务：本组件是同名的提供者(开着、清单 `provides` 里有这个名字的组件)里选用的提供者，或者没有选用记录、同名的提供者只有它一个；这样的登记发布的状态 `use` 的订阅方看得到，调用都交给它。全部提供者都用的服务：登记均生效。待命时(选用的不是它)、宿主还没告诉时(刚登记)、取消登记后为假 |
| 把手的 `watch(fn)` | 生效没有变了回调，登记时不调：刚登记时 `active` 是假，宿主告诉它生效了才回调一次。返回取消函数，取消登记或组件卸载时自动取消 |
| 把手的 `used` | 这个登记被用着：`active` 为真，并且应用信息里有在用的组件在清单 `requires` 里写了这个名字(可选的也算)。按清单算，不看谁实际订阅了、用的是 `use` 还是 `every`；没被选用的登记不生效，所以别的组件声明了这个名字、选的却是别家时它不算被用着。宿主还没告诉生效没有时、取消登记后为假。适合决定要不要提前加载模型这类占资源的准备 |
| 把手的 `watchUsed(fn)` | `used` 变了回调，没变不回调，登记时不调；晚于登记才订阅的，订阅后自己读一次 `used`。返回取消函数，取消登记或组件卸载时自动取消 |
| 把手的 `publish(state)`、`close()` | 发布状态(整份)：生效时发给 `use` 的订阅方，待命期间发布的，生效时订阅方收到最近的一份；用 `every` 的组件在名单里随时看得到。发到订阅方的每次发布，订阅方的 `watch` 各回调一次，按发布的先后；宿主不合并、不比较内容，连续发布多次就回调多次。`close()` 取消登记 |

- **谁能提供**：清单 `provides` 里有这个名字、在用的主进程组件。服务名有两种用法，全程序一致：装着的组件里有一个在清单 `requires` 里给它写了 `"every": true` 的，全部提供者都用，登记均生效，没有选用记录，下面说的选用和待命与它无关；别的名字只用一个。只用一个的，同名的提供者有几个时，选用的那个生效(用户选用的记在配置文件的选用记录里；一个名字的提供者从一个变成几个时，该提供者被记录为选用者)，其余登记处于待命状态，被选用后才生效；没有选用记录时一个都不生效。选用的那个关着、停用了、开着但没登记上(加载出错、还没加载完、它的进程停着)时其他提供者不替代，这个名字没有提供方。自己生效没有从把手上看(`active`、`watch`)；只用生效的那个提供方的接口(互斥的，比如显示方)，待命的提供方应延后的工作(连设备、开页面)等生效了再做。同一个组件未取消登记即对同一个名字再 `serve` 一次时，前一次的把手不起作用，状态从 `null` 起。
- **谁能用**：清单 `requires` 里写了这个名字的组件。主进程组件只看自己的清单，没写时 `use` 抛出异常，自己也提供这个名字时同样要写；页面中的组件仅能访问这一页的组件在清单 `requires` 里写了的名字，别的名字宿主拒绝。没有在用的提供者时，必需它(`{}`)的组件不加载，写成可选(`{ "optional": true }`)的仍加载。写了版本范围(`{ "version": "^1.2.0" }`)的，生效的提供者在清单 `provides` 里写的版本不在范围内时组件不加载，可选的也一样，代码里不需判断版本(见 [写一个组件](develop.md#服务的版本))。
- **调用者**(`Caller`)：`{ component, where }`。主进程组件发的 `where` 是 `'process'`、`component` 是宿主核对过的组件 id；面板页面发的 `where` 是 `'panel'`、`component` 是面板 id(一页里的根组件和部件分不开)；画布页面发的 `where` 是 `'canvas'`、`component` 是开它的组件 id；媒体页面发的 `where` 是 `'media'`、`component` 是空串。提供方据此决定是否接受：页面可访问某名称，只说明它发的调用送得到提供方，是否执行由提供方决定。
- **方法名和参数**：方法名由字母、数字、下划线、`$` 组成，不以数字开头，最长 64 个字符。参数是普通数据(普通对象、数组、基本类型、BigInt、二进制缓冲和它的视图)，存成 JSON 不超过 64 KB(二进制按字节数算)；带 Map、Set、Error 之类的对象或循环引用的调用宿主不予转发。
- **结果**：等结果的调用的返回值按结构化克隆原样交回，宿主不看内容、不设大小上限(合成服务把整段音频当结果交回)。结果是别的组件给的，使用方按 `unknown` 收窄后再用。
- **类型**：约定好的远程服务登记在 `RemoteMap` 里，`use` / `every` / `serve` 按名字给出状态和方法的类型。自己的服务用声明合并加进去：

```ts
declare module '@konkon-lab/foxpanel-sdk' {
  interface RemoteMap { clock: { state: { offset: number }; calls: { set(offset: number): void; now(): number } } }
}
```

用 `ctx.provide` 提供的服务同样登记：主进程组件的并入 `MainServices`，面板页面、媒体页面里的并入 `PageServices`，主窗口里的并入 `WindowServices`，之后 `ctx.名字` 有对应的类型。预装组件的服务也以这种方式登记。

预装的输入法组件提供 `keyboard`(状态 `KeyboardState`，方法 `KeyboardCalls`)，见「键盘(远程服务 keyboard)」；其规定的 `output`、`dictation`、`translation` 由别的组件提供，见「输入法组件规定的三个接口」，其规定的 `keyboard-engine`(状态 `KeyboardEngineState`，方法 `KeyboardEngineCalls`)见「外接输入引擎(远程服务 keyboard-engine)」；平台的三份能力约定——`synthesizer`(状态 `SynthesizerState`，方法 `SynthesizerCalls`)由合成服务提供，`translator`(状态 `TranslatorState`，方法 `TranslatorCalls`)由翻译服务提供，`recognizer`(状态 `RecognizerState`，方法 `RecognizerCalls`)由识别服务提供，不属于哪一个组件，任何功能都能用，见「合成服务的约定」「翻译服务的约定」「识别服务的约定」；显示方提供 `panels`(状态 `PanelsState`，方法 `PanelsCalls`)，见「显示方」。消息和各种失败的细节见 [组件进程](component-process.md#远程服务)。

## 主窗口页面组件(WindowContext)

主窗口里的代码(清单的 `window` 入口，哪种组件都能写)获得 `WindowContext`：`id`、`config`(不含 secret)、`storage`(本组件的数据，见「ctx.storage」)、`log`、`bus`、`state`(本组件主进程部分的状态，见「ctx.state」)、`window`、`i18n`。主窗口的宿主、各个插槽和预装的页面见 [主窗口](main-window.md)。

`ctx.window.page` / `ctx.window.slot` 注册页面和插槽(`app` 整个窗口上的内容、`layout` 铺满窗口的外壳)；`ctx.window.settings({ id, title, order?, keys?, rows?, component? })` 把自己的配置登记到设置页的一节(同 id 合成一节；`keys` 不写是全部配置项，登记了的开关、选择、数字、文字项只在设置页改，组件页不显示；`rows` 是值不在组件配置里、由组件用 `get`、`set` 读写的设置项)；`ctx.i18n.define(语言, { 键: 文字 })` 加界面文案，页面里用 `@konkon-lab/foxpanel-window` 的 `t(键, 参数)` 取。

自己的页面里要让别的组件放内容时，建一张登记表经服务交出：

```ts
// 提供方(清单 provides: { "board": { "version": "1.0.0" } })：表建在模块里，页面按 table.entries 画，每项的 component 是 Vue 组件
import { createTable } from '@konkon-lab/foxpanel-window';
const cards = createTable();
ctx.provide('board', { cards });

// 登记方(清单 requires: { "board": { "optional": true } })
ctx.inject(['board'], sub => { sub.window.add(sub.board.cards, { component: Card, order: 10, area: 'left' }); });
```

`entries` 按 `order`、再按组件顺序排；登记方保存设置后重新加载时，画着的内容保留到新的加载完成，不重新挂载。规则见 [主窗口](main-window.md#登记表)。

`ctx.window.page` / `slot` / `settings` / `add` 都返回撤销函数；在 `ctx.inject` 的回调里登记设置页内容时写 `sub.effect(() => sub.window.settings(...))`，服务不可用时登记随之移除，`add` 直接调用。

预装主窗口组件提供的服务(要 `inject`，或清单写 `requires`)：`components`(组件管理：各级的全部分组 `tree`(上级排在前面，每个带 `key`、`title`、上级分组的 key `parent`(顶层的为 null)、直接在它里面的组件 `rows`)、显示名 `nameOf`、打开组件页并显示一个组件或分组的详情 `openComponent(id)` / `openGroup(key)`、组件详情各节的登记表 `sections`(用 `ctx.window.add` 往里放一节，Vue 组件拿到 props `{ id }`，`order` 小于 0 的在设置各节前面)、安装菜单和流程 `installMenu` / `install` / `pending` / `confirm`、最近的错误 `error`)；`settings`(设置页：三节 `sections.general` / `look` / `about`，`edits(组件 id, 配置项)` 判断这一项是否在设置页改)；`dashboard`(仪表盘：卡片的登记表 `cards`，`area` 写 `left` / `right` 选列，不写是左列)；`market`(市场：打开市场页 `open()`，给出 npm 包名时(`open(包名)`)搜索框填入它、只列出匹配的包)；`usage`(用量账本 `book`)。

组件只从 `@konkon-lab/foxpanel-sdk` 获取类型(组件行 `ComponentRow`、装着的组合包 `PackInfo`、市场里的包 `MarketItem`、它的内容 `MarketContent` 和不能安装的原因 `MarketBlock`、清单 `Manifest`、配置项 `SettingDef`、文案表 `Messages` 等)，从 `@konkon-lab/foxpanel-window` 获取宿主的数据和函数(`store`、`fox`、`t`、`textOf`、`isVisible`、`shapeOf`、`defineMessages` 等)，不引用程序的源码。

在自己的页面里放设置项，用 `@konkon-lab/foxpanel-window` 的 `SettingControl` 和 `setConfig`，控件和组件页的一样：

```vue
<script setup lang="ts">
import { computed } from 'vue';
import { setConfig, SettingControl, store } from '@konkon-lab/foxpanel-window';

const ID = 'me.demo';
const row = computed(() => store.comps.rows.find(r => r.id === ID));
const def = computed(() => row.value?.settings.find(d => d.key === 'voice'));
</script>

<template>
  <setting-control
    v-if="row && def" :owner="ID" :def="def" :value="row.config[def.key]" :config="row.config"
    @update="(v: boolean | number | string) => setConfig(ID, 'voice', v)"
  />
</template>
```

`SettingControl` 的 props 是 `owner`(设置项属于的组件 id)、`def`(设置项定义)、`value`(要画的值)、`config`(这个组件的整份设置)，可选的 `width`(下拉框宽度，px)和 `dropOnly`(开关以外都画成下拉)；它只发 `update`、不保存，要先改草稿的页面把值放进草稿，立即保存的调 `setConfig(组件 id, 键, 值)`。能画的类型和各 prop 见 [主窗口](main-window.md#settingcontrol)。

## 页面组件(PageContext)

面板页面里的组件(根组件、部件、服务组件的页面部分)都获得 `PageContext`：`id`、`config`、`storage`、`bus`、`log`、`relay`、`state`、`slot`、`panel`，全局服务 `i18n`、`overlay`(要 `inject`)。媒体页面里的组件只有 `id`、`config`、`storage`、`bus`、`log`、`relay`；画布页面里的那个入口获得 `CanvasContext`：`id`、`config`、`storage`、`bus`、`log`、`relay`、`slot`、`i18n`，没有 `panel`、`overlay`。页面的 `window.fox` 是宿主用的，组件不要直接用它(它的回调不能返回值：返回值无法跨越页面和 preload 之间的边界)。

### ctx.panel

这一页是哪块面板、它的外观和显示状态、各插槽里的部件。这一页的组件共用一份。

| 成员 | 说明 |
|---|---|
| `id` | 面板 id(即根组件的组件 id) |
| `width` / `height` | 页面宽高(CSS 像素，响应式)：一开始是清单 `panel` 里写的，`resize` 改过后是改成的 |
| `resize(width?, height?)` | 改这一页的宽高(CSS 像素)；不写的那一项用清单里的值，都不写就回到清单的宽高。宿主取整、限制在 64–4096，纹理像素(宽 × 高 × 纹理倍数²)超过上限的不改；改成后 `width` / `height` 随之变化，页面的根元素随之改变大小。显示方得到新的纹理像素，面板的宽度(米)按页面宽度等比变，面板内容尺寸不变。页面重载后宽高保持不变，页面关掉再开时回到清单的宽高，所以根组件每次加载都按当时的内容调一次 |
| `dark` | 深色(响应式)。全部面板共用一个开关 |
| `setDark(on)` | 换深色 / 浅色：全部面板一起变，存进应用设置 |
| `visible` | 显示方让这一页画着(响应式)；为假时页面不出帧，用它停掉定时器和动画。留在空间里的面板等于正被显示；附着在头显或手柄上的面板应显示但设备不可用、没抬手时也是真(这一刻在不在显示看远程服务 `panels` 的 `visible`) |
| `preview` | 页面显示在普通窗口里(开发用的显示方)，不是在 VR 里 |
| `pieced` | 这块面板的页面切成几块分别显示(清单声明了 `panel.pieces`)。供在别的组件的面板上打开弹层的服务组件查看：为真时不要打开遮盖整页的弹层(会被各块切开，内容不完整)，需要的提示由面板自己显示。预装的输入法组件据此决定是否打开部署提示 |
| `parts(slot)` | 这个插槽里的部件，按组件顺序：`{ id, slot, name, icon?, el, preferred }`(`slot` 是它挂进的插槽名，宿主给它的元素带类名 `fox-part` 和 `fox-<插槽名>`)。列表在根组件加载之前就定好，`name` 随界面语言变化、`preferred` 随部件声明变化(都是响应式)；字段只读，`el` 是宿主放进插槽元素里的该元素，根组件可以改它的 `hidden`；`preferred` 是这个部件用 `ctx.slot.prefer` 报的想要的大小(`{ width?, height? }`，没报是 `null`) |
| `select(slot, id)` / `selected(slot)` | 指定该插槽这一刻用哪个部件(组件 id，`null` 是不指定) / 读它(响应式，未指定时为 `null`)。这一页的组件均可指定，以最后指定者为准；显示哪个由根组件决定。输入法组件的页面部分按当前语言指定键区 `layout` 用哪个布局 |
| `hide()` | 请显示方收起这块面板；没有显示方时无效。按总开关显示面板时它一并恢复显示；它的组件关掉再打开时也重新出现 |
| `onSignal(fn)` | 接收显示方给这块面板的消息，返回取消函数。内容由显示方和面板约定，宿主只限大小(存成 JSON 不超过 4096 字节)、不看内容，收到的值按外部输入收窄。手柄输入的约定是 `PadInput`(`sdk/pad.ts`)：显示方在手柄输入期间显示手柄输入面板(`visible` 为真)、把事件发给它，退出时隐藏。`{ kind: 'key', hand: 'left' / 'right', key, down }`：一只手按下(`down` 为真)或松开一个键，`key` 是 `trigger`(扳机)、`grip`(握把)、`high` / `low`(正面上方 / 下方的键)、`stick`(按下摇杆；左摇杆用于退出，不转交)；`{ kind: 'tilt', slot }`：右摇杆推向一个方向(0 为正上方，按顺时针编号至 7)，`null` = 回中 |

VR 里只有左键：能滚动的区域(`overflow` 是 `auto` 或 `scroll`、内容比它大)通过按住拖动滚动，宿主给每个面板页面都装了(见 [面板页面](panel-page.md#拖动滚动))。拖过 8 像素的那一次按下不算点击，但宿主仅能拦截 `click`：放在能滚动的区域里的按钮要监听 `click`，不要监听 `mousedown`。

根组件在自己画的内容里用 `data-slot="<插槽名>"` 标插槽(名字写在清单的 `panel.slots` 里)，用 `data-region="<名字>"` 标注供弹层覆盖的区域。部件的元素在对应的插槽元素出现时才放进去并加载。经典外壳的插槽是 `candidates`、`textfield`、`layout`、`sidepage`、`sidebutton`，主体区域是 `body`(展开候选覆盖于其上)。

### ctx.kb(预装的输入法组件提供，要 inject)

键盘面板的页面里的输入状态和操作，由输入法组件的页面部分提供(它把远程服务 `keyboard` 包成页面里的服务)。用它的组件在清单写 `requires: { "keyboard": {} }`、在插件写 `inject: ['kb']`；输入法组件关着时这些组件不加载。别的面板的页面和媒体页面里没有 `kb`：要读键盘状态的组件用远程服务 `keyboard`(清单的 `requires` 里写上)。

| 成员 | 说明 |
|---|---|
| `state` | 输入状态(Vue 响应式，见「输入状态」)，始终是同一个对象；每次推送只有内容变了的字段被赋值，`packs`、`pack`、`mode`、`candidates`、`outputs`、`settings` 内容没变时还是同一个对象；输入法进程未运行时内容是空状态(`status` 为 `deploying`、没有语言)；每次推送都发 `kb/change` 事件 |
| `pack` / `mode` | 当前语言和模式(输入法组件算好放在状态里)。语言包的 `layout` 是这种语言用的键盘布局(布局组件的 id)，`layoutName` 是它用的布局名(清单 `requires` 里写的、由该布局提供的名字，如 `full-keys`)，要认出某一类键盘的语言时按它找；一种语言都没有时两项都是空串 |
| `voice` | 语音输入的音量和自动结束的倒计时 `{ level, ending }`(Vue 响应式)：生效的 `dictation` 提供方状态里的两项，输入法组件收窄后的；没有提供方或不合约定时两项均为 `null`。画波形、倒计时的部件读它 |
| `act(action)` | 发操作(见「操作」)；交给宿主后立即返回，同一页发的按先后送到 |
| `page(dir)` | 候选翻页：发 `kb/page` 事件给候选栏，`dir` 为 `-1` / `1` |
| `candidateSlice(after, limit?)` | 续取候选(Promise)：状态里的 `candidatesNext` 不是 `null` 时候选没给全，把它当 `after` 传，回 `{ items, next }`，`next` 是再往后取时传的位置，`null` 是取完了。`limit` 不写是 200，上限 200。候选已经换了一批时回空的一段 |
| `setOutput(id, on)` | 开关一个发送目标的组件(「发送到」)，可以全关 |

### ctx.relay

页面里只有 `use(name)`(类型 `PageRelayService`，见「远程服务」)，名字要在这一页某个组件清单的 `requires` 里；没有 `options`、`every` 和 `serve`。页面可访问的名称里，`output`、`dictation`、`translation`、`keyboard-engine`、`synthesizer`、`recognizer`、`translator` 的提供方不收页面发的调用(面板页面、画布页面、媒体页面发的都不收)：发送、语音输入、按键通过 `ctx.kb.act` 实现。

### ctx.slot

| 成员 | 说明 |
|---|---|
| `el` | 宿主给这个组件的元素：面板的根组件获得整个页面的根元素，部件获得所在插槽里属于自己的子元素 |
| `mount(render)` | 在 `el` 里渲染，返回卸载函数；写成 `ctx.effect(() => ctx.slot.mount(el => { …; return 清理函数 }))` |
| `prefer(size)` | 报这个部件想要的大小：`{ width?, height? }`(CSS 像素，仅填写所需项)，`null` 是不要求。宽高要是有限的正数(取整)，别的不算。根组件在 `ctx.panel.parts` 里看得到，是否采纳及如何布局由其决定；不占插槽的组件调了不起作用 |

插槽大小不固定，按 `el` 的大小自行布局(`ResizeObserver`)。宽高比固定的部件可以量出一边、把另一边报给根组件：经典外壳按键区部件报的宽度定键区插槽的宽度，整块面板随之调整宽度(见 [面板页面](panel-page.md#经典外壳))。

### ctx.overlay

`open(render, { cover?, dismiss? })`：在根组件之上开一层弹层，返回关闭函数。`cover` 写根组件里某个 `data-region` 的名字则仅覆盖该区域；`dismiss` 默认 `true`，点空白处关闭。VR 里原生的下拉框和右键菜单不显示，要弹出来的东西用它画。

### ctx.i18n

`locale` 是界面语言(`zh-Hans` / `zh-Hant` / `ja` / `en` / `ko`，响应式；主窗口里换了界面语言随之切换，页面不重载)；`text(t)` 按界面语言取清单写法的文案。

### 样式

页面组件可以用宿主的颜色变量(`--panel` `--surface` `--key` `--accent` 等，见 components.md 的「皮肤」)和类 `.card`、`.key`、`.icon-btn`，随深色模式和皮肤变化。

清单 `panel.sound` 为真的面板里，可用的按钮按下都有按键音；按钮带 `data-strong` 属性时用大键音(预装的发送按钮在用)。宿主的提示框样式是 `.fox-notice`。组件要让自己的内容用别的语言的字形时，在自己的元素上写 `lang`(见 [面板页面](panel-page.md#公共样式和按键音))。

## 主进程组件(MainContext)

### ctx.relay

`use`、`every` 和 `serve`，见「远程服务」。

### 键盘(远程服务 keyboard)

主进程组件经 `ctx.relay.use('keyboard')` 读键盘状态、发操作(清单写 `requires: { "keyboard": { "optional": true } }`；缺少输入法时不应加载的组件写 `"keyboard": {}`)：

| 用法 | 说明 |
|---|---|
| `kb.state` | 最新的输入状态(见「输入状态」)；输入法组件关着或其进程未运行时为 `null` |
| `kb.watch(fn)` | 状态到了回调；输入法组件关了、它的进程停了时参数是 `null` |
| `kb.tell('act', action)` | 发操作(见「操作」) |
| `kb.tell('insert', text)` | 在光标处插入；输入中的拼写上屏后再插入 |
| `kb.tell('dictated', text, final)` | 识别结果。`final = false` 是没说完的一句：只显示在光标处(空文字清除显示中的半句)，仅在语音输入中(状态的 `dictating` 为真)时接受。`true` 是说完的一句：清除显示中的半句，再和 `insert` 一样把输入中的拼写上屏、将文字原样插入光标处，停止语音输入之后到达的同样插入；空文字和只有空白的文字只清除半句。仅接受生效的 `dictation` 提供方发的，别的组件和页面发的被丢弃 |
| `kb.tell('dictationEnded')` | 语音输入已由其他方停止。同样仅接受生效的 `dictation` 提供方发的 |
| `kb.tell('dictationSettled')` | 停止的那一次语音输入的识别结果已到齐(含失败、取消)。同样仅接受生效的 `dictation` 提供方发的；状态里 `waits` 为 `true` 的提供方每次停止后都要调，键盘据此结束「正在识别」 |
| `kb.call('candidateSlice', after, limit?)` | 续取候选(等结果)：状态的 `candidatesNext` 不是 `null` 时把它当 `after` 传，回 `{ items, next }`；`limit` 不写是 200，上限 200，参数不对时调用失败 |

```js
const kb = ctx.relay.use('keyboard');
kb.tell('insert', '你好');
if (kb.state?.dictating) kb.tell('act', { kind: 'dictate' });
```

状态、操作、语言包、键盘设置的类型(`KeyboardState`、`KeyboardAction`、`KeyboardCalls`、`ImePack`、`KeyboardSettings` 等)、页面的 `KbService`、「输入法组件规定的三个接口」和外接输入引擎的类型是输入法组件的约定，在 `sdk/keyboard.ts`，都从 `@konkon-lab/foxpanel-sdk` 导入。

### 外接输入引擎(远程服务 keyboard-engine)

外接输入引擎也是预装的输入法组件规定的远程服务(「输入法组件规定的三个接口」之外的第四个)：实现它的组件给键盘提供自己的输入语言，这些语言的按键、输入串和候选均由其处理(预装的 `yanuo.windows-ime` 接入 Windows 输入法)。清单的 `provides` 里写 `keyboard-engine`，`requires` 里写它的语言用的键盘布局名(如 `full-keys`)；主进程代码里登记并发布状态。同名的提供者里选用的那个生效，输入法组件只用它。

**状态**(`KeyboardEngineState`)：

| 字段 | 说明 |
|---|---|
| `inputs` | 提供的语言 `{ id, name, short, lang }[]`，按语言面板上的顺序。`id` 是小写字母、数字、`-`、`_`(1–32 个字符)，`name` 是语言面板上的名字，`short` 是语言键上的字，`lang` 是文字语言(BCP 47)。键盘上这种语言的 id 是「组件 id:`id`」。格式不对、`id` 重复的不列出；清单 `requires` 里没有在用的键盘布局时都不列出 |
| `update` | 不是哪次调用引起的变化(引擎自己换了候选、上屏了文字、结束了会话)：一份输入状态加上 `input`(它属于哪种语言)；还没有时是 `null`。输入法组件刚看到一个提供方时，它状态里已有的 `update` 仅记录序号、不予采用 |

**方法**(`KeyboardEngineCalls`，第一个参数是调用者，下面不写；`input` 是键盘当前语言在引擎里的 `id`)：

| 方法 | 说明 |
|---|---|
| `key(input, code)` | 一个键(键位同 `KeyboardEvent.code`)。回输入状态，`handled` 为假的可打字的键由输入法组件按原样插入 |
| `select(input, index)` | 选候选，`index` 是候选的标识。已经不是当前这批候选里的不选，回当前的输入状态 |
| `candidateSlice(input, after, limit)` | 从 `after` 这个位置往后续取最多 `limit` 个候选，回 `{ items, next }`；`next` 仍是 `after` 时视为已取完。候选已经换了一批时回空的一段，新的一批经 `update` 给 |
| `cancel(input)` | 丢弃没打完的输入 |
| `reset()` | 键盘不用这个引擎了(换了语言、面板收起)：结束会话，释放所占资源 |

除 `candidateSlice` 外都回一份输入状态(`KeyboardEngineResult`)：

| 字段 | 说明 |
|---|---|
| `revision` | 只增的序号，调用的结果和 `update` 共用。输入法组件按语言记着用过的最后一份，不新于记录值的予以丢弃；提供方没了、重新登记之后重新计数，所以每次登记可以从 1 数起 |
| `handled` | `key`：引擎处理了这个键 |
| `composition` `compositionCaret` | 输入串和其中的光标(UTF-16) |
| `candidates` | 候选的开头一段 `{ index, text }[]`，最多 200 个；`index` 由引擎定，一次组字里不重复 |
| `next` | 候选没给全时往后续取传的位置；`null` 是给全了 |
| `commit` | 这次上屏的文字，没有是空串 |

- 输入法组件自行处理的按键不传给引擎：Tab、Shift 打出的字符、不在输入中的数字和空格直接插入，不在输入中的编辑键作用于输入框；输入中的数字键选显示着的第几个候选(换成 `select`)，那一位没有候选时照常用 `key` 交给引擎。`key` 不带 Shift。
- **通过空格结束输入**：发送、Tab、插入文字、Shift 打出的字符之前，输入法组件要把没打完的输入上屏，做法是给引擎发 `key(input, 'Space')`，直到没有没打完的输入：结果里仍有候选时继续发，引擎不处理(`handled` 为假)或调用失败时立即停下，最多 8 次。所以引擎的空格要把第一个候选(或输入串)上屏，文字可以每次交出一段，也可以在整个输入串转换完时一次交出。停下时仍有没打完的输入(空格另有含义的引擎)，输入法组件把显示着的输入串原样插入输入框，再调 `cancel(input)` 丢弃引擎里的输入。输入法组件无法从结果分辨「确认了一段」和「更换了候选」：空格用于转换、再按是下一个候选的引擎会被按满 8 次，上屏的是最后显示的输入串，不一定是用户看到的那个候选；这样的引擎要在实现里把 `Space` 对应到上屏第一个候选的操作。
- 和「输入法组件规定的三个接口」同样仅接受主进程组件的调用：`caller.where` 不是 `'process'` 的按失败回。出错时调用失败(抛出异常)，输入法组件记一行日志，这个键不生效。
- 输入法组件关了、它的进程停了时发不出 `reset`：实现要订阅远程服务 `keyboard`，状态变成 `null` 时自己结束会话；登记转为待命时同样结束。
- 预装组件用 `components/_shared/keyboard-engine.ts` 的 `serveKeyboardEngine(ctx, 实现)` 登记：调用者、参数的收窄和待命时的 `reset` 都在里面，实现只写五个方法，状态用返回的把手发布。

```js
// 页面发出的调用返回失败；参数来自其他组件，需自行校验
const only = caller => { if (caller.where !== 'process') throw new Error('仅接受主进程组件的调用'); };
let revision = 0;
const result = (state, handled = true) => ({ revision: ++revision, handled, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '', ...state });

const serving = ctx.relay.serve('keyboard-engine', {
  key(caller, input, code) { only(caller); return result({ composition: …, compositionCaret: …, candidates: […] }); },
  select(caller, input, index) { only(caller); return result({ commit: … }); },
  candidateSlice(caller, input, after, limit) { only(caller); return { items: […], next: null }; },
  cancel(caller, input) { only(caller); return result({}); },
  reset(caller) { only(caller); return result({}); },
});
serving.publish({ inputs: [{ id: 'mine', name: '我的输入法', short: '我', lang: 'zh-Hans' }], update: null });
serving.watch(active => { if (!active) { /* 结束会话 */ } });
ctx.effect(() => ctx.relay.use('keyboard').watch(state => { if (!state) { /* 结束会话 */ } }));
```

### ctx.app

应用信息和对应用的操作。

| 成员 | 说明 |
|---|---|
| `info` | 最新的应用信息(`AppInfo`)：`version` 程序版本；`packaged` 是安装包里的程序(从源码启动时为假)；`locale` 界面语言；`components` 装着的全部组件(按组件顺序：`id`、`name`、`dir`、`manifest` 校验后的清单(没写的 `provides`、`requires`、`contributes` 是空对象)、`on` 开关开着、`active` 在用、`serves` 清单 `provides` 里它正在提供的服务名(只用一个的服务，它是生效的提供者；全部提供者都用的服务，它在用)；组件的形式取决于清单中的字段)；`runtime` 本次启动的情况：启动至宿主服务就绪的耗时 `startupMs`(毫秒)、首选显卡的厂商编号 `gpuVendor`(读不到时为 `null`) |
| `watch(fn)` | 应用信息变了回调(登记时不调)，返回取消函数 |
| `setOn(id, on)` | 开关一个装着的组件：只能开关清单 `provides` 里有本组件清单 `requires` 里写的服务名的组件，其他组件不在此开关范围内，传了不处理。只动这一个组件的开关：打开时它必需的服务、它在设置里选用的组件处于停用状态时保持停用(主窗口的组件页打开一个组件时才一并启用这些)。把这个能力转给页面的组件要自行收窄 `id`(输入法组件仅接受装着的发送目标) |
| `clipboard.read()` / `clipboard.write(text)` | 系统剪贴板的文字；读不了时得到空串 |

### 输入法组件规定的三个接口

发送目标、语音输入、翻译是预装的输入法组件规定的三个远程服务，由别的组件实现：清单的 `provides` 里写接口名，主进程代码里 `ctx.relay.serve` 登记并发布状态(发布状态后方视为可用)。输入法组件关着时不会有调用方。

预装的实现：聊天框(`yanuo.chatbox`)和语音合成(`yanuo.tts`)是发送目标，语音输入(`yanuo.asr`)实现 `dictation`，翻译(`yanuo.mt`)实现 `translation`。后三个自己不合成、不识别、不翻译，各把这件事交给选用的合成服务、识别服务、翻译服务(平台的三份能力约定，见后面三节)：仅需接入新的合成、识别、翻译服务时实现那三个接口，不用实现这里的三个。

| 名字 | 同名有几个时 | 状态 | 方法(第一个参数是调用者，下面不写) |
|---|---|---|---|
| `output` 发送目标 | 登记均生效，所有已登记者均接收(输入法组件的清单写 `every`)；快捷设置里的「发送到」开关的是这些组件 | `OutputState`：`live` 也收自动送出和 PIN 的实时内容，`typing` 能显示「正在输入」，`clear` 能清除显示的内容。输入法组件仅采纳值为 `true` 的项；没发布、发布的不是对象的不视为可用，什么都不发给它 | `send({ text, spoken, notify })`：`text` 原文，`spoken` 译文(没翻译时等于原文)，`notify` 提示音；`typing(on)`、`clear()` 只在状态里对应的项为真时被调。都是不等结果的调用 |
| `dictation` 语音输入 | 选用的那个生效，其余处于待命状态；它开着但没登记上时没有语音输入 | `DictationState`：`waits` 为 `true` = 每次停止后，结果到齐时调 `keyboard` 的 `dictationSettled`(键盘在此之前显示「正在识别」，最多等 60 秒)；`level` 是收音期间麦克风此刻的音量(0–1，键盘面板画波形)，不在收音或取不到时为 `null`；`ending` 是没有声音、即将自动结束时的倒计时 `{ left, span }`(毫秒)，其余时候为 `null`。输入法组件只认 `waits` 为 `true`，另两项收窄后给页面的 `kb.voice` | `start(hold)` 开始：`hold` 为真是按住按键开始、松开时结束，期间不应自动结束；`stop()` 结束(没在语音输入时也可能被调)。识别结果用 `ctx.relay.use('keyboard').tell('dictated', text, final)` 返回，不是按钮停下的用 `tell('dictationEnded')` 告诉；这两个调用输入法组件仅接受生效的提供方发的。没说完的一句(`final` 为假)仅在语音输入中接受；说完的一句(`final` 为真)停下之后才出的同样插入。已经开始新一次语音输入、上一次的一句才说完时，用 `tell('insert', text)` 交：`dictated(text, true)` 会清除新一次正在显示的半句。登记变成待命时、远程服务 `keyboard` 的状态变成 `null`(输入法组件关了、停了)时自行停止 |
| `translation` 翻译 | 选用的那个生效，其余处于待命状态 | 空对象 | `translate(text)` 返回译文(可以是 Promise)。发送、自动送出、PIN 前输入法组件先调它；出错、超过 15 秒、返回的不是字符串时这一句用原文，输入法组件的日志里记 `translate failed: …`。发送目标拿到的 `spoken` 就是译文 |

- **仅接受主进程组件的调用。**这三个接口的方法仅应由输入法组件来调。键盘面板的页面也可访问这三个名字(输入法组件的清单 `requires` 里写着)，页面发来的调用送得到提供方，所以实现需自行检查调用者：`caller.where` 不是 `'process'` 的，`send`、`typing`、`clear`、`start`、`stop` 忽略，`translate` 抛出异常(按失败回)。
- **生效的语音输入的提供方换了**(含没了)时，输入法组件把正在进行的语音输入视为已停止；同一个提供方再发布一次状态不算。输入法组件重载时如果正在语音输入，会调一次 `stop`；它关了、它的进程停了时发不出 `stop`，所以 `dictation` 的实现要订阅远程服务 `keyboard`，状态变成 `null` 时自行停止。
- 键盘状态的 `outputs` 是装着的发送目标(清单 `provides` 里有 `output` 的组件)，和登记没登记无关：组件开着但没登记(或没发布状态)时照样列在「发送到」里，发送无法到达该组件。
- **和预装的「语音输入」「键盘翻译」提供同一个接口。**`dictation`、`translation` 各只有选用的那个提供者生效。预装的语音输入、翻译组件开着但没选服务、或所选服务未就绪时不登记，这时选用的是它的话其他同名提供者不替代。自己提供 `dictation` 或 `translation` 的组件，要被选用成这个服务的提供者才生效(改动 `choose`，见 [组件管理](component-manager.md#改动))。

```js
const fromProcess = caller => caller.where === 'process';

// 发送目标(清单 provides: { "output": {} })
const serving = ctx.relay.serve('output', {
  send(caller, p) { if (fromProcess(caller)) { … } },   // p 来自其他组件，需自行校验；可以返回 Promise
  typing(caller, on) { if (fromProcess(caller)) { … } },
  clear(caller) { if (fromProcess(caller)) { … } },
});
serving.publish({ live: true, typing: true, clear: true });

// 翻译(清单 provides: { "translation": {} })
ctx.relay.serve('translation', {
  async translate(caller, text) {
    if (!fromProcess(caller)) throw new Error('仅接受主进程组件的调用');
    return (await myApi(String(text))).translation;   // 要返回字符串
  },
}).publish({});
```

发送空文字表示清空显示(VRChat 聊天框即如此)；朗读之类的发送目标自己忽略空文字。只往输入框里送字的组件不用登记成语音输入，可直接调用 `ctx.relay.use('keyboard').tell('insert', text)`。类型是 `OutputPayload`、`OutputState`、`OutputCalls`、`DictationCalls`、`TranslationCalls`。

### 合成服务的约定(synthesizer)

合成服务是平台的一份能力约定：实现远程服务 `synthesizer` 的组件把一句文字合成音频，不知道谁在用它，任何功能都能用。预装的使用方是语音合成组件(`yanuo.tts`，一个发送目标)：它自己不合成，播放、播放设备和本地监听由其负责。用哪一家全程序只选用一次(`synthesizer` 的选用记录)，使用方各在自己的设置里放一个 `role: "provider"`、`service: "synthesizer"` 的设置项，读写的是同一条记录。约定的类型(`SynthesizerState`、`SynthesizerCalls`、`SynthesizedAudio`)在 `sdk/speech.ts`，从 `@konkon-lab/foxpanel-sdk` 导入。

| 名字 | 同名有几个时 | 状态 | 方法(第一个参数是调用者，下面不写) |
|---|---|---|---|
| `synthesizer` 合成服务 | 可以同时开着几个，选用的那个生效；语音合成组件用 `use` 调生效的合成服务，即它的设置「合成服务」(`provider`)里所选的，没选中的不收调用 | 空对象，发布状态后方视为可用 | `synthesize(text)`：把一句文字合成音频，返回 `{ audio: Uint8Array, mime }`(`audio` 是整段音频文件的内容，`mime` 如 `audio/mpeg`、`audio/wav`；可以是 Promise)，出错时抛出异常。等结果的调用 |

- 清单的 `provides` 里写 `synthesizer`；装上后出现在各使用方「合成服务」的下拉里(预装的是语音合成组件)。要先填密钥的写 `enabled: false`。
- 密钥只有这个组件用时写成自己的 `role: "secret"` 设置项，读 `ctx.config`；放在另一个服务组件里、几个组件一起用时，清单 `requires` 那个服务名，读 `ctx.exposed["<服务名>"]`(那个组件要在密钥上写 `expose`，见「读别的组件交出的设置」)。
- 语音合成组件等一次合成最多 45 秒；返回的不是 `{ audio: Uint8Array, mime: 字符串 }` 时这一句不播放。句子的长度上限、计费由合成服务自行负责。
- 和上面三个接口同样仅接受主进程组件的调用：`caller.where` 不是 `'process'` 的，`synthesize` 抛出异常。
- 选中的合成服务登记并发布了状态，语音合成组件才登记成发送目标；其取消登记(组件关了、重载)时语音合成组件随之取消，就绪后重新登记。

```js
// 合成服务(清单 provides: { "synthesizer": {} })
ctx.relay.serve('synthesizer', {
  async synthesize(caller, text) {
    if (caller.where !== 'process') throw new Error('仅接受主进程组件的调用');
    if (typeof text !== 'string') throw new Error('参数无效');
    const mp3 = await myTts(text);                       // ArrayBuffer
    return { audio: new Uint8Array(mp3), mime: 'audio/mpeg' };
  },
}).publish({});
```

### 翻译服务的约定(translator)

翻译服务是平台的一份能力约定：实现远程服务 `translator` 的组件把一段文字翻译成给定的目标语言，不知道谁在用它，任何功能都能用。预装的使用方有两个：翻译组件(`yanuo.mt`，实现键盘的 `translation`，它自己不翻译，目标语言和最近译文的缓存由其负责)和截图翻译组件(`yanuo.screen-translate`，直接用翻译服务，不经过翻译组件)。用哪一家全程序只选用一次(`translator` 的选用记录)：两个使用方各在自己的设置里有一项「翻译服务」(`role: "provider"`、`service: "translator"`)，读写的是同一条记录，在一处改，另一处随之改变；在用的翻译服务恰好一个、没有记录时用的就是它。约定的类型(`TranslatorState`、`TranslatorCalls`)在 `sdk/translation.ts`，从 `@konkon-lab/foxpanel-sdk` 导入。

| 名字 | 同名有几个时 | 状态 | 方法(第一个参数是调用者，下面不写) |
|---|---|---|---|
| `translator` 翻译服务 | 可以同时开着几个，选用的那个生效，只有它收到调用；翻译组件、截图翻译组件都用 `use` 调生效的翻译服务 | `TranslatorState`：`{ prompt }`，发布状态后方视为可用。`prompt` 为真 = `translate` 的提示词会用上，为假 = 该服务忽略提示词。状态里没有布尔值的 `prompt` 时使用方视为不可用 | `translate(text, target, prompt)`：把一段文字翻译成 `target`，返回译文(字符串，可以是 Promise)，出错、不支持该目标语言时抛出异常。`prompt` 是调用方给的附加要求(纯文字)，空串 = 没有。等结果的调用 |

- 清单的 `provides` 里写 `translator`；装上后出现在各使用方「翻译服务」的下拉里(预装的是翻译组件和截图翻译组件)。要先填密钥的写 `enabled: false`。
- **调用方**：翻译组件(每句一次，提示词总是空串)，和用生效的翻译服务的别的主进程组件(预装的截图翻译组件：每段一次，状态的 `prompt` 为真时带它的提示词，为假时给空串)。两种调用的参数个数一样。
- **提示词**：状态的 `prompt` 写该服务是否使用提示词，登记时就要发布、之后如实发布。用得上的把它当成对译文的附加要求，自己的固定要求(只输出译文之类)仍然生效；用不上的视为未提供处理，不报错。长度由调用方负责(预装的截图翻译组件最多 1000 个字)。
- 密钥放在另一个服务组件里时，清单 `requires` 那个服务名，读 `ctx.exposed["<服务名>"]`(见「读别的组件交出的设置」)；自己的密钥读 `ctx.config`。
- `target` 是规范写法的 BCP 47 语言标签，预装的翻译组件给的是 `ja`、`en`、`zh-Hans`、`zh-Hant`、`ko`、`yue`、`fr`、`de`、`es`、`ru` 之一。源语言由实现自行识别。
- 须在 10 秒内返回：翻译组件等一句最多 12 秒，到时按失败算。返回的去除首尾空白后不是非空文字也按失败算。失败的这一句用原文发送。
- 缓存由调用方负责：翻译组件记着最近 50 句的译文，同一句不会重复请求；翻译服务取消登记(组件关了、重载)时它把缓存清空。目标语言、提示词、原文都一样才算同一句。实现不用自己缓存；计费由翻译服务自行负责。
- 仅接受主进程组件的调用：`caller.where` 不是 `'process'` 的，`translate` 抛出异常。
- 选中的翻译服务登记并发布了状态，翻译组件才登记成翻译；其取消登记时翻译组件随之取消，就绪后重新登记。

```js
// 翻译服务(清单 provides: { "translator": {} })
ctx.relay.serve('translator', {
  async translate(caller, text, target, prompt) {
    if (caller.where !== 'process') throw new Error('仅接受主进程组件的调用');
    if (typeof text !== 'string' || typeof target !== 'string' || typeof prompt !== 'string') throw new Error('参数无效');
    const language = myLanguages[target];                // 语言标签 → 自身接口接受的写法
    if (!language) throw new Error(`unknown target language: ${target}`);
    return await myApi(text, language, prompt.trim());   // 要返回非空的字符串，10 秒内
  },
}).publish({ prompt: true });                            // 不看提示词的发布 { prompt: false }
```

使用侧的共用代码在 `components/_shared/translator-client.ts`：`translatorClient(port, size)` 把一段交给调用方指定的翻译服务，计时 12 秒(`ANSWER_MS`)、把交回来的收窄成非空文字、按「目标语言、提示词、原文」缓存最近 `size` 条(失败的不留)；`chosenTranslator(ctx, provider, size)` 用设置里选用的翻译服务(`provider` 是 `role: "provider"` 那一项的值，经 `ctx.relay.use('translator')` 调用)，给出不可用的原因 `fault`(`unselected` 未选用，`stopped` 未运行)、收窄过的状态 `state` 和 `watch`；不可用时清空缓存，`translate` 抛出异常。

### 识别服务的约定(recognizer)

识别服务是平台的一份能力约定：实现远程服务 `recognizer` 的组件把一段段声音识别成文字，不知道谁在用它，任何功能都能用；用哪一家全程序只选用一次(`recognizer` 的选用记录)，使用方各在自己的设置里放一个 `role: "provider"`、`service: "recognizer"` 的设置项，读写的是同一条记录。预装的使用方是语音输入组件(`yanuo.asr`，实现键盘的 `dictation`)：它自己不识别，麦克风、跟随静音键、说完自动发送由其负责。它把采集的音频逐帧发送给所选识别服务(该服务在状态里写了不要音频时不开麦克风、不发送)；识别结果不是调用的返回值，写在该服务发布的状态里，每出一条结果发布一次。约定的类型(`RecognizerState`、`RecognizerCalls`)在 `sdk/dictation.ts`，从 `@konkon-lab/foxpanel-sdk` 导入。

音频是 16 kHz 单声道 16 位 PCM(小端)，一帧 100 毫秒(3200 字节)。预装的组件里只有语音输入组件一个使用方，同一时间收音频的识别最多一次；可以同时开着几个识别服务，选用的那个生效，它用 `use` 调生效的识别服务，即它的设置「识别服务」(`provider`)里所选的。

方法(第一个参数是调用者，下面不写；都是不等结果的调用)。`session` 是这一次识别的编号：正整数，后一次比前一次大。

| 方法 | 说明 |
|---|---|
| `begin(session)` | 开始一次识别。上一次还在收音频(没 `end` 过)时，上一次算取消 |
| `audio(session, pcm)` | 这一次的一帧音频(`Uint8Array`)。编号不是最近 `begin` 的那一次、那一次已 `end` 的予以丢弃。状态的 `audio` 为假时不调 |
| `end(session)` | 说完了，音频到此为止。停下之后才出结果的实现此时输出全部结果 |
| `cancel(session)` | 本次及之前的识别均作废，已经 `end` 的也算：它们的结果从此不发布，排队中的录音不必再识别 |

状态 `RecognizerState`(登记后首先发布状态后方视为可用：还没出过结果时 `audio` 之外的各项是 `0`、空串、`false`)：

| 字段 | 说明 |
|---|---|
| `audio` | 要不要音频，每份状态都要写：`true` = 语音输入组件采集麦克风、用 `audio` 逐帧发送；`false` = 声音由识别服务自己取得(比如调用系统里别的语音输入工具)，语音输入组件不开麦克风、不调 `audio`，`begin`、`end`、`cancel` 和结果照旧。语音输入组件在每次开始时读它 |
| `seq` | 识别结果的序号：每出一条加 1，还没出过时为 0。一次登记里只增不减，换一次识别不归零 |
| `session` | 第 `seq` 条结果是哪一次识别的(`begin` 给的编号)；还没出过时为 0 |
| `text` | 那条结果的文字。不应发布空结果：说完的空结果语音输入组件不用，没说完的空结果会清除输入框里显示着的半句 |
| `final` | `true` = 说完的一句；`false` = 这一句到目前的内容，后面的结果会替换它 |
| `failed` | 识别方自己停下、或无法开始的最近那一次的编号(无法连接服务、没填密钥)；没有时为 0 |
| `done` | `end` 之后结果已全部发布的最近那一次的编号；没有时为 0。取消的、失败的各次不写在这里 |

一次识别先后是三种情形：

| 情形 | 从什么时候起 | 音频 | 结果 |
|---|---|---|---|
| 收音频 | `begin` 之后 | 收 | 照常发布 |
| 等结果 | `end` 之后 | 到此为止 | 照常以它自己的编号发布(整段识别的结果这时才出)；后面开始的各次不影响它 |
| 作废 | `cancel` 过，或没 `end` 就来了下一个 `begin` | 丢弃 | 从此不发布 |

- 清单的 `provides` 里写 `recognizer`；装上后出现在各使用方「识别服务」的下拉里(预装的是语音输入组件)。要先填密钥的写 `enabled: false`。
- 密钥放在另一个服务组件里时，清单 `requires` 那个服务名，读 `ctx.exposed["<服务名>"]`(见「读别的组件交出的设置」)；自己的密钥读 `ctx.config`。
- **仅接受主进程组件的调用。**媒体页面也可访问这个名字(语音输入组件有媒体页部分，它的清单 `requires` 里写着)，所以 `caller.where` 不是 `'process'` 的调用予以忽略。编号不是正的安全整数的同样忽略。
- **结果怎么用由语音输入组件决定**：当前这一次、还在语音输入时出的结果，没说完的显示在输入框光标处，说完的清除显示中的半句后插入；已经 `end` 的那一次只用说完的一句，直接插入。实时输出的实现两种都发布；整段识别的实现只发布说完的一句(`final` 为 `true`)，一般在 `end` 之后才出，录音分段送出的(预装的 DeepSeek 识别服务满 100 秒送一段)前面几段在 `end` 之前就发布，按当前这一次说完的一句用。
- **序号只增。**语音输入组件按 `seq` 去重：`seq` 不大于已记录序号的状态不予采用。发布 `failed` 时别的字段保持，`seq` 不动。
- **自行停止时须告知。**连不上服务、没填密钥、识别中途中止时，把状态的 `failed` 写成这一次的编号并发布：语音输入组件关麦克风、让键盘结束语音输入。若不发布，麦克风一直开着。
- **结果出完时须告知。**`end` 之后这一次的结果全部发布了(没有结果的也算)，把状态的 `done` 写成这一次的编号并发布，别的字段保持、`seq` 不动：语音输入组件据此得知不必再等待这一次的结果。实时输出、`end` 时即断开的实现在 `end` 里就写。
- **状态不符合约定时无法开始。**七个字段缺一个、类型不对的状态，语音输入组件不用它的结果；所选识别服务这时的状态是这样的话，按下语音输入按钮不发 `begin`，记一行警告，直接让键盘结束语音输入。
- **耗资源的加载时机由实现决定。**开着但没被选中的识别服务收不到调用，本地模型、长连接这类若在登记时加载，没被选用时也会占用资源；若首次 `begin` 时加载，第一次识别需额外等待。预装的本地识别服务在组件加载时就加载模型(见 [语音](voice.md#本地的识别服务))。
- **登记转为待命时取消正在收音频的那一次。**用户改选别的识别服务之后，使用方的 `cancel` 送不到原来的一家：用把手的 `watch` 得知自己不再生效时，按收到 `cancel` 处理；已经 `end` 的照常出结果。
- 选中的识别服务登记并发布了状态，语音输入组件才登记成 `dictation` 的提供方；其取消登记(组件关了、重载)时语音输入组件关麦克风、随之取消，就绪后重新登记。句子怎么断、计费由识别服务自行负责。

骨架：把一次次识别分开、按约定发布状态的部分两种实现一样，不同的只是标着「流式」「整段」的几行，保留所需的实现方式。

```js
// 识别服务(清单 provides: { "recognizer": {} })
export default {
  name: 'me.recognizer',
  apply(ctx) {
    // audio: true = 要语音输入组件送音频；自行获取声音时设为 false，下方 audio 方法将不会被调用
    let state = { audio: true, seq: 0, session: 0, text: '', final: false, failed: 0, done: 0 };
    let recording = null;   // 收音频的那一次(begin 过、还没 end)，同时最多一个：{ session, over, frames, stream }
    let latest = 0;         // 最近一次 begin 的编号
    let dropped = 0;        // cancel 设定的界限：编号不大于它的各次作废

    // 调用里的编号：页面发的、不是正的安全整数的为 null
    const sessionOf = (caller, raw) => (caller.where === 'process' && Number.isSafeInteger(raw) && raw > 0 ? raw : null);
    // 这一次作废了：结果不发布
    const dead = run => run.over || run.session <= dropped;

    // 出了一条结果：作废的、空白的不发布；序号每条加 1，换一次识别不归零
    const result = (run, text, final) => {
      if (dead(run) || typeof text !== 'string' || !text.trim()) return;
      state = { ...state, seq: state.seq + 1, session: run.session, text, final };
      serving.publish(state);
    };
    // 将无法开始或自行停止的识别编号写入状态，别的字段保持
    const fail = session => {
      state = { ...state, failed: session };
      serving.publish(state);
    };
    // 本次识别自行停止：不再接收音频、不再输出结果
    const gaveUp = run => {
      if (dead(run)) return;
      run.over = true;
      if (recording === run) recording = null;
      fail(run.session);
    };
    // end 之后本次识别的结果已全部发布：作废的不写
    const finished = run => {
      if (dead(run)) return;
      state = { ...state, done: run.session };
      serving.publish(state);
    };
    // 本次识别作废：释放其占用的资源
    const discard = run => {
      run.over = true;
      if (recording === run) recording = null;
      run.frames = [];           // 整段：丢弃缓存的音频
      run.stream?.close();       // 流式：断开
    };

    const serving = ctx.relay.serve('recognizer', {
      begin(caller, raw) {
        const session = sessionOf(caller, raw);
        if (session === null) return;
        if (recording) discard(recording);            // 未 end 即开始下一次：前一次视为取消；已 end 的不受影响
        if (session <= dropped) return fail(session); // 编号处于作废范围：无法开始
        latest = session;
        const run = { session, over: false, frames: [], stream: null };
        recording = run;
        // 流式：连接识别服务(耗资源的部分此时加载)，它出的每条结果交给 result，连接失败或中止时调用 gaveUp
        try {
          run.stream = myStream({
            text: (text, final) => result(run, text, final),
            gaveUp: () => gaveUp(run),
          });
        } catch (e) {
          ctx.log(`cannot start recognizing: ${e}`, 'error');
          gaveUp(run);                                // 建立连接时抛出异常：同样按无法开始发布 failed
        }
        // 无法开始(未填写密钥)：不连接，调用 gaveUp(run)
      },
      audio(caller, raw, pcm) {
        const run = recording;
        if (!run || run.session !== sessionOf(caller, raw)) return;   // 非当前接收音频的识别：忽略
        if (!(pcm instanceof Uint8Array)) return;
        run.stream?.push(pcm);                        // 流式：转给识别服务
        run.frames.push(pcm);                         // 整段：缓存音频
      },
      end(caller, raw) {
        const run = recording;
        if (!run || run.session !== sessionOf(caller, raw)) return;
        recording = null;                             // 这一次变成等结果：之后出的结果照常以它的编号发布
        // 流式：告诉识别服务说完了，最后一句出来、断开之后调用 finished(run)
        run.stream?.finish(() => finished(run));
        // 整段：这时才识别，结果作为说完的一句发布；如需按录音顺序输出结果，应将请求排队处理
        const frames = run.frames;
        run.frames = [];
        myRecognize(frames).then(
          text => result(run, text, true),
          e => ctx.log(`recognize: ${e}`, 'warn'),
        ).then(() => finished(run));
      },
      cancel(caller, raw) {
        const session = sessionOf(caller, raw);
        if (session === null) return;
        dropped = Math.max(dropped, Math.min(session, latest));   // 这一次和它之前的都作废；大于最近一次的编号截断至最近一次
        if (recording && recording.session <= dropped) discard(recording);
      },
    });
    serving.watch(active => { if (!active && recording) discard(recording); });   // 转为待命：作废当前接收音频的识别
    serving.publish(state);                           // 发布状态后方视为可用
    ctx.effect(() => () => { if (recording) discard(recording); });   // 组件卸载：作废当前接收音频的识别
  },
};
```

### ctx.usage(预装的用量组件提供)

用量组件没开时没有这个服务，清单写 `requires: { "usage": { "optional": true } }`，代码里写 `ctx.get('usage')?.add(...)`。`add({ item, amount, cost? })`：记一笔用量(调用 AI 服务这类按量计费的组件用)。`item` 一般是模型名；`amount` 是各用量的数，单位和币种在清单的 `contributes.usage` 里声明(`UsageDecl`，见 [用量和费用](usage.md#声明和记账))；`cost` 是这一笔的费用，按组件自己的价格表算，不知道价格时不写。用量组件按天、按项汇总(每笔自动加一次 `calls`)，自己往组件详情放「用量」一节(今天、最近 7 天、本月)、往仪表盘放费用卡片；账本的类型 `UsageBook` 在 SDK，主窗口组件要读账本时 `inject` 主窗口的 `usage` 服务。

```js
const { mp3, characters } = await synthesize(text);
ctx.get('usage')?.add({ item: model, amount: { chars: characters }, cost: characters / 10000 * price });
```

### ctx.osc(预装的 OSC 组件提供，要 inject)

- `on(address, fn)`：接收 VRChat 发来的 OSC，返回取消函数。有订阅时 OSC 组件才开接收(OSCQuery：随机端口 + mDNS，VRChat 自动找到，不占 9001；也可以在它的设置里改成固定端口)。回调里抛出的异常记进运行日志，不影响别的订阅；接收无法启动(比如固定端口被占)时每 10 秒重试。
- `send(address, args)`：发往 VRChat(OSC 组件设置里的发送端口)。数字默认整数编成 int、其余编成 float，要固定类型时写 `{ type: 'float' | 'int', value }`。

```js
ctx.effect(() => ctx.osc.on('/avatar/parameters/MuteSelf', muted => { … }));
ctx.osc.send('/chatbox/input', ['你好', true, false]);
```

### ctx.status

`set(item)`：状态栏里本组件的一项，`null` 表示移除，组件停用时自动移除。`item` 是 `{ led, label, value?, state?, rows? }`：`led` 为 `ok` / `wait` / `idle`(绿 / 黄 / 灰)，`label` 是名字，`value` 是名字后面的数，有 `state`(卡片标题行的状态文字)或 `rows`(`{ label, value }` 的行)时悬停弹出卡片。文字都可以是字符串或按语言分的对象。

```js
ctx.status.set({ led: 'ok', label: 'OSC', value: '↑ 3/H', state: { 'zh-Hans': '接收中', en: 'Receiving' }, rows: [{ label: '发送', value: '127.0.0.1:9000' }] });
```

### ctx.diagnostics

主进程组件通过 `ctx.diagnostics.run` 取得本次应用运行的随机 UUID。组件进程重启不改变它。

- `on((event, ack) => { … })` 订阅结构化诊断。每个组件限一个订阅，首次订阅只接收之后发生的事件。处理完调用 `ack()` 确认这一条，宿主才交付下一条。
- 返回的函数取消监听并保留进度。未确认的事件在重新订阅时可能再次送达，按 `event.id` 去重。进程重启后仍可续读。
- `reset()` 停止本组件的监听并清除进度。停用或卸载组件也会清除进度。

`Diagnostic` 包含事件标识 `id`、运行标识 `run`、时间戳 `time`（毫秒）、程序版本 `version`、进程 `process`、类型 `type` 和原因 `reason`。可能附带组件标识和版本、退出码、最多八个入口文件行列号(页面的错误只有出错脚本的文件名和行号)。没有错误原文和完整路径。类型为 `interrupted` 时，时间是下次启动发现异常中断的时间，运行标识和版本属于上次运行。`app_exit` 为正常退出，在下次订阅时交付。

### ctx.logs

`on(fn)`：接收运行日志的每一行(`{ id, time, level, source, text }`)，先补发内存里已有的行，返回取消函数。预装的日志组件用它写日志文件。

### 显示方：ctx.panels 和远程服务 panels

显示方是把面板页面显示出来并处理交互的主进程组件(清单 `provides` 里写 `panels`)。它做两件事：用 `ctx.panels` 让宿主开面板页面、发指点事件；用 `ctx.relay.serve('panels', …)` 发布每块面板的状态、接收开关面板的调用。页面的画面有两种去处：显示方经 `ctx.xr` 把这块面板当作悬浮层的来源(`{ panel: id }`，见「VR 运行时：ctx.xr」)时，宿主把它的帧直接交给 VR 运行时，`onFrame` 收不到；不这样用时帧交给显示方自己(`onFrame`)。预装的 SteamVR 组件用前一种。同名的提供者有几个在用时选用的那个生效，只有它开得了面板页面。显示方从 `serve` 返回的把手上看自己生效没有(`active`、`watch`)：待命时不打开页面、不显示面板，生效了按布局显示，转为待命时把开着的页面都关掉。

`ctx.panels`(每个主进程组件都有，不是显示方也能读目录)：

| 成员 | 说明 |
|---|---|
| `list` | 面板目录：在用的组件声明的面板(`PanelInfo`)，按组件顺序。每项有 `id`、`name`、`icon`、清单里的页面宽高 `width` / `height`(页面自己改了宽高的，这一刻的纹理像素看它的 `PanelFeed`)、`scale`、`fps`、`meters` / `minMeters` / `maxMeters`、`anchor`、`spawn`、`glance`、`keep`、`pieces`(页面切成的各块，整页显示的面板为空数组)，都来自清单 |
| `watch(fn)` | 目录变了回调(登记时不调)，返回取消函数 |
| `open(id, mode?)` | 开一块面板的页面，返回页面的把手(`PanelFeed`)。`mode` 是 `'frames'`(默认：离屏渲染，一帧一帧交来)或 `'window'`(普通窗口)。不是生效的显示方、没有这块面板、页面已经有 12 个时，把手的状态变成 `failed`(显示方待命时不应打开) |

页面的把手(`PanelFeed`)：

| 成员 | 说明 |
|---|---|
| `id`、`width` / `height`、`state` | 面板 id；纹理像素(窗口方式下是页面像素)，宿主告诉之前是 0，页面修改自身宽高时随之变化；页面的状态 |
| `onFrame(fn)` | 接收帧：`{ seq, handle, width, height }`。`handle` 是复制进本进程的 GPU 共享纹理的 NT 句柄(`bigint`)，宽高是这一帧纹理的实际像素(可能比 `width` / `height` 多几个像素，建纹理以帧为准)。用完自己关掉句柄并调 `release(seq)`；没登记帧回调时宿主发来的帧由组件进程关掉句柄并归还。这块面板是本组件某个悬浮层的来源时，帧交给 VR 运行时，这里收不到 |
| `onDrop(fn)` | 宿主已释放该帧(每页最多保留 4 帧，收到新帧时释放最早的一帧)：不能再用，关掉句柄，不用 `release` |
| `onSize(fn)`、`onState(fn)` | 纹理大小变了；页面的状态变了：`loading`、`ready`、`failed`(加载失败、页面的进程退出、开不了，`detail` 是原因)、`gone`(面板不在目录里了、窗口被关、被其他显示方接管) |
| `release(seq)` | 这一帧用完了 |
| `input(event)` | 指点事件(`PanelInput`)，坐标是纹理像素(窗口方式下是页面像素)：`{ kind: 'move', x, y, held }`(`held` = 左键按着)、`{ kind: 'down' / 'up', x, y }`、`{ kind: 'wheel', x, y, dx, dy }`(内容滚动的像素，`dy` 为正往下滚、`dx` 为正往右滚)、`{ kind: 'leave' }`(指针移出了面板)；`{ kind: 'signal', data }` 是给这块面板的一条消息(内容由显示方和面板约定，见 `ctx.panel.onSignal`)，宿主只限大小，原样转交给面板页面，画布页面不接收 |
| `setPainting(on)` | 停画 / 恢复：停画时页面不出帧、`ctx.panel.visible` 为假，恢复时宿主让页面重画一帧；窗口方式下是隐藏 / 显示窗口 |
| `setFrameRate(fps)` | 改帧率，不超过面板清单里的上限 |
| `close()` | 关掉页面(页面里的状态没了)。组件停用时不用调：宿主自动释放其打开的页面，页面留 120 秒，期间再 `open` 重新连接原页面 |

- 同一块面板全程序只有一页。同一个组件把同一块面板再开一次，得到的是同一页，宿主的消息均发送至最后打开的把手。
- 显示方的进程退出或重启时页面同样留 120 秒；页面里没发出去的内容都还在。
- 页面状态是 `failed` 时再 `open` 会重建页面。

远程服务 `panels` 的约定(类型都从 `@konkon-lab/foxpanel-sdk` 导入)：

每块面板开没开、在哪、附着在什么上、多宽、锁没锁均由显示方管理，存在它自己的组件数据里。面板进目录时(显示方第一次见到它，或者它的组件关掉后又打开)算打开；想让一块面板不出现，就关掉它的组件。显示方的选项、同时显示的上限、两个快捷位指向哪块面板是显示方自己的设置(在组件页改)，状态中按设置给出，没有改它们的远程调用。

状态 `PanelsState`：

| 字段 | 说明 |
|---|---|
| `display` | 显示方的名字 |
| `headset?` | 显示方连接的头显型号；没连接头显、显示方不提供型号时没有这一项 |
| `connected` | 显示方连上了(SteamVR 组件：连着 SteamVR)；没连上时面板都不在显示，布局照常能改 |
| `stowed` | 有面板被总开关收起着：`toggleAll` 会恢复它们 |
| `locked` | 全局锁：所有面板都不能抓、不能缩放 |
| `limit` | 同时显示的上限(块)。打开着的面板多过它时，快捷位指向的面板优先占用名额，其余的只显示目录里靠前的 |
| `options` | 显示方的选项(`DisplayOptions`)：`blockInput`(指着或抓着面板时屏蔽游戏按键)、`grabDelay`(抓取延迟，0 / 0.15 / 0.4 秒；附着在手上的面板固定 0.4 秒)、`stretch`(双手缩放)、`snap`(松手时摆正)、`recenter`(面板由不显示变成显示时的摆放：`never` / `away` / `always`；仅作用于留在空间中的面板) |
| `panels` | 面板目录里的每一块(`PanelView`)，按组件顺序。手柄输入面板(清单声明了 `panel.pieces`)仅在手柄输入期间显示，不包含在内 |
| `controller` | 已连接手柄的种类(`ControllerKind`)：`touch`(Meta / Oculus Touch，和按键布局相同的 PICO 手柄)、`index`(Valve Index)、`vive`(HTC Vive)、`other`；未连接、没有手柄或显示方不区分种类时为 `null` |
| `pad` | 手柄输入期间为手柄输入面板的 id，与自己的组件 id 比较即可得知本组件的面板是否处于手柄输入；未进入手柄输入、显示方没有手柄输入(开发用的显示方)时为 `null`。没有生效的显示方时整个状态为 `null`，同样不处于手柄输入 |

每块面板(`PanelView`)：

| 字段 | 说明 |
|---|---|
| `id`、`name`、`icon?` | 面板 id(等于组件 id)、名字、图标地址 |
| `open` | 打开着；被总开关收起着的也算。面板用自己的收起按钮收起后、出错停用时是假。收起按钮收起的面板，按总开关显示面板时(`toggleAll`)一并恢复显示 |
| `visible` | 这一刻在显示：打开着、没被总开关收起、显示方连着、没超过同时显示的上限；附着在头显或手柄上的还要那个设备在，抬手才显示的还要正面朝向眼睛；留在空间里的面板显示时须放到面前的(见 `options` 的 `recenter`)，还要头显的位置可用。按布局算出来，显示方把窗口建出来可能延迟数帧 |
| `pinned` | 常显：总开关不收起它 |
| `locked` | 锁定：不能抓、不能缩放，点击照常 |
| `anchor` | 附着在哪：`world` 留在空间里，`head` 跟着头显，`left` / `right` 跟着左手 / 右手的手柄。面板第一次出现时取清单的 `panel.anchor`，清单写附着在手上的一开始锁着 |
| `glance` | 抬手才显示：附着在手上时只在正面朝向眼睛时显示；附着在别处时不起作用。第一次出现时取清单的 `panel.glance` |
| `meters`、`minMeters`、`maxMeters` | 宽度(米)，和清单里能缩放到的范围。均以页面为清单宽度时为准：页面改了自己的宽度的，显示出来的宽度等比变 |
| `quick` | 显示方的设置里指向它的快捷位：`1`、`2`，`0` = 没有 |
| `error?` | 出错停用的原因。出错的面板算关着，再打开、总开关显示面板、显示方重新连上时重试 |

方法 `PanelsCalls`(没有返回值，结果都从状态里看)：

| 方法 | 说明 |
|---|---|
| `open(id, on)` | 打开或关掉一块面板，不影响其他面板。有面板被总开关收起着时打开的这一块单独显示；显示着的已到上限时打不开(快捷位指向的面板除外)。关掉后位置和大小均保留；关着的面板按总开关显示面板时一并恢复显示 |
| `toggleAll()` | 总开关：存在隐藏的面板就全部显示；否则把打开着的非常显面板整组收起；两者均不满足时不做任何事(出错停用的面板重试)。隐藏 = 有面板被它收起着(`stowed`)，或者目录里有关着的面板(用自己的收起按钮、快捷位键、`open(id, false)` 关掉的；有没有快捷位指向它都算)。全部显示 = 恢复被收起的那一组、关着的面板都打开、出错停用的重试；打开着的多过上限时按上限规则显示：快捷位指向的面板优先占用名额，其余的只显示目录里靠前的。出错停用的面板(没被关掉、只是带着 `error` 停用着)不算隐藏，别的面板显示着时仍整组收起 |
| `summon(id?)` | 到面前：打开这块面板并按清单的 `spawn` 重新放到面前；不写 `id` = 显示着的面板都重新放。附着在头显或手柄上的面板位置不动(指定 `id` 时仍会打开) |
| `reset(id)` | 回到清单的默认值：附着在哪、抬手才显示、宽度按清单，位置回到默认(留在空间里的按清单的 `spawn` 放到面前，附着的回到那个设备上的默认位置)，锁定按清单的附着对象(在手上的锁着，别的不锁)。常显保持不变 |
| `set(id, patch)` | 改一块面板，只改给了的项(`PanelPatch`)：`pinned`、`locked`、`meters`(限制在 `minMeters` 和 `maxMeters` 之间)、`anchor`、`glance`。设为常显的面板被总开关收起着时显示出来。`anchor` 变了时位置回到新附着对象的默认位置(`world` 是放到面前)；变成 `left` / `right` 时同时启用抬手显示、锁上，宽度超过 0.3 米的缩到 0.3 米(不小于 `minMeters`)——同一次调用里给了的 `glance`、`locked`、`meters` 按给定值 |
| `lockAll(on)` | 全局锁 |
| `bindings()` | 在桌面上打开显示方的手柄按键绑定界面；未连接时不执行；显示方没有该界面(开发用的显示方)时只记一行日志 |

- 提供方按 `unknown` 收参数、自行收窄：参数不对、目录里没有这块面板的调用不做任何事。
- 预装的 SteamVR 组件和开发用的显示方用的是同一个布局状态机(`components/_shared/panels/layout.ts`)和同一份调用的收窄(`calls.ts`)，都是纯函数；SteamVR 组件在连着时把一帧里的调用合成一次，下一帧见效(见 [SteamVR 悬浮面板](steamvr.md))。附着和抬手才显示仅 SteamVR 组件实际生效；开发用的显示方仍记录到布局、出现在状态里、`set` 能改，窗口不随之变化。
- 页面里的 `ctx.panel.hide()` 即宿主代为调用 `open(这块面板的 id, false)`，调用者是 `{ component: 面板 id, where: 'panel' }`。这样收起的面板，按总开关显示面板时一并恢复显示。要读面板状态、开关别的面板的组件在清单写 `requires: { "panels": { "optional": true } }`，用 `ctx.relay.use('panels')`。

### 画布页面：ctx.canvas

画布页面是主进程组件自己开的离屏页面：宿主加载本组件包里的一个入口，把页面画出的每一帧交给开它的组件；这个组件经 `ctx.xr` 把这一页当作悬浮层的来源(`{ canvas: 入口 }`)时，帧直接交给 VR 运行时，组件的 `onFrame` 收不到。别的组件拿不到它的帧。用在要把一段 HTML 画成纹理、又不是一块面板的地方(预装的截图翻译组件用它画译文)。面板目录里没有它，显示方不显示它，用户看不到它的窗口。

`ctx.canvas.open(entry, options)` 返回页面的把手(`CanvasFeed`)：

| 参数 | 说明 |
|---|---|
| `entry` | 入口在组件包里的相对路径，各段用「/」分开、不写「.」段，如 `canvas.js`。ES 模块，默认导出 Cordis 插件，`apply` 获得 `CanvasContext`。入口不写在清单里；预装组件的 `src/canvas.ts` 由构建打成 `canvas.js` |
| `options.width`、`options.height` | 页面的宽高(CSS 像素)，64–4096 的整数 |
| `options.scale` | 纹理倍数，取值同面板清单的 `panel.scale` |
| `options.fps` | 帧率上限，1–60 的整数 |

纹理像素(宽 × 高 × scale²)不超过 4 194 304。

`CanvasFeed` 的成员同面板页面的把手(`PanelFeed`，见上一节：`onFrame`、`onDrop`、`onSize`、`onState`、`release`、`input`、`setPainting`、`setFrameRate`、`close`)，`id` 是「组件 id/入口路径」，另有：

| 成员 | 说明 |
|---|---|
| `resize(width, height)` | 改页面的宽高(CSS 像素，要求同 `options`)。和现在的不一样时纹理像素随之变化，`onSize` 得到新的；一样时不执行任何操作、`onSize` 不触发；不合格的不改，运行日志里有一行警告 |
| `repaint()` | 让页面重画一帧，返回这次请求的编号(大于 0，逐次递增)；停画时在恢复绘制后画。这一页是本组件某个悬浮层的来源时，快照里该层的 `repaint` 不小于这个编号，即表示纹理里已是核心收到请求之后页面交出的画面。请求之前画出、之后才交出的一帧同样带有这个编号，因此在页面回执内容已画好之后调用 |

- **只有开它的组件能开**：发起的组件要在用、有 `main` 入口，页面由它所在的进程开。
- **同一个入口只有一页**：再次 `open` 将连接原页面(宽高、帧率按本次给定值；纹理倍数不同、页面出过错时重建)。一个组件最多同时有 2 页，全部组件合计最多 8 页，保留期里的也算。
- **开不了时**页面状态是 `failed`，`detail` 是原因：`bad request`(入口路径或 `options` 不合格)、`not in this process`、`no such entry`(组件没在用、包里没有这个文件)、`too many pages`、`cannot open the page`。
- **停画**：`setPainting(false)` 之后页面不出帧；由停到画时宿主让页面重画一帧。页面只在画面变了时出帧。
- **等某次内容画好**：带有这次内容的帧可能在页面回执之前就已交出。让页面画好后经总线回执，收到回执时调 `repaint()`，等快照里该层的 `repaint` 不小于返回的编号，此时悬浮层上就是这次内容。悬浮层须显示或待命，否则运行时不复制页面的帧。重画的一帧因积压未交给运行时的，页面下一次出帧时才报出编号，组件自行设时限。
- **保留期**：组件停用、它的进程退出时页面留 120 秒，期间再次 `open` 将连接原页面；`close()` 是销毁。
- **重载**：组件的设置、入口文件变了时这一页重新加载，页面里的状态没了；需保留内容的组件让页面加载好时向主进程部分请求当前内容(经总线)。深色和界面语言变了只换外观，不重载。

画布页面里(`CanvasContext`)：`slot.el` 是整页的根元素(透明底，铺满页面)，`slot.prefer` 不起作用；`relay` 只有 `use(name)`，名字要在本组件清单的 `requires` 里，调用者是 `{ component: 开它的组件 id, where: 'canvas' }`；`bus` 只能收发「本组件 id/…」的频道和收核心的通知；全局服务只有 `i18n`。和自己的主进程部分经 `ctx.bus` 往来。

```js
// 主进程部分(main.js)
const feed = ctx.canvas.open('canvas.js', { width: 640, height: 360, scale: 1, fps: 10 });
feed.onFrame(frame => { /* frame.handle 是共享纹理的 NT 句柄：使用后自行关闭句柄并调用 feed.release(frame.seq) */ });
feed.onState((state, detail) => { if (state === 'failed') ctx.log(`canvas page failed: ${detail}`, 'error'); });
ctx.bus.on('my.component/ready', () => ctx.bus.send('my.component/content', { text: 'hello' }));

// 画布页面里的入口(canvas.js)
export default {
  name: 'my.component',
  apply(ctx) {
    ctx.effect(() => ctx.slot.mount(el => {
      const off = ctx.bus.on('my.component/content', data => { el.textContent = String(data?.text ?? ''); });
      ctx.bus.send('my.component/ready');
      return off;
    }));
  },
};
```

类型是 `CanvasHostService`、`CanvasOptions`、`CanvasFeed`、`CanvasContext`。消息和宿主一侧的规则见 [组件进程](component-process.md#画布页面)，页面宿主见 [面板页面](panel-page.md#画布页面)。

### VR 运行时：ctx.xr

VR 运行时在核心里(主进程的一个工作线程)：连 SteamVR、跑每帧循环、合成悬浮层、读手柄动作。主进程组件经 `ctx.xr` 使用它：运行时每帧把快照写给取用了的组件，组件写期望状态(有哪些悬浮层、激活哪些动作集)和一次性指令，**最早下一帧生效**。坐标是右手系、Y 朝上、单位米，矩阵是行主序 3×4(12 个数，同 OpenVR 的 `HmdMatrix34_t`)。类型在 `src/shared/public/xr.ts`(`XrService`、`XrHandle`、`XrFrame`、`XrLayer`…)。

`ctx.xr.acquire(options?)` 取用，返回把手(`XrHandle`)。有组件取用时运行时才探测和连接 SteamVR，全部放掉 2 秒后还没人取用时断开。一个组件同时只有一个把手，再 `acquire` 时放掉之前的；组件卸载时自动放掉。

| `options` | 说明 |
|---|---|
| `spaces` | 快照里给哪几个空间的姿态：`standing` 站立空间(随游戏世界移动)、`raw` 驱动的原始空间、`anchored` 锚定空间(固定在真实房间里，别的程序挪动游玩空间时不动)。默认 `['standing']`，不认识的空间抛出 |
| `frames` | 每帧都要快照(默认 `true`)。为 `false` 时只在有事件和结果时醒来，醒来时读到最新的一帧 |
| `eyes` | 要眼睛图像(默认 `false`)。只是许可：为真时 `eye()` 才读得到图像，取用时不为它预留内存；每张图读回时各用一段和它一样大的共享内存，一张图的像素(区域宽 × 高 × 4)最多 128 MB。两只眼共用一张镜像纹理的头显上读不到 |

把手：

| 成员 | 说明 |
|---|---|
| `session` | `off` 没连 SteamVR / `tracking` 连着(取自最近的一帧；还没有、收到 `disconnected` 之后到下一帧之前、运行时停着、取用结束了时是 `off`) |
| `frame` | 最近的一帧(`XrFrame`)，还没有时为 `null` |
| `onFrame(fn)`、`onEvent(fn)` | 每帧、每个事件回调，返回取消函数。帧里有帧序号、时间(运行时取姿态时的墙上时间，毫秒，`performance.timeOrigin + performance.now()`，各进程之间可比)、刷新率、头显型号、系统菜单开着没有、各空间里头显和两只手的姿态、两只手柄的设备序号和指尖变换、本组件动作在两只手上的读数、本组件各悬浮层(`XrLayerState`)的纹理大小 `width` / `height`(页面的帧复制进纹理之后才有，之前为 0)、实际宽度 `span`(米)、显示着没有 `shown`、纹理里的画面属于哪次重画请求(`repaint`，见 [画布页面](#画布页面ctxcanvas)；没有请求过时为 0)。事件：`connected`、`disconnected`、`universe`(头显的追踪空间编号换成了另一个；连上后第一次报出编号时不发)、`standingReset`(重新居中)、`roomSetup`(房间设置写进了配置)、`overflow`(事件丢了一些，组件按需重新同步) |
| `setLayers(layers)` | 本组件的全部悬浮层(整份覆盖)。每层：`key`(本组件里的键，不重复)、`name`(给人看的名字，可不写)、`source`(`{ panel }` 面板页面、`{ canvas }` 本组件的画布页面、`{ image }` 本组件上传的图像)、`bounds`(只显示纹理里的一块，0–1)、`place`(所选空间里的绝对位置，或相对 `head` / `left` / `right` 由运行时每帧贴在设备上；`null` = 还没放)、`meters`(宽度，0–100 米)、`fullWidth`、`sort`、`shown`、`standby`、`everyFrame`、`backside`(是否显示 SteamVR 原生背板，默认关闭)。最多 64 层 |
| `setActionSets(sets)` | 激活的动作集(整份覆盖)：`name` 是完整路径，`block` = 挡住游戏。最多 16 个 |
| `image(name, width, height, rgba)` | 上传或更换一张图像(宽高 1–256，不预乘透明度)，悬浮层用 `{ image: name }` 引用。按名字覆盖，一个组件最多 64 个名字，超了抛出 `TypeError` |
| `pulse(hand, action, seconds, strength)` | 用振动动作让一只手的手柄振动(时长最多 10 秒，强度 0–1) |
| `hit(layer, source, dir, space)` | SteamVR 对本组件的一个悬浮层求交，得到 `{ u, v, point }`，没打中为 `null`。运行时在下一帧核对完悬浮层之后求交，结果随那一帧之后的事件回来，每帧都问的组件用的是晚一两帧的结果 |
| `bindings(set)` | 在桌面上打开手柄按键绑定界面，初始显示动作集 `set` |
| `room()`、`preview(room)`、`commit()`、`revert()` | 游玩空间：读工作副本(站立空间的原点和安全边界，都在原始空间里)、改工作副本并立即生效(不写配置)、写进配置、还原并收起预览。`preview` 的 `bounds` 为空时现有的安全边界留在真实房间里(按新旧原点重新换算)；原点要是刚体变换，否则不做并记一行 warn。组件放掉、进程退出、断开时还在预览的，运行时还原 |
| `eye(eye, box, space)` | 读回一只眼睛(0 左、1 右)图像里的一块(像素，左上含、右下不含)，得到 RGBA 像素、整只眼的宽高、视锥、眼睛相对头显的变换、取图这一帧头显在 `space` 里的姿态；没要 `eyes`、取不到时为 `null` |
| `release()` | 放掉；之后的调用不做什么，等结果的回空 |

- **等结果的调用**(`hit`、`room`、`commit`、`eye`)最多等 5 秒，到时回空；收到 `overflow`(事件丢了，结果可能也在其中)时等着的都回空。
- **断开期间**写的期望状态在连上后生效；断开时运行时写一份 `session: 'off'` 的快照，并发 `disconnected`。
- **组件进程停顿**(电脑睡眠后唤醒、进程无响应，5 秒没有向运行时报到)：停顿期间运行时隐去该组件的悬浮层、不激活它的动作集、不给它写连着时的快照，进程恢复运行后按最新的期望状态重建。把手、期望状态、预览着的游玩空间均保持不变，没有事件，组件不必处理；恢复运行后不到一秒内没有新的快照(运行时每 250 毫秒查看一次心跳)，之后的第一份带重建的各层和实际的动作读数。
- **运行时停了又起来**：把手在组件放掉之前一直有效。运行时的线程意外退出(5 秒后自动重起)、一分钟里退出 3 次而停下(等状态栏里点重启)期间，组件一侧交给组件一份 `session: 'off'` 的快照并发 `disconnected`(最近一帧本来就没连着时不发)，等着结果的回空(`null` / `false`)，不等结果的指令丢掉，期望状态照常收下。运行时再起来时宿主用同样的选项重新取用，组件一侧换用新的段，期望状态和上传过的图像自动重写一次，之后照常有帧和 `connected`；组件不用另外处理。运行时停着时 `acquire` 照样返回把手(`session` 为 `off`)，重启后生效。和运行时之间的通道读不了时同样处理：`session` 变成 `off` 并发 `disconnected`，宿主过 1 秒(接连读不了时逐次加长)用同样的选项重新取用；一分钟里读不了 3 次时不再取用，记一行 error，`session` 一直为 `off`，组件要用时再 `acquire`。
- **取用结束**：选项不合格时 `acquire` 抛出 `TypeError`；取用不成(进程打不开、建不了段)时这次取用结束了：运行日志里记一行 warn，等着结果的回空，`session` 一直是 `off`，之后没有新的帧，组件要用时自己再 `acquire`。
- **不合格的期望状态和指令**(键重复、宽度不对、矩阵里有非有限数、图像大小和像素数对不上…)在调用时抛出 `TypeError`(返回 Promise 的拒绝)，按运行时的同一套规则判断，已写的期望状态保持不变。
- **指令队列满了**(1 MB)时这一条丢掉，等结果的回空，运行日志里记一行 warn。图像也走指令队列，写不下的不丢，留到下一次醒来再写。
- **动作和默认绑定**不经 `ctx.xr`：组件包里的 `vr/actions.json` 和 `vr/bindings_<手柄种类>.json`(OpenVR 的格式)由运行时读取，和别的组件的合在应用身份 `yanuo.foxpanel` 下。动作集的名字只有一级(`/actions/<名字>`，字母、数字、`_`、`-`)，按本组件起名，不和别的组件重名：和排在前面的组件的动作集重名时(不分大小写)，本组件的动作和绑定整份不收，运行日志里记一行 warn。动作写在自己的动作集下(`<动作集>/in/<名字>`、`<动作集>/out/<名字>`)。快照的 `actions` 里是本组件声明的动作(完整路径) → 两只手上的读数。
- 回调里拿到的帧和事件是普通对象，可以留着；`eye` 的像素是新分配的 `Uint8Array`。

期望状态只在变了时写：每次写都要编码一遍，不必在 `onFrame` 里每帧写同样的一份。

```js
const vr = ctx.xr.acquire({ spaces: ['standing'] });
vr.setActionSets([{ name: '/actions/my_tool', block: false }]);
const hello = shown => [{ key: 'hello', source: { canvas: 'canvas.js' }, place: { device: 'head', mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -1] }, meters: 0.5, shown }];
let shown = false;
vr.onFrame(frame => {
  const tracked = frame.poses.standing?.head.valid === true;
  if (tracked === shown) return;
  shown = tracked;
  vr.setLayers(hello(shown));   // 头显追踪状态变了才写
});
vr.onEvent(e => { if (e.kind === 'disconnected') ctx.log('SteamVR disconnected'); });
```

通道和组件进程一侧的规则见 [组件进程](component-process.md#vr-运行时的通道)。

### 虚拟麦克风：ctx.virtualMic

虚拟麦克风在核心里：把声音送进系统里的一支虚拟麦克风，VRChat、Discord 这类程序把麦克风选成它即可录到。只有主进程组件有，不用写进 `inject`，清单里也不用声明。声音按片段送：`begin` 开始一段，`audio` 一块块送采样，`end` 表示送完了，`cancel` 表示不要了。同一个组件的各段按 `begin` 的先后接着放，不同组件的声音混在一起。类型是 `VirtualMicService`、`VirtualMicState`。

| 成员 | 说明 |
|---|---|
| `state` | 最新的状态(`VirtualMicState`)；核心告诉之前为 `null` |
| `watch(fn)` | 状态变了回调(登记时不调)，返回取消函数，组件卸载时自动取消 |
| `begin(clip, mic)` | 开始一段，送进编号是 `mic` 的那支。得到 `Promise<boolean>`：核心收下了为 `true`；编号还在用(取消了还在淡出的也算)、那支不能用、参数不合格、排满了为 `false` |
| `audio(clip, pcm)` | 这一段的下一块采样(`Uint8Array`) |
| `end(clip)` | 这一段送完了，放完为止 |
| `cancel(clip)` | 这一段不要了：还没放的丢掉，正在放的淡出；之后送来的采样丢掉，不记日志 |

状态 `state.mics` 是系统里有设备的几支麦克风，按编号排，一支都没有时是空数组：

| 字段 | 内容 |
|---|---|
| `index` | 编号(0 起)，`begin` 的 `mic` 用它 |
| `name` | 录音设备显示的名字，别的程序按它选这支麦克风 |
| `ready` | 能送声音：驱动在运行，声音缓冲接上了 |
| `capturing` | 有程序在录这支麦克风；驱动不提供这一项时为 `null` |

- **只有 `ready` 为真的那几支能送声音**，别的 `begin` 得到 `false`。所用的驱动是 VB-CABLE，只有编号 0 一支。
- **`begin` 得到 `true` 表示核心收下了这一段**，不表示有程序录到了它。
- **`capturing`**：是布尔值时，没有程序在录那支麦克风，送来的声音丢掉，不留到以后。为 `null` 时驱动不提供这一项，声音一直送进麦克风。VB-CABLE 下一直是 `null`。
- **采样**是 48 kHz 单声道 16 位 PCM(小端)。一块的字节数是偶数，不超过 48000 字节(0.5 秒)；不合格的一块丢掉。
- **`clip`** 是组件自己定的编号，安全正整数。一段放完(或取消后淡出完)之前这个编号不能再 `begin`。
- **时间**：从静音开始放时核心约 70 毫秒后把声音写进麦克风，留出的余量让边产生边送、按实时送到的采样也能连续；核心最多领先麦克风 250 毫秒往里写，送得更快的采样排着等。`cancel` 之后核心约 30 毫秒内淡出(淡出 5 毫秒)。驱动自己的缓冲另算，别的程序录到的时刻更晚(VB-CABLE 下从送出到录到约 0.26 秒)。
- **一段还没送完、排着的采样放完了**：末尾淡出，后面的采样到了再淡入接着放；这样停着超过 30 秒，这一段按送完处理。
- **上限**：一个组件最多同时有 256 段、排 2 分钟还没写出的采样。超出的 `begin` 得到 `false`，超出的那一块丢掉。
- **被拒绝的调用**在运行日志里记一行警告，来源是本组件，同一个原因 10 秒内只记一行。
- **组件卸载、重新加载或进程退出时**，它排着的声音全部丢掉，正在放的淡出；卸载之后 `begin` 得到 `false`，别的调用不做什么。重新加载的那一份的编号和之前那一份的不冲突。

```js
const mic = ctx.virtualMic;
let clip = 0;

// samples：48 kHz 单声道的 Int16Array
async function play(samples) {
  if (!mic.state?.mics.some(m => m.index === 0 && m.ready)) return ctx.log('virtual microphone is not ready', 'warn');
  const id = ++clip;
  if (!await mic.begin(id, 0)) return;
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  for (let at = 0; at < bytes.length; at += 48000) mic.audio(id, bytes.subarray(at, at + 48000));
  mic.end(id);
}

ctx.effect(() => mic.watch(state => ctx.log(`virtual microphones: ${state.mics.filter(m => m.ready).length} ready`)));
```

核心一侧的结构、驱动和安装见 [虚拟麦克风](virtual-mic.md)，消息见 [组件进程](component-process.md#虚拟麦克风)。

### ctx.exposed

清单 `requires` 的服务交出的设置：`{ 服务名: { 设置键: 值 } }`，只读，值按 `unknown` 收窄。只有主进程组件有，见「读别的组件交出的设置」。

### ctx.appDir

程序目录的绝对路径(随程序带的 `vendor/` 在这里)。

### ctx.dataDir

数据文件夹的绝对路径(`%APPDATA%\FoxPanel`)。

### ctx.log(text, level?)

写进运行日志(主窗口「日志」页和组件详情里能看到；日志组件开着时写进它设置的目录)，来源是组件 id。页面组件和主进程组件都有；面板页面、画布页面和媒体页面里宿主仅接受本页所加载组件写入的行。`level` 是 `info`(默认)、`warn`、`error`。预装组件的写法是英文小写短句，比如 `sent: 你好`、`translated 4 chars to Japanese`。

## 两边都有

### ctx.id

本组件的 id(清单的 `id`)。页面组件、主进程组件、主窗口组件都有。

### ctx.storage

组件自己的数据，键值都是 JSON，存在 `%APPDATA%\FoxPanel\component-data\<id>.json`，存成 JSON 后最多 1024 × 1024 个字符(UTF-16 码元)，卸载组件时删除。主窗口、面板页面、画布页面、媒体页面和组件进程里都有，同一个组件读写的是同一份。面板页面、画布页面和媒体页面里宿主只放行这一页加载的组件的读写，无法读取或修改其他组件的数据。

```js
await ctx.storage.set('phrases', ['你好', '晚安']);
const list = await ctx.storage.get('phrases');   // 没有时为 null
await ctx.storage.delete('phrases');
```

### ctx.bus

页面(面板页面、画布页面、媒体页面、主窗口)和主进程组件之间发消息，经宿主转发(含发送方所在的页面或进程里的监听)。频道名写成「组件id/名字」，用在同一个组件的几部分之间：

- 面板页面、画布页面和媒体页面里，发的频道、监听的频道都必须以这一页加载的某个组件 id 加 `/` 开头：发别的频道宿主不予转发，监听别的组件的频道无法接收，各记一行警告日志。`core/` 的频道能监听。
- 宿主只把页面里有监听的频道送到这一页(监听时自动登记，每页最多 256 个频道)。
- 页面发的一条消息：频道名最长 200 个字符；数据是普通数据(普通对象、数组、基本类型、二进制缓冲)，存成 JSON 不超过 256 KB(二进制按字节数算)。不合格的不转发。
- 主窗口组件和主进程组件发的、收的都不限。

```js
ctx.bus.on('me.hello/ping', data => { … });   // 返回取消函数；组件卸载时自动取消
ctx.bus.send('me.hello/ping', { n: 1 });
```

`core/` 开头的频道是核心发的通知，组件只监听、不应向其发送(页面发送的消息无法投递)：

| 频道 | 数据 | 说明 |
|---|---|---|
| `core/component-removed` | 组件 id | 一个组件卸载完成(它的设置、secret、`ctx.storage` 数据已删)；替别的组件存了数据的组件在这时清理 |

### ctx.state

组件自己的状态：主进程部分写，同一个组件在主窗口和面板页面里的部分读。用来把主进程部分的进度、设备、模型文件这类情况交给自己的界面，不用再在总线上拼「推状态 + 要一次」。

- 主进程组件(`MainContext`)：`ctx.state.set(value)` 发布整份状态。`value` 是普通数据(同总线消息)，存成 JSON 不超过 256 KB，超过的或不是普通数据的丢弃并记一行警告。宿主记着最新的一份；和 `ctx.bus` 发的消息按发出的先后送达，不合并、不节流。要分开的几样放进同一个对象的不同字段。
- 主窗口组件(`WindowContext`)和面板页面里的组件(`PageContext`)：`ctx.state.value` 是 Vue 的 `ShallowRef<unknown>`，值是本组件主进程部分最新发布的那份；没发布过、主进程部分不在(没加载、卸载了、组件进程退出了)时为 `null`。页面晚于主进程部分加载时，加载时就拿到当前的一份。值没经过收窄，自己收窄；主进程部分重载时会先变成 `null` 再变成新的一份，不想让界面闪一下时，收窄失败或为 `null` 时保留上一份。
- 只给本组件：面板页面里只有加载了这个组件的那几页读得到；媒体页面、画布页面里没有 `ctx.state`，用 `ctx.bus`。这不是权限隔离(主窗口里的组件同在一页，主窗口收得到全部总线消息)。
- 页面发给主进程部分的操作(下载、删除、试听等)照旧走 `ctx.bus`。

```js
// 主进程部分
ctx.state.set({ downloading: 0.4, models: ['small'] });
// 主窗口里
const view = computed(() => readMyState(ctx.state.value.value));
```

### 事件

键盘面板的页面里输入法组件的页面部分发的事件(主进程组件用 `ctx.relay.use('keyboard').watch`)：

| 事件 | 说明 |
|---|---|
| `kb/change` | 输入状态变了，参数是 `ctx.kb.state` |
| `kb/page` | 候选翻页，参数 `-1` / `1` |

```js
ctx.on('kb/change', state => { … });
```

## 输入状态

远程服务 `keyboard` 的状态(`KeyboardState`)，页面里是 `ctx.kb.state`：

| 字段 | 说明 |
|---|---|
| `status` | 当前语言和模式的输入引擎能否使用(`KeyboardStatus`)：`deploying` 是 rime 正在部署词库，完成后可用；`ready` 是能用；`failed` 是 rime 无法使用，切换到不用 rime 的语言或模式后仍可输入。直接打字母的模式、韩文、外接输入引擎的语言始终为 `ready` |
| `text` `caret` `selStart` `selEnd` | 输入框文字、光标、选区(UTF-16 位置) |
| `composition` `compositionCaret` | 没上屏的输入串和其中的光标 |
| `compositionFixed` | 输入串开头到读法已固定的音节为止的长度(UTF-16)；没有已固定的音节时为 0 |
| `spellings` `spelling` | 输入串里第一个读法未固定的音节可选的读法(九宫格拼音按 6、4 时是 `['ni', 'mi']`)，和输入串正在使用的是其中第几个(均不是时为 `null`)；当前语言不给出时为空数组 |
| `candidates` | 候选 `{ index, text }[]`；`index` 是选它时交回去的标识 |
| `candidatesNext` | 候选没给全时，往后续取(`candidateSlice`)传的位置；`null` 是给全了。状态里的候选是开头一段，rime 的语言最多 200 个 |
| `predictions` | 联想词 `string[]`：光标前的文字之后常接的词，按常用程度排列。只在刚上屏、不在输入中时有(当前模式写了 `predict`、键盘设置 `predict` 开着)，下一次操作时清除；与 `candidates` 分开，不算未完成的输入 |
| `lang` `packs` | 当前语言 id、开着的语言(按顺序；语言组件的在前，外接输入引擎的在后)。语言的 `engine` 是 `rime`、`hangul` 或 `external`，`external` 的没有 `schema`、`enter`、`latin` |
| `pack` `mode` | 当前语言、它当前的模式。模式的 `key` 是模式键上的字，写法同名字，用 `ctx.i18n.text` 取；`lang` 是输入的文字的语言(BCP 47)，用来选字体。两项都有值，清单里没写时由输入法组件补全 |
| `dictating` `dictation` `canDictate` | 语音输入中、语音输入的半句、语音输入是否可用(远程服务 `dictation` 有生效的提供方并且它发布了状态) |
| `dictationRun` | 这一次语音输入 `{ hold, said, waiting }`(`DictationRun`)，没有时是 `null`：`hold` 是否由按住按键开始，`said` 是这一次已说完、已插入输入框的文字，`waiting` 是已停止收音、在等余下的结果。提供方的状态里 `waits` 为 `true` 时保留到它调 `dictationSettled`，否则停止即为 `null` |
| `idleKey` | 输入框空着时最近一次按下的退格或方向键 `{ seq, key, repeat }`(`IdleKeyNotice`)，一次都没按过是 `null`；用法见[输入框空着时的按键](#输入框空着时的按键) |
| `outputs` | 装着的发送目标(清单 `provides` 里有 `output` 的组件) `{ id, name, on }[]`，`on` 是组件的开关；和它登记没登记无关 |
| `settings` | 键盘设置(正在输入、自动送出、PIN、联想词、选中的语言、各语言的模式；没选过语言时 `settings.lang` 是空串，当前语言读 `lang`)。深色不在这里：页面里读 `ctx.panel.dark`；键盘面板的宽度由显示方管理 |
| `uiLang` | 界面语言(页面组件的文案用 `ctx.i18n.locale`) |

## 操作

页面里 `ctx.kb.act(action)`、主进程里 `ctx.relay.use('keyboard').tell('act', action)` 的 `action`(`KeyboardAction`)：

| kind | 字段 | 说明 |
|---|---|---|
| `key` | `code`, `shift`, `repeat?` | 按一个键(键位同 `KeyboardEvent.code`)，交给当前语言处理。`repeat` 为真 = 按住连发的，由发按键的组件标明：自己画键、自己做连发的组件在第一次按下时不写，之后连发的每一次写 `repeat: true`。未写时视为新的按下，见[输入框空着时的按键](#输入框空着时的按键) |
| `text` | `text` | 直接插入文字 |
| `select` | `index` | 选候选 |
| `spell` | `index` | 选用状态里 `spellings` 的第几个读法：该音节固定为此读法，候选只保留读音相符的；序号不在其中、当前语言不给读法时没有变化 |
| `predict` | `text` | 选联想词：`text` 插入输入框，并按新的文字再给一组联想词；不在状态的 `predictions` 里的不处理 |
| `caret` | `position` | 放光标 |
| `range` | `start`, `end` | 选中一段 |
| `paste` / `copy` / `clear` | | 粘贴、复制、清空输入框 |
| `hidden` | | 键盘面板收起了(页面里的 `kb` 服务自己发)：当前语言的输入引擎释放所占资源 |
| `send` | | 发送给各发送目标 |
| `dictate` | | 开 / 关语音输入 |
| `dictateHold` | `on` | 按住说话：`on` 为真是按下，不在语音输入中时开始；为假是松开，结束由按住开始的那一次(语音输入按钮开始的不受影响) |
| `clearOutputs` | | 清除各发送目标显示的内容 |
| `output` | `id`, `on` | 开关一个发送目标的组件；`id` 不是装着的发送目标时不处理 |
| `lang` | `lang`, `mode?` | 切换语言(和模式) |
| `settings` | `patch` | 改键盘设置 |

格式不对的操作(`kind` 不认识、字段类型不对)被输入法组件丢弃；`settings` 的补丁里格式不对的项被忽略。

### 输入框空着时的按键

输入框空着(没有文字、没有在拼的输入串、没有语音输入中的字)时按退格或方向键，对输入框不产生作用。输入法组件把最近一次这样的按键写在键盘状态的 `idleKey` 里：`{ seq, key, repeat }`(`IdleKeyNotice`)，`key` 是 `Backspace`、`ArrowLeft`、`ArrowRight`、`ArrowUp`、`ArrowDown` 之一，`repeat` 为真 = 按住连发的，`seq` 每按一次加 1(从 1 起)，一次都没按过时整栏是 `null`。从有字按住删到空的那一次不算，松开再按才算；这一点依据按键操作的 `repeat` 判断，自己做连发的组件没有标明时，删到空之后的每一次连发都算新的按下。

别的组件订阅远程服务 `keyboard` 的状态(清单写 `requires: { "keyboard": { "optional": true } }`)，`idleKey.seq` 变了就在自身一侧删除、移动。记录已使用的最后序号；首次收到的状态(订阅时已有的，或状态从 `null` 回来后的第一份)仅记录序号、不予处理：

```js
const kb = ctx.relay.use('keyboard');
let seen = kb.state !== null;             // 看到过状态
let last = kb.state?.idleKey?.seq ?? 0;   // 用过的最后一个序号
kb.watch(state => {
  const idle = state?.idleKey ?? null;
  const fresh = seen && idle !== null && idle.seq !== last;
  seen = state !== null;
  last = idle?.seq ?? 0;
  if (fresh) press(idle.key, idle.repeat);   // 在本组件中执行删除、移动
});
```

状态每次发布都回调，同一个序号会看到多次，按序号去重。输入法组件的进程重启后序号从 1 起，状态先变成 `null`，上述写法将重新计数。

## 例子

一个把发送内容记下来的发送目标(主进程；清单 `main` 入口、`provides: { "output": {} }`)：

```js
export default {
  name: 'me.history',
  apply(ctx) {
    const serving = ctx.relay.serve('output', {
      async send(caller, p) {
        if (caller.where !== 'process') return;           // 仅接受主进程组件的调用
        if (typeof p?.text !== 'string' || !p.text) return;
        const list = (await ctx.storage.get('lines')) ?? [];
        await ctx.storage.set('lines', [p.text, ...list].slice(0, 100));
        ctx.bus.send('me.history/changed');
      },
    });
    serving.publish({ live: false, typing: false, clear: false });
  },
};
```

同一个组件的页面部分(做成侧栏页时)：

```js
export default {
  name: 'me.history',
  apply(ctx) {
    ctx.effect(() => ctx.slot.mount(el => {
      const list = document.createElement('ol');
      list.className = 'card';
      el.append(list);
      const draw = async () => {
        const lines = (await ctx.storage.get('lines')) ?? [];
        list.replaceChildren(...lines.map(t => Object.assign(document.createElement('li'), { textContent: t })));
      };
      void draw();
      return ctx.bus.on('me.history/changed', draw);
    }));
  },
};
```
