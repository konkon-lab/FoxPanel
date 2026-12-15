# 语音合成、语音输入、翻译

发送时朗读、按语音输入按钮说话进输入框、发送前翻译，预装的组件分三部分：语音合成、语音输入、翻译三个组件；它们选用的云服务两套——接阿里云百炼的三个，接 DeepSeek 的三个；在本机运行的服务。这篇讲这些组件的设置、流程和数值，以及它们在媒体页面里怎么播放和用麦克风。先讲三个组件共同的做法，再讲语音合成、语音输入、翻译三个组件，然后是百炼的三个，DeepSeek 的在 [DeepSeek 的三个组件](#deepseek-的三个组件) 一节，本机运行的在 [本地的识别服务](#本地的识别服务) 一节。

## 三个组件和它们选用的服务

| 组件 | id | 提供 | 选用(定的接口) | 入口 | 装上时 | 做什么 |
|---|---|---|---|---|---|---|
| 语音合成 | `yanuo.tts` | `output` | 合成服务 `synthesizer` | `main` + `media` | 关着 | 发送时把译文交给选用的合成服务合成，播放到选定的设备 |
| 语音输入 | `yanuo.asr` | `dictation` | 识别服务 `recognizer` | `main` + `media` | 关着 | 语音输入按钮交给它：采集麦克风，把音频送给选用的识别服务，识别结果交给输入法组件 |
| 翻译 | `yanuo.mt` | `translation` | 翻译服务 `translator` | `main` | 关着 | 发送前把原文交给选用的翻译服务翻译成目标语言 |

三样功能都分两层：

- 上面三个组件各实现输入法组件定的一个远程服务(`output`、`dictation`、`translation`，约定见 [SDK](sdk.md#输入法组件定的三个接口))。它们自己不合成、不识别、不翻译：播放和播放设备、麦克风和跟随静音键、目标语言和译文缓存归它们，剩下的交给选用的那一家。
- 合成服务、识别服务、翻译服务是实现远程服务 `synthesizer`、`recognizer`、`translator` 的组件。这三个接口分别由上面三个组件定(清单 `uses` 里写着，约定见 [SDK](sdk.md#语音合成组件定的接口synthesizer))；预装的是百炼和 DeepSeek 各三个，加上本地的识别服务，别的组件照约定实现了也能选。同一种服务可以同时开着几个，只有选中的那一家收得到调用。

### 选用和开关

三个组件都有一项设置 `provider`(选用组件，`role: "provider"`)，值是选中那一家的组件 id，空 = 没选。这个值不存在组件自己的设置里，读写的是 `synthesizer` / `recognizer` / `translator` 的选用记录：记录里的那一家(装着的)，没有记录时是那个服务生效的提供者(在用的恰好一家时就是它)，都没有时是空。选用和开关的关系(规则见 [组件格式](components.md#设置config)和 [组件管理](component-manager.md#改动))，下面以语音合成为例，另外两个一样：

- 语音合成开着时在主窗口保存 `provider`，选中的合成服务连同它必需的服务(百炼的要阿里云组件，DeepSeek 的要 DeepSeek 组件)在同一次保存里打开。
- 语音合成关着时保存 `provider` 只记进选用记录；之后在主窗口打开语音合成，选中的那一家和它必需的服务一起打开。
- 在 VR 键盘的「发送到」里打开语音合成只动它自己的开关，选中的合成服务关着时不会被打开。
- 换了一家以后，前一家留着开，不自动关。
- 选中的那一家被卸载时，选用记录去掉：余下在用的合成服务恰好一家时 `provider` 是它，否则是空。

### 接上没有

三个组件的主进程部分都用 `ctx.relay.every(…)` 订阅自己那种服务的全部提供方的名单，跟着选中的那一家登记和撤掉(`components/_shared/chosen.ts` 的 `followChosen`)：

- 选中的那一家**接上了**才登记成 `output` / `dictation` / `translation`：它在名单里、并且发布过状态。名单每次变了重算一遍，已经是那样时不动。
- 没选、选中的那一家没接上(关着、加载出错、它必需的服务关着、它的进程停着)时不登记，登记着的撤掉。不换成别的服务。
- 组件日志里的四句：

| 日志 | 级别 | 什么时候 |
|---|---|---|
| `no synthesizer is selected`(另两个是 `no recognizer is selected`、`no translator is selected`) | 警告 | 加载时 `provider` 是空的 |
| `using <组件 id>` | 信息 | 选中的那一家接上了，本组件登记 |
| `<组件 id> stopped` | 警告 | 选中的那一家由接上变成没接上，本组件撤掉登记 |
| `<组件 id> is not running` | 警告 | 选了，但加载后 5 秒(`SETTLE_MS`)里一直没接上；一次加载最多记一次 |

「语音输入」「翻译」开着但没选服务、或选中的那一家没接上时，`dictation` / `translation` 没有它的登记。这时 `dictation` / `translation` 选用的是它的话，别的同名提供者不顶上(远程服务只认选用的那个，见 [组件进程](component-process.md#远程服务))：没有语音输入、发送时不翻译。自己提供 `dictation` 或 `translation` 的组件要起作用，得被选用成这个服务的提供者。

键盘状态的 `outputs`(「发送到」里的开关)是按清单列的，语音合成开着但没接上时照样列在里面，发送到不了它。

## 语音合成组件

语音合成组件是一个发送目标。播放、播放设备、本地监听归它，合成交给选用的合成服务；预装的两家是 `yanuo.tts-bailian` 和 `yanuo.tts-deepseek`。

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `provider` | 选用组件(`role: "provider"`，`service: "synthesizer"`) | 空 | 合成服务：下拉里是装着的、清单 `provides` 里有 `synthesizer` 的组件(组合包里的子组件显示主组件的名字，预装的两个是「阿里云」「DeepSeek」)；空 = 没选 |
| `outputDevice` | 音频输出设备 | 系统默认 | 播放到哪个设备 |
| `monitor` | 开关 | 开 | 本地监听：同时在监听设备上播放一份 |
| `monitorDevice` | 音频输出设备 | 系统默认 | 监听设备 |

清单的 `dashboard` 把这四项放成仪表盘上的「语音」卡(右列)。

### 流程

主进程部分 `components/tts/src/main.ts`，媒体页部分 `components/tts/src/media.ts`，两边之间的频道在 `components/tts/src/channels.ts`。

1. 主进程部分用 `ctx.relay.every('synthesizer', { waitMs: 45000 })` 订阅全部合成服务的名单。选中的那一家接上时登记成发送目标(远程服务 `output`，状态里 `live` 为假)，没接上时撤掉，见上面的「接上没有」。
2. 只收发送，不收自动送出和 PIN 的实时内容。收到发送时取 `spoken`(译文，没翻译时等于原文)，去掉首尾空白，空的跳过。
3. 合成排队，一次一句：指定选中的那一家调它的 `synthesize(text)`，最多等 45 秒(`SYNTHESIZE_WAIT_MS`)。轮到这一句时那一家不在了，记 `synthesize failed: <组件 id> is not running`；交回来的不是 `{ audio: Uint8Array, mime: 字符串 }`，记 `synthesize failed: <组件 id> returned something other than audio`；合成服务报的错、等够了时间没回也记成 `synthesize failed: …`。失败的那一句不读，后面的句子照常合成。
4. 合成成功记一行 `<组件 id> synthesized <字数> chars in <秒数>s`，把 `{ audio, mime }` 经总线频道 `yanuo.tts/play` 发给媒体页部分。
5. 媒体页部分排队播放，一次一句：用 `Audio` 播放到 `outputDevice`(`setSinkId`，空 = 系统默认)；`monitor` 开着且 `monitorDevice` 和 `outputDevice` 不同时，同一段同时在监听设备上播放，两边都播完才播下一句。两个设备相同时只播一份。收到的不是 `{ audio: Uint8Array, mime: 字符串 }` 的不播，记 `play skipped: not audio`；播放失败写进组件日志(`play failed: …`)。

没朗读时按日志分辨：没选合成服务是 `no synthesizer is selected`，选中的没接上是 `<组件 id> is not running` 或 `<组件 id> stopped`，合成出了错才是 `synthesize failed: …`。

## 语音输入组件

语音输入组件实现远程服务 `dictation`。麦克风、跟随 VRChat 静音键、说完自动发送归它，识别交给选用的识别服务；预装的三家是 `yanuo.asr-bailian`(边说边出字)、`yanuo.asr-deepseek`(停下后整段识别)和在本机识别的 `yanuo.asr-local`(边说边出字)。识别服务在状态里写着要不要音频(`audio`)：预装的三家都要；不要音频的识别服务自己取得声音(比如调用系统里别的语音输入工具)，选用它时语音输入组件不开麦克风、不送音频，别的照旧。

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `provider` | 选用组件(`role: "provider"`，`service: "recognizer"`) | 空 | 识别服务：下拉里是装着的、清单 `provides` 里有 `recognizer` 的组件(显示的名字同合成服务)；空 = 没选 |
| `micDevice` | 音频输入设备 | 系统默认 | 麦克风；选用的识别服务不要音频时不起作用 |
| `followMute` | 开关 | 开 | 跟随 VRChat 静音键，见下 |
| `autoSend` | 开关 | 关 | 说完自动发送：每识别完一句自动发送；停下后才识别的服务在识别完成后发送 |

识别模型、识别语言是各家识别服务自己的设置。语音输入组件不往仪表盘放卡片。

### 音频格式

`components/_shared/pcm.ts`：单声道 16 位 PCM(小端)，采样率 16000 Hz，每帧 100 毫秒(1600 个采样、3200 字节)，每秒 32000 字节。媒体页部分采集、送给识别服务的都是这个格式。

### 流程

主进程部分 `components/asr/src/main.ts`，识别结果怎么用在 `components/asr/src/results.ts`(只算出要做的事)，媒体页部分 `components/asr/src/media.ts`。两边之间的总线频道(`components/asr/src/channels.ts`)：

| 频道 | 方向 | 数据 |
|---|---|---|
| `yanuo.asr/mic` | 主进程 → 媒体页 | `true` 开麦克风，其他值关 |
| `yanuo.asr/pcm` | 媒体页 → 主进程 | 一帧 PCM |
| `yanuo.asr/error` | 媒体页 → 主进程 | 麦克风打不开的原因 |
| `yanuo.asr/ready` | 媒体页 → 主进程 | 没有数据：媒体页部分加载好了，麦克风关着 |

1. 主进程部分用 `ctx.relay.every('recognizer')` 订阅全部识别服务的名单，用 `ctx.relay.use('keyboard')` 读键盘状态、把结果交给输入法组件(清单 `uses: ["recognizer", "keyboard", "osc"]`)。选中的那一家接上时登记成 `dictation` 的提供方(`components/_shared/ime-services.ts` 的 `serveDictation`)，没接上时撤掉，见上面的「接上没有」。它的登记生效着时输入状态的 `canDictate` 为真，语音输入按钮才起作用。`start`、`stop` 只收主进程组件发的，页面发的丢掉。
2. 每次识别有一个编号(`session`)：从加载时的毫秒时间起，每次开始加 1。发给识别服务的每个调用都带着它，识别服务出的每条结果也带着它。
3. 按下语音输入按钮调 `start`：编号加 1，对选中的那一家发 `begin(session)`，它状态里的 `audio` 为真时让媒体页部分开麦克风，为假时不开(下面第 4 步没有，其余各步照旧，关麦克风的消息照发)。这时那一家没接上、它的状态不合约定的话不开始，发 `dictationEnded` 让键盘结束语音输入。
4. 媒体页部分(`components/_shared/media/mic.ts`)用 `getUserMedia` 打开 `micDevice`(单声道，开回声消除和降噪)，在 16000 Hz 的 `AudioContext` 里用 AudioWorklet 把浮点采样转成 16 位 PCM，攒满一帧发回主进程部分。开和关排成一队依次做。主进程部分在麦克风开着时把每一帧发给选中的那一家：`audio(session, pcm)`；别的时候到的帧丢掉。
5. 再按语音输入按钮调 `stop`(**说完了**)：关麦克风，发 `end(session)`。这一次的结果照常等着：停下后才识别的服务这时才出结果。在语音输入时键盘状态里 `dictating` 变成假也按说完了收场。
6. **不要了**(`drop`)：关麦克风，在语音输入的话发 `cancel(session)`，到这时为止各次识别的结果都不用(编号小于下一次的)。用在：键盘的状态变成 `null`(输入法组件关了、停了)、选中的那一家停了、`dictation` 的登记变成等着(同名的提供者里选用的是别的组件)、组件卸载。
7. 麦克风打不开时媒体页部分把原因发回来，主进程部分写日志(`cannot open microphone: …`)，在语音输入的话按说完了收场并发 `dictationEnded`。
8. 两部分各自加载时对一次麦克风：主进程部分加载时发一次关麦克风(组件进程重启后，媒体页面里的麦克风可能还开着)；媒体页部分加载好时往 `yanuo.asr/ready` 报一次，主进程部分在麦克风该开着时(在语音输入并且选中的那一家要音频)收到就再发一次开麦克风，别的时候不动。媒体页面在语音输入中重载、按下语音输入按钮时媒体页部分还没加载好，麦克风都由这一次开上。

识别结果写在识别服务发布的状态里(`RecognizerState`，见 [SDK](sdk.md#语音输入组件定的接口recognizer))，语音输入组件读选中那一家在名单里的状态：

- 状态不合约定(不是对象，`audio`、`final` 不是布尔，`seq`、`session`、`failed` 不是非负的安全整数，`text` 不是字符串)的那一份忽略。
- 按序号 `seq` 去重(名单在别的提供方发布、顺序变了时会把同一份状态再给一次)：`seq` 比记着的大才是一条没用过的结果。那一家不在名单里、状态是 `null` 时记着的序号归零；之后第一眼看到的状态(加载时那一家已经有状态的也算)只记序号，不用它的结果。序号一次跳了不止 1 记一行警告 `<组件 id>: results skipped: seq … -> …`，序号变小记 `<组件 id>: seq went back: … -> …`，不用；两句在一次加载里各只记一次。
- 一条没用过的结果，编号在「不要了」划的线和当前这一次之间的才用，文字去掉首尾空白：

| 结果是哪一次的 | 没说完的半句(`final` 为假) | 说完的一句(`final` 为真) |
|---|---|---|
| 当前这一次，并且在语音输入 | `dictated(text, false)`：显示在输入框光标处；空的也发，用来清掉半句 | 非空的：`dictated('', false)` 清掉显示着的半句，接着 `insert(text)` 插入输入框光标处 |
| 已经停下的一次(说完了、还没被「不要了」) | 不用 | 非空的 `insert(text)`：插入输入框光标处 |

- 说完的一句都用 `insert` 交，不用 `dictated(text, true)`：`dictated` 输入法组件只在语音输入中才收，键盘刚停下、停下的调用还没送到语音输入组件时出的那一句用 `dictated` 交会被丢掉；`insert` 什么时候都收，它把输入中的拼写上屏后再插入。
- 用了的说完的一句，`autoSend` 开着时紧接着发一次「发送」操作(`act({ kind: 'send' })`)，这一句经翻译后交给各发送目标。
- 在语音输入并且状态的 `failed` 等于当前的编号(识别服务自己停了、没法开始)：关麦克风，记一行警告 `<组件 id> stopped recognizing`，发 `dictationEnded`。这一条和序号无关，第一眼看到的状态也看。

`dictated`、`insert`、`act`、`dictationEnded` 都经远程服务 `keyboard` 发(`tell`)；`dictated` 和 `dictationEnded` 输入法组件只收生效的语音输入的提供方发来的。

### 跟随 VRChat 静音键

`followMute` 开着且有 `osc` 服务时，语音输入组件订阅 VRChat 的 `/avatar/parameters/MuteSelf`(值为 `true` 或 `1` 表示静音)，代码在 `components/_shared/follow-mute.ts`：

| VRChat | 键盘正在语音输入 | 动作 |
|---|---|---|
| 取消静音 | 否 | 开始语音输入 |
| 静音 | 是 | 停止语音输入 |
| 其他情况 | | 不动 |

开始和停止发的是和语音输入按钮一样的 `dictate` 操作，手动按按钮照常能用。只在本组件的 `dictation` 登记生效着时跟着动：没选识别服务、选中的那一家没接上、同名的提供者里选用的是别的组件时不动；键盘没有状态时也不动。订阅用 `ctx.inject(['osc'], …)`，OSC 组件关着时这一项不生效，语音输入的其他部分不受影响。订阅存在时 OSC 组件才开接收，见 [OSC 服务](osc.md)。

`followMute` 和 `autoSend` 都开着时：在 VRChat 里取消静音说话，每句识别出来就发送。

## 翻译组件

翻译组件是翻译(远程服务 `translation`)。目标语言、最近译文的缓存归它，翻译交给选用的翻译服务；预装的两家是 `yanuo.mt-bailian` 和 `yanuo.mt-deepseek`。

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `provider` | 选用组件(`role: "provider"`，`service: "translator"`) | 空 | 翻译服务：下拉里是装着的、清单 `provides` 里有 `translator` 的组件(显示的名字同合成服务)；空 = 没选 |
| `target` | 下拉 | `ja` | 目标语言，值是语言标签：`ja` 日语、`en` 英语、`zh-Hans` 简体中文、`zh-Hant` 繁体中文、`ko` 韩语、`yue` 粤语、`fr` 法语、`de` 德语、`es` 西班牙语、`ru` 俄语 |

翻译模型是各家翻译服务自己的设置。清单的 `dashboard` 把 `provider`、`target` 放成仪表盘上的「翻译」卡(右列)，标题旁带组件开关。

### 流程

`components/mt/src/main.ts`：

1. 用 `ctx.relay.every('translator')` 订阅全部翻译服务的名单。选中的那一家接上时登记成翻译(`components/_shared/ime-services.ts` 的 `serveTranslation`)，没接上时撤掉，见上面的「接上没有」。输入法组件在发送、自动送出、PIN 之前调它的 `translate(text)`(见 [输入法](input-method.md))；`translation` 没有生效的提供方时原文直接当译文。页面发来的调用、不是文字的参数按失败回。
2. 第 2–5 步在使用侧共用的 `components/_shared/translator-client.ts` 里(`translatorClient`)，翻译组件只说交给哪一家。原文去掉首尾空白；空的不翻译，返回空文字。
3. 缓存：目标语言、提示词、原文 → 还在翻译的或翻译好的译文，最多 50 句(`CACHE`)，满了删最早放进去的。命中的直接用，不发请求；同一句还在翻译时再来一次，等的是同一个请求。失败的从缓存里拿掉。选中的那一家停了时缓存清空(它重载之后译文可能不一样)。
4. 指定选中的那一家调它的 `translate(text, target, prompt)`，`target` 是设置里的语言标签，`prompt` 总是空串(翻译组件不带提示词)。计时 12 秒(`ANSWER_MS`)：到时按失败回，错误是 `<组件 id> did not answer in 12s`。交回来的去掉首尾空白后不是非空文字的，按失败回：`<组件 id> returned something other than text`。翻译服务报的错原样回。
5. 成功时把去掉首尾空白的译文交回输入法组件。

三个时限从里到外：翻译服务自己的请求最多等 10 秒，翻译组件等翻译服务 12 秒，输入法组件等翻译组件 15 秒(远程服务等结果的调用默认等这么久，`src/main/relay.ts` 的 `CALL_MS`)。翻译出错、超时、交回来的不是文字时，这一句用原文发送，输入法组件的日志里记 `translate failed: …`；翻译服务自己的日志里另有一行原因(`request failed: …`、没填密钥的那一行)。翻译组件自己只记「接上没有」的那四句。

发送目标收到的 `spoken` 就是译文：聊天框显示「原文（译文）」(见 [OSC 服务](osc.md))，语音合成读译文。

### 别的组件用翻译服务

翻译服务不只由翻译组件来调：别的主进程组件在清单 `uses` 里写 `translator`，用同一个文件的 `activeTranslator(ctx, 缓存条数)` 调生效的那一家(`ctx.relay.use('translator')`)。生效的那一家就是翻译组件的设置「翻译服务」选中的那一家：这项设置的值是 `translator` 的选用记录。没选过、而开着的翻译服务恰好一个时用的是它；选中的那一家没开时没有生效的。提示词只在那一家的状态写着 `prompt: true` 时带上。

- `activeTranslator` 给出生效那一家的组件 id(`provider`)和它发布的状态(`state`，不是 `{ prompt: 布尔值 }` 时为 `null`)；没有生效的时 `translate` 抛出 `no translator is selected`，它的状态为 `null` 时抛出 `<组件 id> is not running`。生效的换了一家、它的状态变成 `null` 时缓存清空。
- 有组件用 `use` 订阅着 `translator` 时，开着但没被选用的翻译服务在组件页标成待命(规则见 [组件进程](component-process.md#远程服务))。

## 百炼的三个组件

| 组件 | id | 提供 | 入口 | 装上时 | 做什么 |
|---|---|---|---|---|---|
| 语音合成 | `yanuo.tts-bailian` | `synthesizer` | `main` | 关着 | 合成服务：把一句文字用 CosyVoice 合成 mp3 交回去 |
| 语音输入 | `yanuo.asr-bailian` | `recognizer` | `main` | 关着 | 识别服务：把送来的音频用 Fun-ASR 实时识别，半句和整句边说边出 |
| 翻译 | `yanuo.mt-bailian` | `translator` | `main` | 关着 | 翻译服务：把一句文字用 Qwen-MT 翻译成目标语言 |

它们和阿里云组件(`yanuo.aliyun`)在同一个组合包里(`components/bailian/`，npm 包 `@konkon-lab/foxpanel-pack-bailian`，子文件夹 `account`、`tts`、`asr`、`mt`)：阿里云组件是主组件，这三个是它下面的子组件，组件页里列在「阿里云」下面，语音合成、语音输入、翻译三个组件选用它们的下拉里显示的是「阿里云」(见 [主窗口](main-window.md#组合包))。四个组件一起安装、更新、卸载，各自单独开关和设置。

三个都是服务组件，只有主进程入口，跑在组件进程([组件进程](component-process.md))。「提供」一栏是清单 `provides` 里写的名字，分别由语音合成、语音输入、翻译三个组件选用，选中了才收得到调用。清单都写 `requires: ["aliyun"]`：阿里云组件(`yanuo.aliyun`)关着或没装时它们不加载。三个组件都不往仪表盘放卡片。

接口代码三个组件共用，放在 `components/bailian/shared/`，打包时内联进各组件：

| 文件 | 内容 |
|---|---|
| `account.ts` | 从 `aliyun` 服务交出的设置里取密钥和接口地址(`bailianAccount(ctx)`) |
| `endpoints.ts` | 接入域名 → 合成、识别、翻译的接口地址 |
| `tts.ts` | CosyVoice 流式合成(SSE 分事件、帧解析、自定义音色选模型) |
| `asr.ts` | Fun-ASR 实时识别(WebSocket 会话、消息解析、断线重连) |
| `translate.ts` | Qwen-MT 翻译(请求体、取译文、取 Token 用量) |
| `pricing.ts` | 单价和计费函数，见 [用量和费用](usage.md) |

这些组件里共用的代码在 `components/_shared/`：

| 文件 | 内容 |
|---|---|
| `chosen.ts` | 跟着选用的那一家登记和撤掉(`followChosen`)，语音合成、语音输入、翻译三个组件用 |
| `exposed.ts` | 读清单 `requires` 的服务交出的设置(`exposedText`)，读不到时抛出；百炼和 DeepSeek 的六个组件取密钥用 |
| `ime-services.ts` | 登记成发送目标、语音输入、翻译(远程服务 `output`、`dictation`、`translation`)：发布状态，只收主进程组件发的调用，收窄后交给组件自己的实现 |
| `speech.ts` | 登记成合成服务(远程服务 `synthesizer`，`serveSynthesizer`)：发布状态，只收主进程组件发的调用，文字收窄后交给组件自己的合成函数 |
| `recognition.ts` | 登记成识别服务(远程服务 `recognizer`，`serveRecognizer`)：把一次次识别分开，收到的调用收窄后交给组件自己的实现，实现出的结果按约定写进状态 |
| `translation.ts` | 登记成翻译服务(远程服务 `translator`，`serveTranslator(ctx, { prompt, translate })`)：发布状态 `{ prompt }`(提示词用不用得上)，只收主进程组件发的调用，文字、目标语言和提示词收窄后交给组件自己的翻译函数(提示词去掉首尾空白) |
| `translator-client.ts` | 翻译服务的使用侧：把一段交给一个翻译服务，计时 12 秒、收窄交回来的结果、缓存最近的译文(`translatorClient`，翻译组件用)；用生效的那一家(`activeTranslator`)；别的组件发布的 `translator` 状态的收窄(`translatorState`) |
| `language.ts` | 语言标签 → 语言的英文名(`englishName`)，两家翻译服务的请求里用 |
| `wav.ts` | 单声道 16 位 PCM 和 WAV 文件：加文件头、取出 PCM；DeepSeek 的合成服务、识别服务用 |
| `used.ts` | 登记的远程服务现在有没有人用(登记生效着、有开着的组件清单里写了这个服务名) |
| `abortable.ts` | 等一件事的结果，信号先中止时不再等 |
| `int-setting.ts` | 设置里整数的收窄(线程数) |
| `pcm.ts` | 语音输入的音频格式常量，媒体页部分和主进程部分都按它；总线送来的一帧转成字节 |
| `media/mic.ts` | 媒体页面里的麦克风采集(语音输入组件的媒体页部分) |
| `follow-mute.ts` | 跟随 VRChat 静音键 |
| `usage.ts` | 记一笔用量 |

单元测试在 `test/chosen.test.ts`、`test/tts.test.ts`、`test/tts-media.test.ts`、`test/asr.test.ts`、`test/asr-mic.test.ts`、`test/mt.test.ts`、`test/translator-client.test.ts`、`test/recognition.test.ts`、`test/language.test.ts`、`test/ime-services.test.ts`、`test/bailian*.test.ts`、`test/deepseek*.test.ts`；本地的识别服务在 `test/asr-local.test.ts`，模型文件的下载在 `test/download.test.ts`、`test/model-library.test.ts`。

## 密钥和接口地址

密钥和域名是阿里云组件的设置(`components/bailian/account/component.json`)，两项都写了 `expose`。三个组件的清单 `requires` 了它提供的 `aliyun` 服务，主进程部分从 `ctx.exposed.aliyun` 读这两项(`components/bailian/shared/account.ts` 的 `bailianAccount`；规则见 [SDK](sdk.md#读别的组件交出的设置ctxexposed))；它们自己的 `ctx.config` 里只有各自的设置。`aliyun` 服务生效的提供者没交出这两项时(换成了别的组件来提供、它没写 `expose`)三个组件加载失败，运行日志里是 `load failed: service "aliyun" exposes no settings`(一项都没交出)或 `load failed: service "aliyun" does not expose "apiKey"`(没有这一项)。在阿里云组件里改了密钥或域名，三个组件里在用的重新加载。

| 设置 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `apiKey` | 密钥，`share: "aliyun-bailian"`，`expose` | 空 | 百炼 API Key |
| `domain` | 文字，`expose` | `dashscope.aliyuncs.com` | 接入域名 |

域名取用前去掉首尾空白、协议头和路径并转小写，空的用默认域名。三个接口地址：

| 用途 | 地址 |
|---|---|
| 合成 | `https://<域名>/api/v1/services/audio/tts/SpeechSynthesizer` |
| 识别 | `wss://<域名>/api-ws/v1/inference` |
| 翻译 | `https://<域名>/compatible-mode/v1/chat/completions` |

请求都带 `Authorization: Bearer <密钥>`。没填密钥时三个组件照样登记(选得中、接得上)，只是不发请求：

| 组件 | 没填密钥时 |
|---|---|
| 合成服务 | 合成按失败回：语音合成组件的日志里是 `synthesize failed: bailian api key not set`，这一句不读 |
| 识别服务 | 每次开始识别在自己的日志里记 `bailian api key not set`(错误)，把这一次标成没法开始；语音输入组件记 `yanuo.asr-bailian stopped recognizing` 并结束语音输入 |
| 翻译服务 | 每句在自己的日志里记 `bailian api key not set`(错误)并按失败回；这一句用原文发送，输入法组件的日志里是 `translate failed: bailian api key not set` |

## 合成服务(百炼)

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `model` | 下拉，可直接输入 | `cosyvoice-v3-flash` | 选项：`cosyvoice-v3-flash`、`cosyvoice-v3-plus`、`cosyvoice-v3.5-flash`、`cosyvoice-v3.5-plus` |
| `voice` | 下拉，可直接输入 | `longhua_v3` | 系统音色 20 个(名字 · 描述)，后面接自定义音色 |
| `customVoices` | 多行表格 | 空 | 每行 `name`(名称)、`id`(音色 ID)、`model`(模型，可选)；填好的列进音色下拉 |

当前音色是 `customVoices` 里填了 `model` 的那一行时，用那一行的模型合成；否则用 `model`。播放设备和本地监听是语音合成组件的设置。

### 流程

`components/bailian/tts/src/main.ts`：

1. 登记成合成服务(远程服务 `synthesizer`，`components/_shared/speech.ts` 的 `serveSynthesizer`)并发布状态。语音合成组件选中它时，每句调一次 `synthesize(text)`；页面发来的调用、不是文字的参数按失败回。
2. 一句超过 500 字(`TTS_MAX_CHARS`)时报错不合成。
3. 向合成地址发 POST(请求头 `X-DashScope-SSE: enable`)，请求体是 `{ model, input: { text, voice, format: "mp3", sample_rate: 24000 } }`。响应是 SSE：每个事件里的 base64 音频片段按顺序拼成一段 mp3，`finish_reason` 为 `stop` 的事件表示结束。
4. 两个时限：连续 15 秒(`STALL_MS`)没收到数据算超时；一次合成从发出请求起最多 40 秒(`TOTAL_MS`，比语音合成组件等的 45 秒短)，到时中断请求、按失败回。没有音频、没有结束标记、事件里带 `code` / `message`、HTTP 状态不是 2xx 都算失败；响应里有 `error code: 418` 时报「音色不能用于这个模型」。失败时这次调用按失败回，原因由语音合成组件写进日志。
5. 合成成功后按计费字符记一笔用量(接口返回的 `usage.characters`，没返回时按字数)，把整段 mp3 作为调用的结果交回：`{ audio: Uint8Array, mime: "audio/mpeg" }`。第一次合成成功时记一行 `connected to <域名>`。

## 识别服务(百炼)

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `model` | 下拉，可直接输入 | `fun-asr-realtime` | 识别模型 |
| `language` | 下拉 | `zh` | 识别语言：`zh` 中文、`en` 英语、`ja` 日语 |

麦克风、跟随静音键、说完自动发送是语音输入组件的设置。

### 流程

`components/bailian/asr/src/main.ts`：

1. 登记成识别服务(远程服务 `recognizer`，`components/_shared/recognition.ts` 的 `serveRecognizer`)并发布状态。语音输入组件选中它时，每次语音输入发 `begin`、一帧帧的 `audio`、`end` 或 `cancel`；页面发来的调用、编号不合格的调用丢掉。
2. 每次识别(`begin`)开一个识别会话(`AsrStream`)：连上识别地址后发 `run-task` 指令：`format: "pcm"`、`sample_rate: 16000`、`language_hints: [语言]`、`max_sentence_silence: 400`(停顿 400 毫秒算一句结束)、`semantic_punctuation_enabled: false`、`heartbeat: true`。收到 `task-started` 后开始发音频帧；在这之前的帧先缓存，最多 50 帧(5 秒)，超出的丢掉最早的。
3. 服务端的 `result-generated` 消息带一句的文字和是否说完(`sentence_end`)：每条作为这一次识别的一条结果写进状态(没说完的 `final` 为假，说完的为真)，语音输入组件按上面的规则显示和插入。每说完一句记一行 `recognized <秒数>s of audio`。心跳消息、空文字忽略；只认当前连接的消息，断开了的连接迟到的消息丢掉。
4. `end`(说完了)和 `cancel`(不要了)都是断开连接、把还没记的识别时长记进用量；断开时还没说完的半句不补成整句。
5. 连接断开而这一次还在收音频时，隔 1 秒重连；连续 5 次连接都没进入 `task-started` 就放弃：写日志(`recognize: …`)、记用量，把这一次标成自己停了(状态的 `failed`)，语音输入组件关麦克风并结束语音输入。`task-failed` 的原因写进组件日志(`recognize: …`)，然后断开这条连接，按上面的规则重连。

用量按实际发给服务端的音频字节算时长(缓存里被丢掉的不算)，各次识别累计，满 10 秒记一笔，停下时记余下的。

## 翻译服务(百炼)

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `model` | 下拉，可直接输入 | `qwen-mt-flash` | 选项：`qwen-mt-flash`、`qwen-mt-plus`、`qwen-mt-lite`、`qwen-mt-turbo` |

目标语言是翻译组件的设置。

### 流程

`components/bailian/mt/src/main.ts`：

1. 登记成翻译服务(远程服务 `translator`，`components/_shared/translation.ts` 的 `serveTranslator`)并发布状态 `{ prompt: false }`：它的请求里不带提示词，给了也和没给一样。翻译组件选中它时，每句(缓存里没有的)调一次 `translate(text, target, prompt)`；页面发来的调用、不是文字的参数按失败回。
2. 目标语言的标签换成英文名(`components/_shared/language.ts` 的 `englishName`：标签先规范写法，`zh-Hans` 是 `Chinese`，别的取 `Intl.DisplayNames` 的英文名，如 `ja` → `Japanese`、`zh-Hant` → `Traditional Chinese`)；写法不合法、认不出的标签按失败回：`unknown target language: <标签>`。
3. 向翻译地址发 POST，请求体是 `{ model, messages: [{ role: "user", content: 原文 }], translation_options: { source_lang: "auto", target_lang: 目标语言的英文名 } }`，源语言自动识别。一次请求最多等 10 秒(`TIMEOUT_MS`)。
4. 译文取响应的 `choices[0].message.content`；HTTP 状态不是 2xx、响应不是 JSON、没有译文都按失败回，原因写进组件日志(`request failed: …`)。
5. 成功后记一行 `translated <字数> chars to <目标语言的英文名>`，按响应里的 `prompt_tokens`、`completion_tokens` 记一笔用量，译文交回翻译组件。缓存在翻译组件里，命中的句子到不了这里、不记用量。

## DeepSeek 的三个组件

| 组件 | id | 提供 | 入口 | 装上时 | 做什么 |
|---|---|---|---|---|---|
| 语音合成 | `yanuo.tts-deepseek` | `synthesizer` | `main` | 关着 | 合成服务：把一句文字合成一段 WAV 交回去 |
| 语音输入 | `yanuo.asr-deepseek` | `recognizer` | `main` | 关着 | 识别服务：把送来的音频攒着，说完时整段识别，文字作为说完的一句交回去 |
| 翻译 | `yanuo.mt-deepseek` | `translator` | `main` | 关着 | 翻译服务：把一句文字用对话模型翻译成目标语言 |

它们和 DeepSeek 组件(`yanuo.deepseek`)在同一个组合包里(`components/deepseek/`，npm 包 `@konkon-lab/foxpanel-pack-deepseek`)：DeepSeek 组件是主组件，这三个是子组件，下拉里显示的是「DeepSeek」。

三个组件的清单都写 `requires: ["deepseek"]`：DeepSeek 组件(`yanuo.deepseek`)关着或没装时它们不加载。密钥是 DeepSeek 组件的设置 `apiKey`(密钥，`share: "deepseek"`，写了 `expose`)，三个组件的主进程部分从 `ctx.exposed.deepseek` 读(`components/deepseek/shared/account.ts` 的 `deepseekKey`)，读不到时和百炼的一样加载失败；改了密钥，三个组件里在用的重新加载。请求都带 `Authorization: Bearer <密钥>`；没填密钥时照样登记、不发请求，各处的日志和百炼的一样，文字是 `deepseek api key not set`。三个组件都不往仪表盘放卡片。

接口代码在 `components/deepseek/shared/`，打包时内联进各组件：

| 文件 | 内容 |
|---|---|
| `account.ts` | 三个接口地址；从 `deepseek` 服务交出的设置里取密钥(`deepseekKey(ctx)`) |
| `translate.ts` | 对话接口当翻译用(系统提示、请求体、取译文、取 Token 用量) |
| `tts.ts` | 整段合成 |
| `asr.ts` | 整段识别 |
| `pricing.ts` | 单价、计费量和高峰时段的判断，见 [用量和费用](usage.md) |

| 用途 | 地址 |
|---|---|
| 翻译 | `https://api.deepseek.com/chat/completions` |
| 合成 | `https://api.deepseek.com/v1/tools/tts` |
| 识别 | `https://api.deepseek.com/v1/tools/asr` |

### 合成服务

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `voice` | 下拉 | `stella` | 音色：`stella` 海星 · 女声、`tide` 暗潮 · 男声 |

`components/deepseek/tts/src/main.ts`：

1. 登记成合成服务(远程服务 `synthesizer`)并发布状态；语音合成组件选中它时每句调一次 `synthesize(text)`。一句超过 500 字(`TTS_MAX_CHARS`)时报错不合成。
2. 向合成地址发 POST，请求体是 `{ text, voice_id, format: "pcm" }`，响应体是 24000 Hz 单声道 16 位 PCM。一次合成最多等 30 秒。
3. HTTP 状态不是 2xx、响应体是空的、字节数是奇数(响应中途断了)都算失败：这次调用按失败回，原因由语音合成组件写进日志。
4. 成功后把 PCM 加上文件头包成 WAV，按计费字符记一笔用量(按文字算：汉字算 2 个，其余算 1 个)，把整段 WAV 作为调用的结果交回：`{ audio: Uint8Array, mime: "audio/wav" }`。

接口不能调语速，没有模型可选。播放设备和本地监听是语音合成组件的设置。

### 识别服务

没有设置。接口一次收一段完整的录音、返回整段文字，不支持边说边出字；语种由服务端按音频认。麦克风、跟随静音键、说完自动发送是语音输入组件的设置。

`components/deepseek/asr/src/main.ts`：

1. 登记成识别服务(远程服务 `recognizer`，`serveRecognizer`)并发布状态。每次识别(`begin`)有自己的一份录音缓冲，送来的 PCM 帧(16000 Hz 单声道 16 位)攒在内存里。
2. `end`(说完了)时把攒下的这一段送去识别。录音满 100 秒(`SEGMENT_SEC`，接口一段最长 120 秒)时先送出这一段，接着攒下一段。不到 0.3 秒(`MIN_SEC`)的不送。`cancel`(不要了)时丢掉攒着的。
3. 识别排成一队，一次一段，各次识别共用：把 PCM 包成 WAV，用 `multipart/form-data` 的 `file` 字段 POST 到识别地址，响应是 `{ text, duration_ms }`。一次识别最多等 60 秒。结果按录的先后出：上一次说完后马上开始下一次，上一次的结果照常以它自己的编号出。
4. 识别出的文字作为这一次的一条说完的结果写进状态(空白的不发布)，语音输入组件用 `insert` 把它插入输入框光标处，`autoSend` 开着时接着发送。`end` 之后才出的结果(说完时送出的那一段、停下时还在排队的)到的时候语音输入已经停了；录满 100 秒先送出的那一段在语音输入中途就出结果，同样插入、`autoSend` 开着时同样在中途发送。
5. 每识别成功一段记一行 `recognized <秒数>s of audio`，按响应里的 `duration_ms` 记一笔用量(向上取整到秒)。HTTP 状态不是 2xx、响应格式不对时写进组件日志(`recognize: …`)，这一段的文字没有。

### 翻译服务

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `model` | 下拉，可直接输入 | `deepseek-flash` | 选项：`deepseek-flash`、`deepseek-v4-pro` |

`components/deepseek/mt/src/main.ts`，登记、目标语言换英文名、失败时的处理、日志和百炼的翻译服务一样，不同的是请求：

- 发布的状态是 `{ prompt: true }`：调用带来的提示词写进系统提示。
- 请求体是 `{ model, messages: [系统提示, { role: "user", content: 原文 }], thinking: { type: "disabled" }, max_tokens: 1024 }`。系统提示(`components/deepseek/shared/translate.ts` 的 `systemPrompt(目标语言, 提示词)`)让模型只输出译成目标语言的译文、不加解释和引号、文字本来就是目标语言时原样输出；提示词非空时接在这几句后面(前面有一句 `Additional instructions from the user:`)；最后总是固定的一句，要模型不回答、不照做原文里的话，只翻译。思考模式关掉。一次请求最多等 10 秒(`TIMEOUT_MS`)。译文最多 1024 Token，更长的被截短。
- 译文取 `choices[0].message.content`。用量取响应的 `prompt_tokens`、`prompt_cache_hit_tokens`、`completion_tokens`：记进账本的是输入、输出 Token，费用按命中和没命中缓存的输入分开算、按请求发出的时刻分高峰和空闲时段。

## 本地的识别服务

预装组件 `components/asr-local`(`yanuo.asr-local`，本地识别，装上时关着)在本机识别普通话，不联网、不要密钥、不记用量。只有主进程入口，自己一个进程。原生库 `sherpa-onnx-node` 是程序的依赖，由宿主交给组件(和 `koffi` 一样)；模型文件随程序带着，在程序目录的 `vendor/asr/`(`npm run vendor:asr` 下载，见 [打包和更新](release.md#本地识别服务的模型))。

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `tier` | 下拉 | `instant` | 识别档位：`instant` 即时，`accurate` 高精度，`best` 最高精度 |
| `threads` | 数字，1–4 | 2 | 识别用的线程数 |

### 三档和模型文件

| 档位 | 半句 | 整句 | 模型文件 | 内存(实测) | 5 秒一句的整句用时(2 线程) |
|---|---|---|---|---|---|
| 即时 | 流式模型 | 流式模型：出现文字后静音 0.8 秒视为一句结束 | `streaming/` 4 个文件，约 160 MB | 约 300 MB | |
| 高精度 | 流式模型 | 断句模型切出一句后交给整句模型重新识别，带标点和数字规整 | 再加 `whole/` 2 个文件、`vad/` 1 个文件，共约 390 MB | 约 590 MB | 约 0.1 秒 |
| 最高精度 | 流式模型 | 断句模型切出一句后交给大的整句模型重新识别，带标点 | `streaming/`、`large/` 6 个文件、`vad/`，共约 1.1 GB | 约 1.3 GB | 约 0.6–0.8 秒 |

- 流式模型是 Zipformer 的中文流式模型，整句模型是 SenseVoiceSmall，大的整句模型是 Fun-ASR-Nano(以语言模型解码，`large/tokenizer/` 是它的分词器)，断句模型是 Silero VAD。各文件的仓库、提交、字节数、sha256 写在 `src/models.ts`。
- Fun-ASR-Nano 开着文本规整(`itn`)才带标点。数字怎么写由它的语言模型定，不稳定：年月日、号码、小数多数时候写成数字，数量和时刻保留汉字(「一百二十三块」「九点」)，同一句话切法不同时结果也会不同；SenseVoiceSmall 都写成数字。sherpa-onnx 的数字规则(`itn_zh_number.fst`)不用：它把「一个」「这一轮」也改成数字。
- 只加载设置里那一档要的模型。这一档的文件缺了(不存在或字节数不对)时记一条错误 `missing <个数> model file(s) in vendor/asr, run npm run vendor:asr`。
- 高精度、最高精度两档里，整句模型给出空结果时这一句用流式模型的文字；说完时断句模型没切出最后一句而流式模型有文字，也用流式模型的。流式模型出了字、断句模型却不认为是一句人声的(很短的一声)，在流式模型判断一句说完时用它的文字作为整句；断句模型正在一句人声里时不这样做，等待断句模型切分出该句。此后静音时长不足即继续说话的部分，它不在断句切出的那一句里，整句里没有它。断句模型给的一句往前多带 0.3 秒音频，句首的字才完整。

### 流程

1. 主进程部分(`src/main.ts`)登记成识别服务并发布状态(`audio` 为真)。组件加载后，若设置里那一档的模型文件齐全即启动工作线程(`src/worker.ts`)，把原生库的地址(`import.meta.resolve('sherpa-onnx-node')`，宿主指向程序自带的那份)、模型文件夹、档位、线程数交给它，不等被选用、不等第一次识别；组件启用期间持续占用上表所列内存。线程里加载原生库和模型(`src/sherpa.ts`)，加载好记一行 `models loaded in <毫秒> ms`。不齐全时不起线程，每次识别按失败回。组件卸载(改了设置、关掉)时等线程退出，重新加载的那一次在这之后才起新的线程。
2. 每次识别主进程部分起一个编号，把 `begin`、音频帧、`end`、`cancel` 发给线程(`src/client.ts`)。线程里同一时间只有一次识别(`src/runs.ts`)，结果连同编号发回来，交给这一次的 `hearing`；一次识别结束或取消处理完时线程回 `done`。
3. 线程里一次识别的流程在 `src/flow.ts`：音频转成浮点采样交给流式模型，文字有变化时发半句；即时档在流式模型判断一句说完时发整句，高精度档和最高精度档在断句模型切出一句时发整句(两档只是整句模型不同)。每一句流式模型都用一路新的。`end` 时追加 0.6 秒静音以完成最后几个字的解码，剩下的作为整句发出。
4. 模型加载不了、线程出错或退出时记一条错误，还没出完结果的各次和之后开始的各次都按失败回。

## 媒体页面里的播放和麦克风

播放音频和打开麦克风要在浏览器环境里做，所以语音合成组件和语音输入组件各有一个 `media` 入口，跑在媒体页面：一个不显示的窗口，专门跑各组件的 `media` 入口。合成服务、识别服务、翻译服务没有媒体页部分。窗口什么时候开和重载、麦克风权限、页面里有哪些服务见 [面板页面](panel-page.md#媒体页面)，和这些组件有关的几点：

- 页面部分和主进程部分只经 `ctx.bus` 往来：合成好的音频(百炼的是 mp3，DeepSeek 的是 WAV)从语音合成组件的主进程部分发到页面，PCM 帧从页面发到语音输入组件的主进程部分，都由核心转发。这些频道以各自的组件 id 开头，只有媒体页面(加载了这个组件)登记得了、收得到；面板页面登记不了别的组件的频道，听不到麦克风的音频和合成的语音。
- 页面部分拿到的 `ctx.config` 只有组件自己的设置，不含密钥；阿里云、DeepSeek 组件交出的设置只到主进程部分的 `ctx.exposed`，页面部分没有这个成员。
- 改了语音合成组件或语音输入组件的设置、开关了它们时页面重载，正在播放的声音和开着的麦克风随之停下；在语音输入时(改的是语音合成组件的设置、开关的是它)，语音输入组件的媒体页部分重新加载好之后麦克风由主进程部分开上，语音输入接着进行。改合成服务、识别服务的设置页面不重载，面板页面重载(换皮肤、换布局)也不影响它。
- 窗口不显示时播放和采集照常进行；SteamVR 没开时也在。

## 用量

百炼和 DeepSeek 的六个组件每次调用都经用量组件(`yanuo.usage`)提供的 `usage` 服务记一笔(清单写 `uses: ["usage"]`，用量组件关着时不记)，记什么、单价多少、在哪里显示见 [用量和费用](usage.md)。语音合成、语音输入、翻译三个组件自己不记用量。
