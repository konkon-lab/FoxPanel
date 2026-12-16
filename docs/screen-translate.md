# 截图翻译

预装组件 `components/screen-translate`(`yanuo.screen-translate`，装上时关着)：在 VR 里用两只手柄框出眼前的一块画面，按扳机截下一只眼睛的图像，在本机识别里面的文字，逐段交给生效的翻译服务，译文画在原文的位置上，结果同时列在一块面板里。本文介绍文件分工、手势、取景矩形和图像之间的换算、截图的流程、识别文字、段落和跳过的规则、译文页和它的悬浮窗口、结果面板、设置、提示词、日志，以及还没有戴头显确认过的地方。给用户看的用法在 [使用说明](guide.md#截图翻译)。

## 组成

| 部分 | 位置 | 做什么 |
|---|---|---|
| 组件 | `components/screen-translate/` | 清单 `main` + `window` + `panel`，`process: own`，`uses: ["translator", "panels"]`；预装列表里在 `service` 组、游玩空间之后 |
| 主进程部分 | `src/main.ts` | 自己连 SteamVR(不经显示方)：读手柄、建角标和译文的悬浮窗口、取眼睛的图像；启动识别文字的工作线程；用生效的翻译服务；开译文页 |
| 译文页 | `src/canvas.ts` → `canvas.js` | 本组件的画布页面(见 [面板页面](panel-page.md#画布页面))：依据主进程部分发送的内容绘制译文 |
| 结果面板 | `src/panel.ts` → `panel.js` | 一块面板(清单 `panel`：420 × 520，宽 0.22 米，默认附着在左手、抬手才显示)，由显示方显示 |
| 主窗口部分 | `src/window.ts` → `window.js` | 往组件详情里放「模型文件」「提示词」两节 |
| 工作线程 | `src/worker.ts` → `worker.js` | 加载 ONNX Runtime 和识别模型，识别文字 |
| SteamVR 资源 | `vr/` | 应用清单 `manifest.vrmanifest`(应用键 `yanuo.screen-translate`)、动作清单 `actions.json`、三种手柄的默认绑定 |
| 运行库和字典 | `vendor/ocr/`(程序目录) | `onnxruntime.dll`(带 DirectML)、用显卡时它要的 `DirectML.dll` 和七份识别模型的字典，`npm run vendor:ocr` 下载(见 [打包和更新](release.md#识别文字用的运行库和字典)) |
| 识别模型 | `<数据文件夹>/screen-translate/models/` | 由用户在组件详情的「模型文件」一节下载 |

清单写 `process: own` 是必需的：`components/_shared/openvr/entry.ts` 的初始化和结束是整个进程的，同一个进程里有别的 OpenVR 连接时会互相结束对方的连接。

源码都平放在 `src/` 下：

| 文件 | 内容 |
|---|---|
| `main.ts` | 入口(`mount`)：组装下列各部分；设置和提示词；状态的合成和发布；模型文件的下载、取消、删除；工作线程的启动、替换及闲置后释放模型；状态栏的下载进度 |
| `session.ts` | `Session`：和 SteamVR 的一次连接。探测、连接、动作句柄、角标、每帧循环、断开和重连 |
| `gesture.ts` | 取景手势的状态机(纯函数 `stepGesture`) |
| `frame.ts` | 几何(纯函数)：两只手柄定出的取景矩形、矩形和眼睛图像之间的换算、译文平面、四个角标的姿态、译文页的尺寸；各个距离和像素数的常量在文件顶部 |
| `marks.ts` | `Marks`：取景框的四个角标(各一块悬浮窗口，贴一张折角的图像) |
| `grab.ts` | `Grab`：一次取图(取眼睛的图像、算区域、提交读回、逐帧查) |
| `shot.ts` | `Shot`：一次截图的流程(隐藏后等待数帧 → 取图 → 识别 → 并成段落 → 逐段翻译)，取图、识别、翻译、角标、译文页、计时都是注入的 |
| `layer.ts` | `Layer`：译文的悬浮窗口。把内容发给译文页，接收其帧并复制到常驻纹理、交给 SteamVR |
| `api.ts`、`native.ts`、`fake.ts` | 用到的原生能力的接口(`SnapVr`、`SnapGpu`、`SnapBackend`)，原生实现(`NATIVE`：`components/_shared/openvr/` 和 `components/_shared/d3d/` 之上)，不依赖原生库的实现(测试用) |
| `blocks.ts` | 译文页上的块：一段在页面里的位置(`spotOf`)、原文是怎么对齐的(`sideOf`)、发给译文页的一版内容的格式和收窄 |
| `palette.ts`、`color.ts`、`fit.ts`、`skip.ts` | 从截图里取一段的底色和字色；`#rrggbb` 和三个通道之间的换算；在一个范围里找放得下的最大字号；哪些段落不翻译 |
| `paragraphs.ts` | 把识别出的各行并成段落(`paragraphsOf`) |
| `settings.ts`、`prompt.ts` | 设置的收窄；提示词的默认值、长度上限和收窄 |
| `state.ts`、`channels.ts` | 发给结果面板和主窗口部分的状态(`Shared`)的格式和收窄；各部分之间的总线频道 |
| `ocr-models.ts` | 各组识别模型的文件名、字节数、sha256、下载地址，模型、运行库、字典各在哪个文件夹 |
| `ocr-client.ts`、`ocr-protocol.ts` | 工作线程的调用端(`connect`、`OcrPort`)；主进程部分和线程之间的消息 |
| `worker.ts`、`worker-koffi.ts`、`ocr-runs.ts` | 线程入口；线程里按主线程给的地址加载 koffi；线程中的消息接收端(识别、释放模型、关闭按序执行) |
| `ocr-flow.ts`、`ocr-enhance.ts`、`ocr-image.ts`、`ocr-db.ts`、`ocr-ctc.ts` | 一次识别的流程；识别之前对位图的处理；图像的缩放、取出一行、两个模型的输入；检测模型输出的后处理；识别模型输出的解码 |
| `ocr-engine.ts`、`ocr-onnx.ts`、`ort.ts`、`ort-api.ts` | 模型和字典的持有(`Nets`)和它的实现；ONNX Runtime C 接口的绑定；`OrtApi` 函数表的顺序(`scripts/gen-ort.ts` 生成) |
| `canvas.ts` | 译文页 |
| `panel.ts` | 结果面板 |
| `window.ts`、`view.ts`、`ModelSection.vue`、`PromptSection.vue`、`i18n.ts`、`locales.ts` | 主窗口部分：收到的状态和发出的操作、两节的界面和文案 |

## 连接 SteamVR

`Session` 每 5 秒(`PROBE_MS`)查一次 SteamVR 是否在运行，运行时即连接；哪一步出错或收到退出事件都断开，之后按相同间隔重连。同一个连接错误只记一次日志。

连接(`native.ts` 的 `connect`)：

1. 以悬浮窗口应用的类型初始化，取 `system`、`overlay`、`input`、`applications`、`compositor` 五个接口的函数表。
2. 声明自身身份(`identify`)：`AddApplicationManifest` 临时登记 `vr/manifest.vrmanifest`(只到 SteamVR 这次运行结束)，`IdentifyApplication` 把本进程识别为应用键 `yanuo.screen-translate`，`SetActionManifestPath` 设好 `vr/actions.json`。三步各自出错只记一行警告，连接照常。完成身份识别后，SteamVR 才按这个组件自己的动作清单和绑定给按键，绑定界面里它是单独的一项「FoxPanel 截图翻译」。
3. 在头显所在的显卡上建 D3D11 设备(`components/_shared/d3d/device.ts` 的 `D3D`)。

连上之后取动作集 `/actions/capture`、动作 `Frame`(握把键，取景)、`Squeeze`(握把的力度，0–1)和 `Shoot`(扳机，截图)、两只手的输入源的句柄，建四个角标的悬浮窗口，告诉译文的悬浮窗口这次连接的 SteamVR 和显卡设备(`attach`)，按头显的刷新率(限制在 30–144 Hz)启动每帧循环。姿态和悬浮窗口的位置都按站立空间；设置 `pin` 是 `head` 时译文的悬浮窗口跟着头显。

断开(`release`)：取景框还显示着的补发 `hide` 事件；调 `detach`(释放进行中的取图，释放译文的纹理、查询、悬浮窗口，关闭译文页)；动作集的优先级恢复为 0；销毁角标；释放显卡设备；结束连接。进行中的取图要在显卡设备释放之前取消，所以放在 `detach` 里。

## 手势

`gesture.ts` 的状态机，每帧推进一步(`stepGesture`)：

| 状态 | 进入 | 离开 |
|---|---|---|
| `idle` 空闲 | | 两只握把都按着、取景矩形成立、扳机都没按 → `arming` |
| `arming` | | 握把松了一只、矩形不成立、按了扳机 → `idle`；按住满设置 `holdMs`(默认 250 毫秒，`HOLD_MS`；0 是下一帧) → `framing`，事件 `show` |
| `framing` 取景框显示着 | 每帧矩形成立时事件 `move` | 有扳机由松到按 → `draining`，事件 `capture`(矩形是这一帧的；这一帧不成立时是最近一个成立的)；握把松了一只或矩形不成立满 120 毫秒(`RELEASE_MS`) → `draining`，事件 `hide` |
| `draining` | | 握把和扳机全部松开 → `idle` |

- 手势计时里一帧最多算 50 毫秒(`TICK_MAX_MS`)：出现卡顿的一帧不会一次计满按住时长。
- **握把算不算按住**(`gripped`，两只手分别判断)：`Squeeze` 有值的手柄看力度，到了设置 `gripForce` 算按住(`gripForce` 低于 0.15 时按 0.15，`GRIP_MIN`)；按住之后力度低到 `gripForce` 以下 0.1(`GRIP_SLACK`)才不算，握着不动时力度上下浮动不打断计时。`Squeeze` 没有值(手柄不报力度，或者绑定里没绑它)的看 `Frame` 按没按下。默认绑定里 Index 手柄的 `Squeeze` 绑握把的力度(`force_sensor` 的 `force`)，Touch 手柄绑握把的行程(`trigger` 的 `pull`)，Vive 手柄的握把只有按下和松开、不绑。
- **算不算全部松开**(`touched`，`draining` 用)和 `gripForce` 无关：力度不超过 0.1(`GRIP_REST`)、`Frame` 也没按着才算。截图、取消之后握把松到一半时继续屏蔽；传感器无法回零的残余读数不会让屏蔽一直开着。
- **`Frame` 绑到了别的按键上**：`Squeeze` 有值的手柄上 `Frame` 按着时，比较两个动作的状态来自哪个按键(`SnapVr.origin`，SteamVR 给的 `activeOrigin`)。是同一个按键(默认绑定，都是握把)时只看力度；不是同一个时按着 `Frame` 就算按住。`Squeeze` 还绑在握把上时握握把照样能取景，如不需要，在 SteamVR 的手柄设置里将「取景握把的力度」的绑定予以删除。
- 角标随事件变化：`show` 显示设置 `markColor` 那个颜色的角标，`move` 仅移动位置，`hide` 和 `capture` 收起。设置 `markOpacity` 写在图像的不透明度里，识别期间的蓝紫色角标也用它。
- **屏蔽游戏输入**(设置 `blockInput`，默认开)：`framing` 和 `draining` 期间动作集以悬浮窗口应用能用的最高优先级(`PRIORITY_BLOCK`)激活，握把和扳机不传给游戏和别的应用；别的时候优先级是 0，游戏照常收到。`draining` 期间同样屏蔽，使截图、取消之后按键还没松开的那一段不传递给游戏。关掉这项设置时优先级一直是 0，取景时游戏同时收到握把和扳机。
- 屏蔽开着时的几个后果：取景框出现的那一刻游戏看到的是握把松开(游戏里握着的东西会松手)；取景期间显示方读不到握把和扳机，指向面板时无法点击、无法抓取；显示方的「抓住面板」「双手缩放」用的也是握把，屏蔽关着时两只手都指着面板按握把会同时触发取景和缩放。这个组件不和显示方协调。

## 取景矩形和图像

坐标都在站立空间里：Y 朝上，单位米。眼睛坐标系 X 朝右、Y 朝上、朝 −Z 看。眼睛图像的像素从左上角起，x 朝右、y 朝下。

**取景矩形**(`frameRect`)：两只手柄的位置是矩形的一对对角。矩形所在的平面过两只手、尽量正对头显(法线是「矩形中心到头显」去掉沿两手连线的分量)，上边与头显的上方对齐。下面任何一条不满足时矩形不成立：

| 条件 | 常量 |
|---|---|
| 头显和两只手的姿态都有效 | |
| 每条边至少 4 厘米 | `MIN_SIDE` |
| 矩形中心到头显 15 厘米–1 米 | `REACH_MIN`、`REACH_MAX` |
| 矩形中心的方向和头显正前方的夹角不超过 45° | `VIEW_DEG` |

**一只眼的图像**(`EyeView`)：眼睛的姿态 = 头显的姿态 × 眼睛相对头显的变换(`GetEyeToHeadTransform`)，视锥是 `GetProjectionRaw` 的四个值(离眼 1 米处四条边的正切)，宽高是图像的实际像素数。

- `toPixel`：站立空间里的一点 → 图像的像素。将点转换至眼睛坐标系，除以深度得到正切，按视锥线性换成像素；离眼睛所在的平面不到 1 厘米的点不予投影。
- `cropBox`：取景矩形四个角的像素范围向外扩展 8 像素(`PAD_PX`)、限制在图像范围内，即为读回的区域；有角在眼睛后面、限制后有一条边不到 32 像素(`MIN_CROP`)时无法截取(`view`)。
- `toRect`：图像的一个像素 → 它看到的取景矩形所在平面上的 (u, v)(矩形里是 0–1)。识别出的文字框据此转换为矩形上的位置。
- **上下的约定**集中在 `toPixel` 和 `toRect` 两处：视锥的 `top`、`bottom` 按朝下为正的正切算，图像第 0 行在 `top` 那条边上。这个约定没有在实机上核对过，见「还要戴头显确认的」。

**译文平面**(`resultQuad`)：译文的悬浮窗口放在从截图那只眼看过去和取景矩形重合的位置上。矩形中心离眼睛不到 1.5 米(`RESULT_METERS`)时，以眼睛为中心等比放大、将中心移至 1.5 米处(手框的位置离眼睛太近)；从那只眼看方向和大小不变，另一只眼看到的位置有视差。眼睛在矩形所在的平面上或背面时无法截取(`view`)。

设置 `pin` 是 `world` 时悬浮窗口留在这个位置上。为 `head` 时随头显移动(`SetOverlayTransformTrackedDeviceRelative`，设备 0)：译文固定在视野正中、正对着头显(`inView`)，离头显的距离和译文平面离取图那一刻的头显一样，所以看上去的大小和留在空间里时一样；取景时框在视野的哪一边都不影响。

**译文页的尺寸**(`sheetSize`)：长边 1280 CSS 像素(`PAGE_LONG`)，短边按取景矩形的比例、不小于 160(`PAGE_SHORT_MIN`)；短边补足至 160 时页面覆盖的范围超出取景矩形，矩形在页面正中。纹理倍数是 1。

## 截图的流程

`Shot` 的状态(`ShotState.phase`)：`idle` → `settling` → `grabbing` → `reading` → `translating` → `done`，或 `failed`(原因 `fault`)。

1. **收起**(`settling`)：收到手势的 `capture`。上一次的译文收起、页面清空，取景框的角标已经随 `capture` 收起；等 3 帧(`SETTLE_TICKS`)才取图，让它们不出现在图像里。上一次未完成的截图作废(记一行 `capture replaced, dropped <n> pending segments`)。
2. **取图**(`grabbing`，`Grab`，每帧一步，哪一步都不等)：
   - 向合成器请求截图眼的图像(`GetMirrorTextureD3D11`，在本组件的 D3D 设备上得到一个着色器资源视图)，取它背后的纹理和实际宽高。SteamVR 无法提供(返回错误码或没有视图)时隔 200 毫秒(`GRAB_RETRY_MS`)再次请求，最多 10 次(`GRAB_TRIES`)，之后视为截取失败(`image`)；同一个错误码只记一行 `eye image is not available: <码>`。
   - 使用获取图像那一帧的头显姿态和图像的宽高算 `cropBox`；头显的姿态无效、矩形不在图像里视为截取失败(`view`)。
   - 提交读回(`beginRead`)：建一张区域大小的读回用纹理，`CopySubresourceRegion` 复制那一块，在事件查询上标记。能读的格式是每像素 4 字节的 RGBA / BGRA 六种(`READ_FORMATS`，无类型的按对应的 UNORM 格式读)；别的格式、多重采样的纹理报带格式号的错(`image`)。
   - 之后每帧查读完没有；2 秒(`READ_MS`)仍未读取完成视为截取失败(`image`)。读完、取消、出错时图像和读回的纹理、查询均予释放。
   - 显卡设备丢失时本次截图视为失败(`image`)，错误继续向会话抛出，会话断开重连。
3. **识别**(`reading`)：角标换成蓝紫色显示在矩形的四个角上；算出译文平面，将译文悬浮窗口移至该处、页面设成这次的宽高。位图交给工作线程识别(见「识别文字」)。最多等 30 秒(`shot.ts` 的 `READ_MS`)，到时本次截图视为失败(`ocr`)，并替换该线程。
4. **并成段落**：识别出的各行按设置 `merge` 并成段落(见「段落」)；忽略空段；多过 40 段(`MAX_SEGMENTS`)的仅保留前 40 段，记一行警告。每段算出在译文页里的位置(`spotOf`)和底色、字色(`palette`)。
5. **翻译**(`translating`)：角标收起；译文页先在每段的位置上画虚线框。各段依次处理，每段有了结果就重画译文页、发布状态：
   - 不用翻译的(`skipOf`，见「跳过」)标 `skipped`，不交给翻译服务。
   - 超过 500 个字(`MAX_CHARS`)的标失败(`long`)，不截短、不拆段。
   - 这一刻没有能用的翻译服务(没有生效的、它没发布合约定的状态)标失败(`translator`)，一次截图只记一行 `cannot translate: <原因>`。
   - 其余的交给生效的翻译服务：`translate(原文, 目标语言, 提示词)`，提示词仅在该翻译服务的状态声明 `prompt: true` 时附带，否则给空串。出错标失败(`error`，`detail` 是错误文字)。
   - 连续 3 段(`FAIL_STREAK`)翻译服务出错之后，其余要翻译的段不再交给它，按最后那个错误标失败，记一行警告。
6. **完成**(`done`)：最后一段有了结果。一段都没识别出来时直接是 `done`、没有段。

失败的四种原因(`ShotFault`)：`view` 取景矩形不在那只眼的图像里；`image` 无法获取图像；`ocr` 识别不了(运行库不在、模型未下载完整、识别出错、超时)；`show` 识别出来了但译文画不出来或状态发不出去。没做成时角标和译文收起，记一行 `capture failed (<原因>): <说明>`(`view` 和 SteamVR 断开造成的 `image` 是警告，别的是错误)。

别的入口：

- **再截一次**(再做一次取景手势)、**清空**(结果面板上的按钮)：进行中的取图、识别、翻译都作废(每次截图一个编号 `epoch`，之后返回的结果编号不匹配时不予采用)。清空回到 `idle`。
- **切换原文和译文**(设置 `triggerToggle`，默认关)：手势空闲时有扳机由松到按(`Session` 的 `pull`)、译文的悬浮窗口显示着、译文页也开着(`Layer.live`；页面被宿主回收后无法绘制新内容，不切换)，译文页上有译文的各段改画识别出的原文，再按一次换回译文(`Shot.flip`，状态里 `original` 写着现在画的是不是原文)。再截图、清空、没做成、断开时回到译文。这时不屏蔽游戏按键：游戏照常收到这一下扳机，用扳机点面板也会切换。
- **取景**：取景框出现时译文悬浮窗口隐藏，取消取景时回来；取消时前一次截图还在识别的，角标回到识别期间的样子。
- **断开**：还没取到图的(`settling`、`grabbing`)视为失败(`image`)；已经取到图的照常识别和翻译，结果在面板里，译文的悬浮窗口随连接一并释放。
- **停用**：进行中的任务作废，不再发布。
