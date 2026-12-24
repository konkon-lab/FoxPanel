# 虚拟麦克风

核心的一项特权能力(`src/main/virtual-mic/`)：把主进程组件送来的声音写进系统里的一支虚拟麦克风，VRChat、Discord 这类程序把麦克风选成它即可录到。组件经 `ctx.virtualMic` 使用(见 [组件 SDK](sdk.md#虚拟麦克风ctxvirtualmic))，预装的使用方是语音合成组件(设置「输出到」选虚拟麦克风，见 [语音合成、语音输入、翻译](voice.md#输出到虚拟麦克风))。

系统里的那支麦克风由驱动提供。所用的驱动是 VB-Audio 的 VB-CABLE：一条虚拟线，往它的播放端点「CABLE Input」写的声音，别的程序从录音端点「CABLE Output」录到。驱动相关的调用都在后端(`MicBackend`)后面，核心的其余部分只认一块带头部的声音缓冲。

用户怎么把声音送进别的程序：

1. 主窗口的设置页「虚拟麦克风」一节点「安装」(系统里已经装着 VB-CABLE 时不用装，直接可用)，见 [主窗口](main-window.md#虚拟麦克风一节)。
2. 在要用麦克风的程序里把麦克风选成「CABLE Output (VB-Audio Virtual Cable)」。
3. 语音合成组件的设置「输出到」选「虚拟麦克风」。

## 组成

| 文件 | 内容 |
|---|---|
| `virtual-mic.ts` | `VirtualMic`：隔 3 秒经后端查各支麦克风，接上驱动在运行的那几支的声音缓冲；有声音排着时每 20 毫秒续写一次；给组件的状态、给主窗口的状态变了时告诉出去；主窗口要的恢复录音音量、安装驱动交给后端。不导入 electron，时钟由依赖给 |
| `router.ts` | `Router`：组件转来的调用的收窄，按「组件的一次加载 + 片段编号」把声音交给那支麦克风的 `Feed`；警告的限频 |
| `feed.ts` | `Feed`：往一支麦克风的声音缓冲里续写(排队、混音、淡入淡出、取消)，一支一个。只读写 `Memory`，不调用系统 |
| `layout.ts` | 声音缓冲的布局：头部各字段的偏移、环形缓冲的大小、头部的核对(`headerProblem`)、读驱动发布的状态(`readDriverState`) |
| `mics.ts` | 麦克风的编号：最多 4 支(`MAX_MICS`)，从 0 数起 |
| `port.ts` | `micHostPart`：组件的调用在组件进程宿主端的部分；`VirtualMicPort`：它把调用交给核心的几个方法 |
| `backend.ts` | `MicBackend`：一种驱动在核心里的那一半要实现的接口，和安装结果 `InstallOutcome` |
| `soft-line.ts` | `SoftLine`：进程里的一块声音缓冲，按 `layout.ts` 的布局带着头部，由后端充当驱动把采样取走 |
| `render.ts` | `LineRender`：把软件线里的采样送进播放端点的流，按设备取走采样的速度从线里取 |
| `audio-client.ts` | 往一个播放端点写声音的流(WASAPI 共享模式，koffi 调 COM)：48 kHz 单声道 16 位，由系统转换成端点自己的格式 |
| `endpoints.ts` | Windows 的音频端点(MMDevice API)：列出播放或录音的端点(状态、设备接口的名字、显示的名字、外形、音量和静音)，把一个在用的端点的音量设成 0 dB 并取消静音 |
| `cable.ts` | VB-CABLE 的后端：端点的辨认、线在系统里的情况、接上和断开、把线里的声音送进播放端点 |
| `cable-install.ts` | 静默安装、卸载 VB-CABLE：启动脚本、结果的收窄、安装程序退出后等端点出现 |
| `driver-setup.ts` | 程序不开窗口地经后端装、卸驱动(安装包和卸载程序这样启动它)：命令行开关、退出码 |
| `defaults.ts` | 系统的默认播放设备和默认录音设备：读出、设置，安装前后保持不变 |
| `system.ts` | 本机使用的后端：各后端的系统接口在此接入 |

`systemMicBackend`(`system.ts`)给出本机使用的后端 `cableBackend`：安装程序的路径是程序目录的 `vendor/vbcable/VBCABLE_Setup_x64.exe`，这个文件在不在决定 `driver.included`。`VirtualMic` 在 `src/main/core.ts` 创建，程序启动时 `start()`，退出时 `stop()`。带装、卸驱动的开关启动时只建后端，不建 `VirtualMic`。

## 组件的约定

类型是 `VirtualMicService`(`src/shared/public/main.ts`)，只有主进程组件有，成员和规则见 [组件 SDK](sdk.md#虚拟麦克风ctxvirtualmic)。要点：

- 声音按片段送：`begin(clip, mic)` 开始一段，`audio(clip, pcm)` 一块块送采样，`end(clip)` 送完，`cancel(clip)` 不要了。
- 采样是 48 kHz 单声道 16 位小端 PCM，一块最多 48000 字节、字节数是偶数；`clip` 是组件自己定的安全正整数。
- 同一个组件的各段按 `begin` 的先后接着放，不同组件的声音相加。
- 一个组件最多同时有 256 段、排 2 分钟还没写出的采样。

## 一次调用怎么走

```
组件 ctx.virtualMic ─→ 组件进程(micPart) ─ vmBegin / vmAudio / vmEnd / vmCancel / vmForget ─→
宿主端(ComponentHost → micHostPart) ─→ VirtualMic(VirtualMicPort) ─→ Router ─→ 那支麦克风的 Feed ─→ 声音缓冲 ─→ 后端 ─→ 驱动
```

- **组件进程**(`src/component-host/virtual-mic.ts` 的 `micPart`)：调用原样转成消息，参数不在这里收窄；`audio` 的采样复制成 `Uint8Array` 再发，不是二进制数据的不发。`begin` 等宿主回话，回的不是 `true`、回话在组件卸载之后才到的都算没收下。调过 `begin` 的组件卸载时发 `vmForget`；卸载之后这几个调用不再发出，`begin` 得到 `false`。状态是宿主推来的最新一份 `vmState`，第一条到之前 `state` 为 `null`。
- **宿主端**(`port.ts` 的 `micHostPart`)：仅接受发来的进程加载的组件的调用，其他的 `vmBegin` 返回 `false`、其余不处理；组件不再由该进程运行或将重新加载时调用 `forget`，见 [组件进程](component-process.md#虚拟麦克风)。
- **`Router`**：编号、麦克风、采样在这里收窄(见下)，按编号在各支的 `Feed` 里查找对应的段，自身不保存段的记录。`begin` 收下、`audio` 收下、`cancel`、`forget` 之后让续写立刻跑一次。
- **`Feed`**：存在哪些段、每一段是否已送完或取消、是否已连接声音缓冲、是否有程序在录，均只记录在这里。各段排着的采样由 `VirtualMic.pump()` 定时写进声音缓冲。
- **后端**：每次续写之后核心对已连接的各支各调用一次 `service(index, now)`，自行从缓冲中取采样的后端在此处取。

### 收窄

| 参数 | 合格的 | 不合格时 |
|---|---|---|
| `clip` | 安全正整数 | `begin` 回 `false`；别的调用不理 |
| `mic` | 0–3 的整数，并且那一支接上了声音缓冲 | `begin` 回 `false` |
| `pcm` | `ArrayBuffer` 或它的视图，字节数是偶数且不超过 48000(`CHUNK_MAX_BYTES`)；复制后才用 | 这一块丢掉 |

- 同一次加载里，编号的段还在任何一支的 `Feed` 里(排着、在放、取消了在淡出)时 `begin` 回 `false`。
- 开始时那支麦克风不能用的一段整段不收，后面针对这个编号的调用不理会；取消过的段之后才到的采样也不理会。
- 组件的每一次加载在 `Feed` 里是一个使用方，键是「组件 id#序号」：`forget` 之后序号加一，取消了的段在旧的键下淡出完，重新加载的那一份从空的编号起，和之前那一份的编号不冲突。

## 续写

`Feed`(`feed.ts`)把各使用方排着的采样写进一支麦克风的声音缓冲，时刻由调用方给。

| 常量 | 值 | 含义 |
|---|---|---|
| `AHEAD_SAMPLES` | 12000(250 毫秒) | 写到领先读位置这么多采样为止，送得更快的排着等 |
| `GUARD_SAMPLES` | 1440(30 毫秒) | 读位置之后这么多采样以内已写的不改；驱动 3 包更长时按 3 包 |
| `PREROLL_SAMPLES` | 1920(40 毫秒) | 另起一条或一节时，从能改的范围开头再空出这么多 |
| `FADE_SAMPLES` | 240(5 毫秒) | 每段开头淡入、结尾淡出 |
| `OWNER_MAX_SAMPLES` | 5 760 000(2 分钟) | 一个使用方最多排这么多还没写出的采样 |
| `OWNER_MAX_CLIPS` | 256 | 一个使用方最多同时有这么多段(含写完了还没放完的) |
| `DRY_LIMIT_MS` | 30 000 | 没送完的一段排着的采样写完后这么久没有新的，按送完了处理 |

- 每个使用方有自己的写位置，它的各段在自己的时间线上一段接一段；不同使用方的声音相加，截断到 16 位。
- 使用方从静音开始写时，声音落在读位置之后 `GUARD_SAMPLES + PREROLL_SAMPLES`(约 70 毫秒)处：按实时送的各块晚到约 25 毫秒以内仍能直接接上。
- 一个使用方写出的末尾总是淡出的。同一段的下一块到了、这段淡出还在能改的范围里时去掉淡出直接接上；淡出已有一部分不能改时让它放完，再淡入另起一节。
- 取消一段时马上改声音缓冲：没写出过的去掉；写出了的从能改的范围开头淡出后截断，这个使用方后面的段接在截断处重新写。
- 头部的 `capturing` 为 0(没有程序在录)、或没接上声音缓冲时，排着的声音丢掉，写出过的都作废。
- 续写的间隔：有使用方有段时 20 毫秒(`PUMP_MS`)，没有时 500 毫秒(`IDLE_MS`)。上次写时还有该写的采样写不下、之后驱动取空过，算续写没赶上，记一行警告(至少隔 10 秒)。

## 声音缓冲的布局

一页头部(4096 字节)后面紧接环形缓冲(131072 个采样，约 2.7 秒)，合计 266240 字节(`SECTION_BYTES`)。采样是 16 位有符号整数(小端)，48 kHz 单声道。写入方是 `Feed`，另一方是取走采样的驱动。

| 偏移 | 字段 | 谁写 | 内容 |
|---|---|---|---|
| 0 | `magic` u32 | 驱动 | `0x4e494653`，按字节读是 `SFIN` |
| 4 | `version` u32 | 驱动 | 布局的版本，1 |
| 8 | `headerBytes` u32 | 驱动 | 4096 |
| 12 | `ringSamples` u32 | 驱动 | 131072 |
| 16 | `sampleRate` u32 | 驱动 | 48000 |
| 20 | `channels` u16 | 驱动 | 1 |
| 22 | `bitsPerSample` u16 | 驱动 | 16 |
| 24 | `clockFrequency` u64 | 驱动 | 性能计数器每秒的计数 |
| 32 | `sequence` u32 | 驱动 | 改下面几个字段时前后各加一，奇数表示正在改 |
| 36 | `capturing` u32 | 驱动 | 有程序在录音时是 1 |
| 40 | `packetSamples` u32 | 驱动 | 录音时驱动一包的采样数 |
| 44 | `dryCount` u32 | 驱动 | 录音中缓冲被取空的次数(累计) |
| 48 | `readCount` u64 | 驱动 | 已取走的采样数(累计) |
| 56 | `readTime` u64 | 驱动 | 驱动的时钟走到 `readCount` 的时刻 |
| 128 | `writeCount` u64 | 写入方 | 已写入的采样数(累计)，采样写进去之后才更新 |
| 136 | `writerPid` u32 | 写入方 | 写入方的进程号 |

头部 0–127 字节是驱动的那一半，写入方只读；128–255 字节写入方写；之后留给以后。

- 接上时核心核对驱动写的固定字段(`headerProblem`：内存的大小、`magic` 到 `bitsPerSample`)，对不上时不用这块缓冲，记一行 error。
- 读驱动的状态(`readDriverState`)：前后各读一次 `sequence`，两次相同且是偶数，中间读到的才算同一时刻的；试 8 次都不成时这次续写什么都不做。
- `Feed` 接上时从头部的 `writeCount` 接着写，把进程号写进 `writerPid`。读位置和写位置对不上(头部被别的写入方改过)时从读位置重新算起。

## 后端

`MicBackend`(`backend.ts`)是一种驱动在核心里的那一半。核心只经它用驱动，`Feed` 只读写它接上的缓冲。

| 成员 | 要保证的 |
|---|---|
| `driver` | 所用的驱动：名称 `name`、出品方 `vendor`、网站 `site`(http 或 https 的地址)、分发方式 `terms`(`donationware` 捐赠软件)、程序带没带它的安装包 `included`；没有驱动可用时为 `null`。为 `null` 或 `included` 为假时核心不做安装，主窗口说明此版本未附带驱动 |
| `readsCapture` | 头部的 `capturing` 是不是真的「有程序在录」。为假时给组件和主窗口的 `capturing` 是 `null`，后端在缓冲能被取走的期间让头部的 `capturing` 一直为 1(为 0 时续写会丢掉排着的声音) |
| `name(index)` | 第 index 支的录音设备默认显示的名字：系统里没有这一支时核心用它 |
| `scan()` | 系统里有设备的各支，每个编号至多一项。设备查不了时抛出；只是录音端点读不了时照常给出，`endpoint` 为 `null` |
| `open(index)` | 接上第 index 支的声音缓冲；驱动还没准备好时为 `null`，别的原因接不上时抛出。给出的内存按上面的布局带着头部，驱动的那一半由后端或驱动维护 |
| `close(index)` | 断开：之后核心不再读写 `open` 给出的那块内存。每次给出内存之后核心都调一次(核心不接它时也调)；之后可以再 `open`，给出同一块或另一块 |
| `service(index, now)` | 第 index 支已连接期间，核心每次续写之后调用一次：后端自行从缓冲中取采样时在此处取。出错时抛出：核心立即断开该支(调用 `close`)，下一次查看时 `scan` 仍给出 `running` 则重新 `open` |
| `resetGain(index)` | 录音音量恢复为 0 dB 并取消静音；没有在用的录音端点时为 `false`，出错时抛出 |
| `install(action)` | 以管理员身份安装或重新安装驱动，等它结束，给出 `InstallOutcome`；不提供这个操作时按 `unsupported` 失败 |
| `uninstall()` | 以管理员身份卸载驱动，等它结束，给出 `InstallOutcome`，不分驱动是谁装的；不提供时按 `unsupported` 失败。只有程序带卸载驱动的开关启动时用，核心和主窗口不卸载驱动 |

`scan()` 给的每一支(`BackendMic`)：编号、录音设备此刻显示的名字、设备的情况 `device`(`{ kind }`，`problem` 另带问题码 `code`，`playbackoff` 另带播放端点的名称 `playback`)、驱动的版本(读不到时为空串)、录音端点(状态、音量、静音)。核心按 `device.kind` 行事：`running` 的接上缓冲，别的都断开。

后端分两类，能给出的取值不同：

| | 和核心共用声音缓冲的驱动 | 经播放端点写声音的线 |
|---|---|---|
| 声音缓冲 | 驱动的，驱动自己取采样 | 后端自己建的，在 `service` 里取采样、送进播放端点 |
| 情况的来源 | 设备节点的状态和录音端点 | 播放端点和录音端点 |
| `device.kind` | `running`、`disabled`、`nodriver`、`restart`、`problem` | `running`、`disabled`、`playbackoff` |
| `capturing` | 真或假 | `null` |
| 编号 | 0 到 3 里的几支 | VB-CABLE 只有 0 |
| 重新安装(`reinstall`) | 可以提供 | VB-CABLE 不提供，按 `unsupported` 失败 |
| 驱动的版本 `driver`、安装失败的错误码 `code` | 给出 | VB-CABLE 一直是空串和 0 |

程序里现有的是后一类的 VB-CABLE(`cable.ts`)，前一类没有实现；类型、主窗口的显示和文案两类都覆盖。系统里没有编号 0 那一支时的 `absent`、`service` 出错之后到下一次查看之前的 `reconnecting` 由核心填。

## VB-CABLE 后端

`cable.ts`。只有一支麦克风，编号 0；`readsCapture` 为假。

### 端点的辨认

端点按所在设备接口的名字认：去掉 Windows 加的序号(同名的设备接口不止一个在用时名字前有「2- 」这样的序号)之后等于 `VB-Audio Virtual Cable`。这个名字是驱动写的，用户给端点改名不影响。

- **写声音的播放端点**：这条线的播放端点里外形(`EndpointFormFactor`)是扬声器的那一个，即「CABLE Input」。
- **别的程序选的麦克风**：这条线的录音端点，默认显示成「CABLE Output (VB-Audio Virtual Cable)」。状态里的 `name` 是它此刻显示的名字；系统里没有这条线时用 `CABLE Output`。
- 同一方向有几个时取状态最靠前的：在用、被停用、拔掉、不在系统里。

### 线在系统里的情况

| 端点 | `device` | 核心 |
|---|---|---|
| 一个端点都没有，或有的都不在系统里(卸载后系统留着的) | 不给出这一支，主窗口显示成 `absent` | 断开 |
| 播放端点和录音端点都在用 | `running` | 接上 |
| 录音端点不在用(被停用、拔掉、没有) | `disabled` | 断开 |
| 录音端点在用，写声音的播放端点不在用(被停用、拔掉、没有；只有 16 声道的那个播放端点时也算没有) | `playbackoff`，`playback` 是「CABLE Input」 | 断开 |

驱动的版本一直是空串。`endpoint` 是录音端点的状态、音量和静音，音量和静音只在端点在用时读。

### 软件线和驱动的那一半

VB-CABLE 没有和核心共用的缓冲，后端自己充当驱动：`open(0)` 在播放端点上开一条流，建一条软件线(`SoftLine`)交给核心。没有在用的播放端点时 `open` 为 `null`。

软件线是进程里的一块内存，头部的固定字段按布局写好，`capturing` 一直是 1，`packetSamples` 是 480(10 毫秒)。读写都在同一个线程，`sequence` 一直是 0；`clockFrequency`、`readTime` 不写。`take(count)` 取走采样：有多少取多少、不够的补静音，读位置只按取到的前进；取满过之后这次没取满，`dryCount` 加一。`skip()` 把读位置跳到写位置。

### 送进播放端点

流是 WASAPI 共享模式，48 kHz 单声道 16 位，向系统要 200 毫秒的缓冲(`BUFFER_MS`)，格式和端点的混音格式不同时由系统转换；流的音量和静音不留到下次。

`LineRender.tick(now)`(由 `service` 调，也就是有声音时每 20 毫秒一次)：

- 流没在播放：线里有采样时先写 100 毫秒静音(`AHEAD_SAMPLES` 4800 个)，让流开始。
- 流在播放：设备取走了多少(`AHEAD_SAMPLES` 减去流里还没取走的)就从线里取多少补上，线里不够的是静音。流里一直有 100 毫秒还没被取走的采样，线的读位置因此按设备实际的速度前进。
- 两次 `tick` 隔得比 100 毫秒短就不断音；隔得更长时流被取空，录到的声音有断。
- 线空了 1 秒(`IDLE_MS`)之后让流停下、清空流、`skip()`：开着的流会让系统不进入睡眠。

声音因此比写进线的时刻晚 100 毫秒；取消一段时已经进了流的这 100 毫秒改不了。

### 写不进去时

`tick` 里流的调用失败(端点被停用、拔掉、改了格式)时，`service` 抛出 `cannot write to the playback endpoint: …`，核心记一行 error，立即断开(`close` 释放流)，将该支的 `device` 记为 `reconnecting`、`ready` 变为假，并告知组件和主窗口(显示「正在重新连接」)。下一次查看时线仍可用则重新 `open`：从出错到重新连接最多间隔一次查看(3 秒)，端点持续不可用时，重新打开的间隔也不短于一次查看；线不可用时按上一节的表给出。

### 恢复录音音量

`resetGain(0)` 把这条线在用的录音端点的音量设成 0 dB 并取消静音；音量没设成时不设静音。主窗口的录音音量一行在音量高于 0 dB 或静音时给这个按钮。它动的是录音端点；播放端点「CABLE Input」的音量和静音不在这里管。

## 安装

`cable-install.ts`。主窗口发 `{ action: 'install' }`，`VirtualMic` 在已经有一次安装在做、或程序没带安装包时不做(各记一行)；否则把 `setup.running` 记成 `install` 告诉主窗口，调后端的 `install`，不等它装完就返回，结果写在给主窗口的状态里。

流程：不提权、不出窗口地起一个 Windows PowerShell(`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`，`-NoProfile -NonInteractive -ExecutionPolicy Bypass`，启动脚本经 `-EncodedCommand` 交给它)，脚本把结果写成一行 JSON 到标准输出。脚本依次：

1. **驱动是不是已经装着**：`Get-PnpDevice -Class MEDIA -PresentOnly` 里有名字是 `VB-Audio Virtual Cable` 的设备时不运行安装程序(卸载后系统留着的、不在系统里的设备不算)。
2. **安装程序的数字签名**：`Get-AuthenticodeSignature` 的状态是 `Valid`，并且签名证书的主题以 `CN=BUREL VINCENT Entrepreneur individuel,` 开头，否则不运行。
3. **运行**：经 `ShellExecute` 的 `runas` 起 `VBCABLE_Setup_x64.exe -i -h`(`-i` 安装、`-h` 不出窗口)，系统显示确认窗口(窗口的所有者是主窗口)；用户选「是」之后安装程序自己装完退出，不出它的窗口、不打开浏览器。脚本等安装程序退出。
4. **装上没有**：安装程序退出后查驱动的设备，没出现时隔 500 毫秒再查，最多 20 次。

卸载(`uninstallCable`)用同一份脚本：第 1 步反过来(驱动没装着时不运行)，安装程序的参数是 `-u -h`，第 4 步等的是设备消失。

驱动的设备出现后，核心隔 500 毫秒看一次这条线的端点，最多等 8 秒。

**默认设备**(`defaults.ts`)：装上一个音频驱动时 Windows 会把它的端点当成默认播放设备和默认录音设备，系统的声音就都进了这条线。`keepDefaults` 在运行安装之前读一遍两个方向、三种用途(一般、多媒体、通信)的默认端点，结果是 `done` 且不用重启时等 1 秒再读一遍，被这条线的端点占去的各项(`restorable`)用 `IPolicyConfig` 的 `SetDefaultEndpoint` 改回安装前的那个端点，记一行 `default audio devices restored after the driver install: <几项>`。读不了、改不了只记警告，安装的结果不变。要重启才生效的那一种不处理；用户自己装的 VB-CABLE 也不处理。

| 结果 | 什么时候 | 含义 |
|---|---|---|
| `done`，`reboot` 为假 | 安装程序退出后驱动的设备在，8 秒内端点出现了 | 装好了，下一次查看就接上 |
| `done`，`reboot` 为真 | 驱动的设备在，8 秒内端点没出现 | 装好了，重启计算机后才生效 |
| `cancelled` | 系统确认窗口里没选「是」 | 没装 |
| `failed`，`step` 是 `setup` | 安装程序运行并退出了，系统里没有驱动的设备(卸载时是设备还在) | 没装上(没卸掉) |
| `failed`，`step` 是 `check` | 第 1 步查到驱动已经装着(卸载时是没装着) | 没运行安装程序 |
| `failed`，`step` 是 `signature` | 第 2 步签名不对 | 没运行安装程序 |
| `failed`，`step` 是 `elevate` | 路径里有双引号、环境变量 `SystemRoot` 不可用、PowerShell 起不来、脚本的输出不是约定的格式、安装程序起不来 | 没装 |
| `failed`，`step` 是 `unsupported` | 主窗口发了 `reinstall` | 后端不提供该操作，未执行 |
| `failed`，`step` 是 `start` | 后端的 `install` 抛出(由核心填写) | 没装 |

步骤的名称是 `src/shared/public/fox.ts` 的 `VirtualMicSetupStep`，后端、核心、设置页共用。

不提供重新安装。装完(不论结果)核心重查一遍各支麦克风。

### 安装包和卸载程序

`driver-setup.ts`、`scripts/installer.nsh`。程序带 `--virtual-mic-driver=install` 或 `=uninstall` 启动时不开窗口、不取单实例锁，只装或卸驱动，做完以结果作退出码退出(`EXIT`：0 做完了，1 确认窗口里没选「是」，2 出错，3 不用做)。装和卸走后端的 `install('install')`、`uninstall()`，安装和主窗口里点「安装」是同一套(默认设备的保持也在里面)，确认窗口没有所有者。没有驱动可用、或程序没带驱动包(`driver.included` 为假)时以 3 退出。

- **安装包**(`customInstall`)：每个用户只做一次，全新安装和程序里的更新都算——没带这一步的旧版本更新上来时补做一次，之后的更新不再做。做没做过记在当前用户的注册表里(`HKCU\Software\konkon-lab\FoxPanel` 的 `VirtualMicDriverOffered`)，做的时候不论结果都记。程序的文件放好之后以 `--virtual-mic-driver=install` 启动程序，等它退出。系统里已经有这个驱动、或安装包没带驱动包时不装。确认窗口里选了否、或驱动没装上，程序照样装好，之后还能在设置页点「安装」。安装的明细里写一行驱动的来源(VB-Audio、捐赠软件、www.vb-cable.com)。
- **卸载程序**(`customUnInstall`)：用户自己卸载时，删程序的文件之前以 `--virtual-mic-driver=uninstall` 启动程序。系统里装着这个驱动就卸掉，不分是谁装的；没装着、或程序没带驱动包时不做。安装包运行旧的卸载程序时(命令行带 `/KEEP_APP_DATA` 或 `--updated`)不动驱动，注册表里的记录也留着。确认窗口里选了否或卸不掉，程序照样卸掉；用户自己卸载时注册表里的记录一并删掉，重新安装时再做一次。

## 状态

`VirtualMic` 每次查看、续写、操作之后比较两份状态，变了才发。

**给组件的**(`VirtualMicState`，经 `vmState` 推给全部组件进程，进程启动时带一份)：

| 字段 | 内容 |
|---|---|
| `mics[].index` | 编号，`begin` 时用它指定送进哪一支 |
| `mics[].name` | 录音设备显示的名字，别的程序按它选这支麦克风 |
| `mics[].ready` | 能送声音：驱动在运行，声音缓冲接上了 |
| `mics[].capturing` | 有程序在录这支麦克风；后端的 `readsCapture` 为假时为 `null` |

只列系统里有设备的几支，一支都没有时是空的。VB-CABLE 后端下至多一项，编号 0，`capturing` 为 `null`。

**给主窗口的**(`VirtualMicView`)：

| 字段 | 内容 |
|---|---|
| `driver` | 后端给的驱动信息(见「后端」)，没有驱动可用时为 `null`。主窗口里驱动的名称和来源取自这里 |
| `mics[]` | 编号 0 那一支一直列着(系统里没有时 `device` 是 `absent`)，别的系统里有才列。每支：`index`、`name`、`device`(`kind` 是 `absent` / `nodriver` / `disabled` / `restart` / `problem` / `reconnecting` / `playbackoff` / `running`，`problem` 另带问题码 `code`，`playbackoff` 另带播放端点的名称 `playback`)、`ready`、`capturing`、`endpoint`(录音端点的状态 `active` / `disabled` / `notpresent` / `unplugged`、音量 dB、静音；系统里还没有时为 `null`) |
| `setup` | `running`：正在做的安装(没有时为 `null`)；`last`：这次运行里上一次的结果，没做过或正在做时为 `null`：`action` 和 `outcome`，`outcome` 为 `done` 时带 `reboot`，为 `failed` 时带失败的步骤 `step` 和错误码 `code`(没有时为 0)，为 `cancelled` 时不带别的 |

主窗口的三个通道(`src/shared/types.ts` 的 `IPC`，策略在 `src/main/ipc.ts`，只有主窗口能用)：

| 通道 | 方向 | 内容 |
|---|---|---|
| `virtualMic`(`app:virtual-mic`) | 主窗口 → 核心 | 读一次 `VirtualMicView` |
| `virtualMicAct`(`app:virtual-mic-act`) | 主窗口 → 核心 | 一件事：`{ action: 'gain', mic }` 恢复录音音量，`{ action: 'install' }`、`{ action: 'reinstall' }` 装驱动。由 `VirtualMic.act` 收窄，格式不对的记一行、不做 |
| `virtualMicEvent`(`app:virtual-mic-event`) | 核心 → 主窗口 | `VirtualMicView` 变了 |

设置页怎么显示见 [主窗口](main-window.md#虚拟麦克风一节)。

## 时间

在装着 VB-CABLE 的机器上用 `dev/mic-e2e.ts` 量的：

- 组件送出声音到录这条线的程序录到，约 0.26 秒。其中 `Feed` 留的余量约 70 毫秒、流里保持的 100 毫秒是核心这一侧的，余下的在系统的混音和驱动里。
- 按实时送 3 秒的正弦，录回来的完整、中间没有断；主线程每秒卡 60 毫秒时也一样，卡 150 毫秒时有断。续写和送进流都在主进程的主线程上，经得起的卡顿在 0.1 秒上下(流里保持的 100 毫秒)。
- 从源码运行的程序里量过两遍，都从线的录音端点录回：一个主进程组件经 `ctx.virtualMic` 按实时送 3 秒的正弦；语音合成组件输出到虚拟麦克风，合成服务交回一段 3 秒、24 kHz 的 WAV。两遍录回来的都是 3 秒、中间没有断、响度不变。后一遍在打包后的程序(`release/win-unpacked`)里也走过，结果一样。
- 语音合成组件选用本地的合成服务(0.6b 的模型)、输出到虚拟麦克风，隔 20 秒说三句：录音端点上各录到一段，开始的时刻在合成完之后 0.6 秒上下。
- 在一台没有任何声音设备、没装过 VB-CABLE 的 Windows 11 虚拟机里，以管理员身份运行 `VBCABLE_Setup_x64.exe -i -h`：没有任何窗口，不打开浏览器，没有驱动信任的询问，十几秒后退出码 0，驱动的设备在，不用重启。装着驱动的这台虚拟机里，打包后的程序的语音合成输出到虚拟麦克风说三句，录音端点上录到三段(3.19 秒、3.00 秒、3.01 秒，合成服务交回的是 3 秒)。
- 同一台虚拟机里走过安装包：`FoxPanel-Setup-0.4.0-beta.1.exe /S /currentuser` 全新安装，程序的文件放好后系统显示一次确认窗口(VB-Audio Virtual Cable Installer)，选「是」后没有别的窗口、不打开浏览器，安装包退出码 0，驱动的设备在，启动程序后设置页是「可用」。之后运行卸载程序(`/S /currentuser`)，系统再显示一次确认窗口，选「是」后驱动的设备没了，安装目录删掉、数据文件夹留着。
- 装着 0.3.0-beta.2(没有这一步的版本)的虚拟机里走过更新：以 `/S --updated` 运行新的安装包，系统显示一次确认窗口，选「是」后驱动装上、注册表里记下；再以 `/S --updated` 运行一次，没有确认窗口，安装包退出码 0。
- 系统的默认播放设备是这条线的播放端点时，别的程序的声音(聊天软件的提示音)也录得到；录音里多出来的声音先查默认播放设备。

## VB-CABLE 作后端的性质

- **只有一支麦克风**，编号 0。
- **别的程序也能往同一条线里播放**：把播放设备选成「CABLE Input」的程序的声音同样进这支麦克风。
- **不知道有没有程序在录**：`capturing` 一直是 `null`，声音一直送进线里，没有程序录时就没人听到。`begin` 回 `true` 只表示核心收下了。
- **安装后 Windows 可能把这条线设成默认的播放或录音设备**：由程序或安装包安装时，被占去的默认设备由程序改回(见「安装」)；用户自行安装驱动，或安装后要重启才生效时，要在系统的声音设置里改回来。
- **播放端点的音量和静音影响麦克风**：「CABLE Input」被静音或调低时，录到的声音跟着没有或变小；主窗口的「恢复为 0 dB」只管录音端点。
- **格式由系统转换**：端点的格式不是 48 kHz 单声道时，系统的混音器换采样率和声道。

## 分发和许可

- VB-CABLE 是 VB-Audio 的捐赠软件(https://vb-cable.com )，不是开源软件。`npm run vendor:vbcable`(`scripts/vendor-vbcable.ts`)把驱动包 Pack 46 原样下载到 `vendor/vbcable/`，包里的文件一个不少、不作修改，另写一份来源说明 `NOTICE.txt`；细节见 [打包和更新](release.md#虚拟麦克风的驱动包)，来源和许可写在 `OPEN_SOURCE_LICENSES.md`。
- VB-Audio 的许可条款(https://vb-audio.com/Services/licensing.htm )允许把驱动包原样随别的软件分发，也允许放进安装程序，条件是用户认得出它是 VB-Audio 的产品并有机会捐赠。程序的安装包带着它，每个用户首次安装、或首次更新到带有这一步的版本时静默安装(系统显示一次确认窗口，上面写着 VB-Audio Virtual Cable Installer 和它的发布者)，也能在设置页点「安装」；发版工作流默认运行 `npm run vendor:vbcable`，仓库变量 `BUNDLE_VBCABLE` 设为 `false` 时不带。
- 没有 `vendor/vbcable/VBCABLE_Setup_x64.exe` 时，设置页说明此版本未附带驱动、不给「安装」；系统里已经装着的 VB-CABLE 照常使用。
- 设置页「虚拟麦克风」一节的内容显示出来时，最下面总写着虚拟麦克风由 VB-Audio 的 VB-CABLE 提供、VB-CABLE 为捐赠软件，带一个打开 https://vb-cable.com 的链接；名称、网址和分发方式取自后端给的驱动信息(`cable.ts` 的 `CABLE_DRIVER`)。

## 日志

来源是核心的(`<n>` 是麦克风的编号)：

| 日志 | 级别 | 什么时候 |
|---|---|---|
| `virtual microphone <n> connected` | info | 接上了声音缓冲(后端给了驱动的版本时后面带 `(driver <版本>)`) |
| `virtual microphone <n> disconnected` | info | 断开了 |
| `virtual microphone: cannot read the devices: …` | error | `scan` 抛出；沿用上一次查到的，连续查不了只记一次 |
| `virtual microphone: cannot open the buffer of microphone <n>: …` | error | `open` 抛出；接上之前只记一次 |
| `virtual microphone: cannot use the buffer of microphone <n>: …` | error | 头部对不上(`unexpected header: …`)或接不上；接上之前只记一次 |
| `virtual microphone: cannot close the buffer of microphone <n>: …` | warn | `close` 抛出 |
| `virtual microphone <n> failed: …` | error | `service` 抛出，后面接一行 `disconnected`；VB-CABLE 后端下是 `cannot write to the playback endpoint: …` |
| `virtual microphone <n> ran dry while audio was waiting: writing fell behind` | warn | 续写没赶上，至少隔 10 秒 |
| `virtual microphone <n> set to 0 dB and unmuted` | info | 恢复了录音音量 |
| `virtual microphone <n> has no active recording endpoint` | warn | 要恢复录音音量，没有在用的录音端点 |
| `virtual microphone: cannot reset the volume of microphone <n>: …` | error | 恢复录音音量出错 |
| `virtual microphone: act ignored: bad message` | warn | 主窗口发来的一件事格式不对 |
| `virtual microphone: driver install ignored: the driver install is still running` | warn | 上一次安装还没结束 |
| `virtual microphone: driver install ignored: no driver package is included` | warn | 程序没带安装包 |
| `virtual microphone: driver installed` | info | 装好了；要重启时后面带 `, a restart is needed` |
| `default audio devices restored after the driver install: <几项>` | info | 安装后恢复了默认播放设备、默认录音设备，见「默认设备」 |
| `cannot read the default audio devices: …` | warn | 安装之前无法读取默认设备；安装之后不恢复 |
| `cannot restore the default audio devices: …` | warn | 安装之后无法读取或无法恢复默认设备 |
| `virtual microphone: driver install cancelled` | warn | 见「安装」的结果表 |
| `virtual microphone: driver install failed at <step>: <原因>` | error | 有错误码时后面带 `(code 0x…)` |

安装失败的原因：`the driver is already installed`(`check`)、`the setup program is not signed by VB-Audio: <签名状态> <证书主题>`(`signature`)、`reinstalling this driver is not supported`、`no driver is available`(`unsupported`)，`elevate` 的是 PowerShell 或系统给的文字。发 `reinstall` 时上面几行里的 `install`、`installed` 写成 `reinstall`、`reinstalled`。

来源是组件的(组件的调用引起的警告，同一个组件的同一次加载里同一个原因 10 秒内只记一行)：

| 日志 | 什么时候 |
|---|---|
| `virtual microphone: clip or microphone number is invalid` | `begin` 的编号或麦克风不合格 |
| `virtual microphone: clip <编号> is still queued` | 编号的段还在 |
| `virtual microphone: microphone <n> is not ready` | 那一支没接上声音缓冲 |
| `virtual microphone: clip <编号> refused: too many clips are queued for this component` | 该组件的段数已达 256 |
| `virtual microphone: audio for clip <编号> dropped: not 16-bit PCM of at most 48000 bytes` | 这一块不合格 |
| `virtual microphone: audio for clip <编号> dropped: the clip has already ended` | `end` 之后又送 |
| `virtual microphone: audio for clip <编号> dropped: too much audio is queued for this component` | 排着的会超过 2 分钟 |

语音合成组件自己的几行(`virtual microphone is not ready`、`sentence <编号> dropped: …`、`sentence <编号> ended early: …`、`<句数> sentence(s) dropped: the virtual microphone stopped`)见 [语音合成、语音输入、翻译](voice.md#输出到虚拟麦克风)。

## 测试

都不碰本机的音频设备，后端、端点、流、起进程、计时器用假的。

| 文件 | 内容 |
|---|---|
| `test/virtual-mic-core.test.ts` | `VirtualMic`：查各支、接上和断开、两份状态、组件转来的声音(取消、重新加载、几个组件一起送)、续写没赶上的警告、后端出错时的断开和重新接上、恢复录音音量、安装、停下 |
| `test/virtual-mic-router.test.ts` | `Router`：编号和麦克风的检查、采样的复制、警告的限频、组件卸载时的取消 |
| `test/virtual-mic-layout.test.ts` | 头部固定字段的核对，读驱动发布的状态 |
| `test/virtual-mic-feed.test.ts` | 续写：接上时的头部和起始位置、领先量、淡入淡出、混音和各段的先后 |
| `test/virtual-mic-feed-cancel.test.ts` | 续写的取消：淡出和截断、后面的段接上、不动别的使用方 |
| `test/virtual-mic-feed-limits.test.ts` | 续写：各使用方互不影响、上限、返回值、驱动一包的大小和能改的范围、头部被别的写入方改过 |
| `test/virtual-mic-feed-realtime.test.ts` | 续写对按实时送的使用方：直接接上、晚到、停顿后另起、到期按送完处理 |
| `test/virtual-mic-feed-resume.test.ts` | 续写：放完之后同一段接着送、另起一节、另起之后取消 |
| `test/virtual-mic-feed-state.test.ts` | 续写的写位置和状态：绕回、没有程序在录和没接上时丢弃、没赶上的判断 |
| `test/virtual-mic-feed-random.test.ts` | 续写在固定种子的随机调用下的不变量 |
| `test/virtual-mic-soft-line.test.ts` | 软件线：头部合布局、取采样、补静音、取空的计数、绕回、丢掉没取走的 |
| `test/virtual-mic-cable.test.ts` | VB-CABLE 后端和 `LineRender`：线在系统里的情况怎么归类，流什么时候开始、补多少、线空了多久停下，流出错时抛出、断开后再打开 |
| `test/virtual-mic-cable-install.test.ts` | 安装和卸载：启动脚本的内容、脚本结果的收窄、各种结果对到的结果、等端点出现 |
| `test/virtual-mic-defaults.test.ts` | 默认播放设备和默认录音设备：要恢复的各项、安装前后的保持 |
| `test/virtual-mic-driver-setup.test.ts` | 不开窗口地装、卸：命令行开关、各种结果对到的退出码 |
| `test/installer-driver.test.ts` | 安装脚本 `scripts/installer.nsh`：安装、卸载驱动的条件，注册表里的记录 |
| `test/virtual-mic-endpoints.test.ts` | 音频端点：状态的对应、设备接口名字前的序号、属性的读法；COM 接口的方法顺序、ID 和常量和 Windows SDK 头文件比对(装着 SDK 时)；音量的读和设 |
| `test/virtual-mic-audio-client.test.ts` | 往播放端点写声音的流：`WAVEFORMATEX` 的写入；接口和常量和 Windows SDK 头文件比对(装着 SDK 时)；开流、写采样、开始和停止对着假的 COM 对象 |
| `test/tts-virtual-mic.test.ts` | 语音合成的主进程部分：登记随编号 0 的麦克风能不能送声音而定，句子的编号、各块按序送、没收下和作废的句子 |
| `test/tts-media-mic.test.ts` | 语音合成的媒体页部分：解码成 48 kHz 单声道 16 位、切块、各句不交错、本地监听 |
| `test/winpages-virtual-mic.test.ts` | 设置页「虚拟麦克风」一节：每种情况显示什么、情况的读取和操作、五种语言的文案、这一节的位置 |
| `test/vendor-vbcable.test.ts` | 下载驱动包的脚本里不联网的部分：地址、字节数和 sha256、文件名单、来源说明、已有文件的判断、重试 |

夹具：`test/virtual-mic-helpers.ts`(内存里的声音缓冲和按驱动的取数规则取采样的假驱动)、`test/virtual-mic-feed-rig.ts`(续写各测试共用)、`test/wasapi-rig.ts`(假的 COM 对象：端点、音频客户端、渲染客户端)。宿主端的转交在 `test/comp-hosts.test.ts`，设置页这一节挂载后点按钮在 `test/winpages-mount.test.ts`。

## 开发用的探针

在 `dev/` 下，直接用 Node 跑，要在装着 VB-CABLE 的 Windows 上；声音只进虚拟线，不经扬声器。

| 文件 | 查什么 |
|---|---|
| `dev/audio-probe.ts` | 列出系统里播放和录音的各个端点，每个一行 JSON(状态、设备接口的名字、显示的名字、外形、音量、静音)。只读 |
| `dev/cable-probe.ts` | 在 VB-CABLE 的播放端点上开一条流，写 1 秒 440 Hz 的正弦，报端点的混音格式、流的缓冲大小、流里最少剩多少、用了多久 |
| `dev/mic-e2e.ts [卡顿毫秒]` | 端到端：`VirtualMic` 加 VB-CABLE 后端按实时送 3 秒 440 Hz 的正弦，同时从线的录音端点录回来，报录到的那一段多长、开头的静音多长、中间有没有断(连续 2 毫秒以上的静音)、峰值。给了卡顿毫秒时每隔 1 秒让本线程忙等这么久 |
| `dev/mix-format.ts` | 读端点的混音格式，`cable-probe.ts` 用；测试 `test/mix-format.test.ts` |
| `dev/audio-capture.ts` | 从一个录音端点录音(WASAPI 共享模式，48 kHz 单声道 16 位)，`mic-e2e.ts` 用 |

## 还没在实机上确认的

- 设置页「虚拟麦克风」一节：驱动运行着的状态是真的；未安装、未附带驱动、正在安装、已取消、签名不符、安装失败、需要重启、正在重新连接、两种被禁用、音量过高、已静音这十二种是往运行着的主窗口推假的情况看的，文字、按钮和排版都对。「恢复为 0 dB」在运行的程序里点过；「安装」在装着驱动的机器上只会停在检查那一步。
- 安装之后默认设备改回去这一步：在一台装完驱动后两个方向、三种用途的默认设备都被这条线占去的机器上，用 `defaultEndpoints`、`setDefaultEndpoint` 把六项改回了别的端点，读回的结果一致。`keepDefaults` 整段跟着一次真的安装走没有试过：走过安装的那台虚拟机没有别的声音设备，没有可改回去的。安装时取消、签名不符、要重启才生效这几种结果只有单元测试。
- 设置页点「安装」的静默安装：和安装包走的是同一段代码(只多了确认窗口的所有者)，在机器上走过的是安装包那一条。
- 安装包和卸载程序的另外几条路：确认窗口里选否、系统里本来就有用户自己装的 VB-CABLE(不装)、经程序里的「重启并安装」走的更新(上面走的是直接带 `--updated` 运行安装包)、给所有用户安装。这些只有单元测试或只按安装脚本的条件推出来，没有在机器上走过。安装后要重启才生效时，重启后默认设备会不会被这条线占去没有处理。
- 语音合成送进麦克风的声音在 VRChat 里听到的效果，以及百炼、DeepSeek 的合成服务本身(要密钥)；程序里走过的是交回正弦的合成服务、本地的合成服务(都是 WAV)和交回一段 MP3 语音的合成服务(三句各录到 2.99 秒、峰值相同)。
- 主进程长时间忙(安装组件、同步读写大文件)时声音的连续性。
- ARM 上的 Windows。
- 睡眠再唤醒之后、Windows 的音频服务重启之后的行为。
- 安装包：只在没有声音设备的虚拟机里安装并启动过(见「时间」)，没有在另一台有声音设备的机器上安装过。
