# 写一个组件

组件是一个文件夹：一个 `component.json` 清单，加上它需要的文件。下面从零做四个，分别是数据组件、一块面板、面板里的部件、主进程组件。完整的格式见 [components.md](components.md)，服务和事件见 [sdk.md](sdk.md)，可供参考修改的示例位于 [`examples/`](../examples)。

## 开发环境

1. 新建一个文件夹，比如 `D:\my-components\hello`。
2. 主窗口 → 设置 → 常规，打开「开发者模式」；再到 组件 页，点「安装组件」→「从文件夹加载」，选这个文件夹。
3. 之后改文件夹里的文件，大约 0.3 秒后自动生效，不用重新安装：
   - 清单、布局 JSON 改了：使用它的面板重新加载。
   - 面板的入口(`panel.page`)、部件和服务的页面入口(`page`)、皮肤 css 保存了：用到它的那块面板(`media` 入口保存了是媒体页面)自己重载。入口 `import` 的别的文件、图标保存后不触发，再保存一次入口文件。
   - 主进程入口文件(`main`)改了：这个组件在组件进程里重新加载。
   - 主窗口入口(`window`)改了：主窗口不会自己重载，在主窗口里按 `Ctrl+R`，或把组件关掉再打开。
4. 组件详情里有「开发中，从文件夹加载」的提示；移除时仅取消登记，不删除文件夹。

用安装版就能写组件。用源码版(`npm start`，环境要求见 [贡献指南](../.github/CONTRIBUTING.md#开发环境))时：它和安装版用同一个数据文件夹(`%APPDATA%\FoxPanel`)，同时只能开一个；如需与日常使用的数据分开，用 `npm start -- --user-data-dir=<文件夹>` 另指定一个数据文件夹。

### 不用 SteamVR 调试面板

用源码版带环境变量 `FOXPANEL_PANELS=1` 启动(值要是 `1`；打包后的程序不看这个变量)：程序加载开发用的显示方(`dev/display-desktop/`)，每块显示着的面板是一个普通窗口。面板窗口没有菜单和打开 DevTools 的快捷键，要用 DevTools 看报错时带调试端口启动：`npm start -- --remote-debugging-port=9222`，在 Chrome 或 Edge 里打开 `chrome://inspect`，在「Configure」里加上 `localhost:9222`，列表里点该面板页面(地址是 `fox://<面板 id>.panel/panel.html`)的「inspect」。

| 终端 | 命令 |
|---|---|
| PowerShell | `$env:FOXPANEL_PANELS='1'; npm start` |
| cmd | `set FOXPANEL_PANELS=1&& npm start` |
| Git Bash | `FOXPANEL_PANELS=1 npm start` |

PowerShell 和 cmd 里设的变量在这个终端里一直有效：进入 VR 前关闭此终端，或清掉变量(PowerShell `Remove-Item Env:FOXPANEL_PANELS`，cmd `set FOXPANEL_PANELS=`)。文档里别的环境变量(`FOXPANEL_VR_SIM`、`FOXPANEL_RECORD_CALLS`、`FOXPANEL_NPM`)设置方式相同。应用设置里开着「以管理员身份运行」时，在以管理员身份打开的终端里启动：在普通终端里启动时，程序会以管理员身份重新启动，终端里设的变量不会带过去。

- 它只在这次运行里加载，对 `panels` 直接生效、不看选用记录，是生效的显示方(SteamVR 组件处于待命状态：不连 SteamVR、不显示面板)；不出现在组件页、市场、依赖管理里，安装包不带。它同样依据此信号工作：登记没生效时一个窗口都不开、状态视为未连接。
- 面板进目录就打开(和 SteamVR 组件用的是同一个布局状态机，没有总开关收起着的初始状态)，因此开发中的面板加载后即出现窗口。声明了 `panel.pieces` 的手柄输入面板除外：它只在 SteamVR 组件的手柄输入期间显示，在这里没有窗口。收起一块面板是隐藏它的窗口；清单没写 `keep` 的隐藏满 60 秒关掉页面，再打开时重新加载。关掉窗口等于收起这块面板。收起的面板在别的面板调 `toggleAll` 时一并恢复显示，和 VR 里按总开关键一样。
- 它提供完整的远程服务 `panels`(`open`、`toggleAll`、`summon`、`reset`、`set`、`lockAll`)：清单的 `requires` 里写了 `panels` 的面板能在这里把开关别的面板、常显、锁、改宽度、换附着对象均可测试。宽度、锁、位置、附着在哪、抬手才显示在窗口上没有效果，仍记录到布局中、进状态；`bindings` 没有对应的界面，只记一行日志。布局只在内存里，不存盘。页面出错一次这块面板就出错停用(SteamVR 组件是 10 秒里 3 次)。
- 同时显示的上限和两个快捷位是它的设置(`limit`、`quick1`、`quick2`)，它不显示在组件页中，如需修改请写入数据文件夹 `config.json` 的 `settings.components.config["yanuo.display-desktop"]`。显示方的选项(`options`)是固定值，只出现在状态里。
- 窗口方式和 VR 里不一样的地方：

| | 普通窗口 | VR 里 |
|---|---|---|
| 指点 | 真鼠标：有悬停、滚轮、右键、双击 | 只有指着移动、扣扳机(左键按下 / 松开)、按住拖；没有悬停不动的状态、没有右键 |
| 键盘 | 实体键盘能往有焦点的输入框打字；清单 `focusable` 为 `false` 的面板(预装的键盘面板)不取得焦点，实体键盘打不进去 | 没有键盘焦点 |
| 窗口 | 带标题栏，能挪动，关掉窗口等于收起面板；清单 `focusable` 为 `false` 的面板始终在别的窗口上面，没有最小化按钮 | 位置由显示方决定 |
| 原生弹出层 | 下拉框、右键菜单照常显示 | 不显示(离屏页面只交页面本身那一层)，用弹层画 |
| 透明 | 页面底下垫棋盘格(`html.fox-preview`)，可分辨透明区域 | 透明区域保持透明 |
| 大小 | 窗口里是页面像素(`ctx.panel.preview` 为真) | 纹理像素 = 页面像素 × `scale`，贴成 `meters` 米宽 |
| 画不画 | 窗口隐藏时 `ctx.panel.visible` 为假 | 显示方停画时为假 |
| 后台节流 | 窗口隐藏、最小化或被别的窗口完全遮住时，页面按浏览器的规则降低计时器频率、暂停渲染；被遮住和最小化时 `ctx.panel.visible` 不变 | 显示方停画时降低计时器频率，画着时不节流 |

在 VR 中查看：不带这个变量启动，开着 SteamVR，按手柄上的总开关键(默认右手 B 双击)显示出面板(见 [SteamVR 悬浮面板](steamvr.md))。带着这个变量启动时 SteamVR 组件处于待命状态，不连 SteamVR，头显里没有面板。

不戴头显看离屏渲染、手柄指点的完整流程：用模拟模式(`FOXPANEL_VR_SIM=<脚本.json>`，见 [SteamVR 悬浮面板](steamvr.md#模拟模式))，脚本给头和手的姿态、按键，由 VR 运行时跑，跑完每个悬浮层存一张 PNG 和它的位置、显示和隐藏的时间；指点事件在页面一侧看。

调试：

- 组件的 `ctx.log()`、加载出错都写进运行日志：主窗口的「日志」页和组件详情的「运行日志」一节里能看到(源码版同时打印在启动它的终端里)。主进程代码加载出错时，组件详情里还有「组件加载失败」的提示。
- 清单写错、`sdk` 不含当前程序版本时，组件列在组件页左栏最上面的「不能使用」里，并写明原因。
- 面板的页面加载失败或它的进程崩了，原因显示在组件页这个组件上；插件所依赖的服务始终不可用时，5 秒后运行日志里有一行 `waiting for service: <服务名>`。

使用 TypeScript 时安装类型包：`npm i -D @konkon-lab/foxpanel-sdk cordis@4.0.0-rc.12`(写主窗口组件再加 `vue`)；也可以用源码 `npm run build:sdk` 生成的 `release/sdk/`，见 [SDK](sdk.md#类型)。也可使用纯 JS，例子里的 `panel-clock`、`output-discord` 即是如此。

## 一、数据组件：一套皮肤

```
hello-skin/
├─ component.json
└─ skin.css
```

```json
{
  "id": "me.hello-skin",
  "name": "Hello 皮肤",
  "version": "1.0.0",
  "author": "me",
  "license": "MIT",
  "sdk": "^0.5.0-beta.1",
  "skin": "skin.css"
}
```

```css
.fox-theme { --panel: #eef6ff; --key: #dbeafe; --accent: #2563eb; }
.fox-theme.dark { --panel: #0b1220; --key: #1e293b; --accent: #60a5fa; }
```

清单里没有类别字段：写了 `skin` 的组件就是皮肤(组件的形式由清单中的字段决定，见 [组件格式](components.md#形式))。加载后在组件页打开它的详情，点「选用」。键盘布局(清单写 `slot`、`data` 和 `renderer`，数据是 `layout.json`)、语言(清单写 `contributes`，带 rime 方案)同样无需编写代码，格式见 components.md。

## 二、写一块面板

清单里写 `panel` 字段就提供一块面板：一页网页，由核心离屏渲染，由显示方贴进 VR。入口是 ES 模块，默认导出一个 [Cordis](https://github.com/cordiverse/cordis) 插件，它是面板的根组件，铺满整页。完整的例子在 [`examples/panel-clock/`](../examples/panel-clock)(时钟：带设置、收起按钮、按界面语言写日期)，下面是它的骨架；附着在手上的小面板见 [`examples/panel-wrist/`](../examples/panel-wrist)(手腕时钟)。

```
clock/
├─ component.json
├─ panel.js
└─ icon.svg
```

```json
{
  "id": "me.clock",
  "name": { "zh-Hans": "时钟", "en": "Clock" },
  "version": "1.0.0",
  "author": "me",
  "license": "MIT",
  "sdk": "^0.5.0-beta.1",
  "icon": "icon.svg",
  "panel": { "page": "panel.js", "width": 480, "height": 200, "meters": 0.3 }
}
```

```js
// panel.js
import { watchEffect } from 'vue';

export default {
  name: 'me.clock',
  inject: ['i18n'],
  apply(ctx) {
    ctx.effect(() => ctx.slot.mount(el => {
      const card = document.createElement('div');
      card.className = 'card';
      card.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;font-size:64px';
      el.append(card);
      const draw = () => {
        card.textContent = new Date().toLocaleTimeString(ctx.i18n.locale, { hour: '2-digit', minute: '2-digit' });
      };
      // 面板显示时每秒绘制一次，未显示时停止计时
      return watchEffect(onCleanup => {
        if (!ctx.panel.visible) return;
        draw();
        const timer = setInterval(draw, 1000);
        onCleanup(() => clearInterval(timer));
      });
    }));
  },
};
```

- `panel` 里三项必填：入口、页面宽、页面高(CSS 像素)。其余都有默认值，见 [组件格式](components.md#面板)；`meters` 是在 VR 里的默认宽度(米)，字小的面板把 `scale` 写成 2。
- `ctx.slot.el` 即整块面板(页面的根元素)：往里面放自己的元素，按页面宽高排版。根元素自己的类名(主题、深色)由宿主维护，请勿修改。页面背景是透明的，没画到的地方在 VR 里透明。
- `ctx.panel`：`dark`(深色)、`visible`(显示方是否允许本页绘制；为假时页面不出帧，停掉定时器和动画)、`hide()`(请显示方收起这块面板)、`setDark(on)`、`width` / `height`、`preview`。`ctx.i18n.locale` 是界面语言。以上各项为响应式，放在 Vue 的 `watchEffect` 里读，变了会重跑；`vue` 由宿主共享，直接 `import`。
- `ctx.config` 是设置的当前值；在组件页改了设置，这块面板重载，插件拿到新值。
- 各面板的数据放 `ctx.storage`(归属于组件，卸载时删除)；页面自己的 localStorage 每块面板各一份。
- 用宿主的 `.card`、`.key`、`.icon-btn` 类和颜色变量，随深色模式和皮肤同步变化。
- 面板装上(进面板目录)就算打开，随显示方的总开关显示：在 VR 里按总开关键恢复面板时它出现在面前(位置按清单的 `spawn`)。用自己的按钮调 `ctx.panel.hide()` 收起后，按总开关键显示面板时它将一并恢复，组件关掉再打开时也重新出现。
- 如需面板随头显或手柄移动，在 `panel` 里写 `anchor`：`head`、`left`、`right`(不写是留在空间里)。附着在手上的面板默认抬手才显示(`glance`，手垂着时不显示，页面照常在画，抬手时显示当前画面)、一开始锁着、那只手的射线点不到它；尺寸宜小，`meters` 在 0.3 以内。这两项是面板第一次出现时的取值，之后以显示方的布局为准。手腕时钟的清单：

```json
"panel": { "page": "panel.js", "width": 240, "height": 120, "meters": 0.12, "anchor": "left", "glance": true }
```

使用限制：

- **页面不能联网**：`fetch`、WebSocket 均不可用，无法获取外站的图片和脚本，也不能嵌 `iframe`、开 worker。要联网的事写在组件的 `main` 部分(组件进程，Node)，两边用 `ctx.bus` 发消息(频道名以组件 id 加 `/` 开头)，或由 `main` 提供一个远程服务给页面用。
- **VR 里只有指、点、按住拖**：没有右键、没有滚轮、没有键盘焦点、没有原生的下拉框，要弹出来的东西用 `ctx.overlay.open` 画(插件写 `inject: ['overlay']`)。内容比区域大时把区域的 `overflow` 设成 `auto`：宿主让它能按住拖动来滚(见 [面板页面](panel-page.md#拖动滚动))；放在能滚动的区域里的按钮监听 `click`，不要监听 `mousedown`(拖动过的那一次按下宿主仅能拦截 `click`)。要用键盘面板的输入框：清单写 `requires: { "keyboard": { "optional": true } }`，用 `ctx.relay.use('keyboard')` 读输入状态、往输入框插字(`tell('insert', 文字)`)。
- **仅能访问已声明的资源**：别的组件的数据、总线频道读写不了；远程服务要在清单的 `requires` 里写了才能用。

如需让面板容纳其他组件的部件，在清单的 `panel.slots` 里写插槽名(`"slots": { "widgets": { "name": "小部件" } }`，插槽名自行命名；`name` 是给插槽起的名字，界面上当挂进它的部件的类别；只放一个部件的插槽另写 `"single": true`)，在根组件画的内容里放 `data-slot="<插槽名>"` 的元素，用 `ctx.panel.parts(插槽名)` 知道挂了哪些(见 [面板页面](panel-page.md#插槽和部件))。预装的键盘面板即属于此类面板，源码在 `components/shell-classic`。

## 三、面板里的部件：一个侧栏页

部件的页面代码跑在它所在的那块面板的页面里，挂进哪个插槽由清单的 `slot` 写。下面这个侧栏页挂进键盘面板的 `sidepage` 插槽。入口同样是默认导出 Cordis 插件的 ES 模块。

```json
{
  "id": "me.hello",
  "slot": "sidepage",
  "name": "Hello",
  "version": "1.0.0",
  "author": "me",
  "license": "MIT",
  "sdk": "^0.5.0-beta.1",
  "page": "page.js",
  "requires": { "keyboard": {} },
  "config": {
    "type": "object",
    "dict": {
      "word": { "type": "string", "meta": { "description": "插入的字", "default": "你好" } }
    }
  }
}
```

```js
// page.js
export default {
  name: 'me.hello',
  inject: ['kb'],
  apply(ctx, config) {
    ctx.effect(() => ctx.slot.mount(el => {
      const b = document.createElement('button');
      b.className = 'key';
      b.textContent = config.word;
      b.onclick = () => ctx.kb.act({ kind: 'text', text: config.word });
      el.append(b);
    }));
  },
};
```

- `ctx.kb` 是预装的输入法组件在键盘面板的页面里提供的服务(输入状态和操作)：清单写 `requires: { "keyboard": {} }`，插件写 `inject: ['kb']`。输入法组件停用时此组件不加载。
- `ctx.slot.el` 是宿主给这个组件的元素(对侧栏页而言即侧栏区域)，大小由面板的根组件定，按它的大小排版。
- `ctx.effect(() => 清理函数)`：组件卸载时自动清理；用 `ctx.slot.mount` 渲染，卸载时宿主清空元素。
- 用宿主的 `.card`、`.key`、`.icon-btn` 类和颜色变量，换皮肤会跟着变。
- 要用 Vue 直接 `import { createApp } from 'vue'`(宿主共享)；别的框架或库自己打包进 `page.js`。
- `config` 是设置的当前值，用户在组件页改了设置，键盘面板重载，插件重新拿到新值。
- 带设置的侧栏页可以看预装的常用语 [`components/side-phrases/`](../components/side-phrases)(页面代码 `src/page.ts` 是 TypeScript，构建成清单里写的 `page.js`)。

## 四、主进程组件：一个发送目标

主进程代码跑在组件进程里(Node，能用 `fetch`、`fs`、网络……)。下面把每次发送的内容追加写进一个文件。发送目标是输入法组件规定的远程服务 `output`：在清单 `provides` 中声明，代码里登记并发布状态：

```json
{
  "id": "me.log-output",
  "name": "写进文件",
  "version": "1.0.0",
  "author": "me",
  "license": "MIT",
  "sdk": "^0.5.0-beta.1",
  "main": "main.js",
  "provides": { "output": {} },
  "config": {
    "type": "object",
    "dict": {
      "file": { "type": "string", "meta": { "description": "文件", "default": "D:\\sent.txt" } }
    }
  }
}
```

```js
// main.js
import fs from 'node:fs';

export default {
  name: 'me.log-output',
  apply(ctx, config) {
    // 方法的第一个参数是调用者，其余为其他组件传入的参数，需自行校验。
    // 发送目标只收主进程组件(输入法组件)发的调用：键盘面板页面也可访问 output，忽略页面发出的调用
    const serving = ctx.relay.serve('output', {
      send(caller, p) {
        if (caller.where !== 'process') return;
        if (typeof p?.text === 'string' && p.text) fs.appendFileSync(config.file, `${new Date().toISOString()} ${p.text}\n`);
      },
    });
    // 发布状态后方视为可用：不收自动送出和 PIN 的实时内容，不显示「正在输入」，不能清除
    serving.publish({ live: false, typing: false, clear: false });
  },
};
```

开着这个组件后，快捷设置的「发送到」里新增一项「写进文件」。语音输入(`provides: { "dictation": {} }`)和翻译(`provides: { "translation": {} }`)也是这样登记的主进程组件，见 [sdk.md](sdk.md#输入法组件规定的三个接口)；预装的语音输入、翻译组件已经实现了这两个接口，自行提供同名服务时需被选用方可生效(同名的提供者里只有选用的那个生效，见 [组件管理](component-manager.md#开着的组件))。

仅需接入新的云服务或本地模型时不用实现上面三个接口：做一个合成服务、识别服务或翻译服务。这三种服务是平台的能力约定，不属于哪一个功能，清单的 `provides` 分别写 `{ "synthesizer": {} }`、`{ "recognizer": {} }`、`{ "translator": {} }`；装上后出现在每个用到这种能力的功能的下拉里(语音合成的「合成服务」、语音输入的「识别服务」、翻译和截图翻译的「翻译服务」)，一种能力全程序只选用一个，用户选中了才收到调用。约定和可供复用的示例代码见 sdk.md 的三节：[合成服务](sdk.md#合成服务的约定synthesizer)、[翻译服务](sdk.md#翻译服务的约定translator)、[识别服务](sdk.md#识别服务的约定recognizer)。

此类组件安装后默认启用：翻译在同名的提供者里只有它一个在用时马上生效，发送的文字将交由它处理。要联网、要计费、要先填密钥的写 `"enabled": false`，安装后默认停用。

自己的组件要让用户在几个实现里选一个时，在清单的 `config` 里放一个选用组件的设置项(`"role": "provider"`，`"service": "<服务名>"`)，在 `requires` 里写这个服务名(没有它也能工作的写 `{ "optional": true }`)，代码里用 `ctx.relay.use('<服务名>')` 使用生效的提供方，即用户在这一项中选用的组件(见 [组件格式](components.md#设置config))。

主进程组件要读键盘状态、往输入框送字时用远程服务 `keyboard`(预装的输入法组件提供)，清单写 `"requires": { "keyboard": { "optional": true } }`：

```js
const kb = ctx.relay.use('keyboard');
kb.tell('insert', '你好');                       // 在光标处插入
ctx.effect(() => kb.watch(state => { … }));     // 输入状态变了；输入法未运行时 state 为 null
```

自己的组件要给别的进程、页面里的组件用时，也可以提供远程服务(`ctx.relay.serve`)，见 [sdk.md](sdk.md#远程服务ctxrelay)。

主进程组件要播放声音、用麦克风时，再写一个 `media` 入口：它跑在隐藏的媒体页面里，两边用 `ctx.bus` 发消息，频道名以组件 id 加 `/` 开头(页面里发别的频道送不出去，别的组件的频道也收不到)。预装的语音合成和语音输入即采用此方式(源码在仓库 `components/tts`、`components/asr`；播放在 `components/tts/src/media.ts`，麦克风采集在 `components/_shared/media/mic.ts`)。

主进程组件要把一段 HTML 画成纹理(比如经 `ctx.xr` 显示成 SteamVR 里的悬浮层)时，开一张画布页面：`ctx.canvas.open('canvas.js', { width, height, scale, fps })` 加载组件文件夹里的 `canvas.js`，画出的帧交给这个组件(它把这一页当作悬浮层的来源时，帧直接交给 VR 运行时)，两边同样用 `ctx.bus` 的「组件 id/…」频道往来。入口文件不写在清单里；打包时整个文件夹都进包，该文件随之打包。骨架见 [sdk.md](sdk.md#画布页面ctxcanvas)，预装的截图翻译组件用它画译文，并经 `ctx.xr` 把它当作悬浮层的来源(`{ canvas: 'canvas.js' }`)，帧由 VR 运行时直接贴到悬浮层上(源码在仓库 `components/screen-translate`，页面是 `src/canvas.ts`，悬浮层在 `src/layer.ts`)。

## 适用的程序版本

清单必须用 `sdk` 写明组件适用于哪些程序版本(规则见 [组件格式](components.md#适用的程序版本))。值是 npm 写法的版本范围，用 `^` 接开发时所用的程序版本即可，文档和示例写的是 `^0.5.0-beta.1`。

常用的写法在各程序版本上的结果：

| 写法 | 0.5.0-beta.1 | 0.5.0-beta.2 | 0.5.0 | 0.5.3 | 0.6.0-beta.1 | 0.6.0 |
|---|---|---|---|---|---|---|
| `^0.5.0-beta.1` | 适用 | 适用 | 适用 | 适用 | 太新 | 太新 |
| `^0.5.0` | 太旧 | 太旧 | 适用 | 适用 | 太新 | 太新 |
| `>=0.5.0-beta.1` | 适用 | 适用 | 适用 | 适用 | 适用 | 适用 |
| `0.5.0-beta.1` | 适用 | 太新 | 太新 | 太新 | 太新 | 太新 |

「太旧」是程序比范围低，用户更新程序后可以使用；「太新」是程序比范围高，需要作者发布适用的版本。

- 同一个次版本号内不做不兼容的接口改动，`^0.5.0-beta.1` 覆盖 0.5 的各个版本。程序升次版本号后(如 0.6.0-beta.1)，在新版本上测试组件，修改 `sdk`，升组件的版本号，重新发布。
- 没有代码的皮肤、布局可以写 `>=0.5.0-beta.1`，程序升次版本号后不用重新发布；之后的程序若修改了皮肤或布局的格式，由作者承担范围写宽的后果。
- 范围里不能含 0.5.0-beta.1 之前的程序(`>=0.4.0`、`*`、`<0.6.0` 均不合格)，那些程序不认识带 `sdk` 的清单。
- 范围不含正在使用的程序版本时，「从文件夹加载」和打包均会报出原因，例如在 0.5.0-beta.1 上写 `^0.5.0`。打包脚本取仓库 `package.json` 的程序版本。

## 服务的版本

自己定义一个服务给别的组件用时，在清单 `provides` 的服务名下写接口的版本；用别人定义的服务时，在 `requires` 的服务名下写接受的版本范围(规则见 [组件格式](components.md#服务))：

```json
"provides": { "alice-lyrics": { "version": "1.3.0" } }
```

```json
"requires": { "alice-lyrics": { "version": "^1.2.0" } }
```

- 服务名以自己的作者名开头(如 `alice-lyrics`)，避免与别人的服务同名。
- 版本是接口的版本，与组件自身的 `version` 无关，从 1.0.0 开始。增加状态的字段或方法时升次版本号，删除、修改已有的内容时升主版本号，接口没有变化时不升。
- 程序的 SDK 约定的服务(`keyboard`、`panels`、`output`、`synthesizer`、`osc` 等)写 `{}`，提供方和使用方均不写版本，由 `sdk` 说明。
- 写了范围而生效的提供者版本不符、没有写版本时，使用方不加载，写成可选的服务也一样。因此仅在依赖某个版本的内容时写范围；不写时接受任何版本。

常用的写法：

| 写法 | 接受的服务版本 |
|---|---|
| `^1.2.0` | 1.2.0 起，2.0.0 之前 |
| `>=1.2.0` | 1.2.0 起，2.x、3.x 也接受 |
| `^1.2.0 \|\| ^2.0.0` | 1.x(1.2.0 起)和 2.x |
| `~1.2.0` | 只接受 1.2.x |
| `1.2.0` | 只接受 1.2.0 |

## 发布和维护时要写的版本

1. 清单的 `sdk` 写适用的程序版本；组合包写在 `pack.json` 里。
2. 自己定义的服务在 `provides` 里写版本；用别人定义的服务时在 `requires` 里写接受的范围，主进程代码用到的远程服务都要写进 `requires`，没写时 `ctx.relay.use` 抛出异常。
3. 程序的新版本不在 `sdk` 的范围里时，在新版本上测试组件，修改 `sdk`，升组件的版本号，重新发布。

打成 npm 包时 `peerDependencies` 由打包脚本照抄 `sdk`，不用自己写。

## 打包和发布

```bash
npm run pack:component D:\my-components\hello
```

校验清单后打包为 `release/components/<id>.zip`。别人在组件页「安装组件」选这个 zip 即可安装。

### 发布到 npm(组件市场)

```bash
npm run pack:component -- --npm D:\my-components\hello
npm publish release\components\foxpanel-component-me-hello-1.0.0.tgz
```

`--npm` 打成 npm 包：包名默认是 `foxpanel-component-<作者>-<名字>`，如需使用其他名称(比如 `@me/foxpanel-component-hello`)则在组件文件夹里放一个 `package.json` 写 `name`，主进程代码要用的 npm 依赖也写在它的 `dependencies` 里。打包时自动生成其余字段：版本(和清单一样)、关键词 `foxpanel-component`(市场据此检索)、`peerDependencies` 里的 `@konkon-lab/foxpanel-sdk`(照抄清单的 `sdk`，作者不用写)、`foxpanel` 字段(市场显示用的 id、形式、名字、简介、是否带代码)。

- 包里的文件要是构建好的：页面代码(面板页面、画布页面、媒体页面)只能 `import` 宿主共享的 `vue`、`cordis`；主窗口代码另外能用 `naive-ui`、`@lucide/vue`、`@konkon-lab/foxpanel-window`。别的依赖打进文件；主进程代码可以 `import` 包的 `dependencies`。
- 用户那边默认不执行安装脚本(`postinstall` 等)，要编译原生模块的依赖装不上；用自带预编译文件的库(比如 koffi)。
- 发布后几分钟内出现在主窗口的「市场」里，但发布满一天的版本方可安装(确认框里写着什么时候之后能装，见 [组件市场](market.md))；装上、更新、卸载在市场页和依赖管理页。

### 几个组件一起发布：组合包

几个组件总是一起用时(比如一家云服务的密钥、合成服务、翻译服务)，放进一个组合包：用户装一次、更新一次，包里的每个组件仍然各有自己的开关和设置。

```
D:\my-components\somecloud\
├─ pack.json
├─ package.json     可选：包名、依赖
├─ LICENSE
├─ account\         component.json(只有设置的服务组件，放密钥)
├─ tts\             component.json、main.js
├─ mt\              component.json、main.js
└─ shared\          几个组件共用的源码，不进包
```

```json
{
  "name": "Some Cloud",
  "version": "1.0.0",
  "author": "me",
  "license": "MIT",
  "sdk": "^0.5.0-beta.1",
  "components": ["account", "tts", "mt"],
  "main": "account"
}
```

- 每个子文件夹是一个普通的组件，写法和前面四个例子一样，各有自己的 id，只是不写 `sdk`(写在 `pack.json` 里，整包一份)；`component.json` 的 `version` 都写成和 `pack.json` 一样的，升级时一起改。
- `main` 是主组件所在的子文件夹：组件页里这个包的标题行就是它，别的组件列在它下面，显示各自清单的 `name`——写成它在包里是什么(「语音合成」「翻译」)即可。别的组件选用子组件的下拉里显示主组件的名字。不写 `main` 时标题行是包的 `name`，组件平级列出。
- 主组件和子组件之间的关系仍写在清单里：子组件要用主组件的密钥，按前述方式使用 `provides` / `requires` 与 `expose`。停用主组件不会连带停用子组件，子组件这时显示缺必需的服务。
- 各组件构建好的文件只引用自己子文件夹里的东西；共用的源码(上面的 `shared\`)在构建时打进各自的入口。`pack.json` 的 `components` 没列的文件夹不进包。
- 组合包里不能再放组合包。`pack.json` 的全部字段见 [组件格式](components.md#组合包的-packjson)。

调试：开发者模式下「从文件夹加载」选包的根目录(包含 `pack.json` 的目录)，包里的组件一起加载；移除时也是整个包一起。

```bash
npm run pack:component -- --npm D:\my-components\somecloud
npm publish release\components\foxpanel-pack-somecloud-1.0.0.tgz
```

- 组合包只能打成 npm 包，不能打成 zip、也不能用 zip 安装。
- 包名默认是 `foxpanel-pack-<文件夹名的小写>`，想用别的(比如 `@me/foxpanel-pack-somecloud`)在根目录的 `package.json` 里写 `name`；各组件的主进程代码要用的 npm 依赖也写在这一份的 `dependencies` 里。子文件夹里不用放 `package.json`。
- 用户安装时，包里任何一个组件不合格、或 id 和用户已经装着的组件(别的 npm 包的、zip 装的)重复，整个包装不上。组合包里的组件另有单独发布的组件包时，用户需先卸载该组件包。

- `id` 用「作者.名字」，以后升级保持不变；改了内容要提高 `version`，同 id 再装一次就是升级。
- 写上 `license`，附 `LICENSE` 文件。
- 带代码(有 `panel`、`page`、`media`、`window` 或 `main` 入口，或包里带 `.lua`)的组件，安装时会提示能运行任意程序。需填写密钥方可使用的组件写 `"enabled": false`，安装后默认停用。
- 要别人填的密钥用 `string` 加 `role: "secret"` 的设置，系统凭据加密保存，主进程代码在 `ctx.config` 里读。
- 几个组件用同一个 key 时，创建仅含设置的服务组件存放密钥：清单写 `provides: { "<服务名>": {} }`，密钥那一项另写 `"expose": true`；用它的组件清单写 `requires: { "<服务名>": {} }`，主进程代码按 `ctx.exposed["<服务名>"]` 读、读不到时抛出，用户只在那个服务组件里填一次(见 [组件格式](components.md#交出设置和共用密钥)、[sdk.md](sdk.md#读别的组件交出的设置ctxexposed))。`share` 用于另一用途：几个清单各自声明了密钥、写同一个 `share` 名字时，它们存的是同一份，各自读取自己的 `ctx.config`。
