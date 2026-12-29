# 语音合成、语音输入、翻译

发送时朗读、按语音输入按钮说话进输入框、发送前翻译，预装的组件分三部分：语音合成、语音输入、翻译三个组件(键盘的扩展)；提供合成、识别、翻译这三种能力的云服务两套——对接阿里云百炼的三个组件、对接 DeepSeek 的三个组件；在本机运行的服务。这篇讲这些组件的设置、流程和数值，以及它们在媒体页面里怎么播放和用麦克风。本文依次介绍三个组件的共同机制，语音合成、语音输入、翻译三个组件，然后是百炼的三个，DeepSeek 的在 [DeepSeek 的三个组件](#deepseek-的三个组件) 一节，本机运行的在 [本地的合成服务](#本地的合成服务)、[本地的识别服务](#本地的识别服务)、[本地的翻译服务](#本地的翻译服务) 三节。

## 三个组件和它们选用的服务

| 组件 | id | 提供 | 选用(用的能力) | 入口 | 装上时 | 做什么 |
|---|---|---|---|---|---|---|
| 语音合成 | `yanuo.tts` | `output` | 合成服务 `synthesizer` | `main` + `media` | 关着 | 发送时把译文交给选用的合成服务合成，播放到选定的设备 |
| 语音输入 | `yanuo.asr` | `dictation` | 识别服务 `recognizer` | `main` + `media` | 关着 | 语音输入按钮交给它：采集麦克风，把音频送给选用的识别服务，识别结果交给输入法组件 |
| 键盘翻译 | `yanuo.mt` | `translation` | 翻译服务 `translator` | `main` | 关着 | 发送前把原文交给选用的翻译服务翻译成目标语言 |

三样功能都分两层(层次见 [总体结构](architecture.md#五层))：

- 上面三个组件是键盘的扩展(功能层)，各实现输入法组件定的一个远程服务(`output`、`dictation`、`translation`，约定见 [SDK](sdk.md#输入法组件规定的三个接口))。它们自己不合成、不识别、不翻译：播放和播放设备、麦克风和跟随静音键、目标语言和译文缓存由这三个组件负责，其余工作交由所选用的服务完成。
- 合成服务、识别服务、翻译服务(能力层)是实现远程服务 `synthesizer`、`recognizer`、`translator` 的组件。这三份约定在平台的 SDK 里(见 [SDK](sdk.md#合成服务的约定synthesizer))，不属于上面三个组件：任何功能在清单 `requires` 里写上名字都能用，预装的截图翻译组件也用 `translator`(见「别的组件用翻译服务」)。预装的是百炼和 DeepSeek 各三个，加上本地的合成服务、识别服务、翻译服务，其他组件按约定实现后同样可供选用。同一种服务可以同时开着几个，仅被选用的服务接收调用。
- 一种服务全程序只选用一次：用到它的每个功能在自己的设置里显示同一项选用，在一处改，别处随之改变(见下一节)。

### 选用和开关

三个组件都有一项设置 `provider`(选用组件，`role: "provider"`)，值为所选服务的组件 id，空 = 没选。这个值不存在组件自己的设置里，读写的是 `synthesizer` / `recognizer` / `translator` 的选用记录：为记录中的组件(已安装)；无记录时为该服务当前生效的提供者(启用的提供者仅有一个时即为该组件)，都没有时是空。所以启用的提供者仅有一个时不必选择；别的功能里 `service` 相同的选用组件设置项(截图翻译组件的「翻译服务」)读写的是同一条记录，两处显示的总是同一家。组件的开关只管这个组件自己：关掉翻译组件不影响截图翻译用翻译服务。选用和开关的关系(规则见 [组件格式](components.md#设置config)和 [组件管理](component-manager.md#改动))，下面以语音合成为例，另外两个一样：

- 语音合成开着时在主窗口保存 `provider`，选中的合成服务连同它必需的服务(百炼的要阿里云组件，DeepSeek 的要 DeepSeek 组件)在同一次保存里打开。
- 语音合成关着时保存 `provider` 只记进选用记录；之后在主窗口打开语音合成，所选的服务及其必需的服务一并启用。
- 在 VR 键盘的「发送到」里打开语音合成只动它自己的开关，选中的合成服务关着时不会被打开。
- 更换所选服务后，原服务保持启用，不会自动停用。
- 所选服务被卸载时清除选用记录：剩余启用的合成服务仅有一个时 `provider` 为该服务，否则为空。

### 服务可用状态

三个组件的主进程部分都用 `ctx.relay.use(…)` 使用自己那种服务生效的提供方，根据所选服务的可用状态登记或撤销登记(`components/_shared/chosen.ts` 的 `followChosen`)：

- 所选服务**可用**时才登记为 `output` / `dictation` / `translation`：生效的提供方就是设置 `provider` 里的组件，且已发布状态。生效的提供方或其状态变化时重新判断，可用与否未变时不作处理。两者只在改选之后、本组件以新设置重载之前不同，这时按不可用处理，重载后以新的设置登记。
- 未选择服务或所选服务不可用(已停用、加载出错、它必需的服务关着、它的进程停着)时不登记，已有的登记予以撤销。不换成别的服务。
- 组件日志里的四句：

| 日志 | 级别 | 什么时候 |
|---|---|---|
| `no synthesizer is selected`(另两个是 `no recognizer is selected`、`no translator is selected`) | 警告 | 加载时 `provider` 是空的 |
| `using <组件 id>` | 信息 | 所选服务可用，本组件完成登记 |
| `<组件 id> stopped` | 警告 | 所选服务由可用变为不可用，本组件撤销登记 |
| `<组件 id> is not running` | 警告 | 已选择服务，但加载后 5 秒(`SETTLE_MS`)内始终不可用；每次加载最多记录一次 |

「语音输入」「键盘翻译」开着但没选服务、或所选服务不可用时，`dictation` / `translation` 没有它的登记。这时 `dictation` / `translation` 选用的是它的话，其他同名提供者不会替代(远程服务仅采用被选用的提供者，见 [组件进程](component-process.md#远程服务))：没有语音输入、发送时不翻译。自己提供 `dictation` 或 `translation` 的组件要起作用，须被选用为该服务的提供者。

键盘状态的 `outputs`(「发送到」里的开关)是按清单列的，语音合成已启用但不可用时仍列于其中，发送内容无法送达该目标。

## 语音合成组件

语音合成组件是一个发送目标。播放、输出到播放设备还是虚拟麦克风、本地监听由其负责，合成交由所选用的合成服务；预装的三个合成服务为 `yanuo.tts-bailian`、`yanuo.tts-deepseek` 和在本机合成的 `yanuo.tts-local`。

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `provider` | 选用组件(`role: "provider"`，`service: "synthesizer"`) | 空 | 合成服务：下拉里是装着的、清单 `provides` 里有 `synthesizer` 的组件(组合包里的子组件显示主组件的名字，预装的两个是「阿里云」「DeepSeek」)；空 = 没选 |
| `output` | 分段按钮 | `device` | 输出到：`device` 播放设备；`virtualMic` 虚拟麦克风——声音送进核心的虚拟麦克风(`ctx.virtualMic`)，别的程序把它当麦克风收到，要先在设置页的「虚拟麦克风」一节装好 |
| `outputDevice` | 音频输出设备 | 系统默认 | 播放到哪个设备；只在 `output` 为 `device` 时显示(`visible`) |
| `monitor` | 开关 | 开 | 本地监听：同时在监听设备上播放一份 |
| `monitorDevice` | 音频输出设备 | 系统默认 | 监听设备 |

清单的 `contributes.dashboard` 把这五项放成仪表盘上的「语音」卡(右列)。

### 流程

主进程部分 `components/tts/src/main.ts`，媒体页部分 `components/tts/src/media.ts`，两边之间的频道在 `components/tts/src/channels.ts`。下面五步是 `output` 为 `device` 时的；`virtualMic` 时前三步相同，其余见「输出到虚拟麦克风」。

1. 主进程部分用 `ctx.relay.use('synthesizer', { waitMs: 45000 })` 使用生效的合成服务。所选服务可用时登记为发送目标(远程服务 `output`，状态里 `live` 为假)，不可用时撤销登记，见上文「服务可用状态」。
2. 仅接收发送操作，不接收自动送出和 PIN 的实时内容。收到发送时取 `spoken`(译文，没翻译时等于原文)，去掉首尾空白，空的跳过。
3. 合成排队，一次一句：调用所选服务的 `synthesize(text)`，最多等 45 秒(`SYNTHESIZE_WAIT_MS`)。轮到该句时所选服务已不可用，记 `synthesize failed: <组件 id> is not running`；交回来的不是 `{ audio: Uint8Array, mime: 字符串 }`，记 `synthesize failed: <组件 id> returned something other than audio`；合成服务报的错、超时未响应同样记为 `synthesize failed: …`。失败的那一句不读，后面的句子照常合成。组件卸载(停用、改了设置)时队列作废：排队中的句子不合成，正在合成的一句不播放，均不记日志。
4. 合成成功记一行 `<组件 id> synthesized <字数> chars in <秒数>s`，把 `{ audio, mime }` 经总线频道 `yanuo.tts/play` 发给媒体页部分。
5. 媒体页部分排队播放，一次一句：用 `Audio` 播放到 `outputDevice`(`setSinkId`，空 = 系统默认)；`monitor` 开着且 `monitorDevice` 和 `outputDevice` 不同时，同一段同时在监听设备上播放，两边都播完才播下一句。两个设备相同时只播一份。收到的不是 `{ audio: Uint8Array, mime: 字符串 }` 的不播，记 `play skipped: not audio`；播放失败写进组件日志(`play failed: …`)。

没朗读时按日志分辨：没选合成服务是 `no synthesizer is selected`，所选服务不可用时为 `<组件 id> is not running` 或 `<组件 id> stopped`，合成出了错才是 `synthesize failed: …`；输出到虚拟麦克风时还有 `virtual microphone is not ready`、`sentence <编号> dropped: …`、`sentence <编号> ended early: …` 和 `<句数> sentence(s) dropped: the virtual microphone stopped`。

### 输出到虚拟麦克风

`output` 为 `virtualMic` 时声音不在播放设备上播，送进编号 0 的虚拟麦克风。送进去的是 48 kHz 单声道 16 位小端 PCM(`MIC_SAMPLE_RATE`)，一块最多 48000 字节(0.5 秒，`MIC_CHUNK_BYTES`)。

- 登记：所选合成服务可用之外，还要虚拟麦克风的状态(`ctx.virtualMic.state`)里编号 0 的那支 `ready` 为真才登记为发送目标；不为真时撤销登记，记一行 `virtual microphone is not ready`(连续不能用期间只记一次，核心尚未告知状态时不记)，为真了重新登记(`ctx.virtualMic.watch`)。这一层在 `src/gate.ts` 的 `gatedServing`：按条件登记和撤销，返回只有 `close()` 的把手，由 `followChosen` 的 `serve` 返回。
- 主进程部分给合成好的每一句一个编号 `seq`(从 1 起)，把 `{ seq, audio, mime }` 经 `yanuo.tts/play` 发给媒体页部分。
- 媒体页部分排队解码，一次一句：用 48 kHz 的离线上下文解码(`new OfflineAudioContext(1, 1, 48000).decodeAudioData`，解出来就是 48 kHz，不建 `AudioContext`、不占用播放设备)，`OfflineAudioContext(1, 采样数, 48000)` 把各声道混成单声道，量化成 16 位，按序切成块，经频道 `yanuo.tts/pcm` 发回 `{ seq, index, last, pcm }`；解不了或没有声音时发 `{ seq, failed: true }`，记 `decode failed: …`。各句的块不交错。没有 `seq` 的记 `play skipped: no sentence number`。
- `monitor` 开着时解码成功的句子另外在 `monitorDevice` 上播放(和 `outputDevice` 相同也播)，一次一句，和解码各排各的队。
- 主进程部分(`src/mic-feed.ts` 的 `micFeed`)把收到的消息收窄后依次处理：一句的第 0 块到时 `await ctx.virtualMic.begin(seq, 0)`，各块按 `index` 的顺序 `audio(seq, pcm)`，`last` 为真的那一块之后 `end(seq)`。`begin` 回 false 时记 `sentence <编号> dropped: the virtual microphone did not take it`，这一句余下的块不送，也不改在播放设备上播。块的序号对不上记 `… dropped: chunks out of order`，采样不合格(不是二进制数据、空的、字节数是奇数或超过一块的上限)记 `… dropped: not PCM`，这一句作废、已开始的那一段 `cancel`。不在等的编号(没发过的、送完的、作废的、解码失败的、收不齐的)的块不处理；媒体页部分一条消息都没发回的句子只留最近 32 句。
- 交给虚拟麦克风的声音最多比实际时间超前 10 秒(`LEAD_MS`)：记着这一轮第一块交出的时刻和交出的声音的时长，下一块交出前超前 10 秒以上时等到不超前那么多才交，后面的块和句子跟着等(核心给一个组件排队的采样有上限，超出的丢掉)；交出的声音按实际时间已经放完时，这一轮从当前时刻重新算。很长的文本因此完整送出，声音不中断。
- 收不齐的句子：媒体页部分一句发完才发下一句，所以一句的消息(块或解码失败)到时，编号比它小、还在等的句子不等了——已开始的那一段 `end`，交出去的照常放完，记 `sentence <编号> ended early: the rest of it did not arrive`；一块都没到的记 `sentence <编号> dropped: no samples arrived`。后面的句子不排在它后面等。
- 虚拟麦克风中途不能送声音(编号 0 的麦克风 `ready` 变为假)时，在等的句子全部作废，记 `<句数> sentence(s) dropped: the virtual microphone stopped`，排着的块不送也不等，超前量从头算；核心在麦克风断开时已丢掉交出去的声音。
- 组件卸载时排着没交出的块都不送。

## 语音输入组件

语音输入组件实现远程服务 `dictation`。麦克风、跟随 VRChat 静音键、说完自动发送由其负责，识别交给选用的识别服务；预装的三个识别服务为 `yanuo.asr-bailian`(边说边出字)、`yanuo.asr-deepseek`(停下后整段识别)和在本机识别的 `yanuo.asr-local`(边说边出字)。识别服务在状态里写着要不要音频(`audio`)：预装的三个识别服务均需要音频；不要音频的识别服务自己取得声音(比如调用系统里别的语音输入工具)，选用它时语音输入组件不开麦克风、不送音频，其余流程不变。

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `provider` | 选用组件(`role: "provider"`，`service: "recognizer"`) | 空 | 识别服务：下拉里是装着的、清单 `provides` 里有 `recognizer` 的组件(显示的名字同合成服务)；空 = 没选 |
| `micDevice` | 音频输入设备 | 系统默认 | 麦克风；选用的识别服务不要音频时不起作用 |
| `followMute` | 开关 | 开 | 跟随 VRChat 静音键，见下 |
| `autoSend` | 开关 | 关 | 说完自动发送：每识别完一句自动发送；停下后才识别的服务在识别完成后发送 |
| `autoStop` | 下拉 | `3` | 自动结束：`off` 关闭、`3`、`5`、`10` 秒；连续没有声音达到所选时间后结束语音输入，见下文「音量和自动结束」 |
| `punctuation` | 下拉 | `smart` | 标点：`smart` 智能标点、`full` 完整标点、`space` 空格代替标点、`bare` 不显示句末标点，见下文「标点」 |

识别模型、识别语言是各家识别服务自己的设置。语音输入组件不往仪表盘放卡片。

### 音量和自动结束

语音输入组件发布的 `dictation` 状态(`DictationState`)是 `{ waits: true, level, ending }`，键盘面板据此画语音条和浮窗(见 [面板页面](panel-page.md#语音条和按住说话))。计算在纯函数 `components/asr/src/level.ts`。

- **音量**(`levelOf`)：麦克风的每一帧(100 毫秒)发给识别服务的同时算一次——均方根换成分贝，-55 dBFS 记 0、-10 dBFS 记 1，线性映射、夹在 0–1。收音期间每帧发布一次 `level`，说话结束、放弃、识别服务自行停止时归为 `null`。识别服务不要音频(状态的 `audio` 为假)时没有帧，`level` 一直是 `null`。
- **自动结束**(`Quiet`)：只对不是按住开始的一次(`start(hold)` 的 `hold` 为假：语音输入按钮、跟随静音键)、设置 `autoStop` 不是 `off`、识别服务要音频时生效。响度高于 -42 dBFS 的一帧算有声音，使计时归零；连续没有声音满所选时间的一半起发布 `ending`(`left` 是剩余毫秒，`span` 是所选时间的一半)，满所选时间时记 `no sound: stopped listening`，按说话结束处理(关麦克风、发 `end`)并发 `dictationEnded`。时间按帧的时长累加，不读时钟。
- **结果到齐**：说话结束(`stop`)后记下这一次的编号，所选识别服务的状态里 `done` 或 `failed` 等于它时发一次 `dictationSettled`；放弃(`drop`)时还在等的一次、在语音输入时识别服务自行停止、开始时状态不合约定，同样发一次。键盘在此之前保留这一次语音输入(语音条、浮窗显示「正在识别」)。
- 界线(-55、-10、-42 dBFS)是按开着降噪的麦克风估的，没有在实机上对着不同的麦克风和环境核对过：环境噪声高于 -42 dBFS 时不会自动结束，说话声低于它时会被提前结束。

### 标点

标点由识别服务给出，语音输入组件按设置 `punctuation` 处理识别出的文字(纯函数 `components/asr/src/punctuation.ts` 的 `shape`)，与选用哪一家识别服务无关：

| 方式 | 句中的标点 | 句末的句号 | 句末的问号、叹号 |
|---|---|---|---|
| `smart`(默认) | 保留 | 移除 | 保留 |
| `full` | 保留 | 保留，句末没有标点时补上 | 保留 |
| `space` | 替换为空格 | 移除 | 移除 |
| `bare` | 保留 | 移除 | 移除 |

- 断句的标点是 `。．｡.，、､；：？！,;:?!…‥`。半角的标点夹在半角字母、数字之间时属于数字或单词(`3.5`、`10:30`)，`space` 方式保留。
- `smart` 只移除句末恰好一个句号；省略号(连续的点)和句末连着的几个标点保持不变。
- `full` 补的句号：句子以汉字、假名结尾时是 `。`，其余是 `.`；没说完的半句不补。识别服务不提供标点时(本地识别服务的「即时」档)，只有这一种方式改变文字，且只在句末补句号。
- 处理后为空的一句(整句只有标点)按没有结果处理。
- 识别服务把一段话分成几句交回时，前一句句末被移除的标点在句中，应当保留：`Results` 记录最近插入的一句和它被移除的部分，下一句(含它的半句)到达时，键盘状态里输入框光标之前的文字仍以该句结尾、没有选区、不在输入中，就把被移除的部分补在这一句之前(`space` 方式补一个空格)。`今天好累。` 和 `明天再说。` 分两句交回，输入框里是 `今天好累。明天再说`。输入框已被修改、该句已自动发送、所选服务停止过时不补。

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

1. 主进程部分用 `ctx.relay.use('recognizer')` 使用生效的识别服务，用 `ctx.relay.use('keyboard')` 读键盘状态、把结果交给输入法组件(清单里 `recognizer`、`keyboard`、`osc` 均为可选)。所选服务可用时登记为 `dictation` 的提供方(`components/_shared/ime-services.ts` 的 `serveDictation`)，不可用时撤销登记，见上文「服务可用状态」。它的登记生效着时输入状态的 `canDictate` 为真，语音输入按钮才起作用。`start`、`stop` 仅接受主进程组件的调用，页面发来的调用予以忽略。
2. 每次识别有一个编号(`session`)：从加载时的毫秒时间起，每次开始加 1。发给识别服务的每个调用都带着它，识别服务出的每条结果也带着它。
3. 按下语音输入按钮或按住空格调 `start(hold)`：编号加 1，向所选服务发送 `begin(session)`，它状态里的 `audio` 为真时让媒体页部分开麦克风，为假时不开(下面第 4 步没有，其余各步照旧，关麦克风的消息照发)。此时若所选服务的状态不符合约定，则不开始，记一行警告，发 `dictationEnded` 让键盘结束语音输入；所选服务不可用时语音输入没有登记，收不到 `start`。
4. 媒体页部分(`components/_shared/media/mic.ts`)用 `getUserMedia` 打开 `micDevice`(单声道，开回声消除和降噪)，在 16000 Hz 的 `AudioContext` 里用 AudioWorklet 把浮点采样转成 16 位 PCM，累积满一帧后发回主进程部分。开和关排成一队依次做。主进程部分在麦克风开着时将每一帧发送给所选服务：`audio(session, pcm)`；其余时间收到的帧予以丢弃。
5. 再按语音输入按钮调 `stop`(**说完了**)：关麦克风，发 `end(session)`。本次识别的结果仍照常等待：停下后才识别的服务这时才出结果。在语音输入时键盘状态里 `dictating` 变成假也同样按说话结束处理。
6. **放弃**(`drop`)：关麦克风，上次放弃之后有过识别时发送 `cancel(session)`(包括说话已结束、结果尚未到齐的识别)，到这时为止各次识别的结果都不用(编号小于下一次的)。用在：键盘的状态变成 `null`(输入法组件关了、停了)、所选服务停止、`dictation` 的登记转为待命(同名的提供者里选用的是别的组件)、组件卸载。
7. 麦克风打不开时媒体页部分把原因发回来，主进程部分写日志(`cannot open microphone: …`)，若处于语音输入中，则按说话结束处理并发送 `dictationEnded`。
8. 两部分各自加载时同步一次麦克风状态：主进程部分加载时发一次关麦克风(组件进程重启后，媒体页面里的麦克风可能还开着)；媒体页部分加载好时往 `yanuo.asr/ready` 报一次，主进程部分在麦克风该开着时(在语音输入并且所选服务需要音频)收到就再发一次开麦克风，别的时候不动。媒体页面在语音输入中重载、按下语音输入按钮时媒体页部分还没加载好，麦克风均由此重新开启。

识别结果写在识别服务发布的状态里(`RecognizerState`，见 [SDK](sdk.md#识别服务的约定recognizer))，语音输入组件读取所选服务的状态：

- 状态不符合约定(不是对象，`audio`、`final` 不是布尔，`seq`、`session`、`failed`、`done` 不是非负的安全整数，`text` 不是字符串)时予以忽略。
- 按序号 `seq` 去重(没有新结果的发布，如 `failed` 变化，序号不变)：`seq` 比记着的大才是一条没用过的结果。所选服务不可用时，已记录的序号归零；此后首次读取的状态(包括加载时已存在的状态)仅记录序号，不采用其结果。序号一次跳了不止 1 记一行警告 `<组件 id>: results skipped: seq … -> …`，序号变小记 `<组件 id>: seq went back: … -> …`，不用；两句在一次加载里各只记一次。
- 一条没用过的结果，编号介于放弃时设定的下限与当前编号之间的才予以采用，文字去掉首尾空白、按标点方式处理(见上文「标点」)：

| 结果是哪一次的 | 没说完的半句(`final` 为假) | 说完的一句(`final` 为真) |
|---|---|---|
| 当前这一次，并且在语音输入 | `dictated(text, false)`：显示在输入框光标处；空的也发，用来清除半句 | 非空的 `dictated(text, true)`：清除显示着的半句，把输入中的拼写上屏后插入输入框光标处 |
| 当前这一次，已停止语音输入 | 不用 | 同上 |
| 更早的一次(已说完且未被放弃) | 不用 | 非空的 `insert(text)`：插入输入框光标处，新一次正在显示的半句保持不变 |

- 用了的说完的一句，`autoSend` 开着时紧接着发一次「发送」操作(`act({ kind: 'send' })`)，这一句经翻译后交给各发送目标。
- 在语音输入并且状态的 `failed` 等于当前的编号(识别服务自行停止或无法开始)：关麦克风，记一行警告 `<组件 id> stopped recognizing`，发 `dictationEnded`。这一条和序号无关，首次读取的状态同样适用此条。

`dictated`、`insert`、`act`、`dictationEnded` 都经远程服务 `keyboard` 发(`tell`)；输入法组件仅接受生效的语音输入提供方发来的 `dictated` 和 `dictationEnded`。

### 跟随 VRChat 静音键

`followMute` 开着且有 `osc` 服务时，语音输入组件订阅 VRChat 的 `/avatar/parameters/MuteSelf`(值为 `true` 或 `1` 表示静音)，代码在 `components/_shared/follow-mute.ts`：

| VRChat | 键盘正在语音输入 | 动作 |
|---|---|---|
| 取消静音 | 否 | 开始语音输入 |
| 静音 | 是 | 停止语音输入 |
| 其他情况 | | 不动 |

开始和停止发的是和语音输入按钮一样的 `dictate` 操作，手动按按钮照常能用。仅在本组件的 `dictation` 登记生效时响应：未选择识别服务、所选服务不可用、同名的提供者里选用的是别的组件时不响应；键盘没有状态时也不动。订阅用 `ctx.inject(['osc'], …)`，OSC 组件关着时这一项不生效，语音输入的其他部分不受影响。订阅存在时 OSC 组件才开接收，见 [OSC 服务](osc.md)。

`followMute` 和 `autoSend` 都开着时：在 VRChat 里取消静音说话，每句识别出来就发送。

## 翻译组件

翻译组件是翻译(远程服务 `translation`)。目标语言、最近译文的缓存由其负责，翻译交给选用的翻译服务；预装的三个翻译服务为 `yanuo.mt-bailian`、`yanuo.mt-deepseek` 和在本机翻译的 `yanuo.mt-local`。

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `provider` | 选用组件(`role: "provider"`，`service: "translator"`) | 空 | 翻译服务：下拉里是装着的、清单 `provides` 里有 `translator` 的组件(显示的名字同合成服务)；空 = 没选 |
| `target` | 下拉 | `ja` | 目标语言，值是语言标签：`ja` 日语、`en` 英语、`zh-Hans` 简体中文、`zh-Hant` 繁体中文、`ko` 韩语、`yue` 粤语、`fr` 法语、`de` 德语、`es` 西班牙语、`ru` 俄语 |

翻译模型是各家翻译服务自己的设置。清单的 `contributes.dashboard` 把 `provider`、`target` 放成仪表盘上的「翻译」卡(右列)，标题旁带组件开关。

### 流程

`components/mt/src/main.ts`：

1. 用 `ctx.relay.use('translator')` 使用生效的翻译服务。所选服务可用时登记为翻译(`components/_shared/ime-services.ts` 的 `serveTranslation`)，不可用时撤销登记，见上文「服务可用状态」。输入法组件在发送、自动送出、PIN 之前调它的 `translate(text)`(见 [输入法](input-method.md))；`translation` 没有生效的提供方时原文直接作为译文。页面发来的调用、不是文字的参数按失败回。
2. 第 2–5 步在使用侧共用的 `components/_shared/translator-client.ts` 里(`translatorClient`)，翻译组件仅指定交由哪个翻译服务处理。原文去掉首尾空白；空的不翻译，返回空文字。
3. 缓存：目标语言、提示词、原文 → 还在翻译的或翻译好的译文，最多 50 句(`CACHE`)，满了删最早放进去的。命中的直接用，不发请求；同一句尚在翻译中时再次请求，等待的是同一个请求。失败的条目从缓存中移除。所选服务停止时清空缓存(它重载之后译文可能不一样)。
4. 调用所选服务的 `translate(text, target, prompt)`，`target` 是设置里的语言标签，`prompt` 总是空串(翻译组件不带提示词)。计时 12 秒(`ANSWER_MS`)：到时按失败回，错误是 `<组件 id> did not answer in 12s`。交回来的去掉首尾空白后不是非空文字的，按失败回：`<组件 id> returned something other than text`。翻译服务报的错原样回。
5. 成功时把去掉首尾空白的译文交回输入法组件。

三个时限从里到外：翻译服务自己的请求最多等 10 秒，翻译组件等翻译服务 12 秒，输入法组件等翻译组件 15 秒(远程服务等结果的调用默认等这么久，`src/main/relay.ts` 的 `CALL_MS`)。翻译出错、超时、交回来的不是文字时，这一句用原文发送，输入法组件的日志里记 `translate failed: …`；翻译服务自己的日志里另有一行原因(`request failed: …`、没填密钥的那一行)。翻译组件自身仅记录「服务可用状态」一节的四条日志。

发送目标收到的 `spoken` 即为译文：聊天框显示「原文（译文）」(见 [OSC 服务](osc.md))，语音合成读译文。

### 别的组件用翻译服务

翻译服务 `translator` 是平台 SDK 里的能力约定，任何功能都能用，不必经过翻译组件：主进程组件在清单 `requires` 里写 `"translator": { "optional": true }`，用同一个文件的 `chosenTranslator(ctx, provider, 缓存条数)` 调用所选的翻译服务(`ctx.relay.use('translator')`)，`provider` 是自己设置里那一项的值。预装的截图翻译组件这样用(见 [截图翻译](screen-translate.md))，它给的提示词仅在该服务的状态为 `prompt: true` 时附带；翻译组件关着、没装时它照常翻译。

用哪一家全程序只选用一次，记在 `translator` 的选用记录里。用翻译服务的功能各在自己的设置里放一个选用组件的设置项(`role: "provider"`，`service: "translator"`)：翻译组件的「翻译服务」和截图翻译组件的「翻译服务」读写的都是这条记录，在一处改，另一处显示的随之改变，生效的翻译服务就是这一家。没选过、而开着的翻译服务恰好一个时用的是它，不必选择；所选服务没开时没有生效的。在主窗口保存这项设置时，所选的翻译服务连同它必需的服务一并打开(规则同上文「选用和开关」，以保存的那个功能开着为前提)。

- `chosenTranslator` 提供不可用的原因(`fault`，可用时为 `null`)和所选服务发布的状态(`state`，不可用时为 `null`)。可用的条件和 `followChosen` 一样看设置的值：值为空是 `unselected`(`no translator is selected`)；生效的提供方不是所选的，或它没发布 `{ prompt: 布尔值 }` 时是 `stopped`(`<组件 id> is not running`)。不可用时清空缓存，`translate` 以括号里的文字抛出异常。
- 本地的翻译服务按提供方把手上的 `used`(登记生效着、有在用的组件清单 `requires` 里写了 `translator`，见 [SDK](sdk.md))提前加载模型：截图翻译开着、选中的是它时模型加载着。

## 百炼的三个组件

| 组件 | id | 提供 | 入口 | 装上时 | 做什么 |
|---|---|---|---|---|---|
| 语音合成 | `yanuo.tts-bailian` | `synthesizer` | `main` | 关着 | 合成服务：使用 CosyVoice 将一句文字合成为 mp3 并返回 |
| 语音输入 | `yanuo.asr-bailian` | `recognizer` | `main` | 关着 | 识别服务：使用百炼的实时识别模型识别收到的音频，在说话过程中输出半句和整句 |
| 翻译 | `yanuo.mt-bailian` | `translator` | `main` | 关着 | 翻译服务：把一句文字用 Qwen-MT 翻译成目标语言 |

它们和阿里云组件(`yanuo.aliyun`)在同一个组合包里(`components/bailian/`，npm 包 `@konkon-lab/foxpanel-pack-bailian`，子文件夹 `account`、`tts`、`asr`、`mt`)：阿里云组件是主组件，这三个是它下面的子组件，组件页里列在「阿里云」下面，语音合成、语音输入、翻译三个组件选用它们的下拉里显示的是「阿里云」(见 [主窗口](main-window.md#组合包))。四个组件一起安装、更新、卸载，各自单独开关和设置。

三个都是服务组件，只有主进程入口，运行于组件进程([组件进程](component-process.md))。「提供」一栏是清单 `provides` 里写的名字，分别由语音合成、语音输入、翻译三个组件选用，被选中后才接收调用。清单的 `requires` 里都写 `"aliyun": {}`：阿里云组件(`yanuo.aliyun`)停用或未安装时它们不加载。三个组件都不往仪表盘放卡片。

接口代码三个组件共用，放在 `components/bailian/shared/`，打包时内联进各组件：

| 文件 | 内容 |
|---|---|
| `account.ts` | 从 `aliyun` 服务交出的设置里取密钥和接口地址(`bailianAccount(ctx)`) |
| `endpoints.ts` | 接入域名 → 合成、识别、翻译的接口地址 |
| `tts.ts` | CosyVoice 流式合成(SSE 分事件、帧解析、自定义音色选模型) |
| `asr.ts` | 实时识别(WebSocket 会话、各模型的 `run-task` 参数、消息解析、断线重连) |
| `translate.ts` | Qwen-MT 翻译(请求体、输入和输出 Token) |
| `pricing.ts` | 单价和计费函数，见 [用量和费用](usage.md) |

这些组件里共用的代码在 `components/_shared/`：

| 文件 | 内容 |
|---|---|
| `chosen.ts` | 根据所选服务的可用状态登记或撤销登记(`followChosen`)，语音合成、语音输入、翻译三个组件用 |
| `exposed.ts` | 读清单 `requires` 的服务交出的设置(`exposedText`)，读不到时抛出；百炼和 DeepSeek 的六个组件取密钥用 |
| `ime-services.ts` | 登记成发送目标、语音输入、翻译(远程服务 `output`、`dictation`、`translation`)：发布状态，仅接受主进程组件发起的调用，收窄后交给组件自己的实现 |
| `speech.ts` | 登记成合成服务(远程服务 `synthesizer`，`serveSynthesizer`)：发布状态，仅接受主进程组件发起的调用，文字收窄后交给组件自己的合成函数 |
| `recognition.ts` | 登记成识别服务(远程服务 `recognizer`，`serveRecognizer`)：把一次次识别分开，收到的调用收窄后交给组件自己的实现，实现出的结果按约定写进状态。实现的 `end` 返回 promise 时，它完成之前收到的取消和组件卸载仍告知实现 |
| `translation.ts` | 登记成翻译服务(远程服务 `translator`，`serveTranslator(ctx, { prompt, translate })`)：发布状态 `{ prompt }`(是否采用提示词)，仅接受主进程组件发起的调用，文字、目标语言和提示词收窄后交给组件自己的翻译函数(提示词去掉首尾空白) |
| `chat-translate.ts` | 经 OpenAI 兼容的对话接口翻译一段(`chatTranslate(地址, 密钥, 请求体)`)：10 秒时限、状态码检查、取译文和 `usage`、失败的文字，Token 数的收窄(`tokenCount`)；百炼和 DeepSeek 的翻译服务用 |
| `translator-client.ts` | 翻译服务的使用侧：把一段交给一个翻译服务，计时 12 秒、收窄交回来的结果、缓存最近的译文(`translatorClient`，翻译组件用)；调用设置里选用的翻译服务、说明它为何不可用(`chosenTranslator`，截图翻译组件用)；别的组件发布的 `translator` 状态的收窄(`translatorState`) |
| `language.ts` | 语言标签的规范写法(`canonicalTag`)、在某种语言里的名字(`languageName`)、英文名(`englishName`)，翻译服务的请求和提示词里用 |
| `pcm.ts` | 语音输入的音频格式常量，媒体页部分和主进程部分都按它；总线送来的一帧转成字节 |
| `wav.ts` | 单声道 16 位 PCM 和浮点采样的换算(`fromPcm`、`toPcm`；语音合成组件送入虚拟麦克风的采样、本地的识别服务和合成服务用)；WAV 文件加文件头、取出 PCM(DeepSeek 的合成服务、识别服务和本地的合成服务用) |
| `model-runner.ts` | 本地模型的调度(`ModelRunner`)，本地的合成服务和翻译服务用，规则见 [本地模型的加载和释放](#本地模型的加载和释放) |
| `abortable.ts` | 等一件事的结果，信号先中止时不再等；本地模型的调度和 DeepSeek 识别服务的取消用 |
| `settings.ts` | 按类型读取组件的设置，不合格时抛出(见 [组件管理](component-manager.md#改动))；本地的合成服务、识别服务、翻译服务用 |
| `own-name.ts` | 本组件在清单里的名字(`ownName`)，从应用信息取；本地的合成服务、识别服务、翻译服务和截图翻译组件用作状态栏项的名字 |
| `media/mic.ts` | 媒体页面里的麦克风采集(语音输入组件的媒体页部分) |
| `follow-mute.ts` | 跟随 VRChat 静音键 |
| `usage.ts` | 记一笔用量 |

单元测试在 `test/chosen.test.ts`、`test/tts.test.ts`、`test/tts-media.test.ts`、`test/asr.test.ts`、`test/asr-mic.test.ts`、`test/mt.test.ts`、`test/chat-translate.test.ts`、`test/translator-client.test.ts`、`test/recognition.test.ts`、`test/language.test.ts`、`test/wav.test.ts`、`test/own-name.test.ts`、`test/ime-services.test.ts`、`test/bailian*.test.ts`、`test/deepseek*.test.ts`；本地的三个服务在 `test/tts-local*.test.ts`、`test/asr-local*.test.ts`、`test/mt-local.test.ts`，本地模型的调度在 `test/model-runner.test.ts`，模型文件的下载在 `test/download.test.ts`、`test/model-library.test.ts`。

## 密钥和接口地址

密钥和域名是阿里云组件的设置(`components/bailian/account/component.json`)，两项都写了 `expose`。三个组件的清单 `requires` 了它提供的 `aliyun` 服务，主进程部分从 `ctx.exposed.aliyun` 读这两项(`components/bailian/shared/account.ts` 的 `bailianAccount`；规则见 [SDK](sdk.md#读别的组件交出的设置ctxexposed))；它们自己的 `ctx.config` 里只有各自的设置。`aliyun` 服务生效的提供者没交出这两项时(换成了别的组件来提供、它没写 `expose`)三个组件加载失败，运行日志里是 `load failed: service "aliyun" exposes no settings`(一项都没交出)或 `load failed: service "aliyun" does not expose "apiKey"`(没有这一项)。在阿里云组件里改了密钥或域名，三个组件里在用的重新加载。

| 设置 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `apiKey` | 密钥，`share: "aliyun-bailian"`，`expose` | 空 | 百炼 API Key |
| `domain` | 文字，`expose` | `dashscope.aliyuncs.com` | 接入域名 |

域名取用前去掉首尾空白、协议头和路径并转小写。结果为空时三个组件加载失败，组件页显示加载失败，运行日志里是 `load failed: bailian endpoint domain not set`；填好或重置为默认值后重新加载。三个接口地址：

| 用途 | 地址 |
|---|---|
| 合成 | `https://<域名>/api/v1/services/audio/tts/SpeechSynthesizer` |
| 识别 | `wss://<域名>/api-ws/v1/inference` |
| 翻译 | `https://<域名>/compatible-mode/v1/chat/completions` |

请求都带 `Authorization: Bearer <密钥>`。未填写密钥时三个组件仍正常登记(可被选用、状态可用)，但不发送请求：

| 组件 | 没填密钥时 |
|---|---|
| 合成服务 | 合成按失败回：语音合成组件的日志里是 `synthesize failed: bailian api key not set`，这一句不读 |
| 识别服务 | 每次开始识别在自己的日志里记 `bailian api key not set`(错误)，将本次识别标记为无法开始；语音输入组件记 `yanuo.asr-bailian stopped recognizing` 并结束语音输入 |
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
| `model` | 下拉，可直接输入 | `qwen-audio-3.1-asr-flash-message` | 识别模型，选项：`qwen-audio-3.1-asr-flash-message`、`qwen-audio-3.1-asr-flash-streaming`、`qwen-audio-3.0-asr-flash-streaming`、`fun-asr-realtime`、`fun-asr-realtime-2026-02-28`、`paraformer-realtime-v2`；都是实时识别的模型，直接输入的模型名也按实时识别的接口调用 |
| `language` | 下拉 | `zh` | 识别语言：`zh` 中文、`en` 英语、`ja` 日语 |

麦克风、跟随静音键、说完自动发送是语音输入组件的设置。

### 流程

`components/bailian/asr/src/main.ts`：

1. 登记成识别服务(远程服务 `recognizer`，`components/_shared/recognition.ts` 的 `serveRecognizer`)并发布状态。语音输入组件选中它时，每次语音输入发 `begin`、一帧帧的 `audio`、`end` 或 `cancel`；页面发来的调用、编号不合格的调用予以忽略。
2. 每次识别(`begin`)开一个识别会话(`AsrStream`)：连接识别地址后发 `run-task` 指令：`format: "pcm"`、`sample_rate: 16000`、`language_hints: [语言]`、`max_sentence_silence: 400`(停顿 400 毫秒算一句结束)、`heartbeat: true`；`qwen-audio-3.1-asr-flash-message` 和 `qwen-audio-3.1-asr-flash-streaming` 另带 `vad_model: "near_meeting_16k"`(近距离拾音的断句模型)，前者再带 `intermediate_result_enabled: true`(它默认只出整句)，这两项在 `asr.ts` 的 `MODEL_PARAMETERS`。收到 `task-started` 后开始发音频帧；此前的帧暂存于缓存，最多 50 帧(5 秒)，超出时丢弃最早的帧。
3. 服务端的 `result-generated` 消息带一句的文字和是否说完(`sentence_end`)：每条作为这一次识别的一条结果写进状态(没说完的 `final` 为假，说完的为真)，语音输入组件按上面的规则显示和插入。每说完一句记一行 `recognized <秒数>s of audio`。心跳消息、空文字忽略；仅处理当前连接的消息，已断开连接的迟到消息予以丢弃。
4. `end`(说话结束)和 `cancel`(放弃)都是断开连接、把还没记的识别时长记进用量；断开时尚未结束的半句不转为整句。
5. 连接断开而这一次还在收音频时，隔 1 秒重连；连续 5 次连接都没进入 `task-started` 就放弃：写日志(`recognize: …`)、记用量，把这一次标成自己停了(状态的 `failed`)，语音输入组件关麦克风并结束语音输入。`task-failed` 的原因写进组件日志(`recognize: …`)：在 `task-started` 之前收到的(模型名不对、所选模型在这个接入域名下不可用)不重连，这一次直接按放弃处理，不换别的模型；在 `task-started` 之后收到的断开这条连接，按上面的规则重连。

用量按实际发给服务端的音频字节算时长(缓存中被丢弃的部分不计)，各次识别累计，满 10 秒记一笔，停下时记余下的。

## 翻译服务(百炼)

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `model` | 下拉，可直接输入 | `qwen-mt-flash` | 选项：`qwen-mt-flash`、`qwen-mt-plus`、`qwen-mt-lite`、`qwen-mt-turbo` |

目标语言由调用方给：翻译组件和截图翻译组件各有自己的「目标语言」设置。

### 流程

`components/bailian/mt/src/main.ts`：

1. 登记成翻译服务(远程服务 `translator`，`components/_shared/translation.ts` 的 `serveTranslator`)并发布状态 `{ prompt: false }`：其请求不含提示词，传入的提示词不起作用。它被选用时，使用方(翻译组件、截图翻译组件)每句(缓存里没有的)调一次 `translate(text, target, prompt)`；页面发来的调用、不是文字的参数按失败回。
2. 目标语言的标签换成英文名(`components/_shared/language.ts` 的 `englishName`：标签先规范写法，`zh-Hans` 是 `Chinese`，别的取 `Intl.DisplayNames` 的英文名，如 `ja` → `Japanese`、`zh-Hant` → `Traditional Chinese`)；写法不合法、认不出的标签按失败回：`unknown target language: <标签>`。
3. 向翻译地址发 POST，请求体是 `{ model, messages: [{ role: "user", content: 原文 }], translation_options: { source_lang: "auto", target_lang: 目标语言的英文名 } }`，源语言自动识别。请求和取译文在 `components/_shared/chat-translate.ts`，一次请求最多等 10 秒(`TIMEOUT_MS`)。
4. 译文取响应的 `choices[0].message.content`；HTTP 状态不是 2xx、响应不是 JSON、没有译文都按失败回，原因写进组件日志(`request failed: …`)。没有译文时的原因取响应里 `error` 的 `message`，其次 `code`，都没有时为响应的正文。
5. 成功后记一行 `translated <字数> chars to <目标语言的英文名>`，按响应里的 `prompt_tokens`、`completion_tokens` 记一笔用量，译文交回调用方。缓存在使用侧，命中缓存的句子不会传到此处，不记用量。

## DeepSeek 的三个组件

| 组件 | id | 提供 | 入口 | 装上时 | 做什么 |
|---|---|---|---|---|---|
| 语音合成 | `yanuo.tts-deepseek` | `synthesizer` | `main` | 关着 | 合成服务：将一句文字合成为一段 WAV 并返回 |
| 语音输入 | `yanuo.asr-deepseek` | `recognizer` | `main` | 关着 | 识别服务：缓存收到的音频，说话结束时整段识别，文字作为完整的一句返回 |
| 翻译 | `yanuo.mt-deepseek` | `translator` | `main` | 关着 | 翻译服务：把一句文字用对话模型翻译成目标语言 |

它们和 DeepSeek 组件(`yanuo.deepseek`)在同一个组合包里(`components/deepseek/`，npm 包 `@konkon-lab/foxpanel-pack-deepseek`)：DeepSeek 组件是主组件，这三个是子组件，下拉里显示的是「DeepSeek」。

三个组件的清单 `requires` 里都写 `"deepseek": {}`：DeepSeek 组件(`yanuo.deepseek`)停用或未安装时它们不加载。密钥是 DeepSeek 组件的设置 `apiKey`(密钥，`share: "deepseek"`，写了 `expose`)，三个组件的主进程部分从 `ctx.exposed.deepseek` 读(`components/deepseek/shared/account.ts` 的 `deepseekKey`)，读不到时和百炼的一样加载失败；改了密钥，三个组件里在用的重新加载。请求都带 `Authorization: Bearer <密钥>`；未填写密钥时仍正常登记、不发请求，各处的日志和百炼的一样，文字是 `deepseek api key not set`。三个组件都不往仪表盘放卡片。

接口代码在 `components/deepseek/shared/`，打包时内联进各组件：

| 文件 | 内容 |
|---|---|
| `account.ts` | 三个接口地址；从 `deepseek` 服务交出的设置里取密钥(`deepseekKey(ctx)`) |
| `translate.ts` | 将对话接口用于翻译(系统提示、请求体、命中和未命中缓存的 Token) |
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
3. HTTP 状态不是 2xx、响应体是空的、字节数为奇数(响应中途中断)都算失败：这次调用按失败回，原因由语音合成组件写进日志。
4. 成功后把 PCM 加上文件头包成 WAV，按计费字符记一笔用量(按文字算：汉字算 2 个，其余算 1 个)，把整段 WAV 作为调用的结果交回：`{ audio: Uint8Array, mime: "audio/wav" }`。

接口不能调语速，没有模型可选。播放设备和本地监听是语音合成组件的设置。

### 识别服务

没有设置。接口一次收一段完整的录音、返回整段文字，不支持边说边出字；语种由服务端根据音频识别。麦克风、跟随静音键、说完自动发送是语音输入组件的设置。

`components/deepseek/asr/src/main.ts`：

1. 登记成识别服务(远程服务 `recognizer`，`serveRecognizer`)并发布状态。每次识别(`begin`)有自己的一份录音缓冲，收到的 PCM 帧(16000 Hz 单声道 16 位)缓存在内存中。
2. `end`(说话结束)时将缓存的这一段送去识别。录音满 100 秒(`SEGMENT_SEC`，接口一段最长 120 秒)时即送出当前一段，继续缓存下一段。不到 0.3 秒(`MIN_SEC`)的不送。`cancel`(放弃)和组件卸载时丢弃已缓存的音频，排队中尚未上传的各段也不上传(说完之后才取消的同样如此)。
3. 识别排成一队，一次一段，各次识别共用：把 PCM 包成 WAV，用 `multipart/form-data` 的 `file` 字段 POST 到识别地址，响应是 `{ text, duration_ms }`。一次识别最多等 60 秒。结果按录的先后出：上一次结束后立即开始下一次，上一次的结果照常以它自己的编号出。取消时已上传的一段不占用队列，后续的识别无须等待其响应；该段的文字不发布，响应到达时仍记用量，出错时不记日志。
4. 识别出的文字作为这一次的一条说完的结果写进状态(空白的不发布)，语音输入组件用 `insert` 把它插入输入框光标处，`autoSend` 开着时接着发送。`end` 之后才出的结果(说完时送出的那一段、停下时还在排队的)到的时候语音输入已经停了；录满 100 秒先送出的那一段在语音输入中途就出结果，同样插入、`autoSend` 开着时同样在中途发送。
5. 每识别成功一段记一行 `recognized <秒数>s of audio`，按响应里的 `duration_ms` 记一笔用量(向上取整到秒)。HTTP 状态不是 2xx、响应格式不对时写进组件日志(`recognize: …`)，这一段的文字没有。

### 翻译服务

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `model` | 下拉，可直接输入 | `deepseek-flash` | 选项：`deepseek-flash`、`deepseek-v4-pro` |

`components/deepseek/mt/src/main.ts`，登记、目标语言换英文名、请求的时限、失败时的处理、日志和百炼的翻译服务一样，不同的是请求体和用量：

- 发布的状态是 `{ prompt: true }`：调用带来的提示词写进系统提示。
- 请求体是 `{ model, messages: [系统提示, { role: "user", content: 原文 }], thinking: { type: "disabled" }, max_tokens: 1024 }`。系统提示(`components/deepseek/shared/translate.ts` 的 `systemPrompt(目标语言, 提示词)`)让模型只输出译成目标语言的译文、不加解释和引号、文字本来就是目标语言时原样输出；提示词非空时接在这几句后面(前面有一句 `Additional instructions from the user:`)；最后总是固定的一句，要求模型不回答、不执行原文中的指令，只翻译。关闭思考模式。译文最多 1024 Token，更长的被截短。
- 译文取 `choices[0].message.content`。用量取响应的 `prompt_tokens`、`prompt_cache_hit_tokens`、`completion_tokens`：记进账本的是输入、输出 Token，费用按命中和没命中缓存的输入分开算、按请求发出的时刻分高峰和空闲时段。

## 本地的合成服务

预装组件 `components/tts-local`(`yanuo.tts-local`，本地语音，装上时关着)在本机显卡上合成，不要密钥、不记用量，模型下载完成后无需联网。主进程部分自己一个进程；主窗口部分往组件详情里放「模型文件」「音色」两节；媒体页部分只用来试听音色。引擎是程序目录里的 `vendor/tts/qwen.dll`(`npm run vendor:tts` 构建，见 [打包和更新](release.md#本地合成服务的引擎))，经 `koffi` 调，用 Vulkan 运行于显卡；模型是 Qwen3-TTS，不随程序带，由用户下载。处理器要有 AVX2。

可通过文字描述生成音色：音色设计模型(VoiceDesign)按描述生成一段语音，保存后即为该音色的参考音频；合成时由 Base 模型依据参考音频发声，所以每句都是同一个人。组件附带六个预制音色，只用它们时不需要设计音色的模型。音色都是合成的，不是真人录音。

### 设置

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `size` | 下拉 | `1.7b` | 合成模型：`1.7b` 标准，`0.6b` 节省显存 |
| `language` | 下拉 | `auto` | 朗读语言：`auto` 自动，或语言标签 `zh`、`ja`、`en`、`ko`、`de`、`fr`、`ru`、`pt`、`es`、`it` 之一。自动时按文字判断(假名是日语，谚文是韩语，汉字是汉语，西里尔字母是俄语，其余按英语) |
| `idle` | 数字，0–120 | 10 | 闲置达到该分钟数后释放模型；0 表示始终保留 |
| `folder` | 文字 | 空 | 模型文件夹的完整路径；空 = `<数据文件夹>/tts-local/models/`。填的不是完整路径时组件加载失败，原因写在组件页 |

### 模型文件

| 一组 | 文件 | 大小 | 显存(实测) |
|---|---|---|---|
| 合成模型(标准) | 说话用的 1.7B 模型、编解码器 | 2.21 GB | 约 2.8 GB，显卡驱动有时再多占约 0.5 GB |
| 合成模型(节省显存) | 说话用的 0.6B 模型、编解码器 | 1.20 GB | 约 1.8 GB |
| 音色设计模型 | 设计音色的 1.7B 模型、编解码器 | 2.17 GB，已经有合成模型时只需再下 1.90 GB | 约 2.4 GB |

文件名、字节数、sha256 和下载源写在 `src/models.ts`。下载和删除用的是和本地的翻译服务同一份代码(`components/_shared/model-library.ts`，见 [模型文件的下载](#模型文件的下载))。两组同时只下一组。换合成模型的大小要另外下载，不自动下。

### 流程

1. 未下载模型时仍登记为合成服务，调用按失败回(`speak models not downloaded`)。
2. 选中的合成服务是它、有开着的组件要用合成服务、模型下载齐全时预加载合成模型；不再选中、用合成服务的组件均停用时释放。加载完先说一句热身，让驱动把着色器编译好，热身没出声音时按加载失败。这台电脑上首次加载约十余秒，之后约 3 秒。
3. 一句最多 500 字(`MAX_CHARS`)，从收到到合成完最多 40 秒(`SYNTHESIZE_MS`，比语音合成组件等的 45 秒短)，排队和加载模型都算在内：到时这一句按失败回，正在说的停下，仍在队列中的句子轮到时不再处理，后面的句子照常。去掉表情和引擎的控制记号，汉语里五位以上、后面没有单位的数字逐位读；超过 80 字的在标点处分段合成，再拼接。未生成声音时更换种子重试一次，仍无声音则判定失败。结果是 24 kHz 单声道 16 位的 WAV，开头约半秒的停顿不裁。
4. 显存里同时只有一组模型(见 [本地模型的加载和释放](#本地模型的加载和释放))：设计音色时释放合成模型，下一句到来时重新加载，各约 3 秒。闲置 `idle` 分钟后释放，设计音色的那组闲置 2 分钟即释放；空闲时每 10 秒检查一次，剩余显存低于 256 MB 时同样释放。
5. 加载之前看显卡剩多少显存(`src/speaker.ts`、`src/gpu.ts`)，不够这组模型用的加 0.5 GB 时不加载，也不自动换成小的模型，差多少写在组件详情里。电脑上有几块显卡时看专用显存最大的那块；都没有专用显存时按剩余 0 处理，不加载。无法读取显存(系统的性能计数器停用、损坏)时不核对、仍加载，日志里记一条警告 `cannot read GPU memory, models are loaded without checking it: <原因>`。
6. 和游戏共用一张显卡：本进程的显卡调度优先级设成空闲，仅使用游戏剩余的显卡时间。显卡被占满、说话时 1 秒没出新的音频时恢复正常优先级，本句合成完成后再降低优先级；加载和预热期间不降低优先级。系统不让改优先级时记一条警告 `cannot set the GPU scheduling priority: <原因>`，合成不受影响。
7. 组件卸载(改了设置、关掉)时正在说的停下，模型释放完毕、进行中的下载结束后卸载才完成：改了设置重新加载的那一次此后才加载模型、继续下载。
8. 状态栏有一项：下载模型时显示进度；选中的合成服务是它、有组件要用时，加载模型的时候是等待，说话用的模型加载着是正常，没加载是空闲。

### 音色

- 一个音色是一个文件夹：`voice.json`(名字、描述、参考音频里说的话)和 `sample.wav`(参考音频)。组件带着的在组件的 `voices/` 里，自己设计的在 `<数据文件夹>/tts-local/voices/`。选用哪个记在组件数据里，换音色不重新加载模型。
- 一次设计造三个候选(`TAKES`)：同一段话、不同的种子。候选存不进磁盘时记一条错误，本次候选仍可试听和保存。候选的响度调到一样再试听和保存(`src/wav.ts` 的 `level`：按 ITU-R BS.1770-4 测积分响度——K 加权、400 毫秒的块、-70 LUFS 的绝对门限和 -10 LU 的相对门限，停顿不计——调到 -22 LUFS，峰值不超过 0.95；随组件带的音色也调到这个响度)：合成的句子与参考音频响度一致。保存时起名字，保存后立即选用；没保存的候选存在 `<数据文件夹>/tts-local/takes/`，改了设置、重启程序之后还在，重新生成、保存了其中一个时清除。描述仅支持中文和英文。
- 引擎要的说话人向量和编码在第一次用这个音色时从参考音频取，按音频内容和取它的那个模型文件(sha256 的开头)存在 `<数据文件夹>/tts-local/timbres/`，删除后会重新提取；缓存的编码个数与帧数不一致时同样重新提取。

| 源文件 | 内容 |
|---|---|
| `main.ts` | 登记成合成服务、合成一句、提前加载；接收主窗口发来的操作，把状态发给主窗口 |
| `speaker.ts` | 加载一组模型(核对剩余显存、预热)，任务使用的合成和提取音色两项操作，使用显卡时让渡其他程序 |
| `qwen.ts` | 经 `koffi` 调引擎，语言标签在这里换成引擎的语言名；接口在 `engine.ts` |
| `gpu.ts` | 显卡调度优先级，读整张显卡的显存用量 |
| `text.ts` | 判断语言、清理文字、分段 |
| `voices.ts`、`wav.ts` | 音色、候选的存取；浮点采样和 WAV 的转换、响度 |
| `models.ts` | 各组模型的文件名、字节数、sha256、下载源 |
| `state.ts`、`channels.ts` | 给主窗口的状态的格式，总线频道 |
| `window.ts`、`ModelSection.vue`、`VoiceSection.vue`、`view.ts` | 主窗口部分：「模型文件」「音色」两节，收到的状态和发出的操作 |
| `media.ts` | 媒体页部分：试听。主进程部分交来的每一段带一个序号，播放结束或无法播放时回报序号；主进程部分仅采用当前片段的序号，前一段播放结束的通知延迟到达时不会将后一段误判为未在播放 |
| `design.ts` | 设计音色：造候选、候选的存取、存成音色 |
| `i18n.ts`、`locales.ts` | 主窗口部分的文案 |

测得的速度(RTX 5080，没开游戏)：合成用时约是音频时长的 0.15 倍，十几个字的一句约 0.4 秒。别的显卡上没有测过；只有核显时专用显存不够或没有，不加载。

## 本地的识别服务

预装组件 `components/asr-local`(`yanuo.asr-local`，本地识别，装上时关着)在本机识别普通话，不要密钥、不记用量，模型下载完成后无需联网。主进程部分自己一个进程；主窗口部分往组件详情里放「模型文件」一节(各档位的下载、取消、删除)。原生库 `sherpa-onnx-node` 是程序的依赖，由宿主交给组件(和 `koffi` 一样)；模型不随程序带，按档位下载到 `<数据文件夹>/asr-local/models/`。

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

- 流式模型是 Zipformer 的中文流式模型，整句模型是 SenseVoiceSmall，大的整句模型是 Fun-ASR-Nano(以语言模型解码，`large/tokenizer/` 是它的分词器)，断句模型是 Silero VAD。各文件的下载地址(固定提交)、字节数、sha256 写在 `src/models.ts`，下载源依次是 ModelScope、`huggingface.co`、`hf-mirror.com`，三处内容相同。
- 下载、续传和删除用 `components/_shared/model-library.ts`。几个档位共用的文件只存一份，删除一个档位时别的已下载完整的档位要用的文件保留；下载途中组件卸载的，下次加载时继续下载。下载进度显示在状态栏。
- Fun-ASR-Nano 开着文本规整(`itn`)才带标点。数字怎么写由它的语言模型定，不稳定：年月日、号码、小数多数时候写成数字，数量和时刻保留汉字(「一百二十三块」「九点」)，同一句话切法不同时结果也会不同；SenseVoiceSmall 都写成数字。sherpa-onnx 的数字规则(`itn_zh_number.fst`)不用：它把「一个」「这一轮」也改成数字。
- 只加载设置里那一档要的模型。这一档的文件不齐全(不存在或字节数不对)时每次识别按失败回，并记一条警告 `cannot recognize: the models of the <档位> mode are not downloaded`；不自动下载，也不改用别的档位。
- 高精度、最高精度两档里，整句模型给出空结果时这一句用流式模型的文字；说完时断句模型没切出最后一句而流式模型有文字，也用流式模型的。流式模型出了字、断句模型却不认为是一句人声的(很短的一声)，在流式模型判断一句说完时用它的文字作为整句；断句模型正在一句人声里时不这样做，等待断句模型切分出该句。此后静音时长不足即继续说话的部分，它不在断句切出的那一句里，整句里没有它。断句模型给的一句往前多带 0.3 秒音频，句首的字才完整。

### 流程

1. 主进程部分(`src/main.ts`)登记成识别服务并发布状态(`audio` 为真)。组件加载后，若设置里那一档的模型文件齐全即启动工作线程(`src/worker.ts`)，把原生库的地址(`import.meta.resolve('sherpa-onnx-node')`，宿主指向程序自带的那份)、模型文件夹、档位、线程数交给它，不等被选用、不等第一次识别；组件启用期间持续占用上表所列内存。线程里加载原生库和模型(`src/sherpa.ts`)，加载好记一行 `models loaded in <毫秒> ms`。不齐全时不起线程，下载使其齐全后随即启动。删除这一档的模型时，进行中的识别按失败回，线程退出后才删除文件；删除别的档位不影响线程。组件卸载(改了设置、关掉)时请求线程关闭并等它退出，模型还在加载时等加载完成后退出(原生库加载期间终止线程会使整个进程崩溃)，60 秒仍未退出时才终止；重新加载的那一次在这之后才起新的线程。
2. 每次识别主进程部分起一个编号，把 `begin`、音频帧、`end`、`cancel` 发给线程(`src/client.ts`)。线程里同一时间只有一次识别(`src/runs.ts`)，结果连同编号发回来，交给这一次的 `hearing`；一次识别结束或取消处理完时线程回 `done`。
3. 线程里一次识别的流程在 `src/flow.ts`：音频转成浮点采样交给流式模型，文字有变化时发半句；即时档在流式模型判断一句说完时发整句，高精度档和最高精度档在断句模型切出一句时发整句(两档只是整句模型不同)。每一句流式模型都用一路新的。`end` 时追加 0.6 秒静音以完成最后几个字的解码，剩下的作为整句发出。
4. 模型加载不了、线程出错或退出时记一条错误，还没出完结果的各次和之后开始的各次都按失败回；原因显示在「模型文件」一节的最上方。

## 本地的翻译服务

预装组件 `components/mt-local`(`yanuo.mt-local`，本地翻译，装上时关着)在本机翻译，不要密钥、不记用量，模型下载完成后无需联网。主进程部分自己一个进程；主窗口部分往组件详情里放「模型文件」一节(下载、取消、删除)。模型是 Hy-MT3-1.8B 的 IQ4_XS 量化(0.96 GB)，不随程序带，下载到 `<数据文件夹>/mt-local/models/`；运行库 `node-llama-cpp` 是程序的依赖，由宿主交给组件(和 `koffi` 一样)，只用处理器。翻译组件的十种目标语言都支持。

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `threads` | 数字，1–8 | 4 | 翻译用的线程数 |

| 源文件 | 内容 |
|---|---|
| `main.ts` | 登记成翻译服务，收主窗口发来的下载、取消、删除，把状态发给主窗口 |
| `llama.ts` | 用 `node-llama-cpp` 加载模型、回答一条提示词；接口在 `engine.ts` |
| `prompt.ts` | 提示词和用语表 |
| `models.ts` | 模型文件的文件名、字节数、sha256、下载源 |
| `state.ts`、`channels.ts` | 给主窗口的状态的格式，总线频道 |
| `i18n.ts`、`locales.ts` | 主窗口部分的文案 |
| `window.ts`、`ModelSection.vue`、`view.ts` | 主窗口部分：「模型文件」一节(共用控件 `components/_shared/window/ModelFiles.vue`)，收到的状态和发出的操作 |

流程：

1. 未下载模型时仍正常登记，每次翻译按失败回，日志里记 `translation failed: translation model not downloaded`。发布的状态是 `{ prompt: false }`：调用带来的提示词不看，模型用的是自己的那一条(`prompt.ts`)。
2. 选中的翻译服务是它、有用翻译服务的功能开着(翻译组件或截图翻译组件，按把手的 `used`)、模型下载齐全时预先加载(测得约 1–2 秒，占用约 1.3 GB 内存)；不再选中、用它的功能都停用时释放。闲置 10 分钟(`IDLE_MINUTES`)同样释放，下一句到来时重新加载。
3. 一句最多 250 个汉字或 500 个字母(`MAX_WEIGHT`，汉字、假名、谚文按两倍计；处理器空闲时约 270 个汉字用满 10 秒)，超出的直接按失败回；从收到到翻译完最多 10 秒(`ANSWER_MS`)，排队和加载模型都算在内：到时这一句立刻按失败回，正在翻译的停下，仍在队列中的句子轮到时不再处理。每句使用新会话，不沿用前一句的内容；取概率最高的字，同一句每次译文一样。
4. 提示词里的目标语言写中文名。原文里有用语表(`prompt.ts` 的 `TERMS`)里的词(头显、手柄、基站、追踪器、全身追踪)、目标语言是英、日、韩时(标签的大小写和地区不论)，把它的译法写在提示词前面。
5. 组件卸载(改了设置、关掉)时正在翻译的停下，模型释放完毕后卸载才完成：改了设置重新加载的那一次在这之后才加载模型。

模型文件的下载见 [模型文件的下载](#模型文件的下载)。下载时状态栏有一项显示进度。

测得的速度(Core Ultra 9 285K，没开游戏)：十几个字的一句，4 线程约 0.8 秒，2 线程约 1.3 秒。

## 本地模型的加载和释放

本地的合成服务和翻译服务用同一个调度(`components/_shared/model-runner.ts` 的 `ModelRunner`)，组件给出各组模型的名称、文件是否下载齐全、如何加载、闲置多久后释放：

- 任务逐个执行，按任务所需加载一组模型，同一时间只加载一组；闲置达到该组的时限时释放，有新任务时重新加载。组件另给出须提前释放的条件时(合成服务的剩余显存)，空闲期间每 10 秒检查一次。
- 文件未下载齐全时任务不排队、立即失败；排队期间文件被删除的，轮到时按同样的原因失败。两种情况均不记为加载失败。
- 最近一次加载失败的原因显示在组件详情里，加载成功、删除该组的文件时清除；删除另一组的文件时保留。
- 删除一组的文件排在同一个队里：队列中已有的任务完成后释放该组，再删除文件；另一组不受影响。
- 任务的时限到时立即失败，仍在排队的轮到时不再加载和执行。组件卸载时进行中和排队中的任务均立即失败，模型释放完毕后卸载才完成。

## 模型文件的下载

本地的合成服务、识别服务、翻译服务和截图翻译组件的模型由用户在组件详情的「模型文件」一节下载，四个组件用同一份代码：

| 文件 | 内容 |
|---|---|
| `components/_shared/download.ts` | 下载单个大文件：依次尝试各下载源，连接中断或 30 秒无响应时切换至下一个下载源继续下载；未完成部分保存在 `.part` 文件中，字节数和 sha256 均校验通过后才移至最终位置 |
| `components/_shared/model-library.ts` | 一个文件夹里的几组模型文件(`Library`)：哪些组已下载齐全、下载进度，下载、取消、删除；给主窗口部分的状态和状态栏的下载进度也由它给出 |
| `components/_shared/pack-state.ts` | 模型文件的状态(`LibraryState`：各组的进度、正在下载的组、最近一次下载失败的原因)和对模型文件的操作(`ModelsOp`：下载、取消、删除)的格式与收窄；主进程部分和主窗口部分都用。各组件的状态里它是 `library` 一项 |
| `components/_shared/fault.ts` | 失败的原因在状态里的写法：空间不足(`LowSpace`，下载时是磁盘，本地的合成服务加载模型时是显存)附带剩余与所需的字节数，其他情况为错误文字；主进程部分和主窗口部分都用 |
| `components/_shared/window/ModelFiles.vue`、`model-files.ts` | 「模型文件」一节的界面和文案 |
| `components/_shared/window/remote-state.ts` | 与本组件主进程部分的连接(`ownMain`)：它经 `ctx.state` 发布的状态(收窄失败或为 `null` 时保留上一份)，和经总线发往它的消息；各组件的 `view.ts` 用 |

- 每个文件带自己的下载地址(`ModelFile.urls`，依次试)：ModelScope、Hugging Face、hf-mirror，地址中的提交固定。
- 进度按磁盘上的文件计算：已完成的文件加上未完成部分的字节数，下载期间同样如此；界面最多每 0.5 秒刷新一次。
- 同时只下一组。下载前看磁盘，下载完成后剩余空间不足 512 MB 时不下载，组件详情中显示剩余空间和所需空间。
- 取消、断网时未完成的 `.part` 文件予以保留，下次继续下载。内容核对通过、只是放不到最终位置(文件被占着)时 `.part` 也留着，下次不再请求，只核对一遍再放。sha256 不一致或超出预期长度的整体丢弃，改用下一个下载源重新下载。
- 组件卸载(改了设置、关掉、退出程序)时进行中的下载停止，这一组记在组件数据的 `downloading` 键里(文件夹、哪一组、缺的文件)；下次加载时文件夹没变、这一组现在缺的文件都在那次要下的里面，即继续下载。用户取消的、失败的不记。
- 删除一组时，别的组下齐了、正在下的话它们也用的文件留着；未下载完成的组同样可删除(磁盘上存在仅属于该组的文件时界面提供「删除」)；删除清掉上一次下载失败的原因。
- 一个下载源回应里写的文件大小不对(登录页、错误页这类)时不往 `.part` 里写。下满了而内容对不上的一份只有一个来源时，这个下载源后面不用；由多个下载源接续下载而成时无法判断错误来源，此时每个下载源各自独立下载一份(断了只由它自己接着下，没有进展时换下一个从头下)。所以各下载源都给不出对的内容时会结束并报错，不会反复重下；只要有一个下载源内容正确即可下载成功。
- 组件卸载时等正在进行的下载停下、文件关上，卸载才算完。

## 媒体页面里的播放和麦克风

播放音频和打开麦克风要在浏览器环境里做，所以语音合成组件和语音输入组件各有一个 `media` 入口，跑在媒体页面：一个不显示的窗口，专门跑各组件的 `media` 入口。合成服务、识别服务、翻译服务里只有本地的合成服务有媒体页部分，试听音色用。窗口什么时候开和重载、麦克风权限、页面里有哪些服务见 [面板页面](panel-page.md#媒体页面)，和这些组件有关的几点：

- 页面部分和主进程部分只经 `ctx.bus` 往来：合成好的音频(百炼的是 mp3，DeepSeek 的是 WAV)从语音合成组件的主进程部分发到页面，PCM 帧从页面发到语音输入组件的主进程部分，都由核心转发。语音合成组件输出到虚拟麦克风时，媒体页部分把解码出的采样经 `yanuo.tts/pcm` 发回它的主进程部分。这些频道以各自的组件 id 开头，仅媒体页面(加载了该组件)可以登记和接收；面板页面登记不了别的组件的频道，听不到麦克风的音频和合成的语音。
- 页面部分拿到的 `ctx.config` 只有组件自己的设置，不含密钥；阿里云、DeepSeek 组件交出的设置只到主进程部分的 `ctx.exposed`，页面部分没有这个成员。
- 改了语音合成组件或语音输入组件的设置、开关了它们时页面重载，正在播放的声音和开着的麦克风随之停下；在语音输入时(改的是语音合成组件的设置、开关的是它)，语音输入组件的媒体页部分重新加载好之后麦克风由主进程部分重新开启，语音输入继续进行。改合成服务、识别服务的设置页面不重载(本地的合成服务有媒体页部分，改它的设置、开关它时一样重载)，面板页面重载(换皮肤、换布局)也不影响它。
- 窗口不显示时播放和采集照常进行；SteamVR 未运行时同样如此。

## 用量

百炼和 DeepSeek 的六个组件每次调用都经用量组件(`yanuo.usage`)提供的 `usage` 服务记一笔(清单里为可选，用量组件关着时不记)，记什么、单价多少、在哪里显示见 [用量和费用](usage.md)。语音合成、语音输入、翻译三个组件自己不记用量。
