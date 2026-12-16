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
| `grab.ts` | `Grab`：一次取图(取同一帧两只眼的图像、算区域、提交读回、逐帧查) |
| `match.ts` | `Matcher`：在各行文字上选取窗口，在另一只眼的图像中匹配对应的位置，得到距离(纯计算) |
| `plane.ts` | `fitPlane`：由若干点的距离倒数拟合平面，剔除离群点(纯函数) |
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
- **屏蔽游戏输入**(设置 `blockInput`，默认开)：`framing` 和 `draining` 期间动作集以悬浮窗口应用能用的最高优先级(`PRIORITY_BLOCK`)激活，握把和扳机不传给游戏(别的悬浮窗口应用收不收得到没有确认过，见最后一节)；别的时候优先级是 0，游戏照常收到。`draining` 期间同样屏蔽，使截图、取消之后按键还没松开的那一段不传递给游戏。关掉这项设置时优先级一直是 0，取景时游戏同时收到握把和扳机。
- 屏蔽开着时的几个后果：取景框出现的那一刻游戏看到的是握把松开(游戏里握着的东西会松手)；屏蔽对别的悬浮窗口应用也有效时，取景期间显示方读不到握把和扳机，指向面板时无法点击、无法抓取，无效时两边都会响应；手柄输入也用握把和扳机，屏蔽无效时按住两个握把的字母键同样会取景；显示方的「抓住面板」「双手缩放」用的也是握把，屏蔽关着时两只手都指着面板按握把会同时触发取景和缩放。这个组件不和显示方协调。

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
- **上下的约定**集中在 `projection` 一处(`toPixel`、`toRect`、`pairBox` 和 `match.ts` 的匹配均经它换算)：视锥的 `top`、`bottom` 按朝下为正的正切算，图像第 0 行在 `top` 那条边上。这个约定没有在实机上核对过，见「还要戴头显确认的」。

**译文平面**(`resultQuad`)：译文的悬浮窗口放在从截图那只眼看过去和取景矩形重合的位置上。矩形中心离眼睛不到 1.5 米(`RESULT_METERS`)时，以眼睛为中心等比放大、将中心移至 1.5 米处(手框的位置离眼睛太近)；从那只眼看方向和大小不变，另一只眼看到的位置有视差。眼睛在矩形所在的平面上或背面时无法截取(`view`)。

设置 `pin` 是 `world` 时悬浮窗口留在这个位置上。为 `head` 时随头显移动(`SetOverlayTransformTrackedDeviceRelative`，设备 0)：译文固定在视野正中、正对着头显(`inView`)，离头显的距离和译文平面离取图那一刻的头显一样，所以看上去的大小和留在空间里时一样；取景时框在视野的哪一边都不影响。

**译文页的尺寸**(`sheetSize`)：长边 1280 CSS 像素(`PAGE_LONG`)，短边按取景矩形的比例、不小于 160(`PAGE_SHORT_MIN`)；短边补足至 160 时页面覆盖的范围超出取景矩形，矩形在页面正中。纹理倍数是 1。

## 截图的流程

`Shot` 的状态(`ShotState.phase`)：`idle` → `settling` → `grabbing` → `reading` → `translating` → `done`，或 `failed`(原因 `fault`)。

1. **收起**(`settling`)：收到手势的 `capture`。上一次的译文收起、页面清空，取景框的角标已经随 `capture` 收起；等 3 帧(`SETTLE_TICKS`)才取图，让它们不出现在图像里。上一次未完成的截图作废(记一行 `capture replaced, dropped <n> pending segments`)。
2. **取图**(`grabbing`，`Grab`，每帧一步，哪一步都不等)：
   - 向合成器请求截图眼的图像(`GetMirrorTextureD3D11`，在本组件的 D3D 设备上得到一个着色器资源视图)，取它背后的纹理和实际宽高。SteamVR 无法提供(返回错误码或没有视图)时隔 200 毫秒(`GRAB_RETRY_MS`)再次请求，最多 10 次(`GRAB_TRIES`)，之后视为截取失败(`image`)；同一个错误码只记一行 `eye image is not available: <码>`。
   - 使用获取图像那一帧的头显姿态和图像的宽高算 `cropBox`；头显的姿态无效、矩形不在图像里视为截取失败(`view`)。
   - 同时取得另一只眼的图像，用于计算文字的距离，区域由 `pairBox` 计算：主眼区域的内容位于 0.25 米至无穷远之间时，在另一只眼图像中可能出现的范围。
   - 提交读回(`beginRead`)：建一张区域大小的读回用纹理，`CopySubresourceRegion` 复制那一块，在事件查询上标记。能读的格式是每像素 4 字节的 RGBA / BGRA 六种(`READ_FORMATS`，无类型的按对应的 UNORM 格式读)；别的格式、多重采样的纹理报带格式号的错(`image`)。
   - 之后每帧查读完没有；2 秒(`READ_MS`)仍未读取完成视为截取失败(`image`)。读完、取消、出错时图像和读回的纹理、查询均予释放。
   - 显卡设备丢失时本次截图视为失败(`image`)，错误继续向会话抛出，会话断开重连。
3. **识别**(`reading`)：角标换成蓝紫色显示在矩形的四个角上；算出译文平面，将译文悬浮窗口移至该处、页面设成这次的宽高。位图交给工作线程识别(见「识别文字」)。最多等 30 秒(`shot.ts` 的 `READ_MS`)，到时本次截图视为失败(`ocr`)，并替换该线程。
4. **并成段落**：识别出的各行按设置 `merge` 并成段落(见「段落」)；忽略空段；多过 40 段(`MAX_SEGMENTS`)的仅保留前 40 段，记一行警告。每段算出在译文页里的位置(`spotOf`)和底色、字色(`palette`)。
5. **翻译**(`translating`)：角标收起；译文页先在每段的位置上画虚线框。各段依次处理，每段有了结果就重画译文页、发布状态：
   - 不用翻译的(`skipOf`，见「跳过」)标 `skipped`，不交给翻译服务。
   - 超过 500 个字(`MAX_CHARS`)的标失败(`long`)，不截短。
   - 较长的段(超过约 160 个汉字或 320 个字母，`split.ts` 的 `PART_WEIGHT`)在句末断开，没有句末时在逗号、空白处断开，分几次依次翻译，译文接成一段；其中一次出错时整段标失败。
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

## 识别文字

识别在工作线程里(`worker.js`)，不阻塞组件进程：模型的一次运行是同步调用。

**模型**：检测模型找出各行文字的四边形，识别模型把每一行读成文字。设置 `reader` 选一组(`ocr-models.ts` 的 `READERS`)：

| `reader` | 检测模型 | 识别模型 | 字典 | 大小 |
|---|---|---|---|---|
| `standard` 通用(标准) | PP-OCRv6 small | PP-OCRv6 small | `ppocrv6_dict.txt` | 约 31 MB |
| `accurate` 通用(高精度) | PP-OCRv6 medium | PP-OCRv6 medium | 同上 | 约 139 MB |
| `korean` | PP-OCRv6 small | PP-OCRv5 mobile(韩文) | `ppocrv5_korean_dict.txt` | 约 23 MB |
| `eslav` 俄文、乌克兰文、白俄罗斯文 | 同上 | PP-OCRv5 mobile(`eslav`) | `ppocrv5_eslav_dict.txt` | 约 18 MB |
| `cyrillic` 其余西里尔字母的语言 | 同上 | PP-OCRv5 mobile(`cyrillic`) | `ppocrv5_cyrillic_dict.txt` | 约 18 MB |
| `arabic` | 同上 | PP-OCRv5 mobile(`arabic`) | `ppocrv5_arabic_dict.txt` | 约 18 MB |
| `greek` | 同上 | PP-OCRv5 mobile(`el`) | `ppocrv5_el_dict.txt` | 约 18 MB |
| `thai` | 同上 | PP-OCRv5 mobile(`th`) | `ppocrv5_th_dict.txt` | 约 18 MB |

- 模型文件由用户下载，下载、取消、删除、中断后续传用的是 `components/_shared/model-library.ts`(见 [语音](voice.md#模型文件的下载))。每个文件三个地址依次试：ModelScope、Hugging Face、hf-mirror，地址中的提交固定，下完核对字节数和 sha256。除「通用(高精度)」外的七组共用同一个检测模型：下过一组，别的组仅需下载识别模型；删一组时其他组仍在使用的文件予以保留。
- 设置里所选模型组未下载完整时识别按失败回(`the <组> models are not downloaded`)，不换用别的组。清单里 `reader` 的选项和 `PACKS` 要一样(由测试检查)。
- 运行库 `vendor/ocr/onnxruntime.dll` 不在时识别按失败回，状态的 `engineFault` 写着缺哪个文件；加载不了(比如机器上没有 Visual C++ 运行库)时工作线程回 `broken`，`engineFault` 是 `cannot load onnxruntime: …`。两种都显示在组件详情「模型文件」一节的顶上。

**工作线程**(`ocr-client.ts`、`ocr-runs.ts`)：

- 首次识别时才启动。组件装在数据文件夹里找不到程序的 `node_modules`，所以主进程部分把程序自带的 koffi 的地址(`import.meta.resolve('koffi')`)、`onnxruntime.dll` 的路径、线程数、用不用显卡交给线程(`Setup`)，线程按地址加载 koffi。
- 消息(`ocr-protocol.ts`)：`read`(编号、位图、三个文件的路径和该组模型识别的文字是不是从右往左写、识别之前对位图执行哪些处理)、`cancel`、`unload`、`close`；线程回 `ready`(运行库的版本)、`broken`、`noGpu`(显卡用不了的原因)、`lines`(各行和检测、识别各用的毫秒数)、`failed`、`unloaded`、`closed`。位图发给线程的是复制的一份。
- 线程里识别、释放模型、关闭排成一队，一件做完才做下一件；取消的识别不回结果。模型头一次用时加载并保持加载；相邻两次识别用的不是同一组时先释放前一组。
- 5 分钟(`IDLE_MS`)没有识别，主进程部分让线程释放模型(`unload`)，下一次识别时重新加载。删除模型文件之前也先释放。
- 线程在运行库加载好之后出错或退出(`crashed`)：在途的各次按失败回，下一次截图时替换为新线程。识别等到了 30 秒时限的那个线程同样替换。运行库加载不了的不换：新线程一样加载不了。
- 停止(组件卸载、换线程)：发 `close`，线程作废排着的和正在做的识别，释放全部会话和运行库，回 `closed` 后自己退出；等 10 秒(`CLOSE_MS`)还没退出、或线程已经不能用时才终止它(若直接终止，模型占的原生内存留在进程里)。组件卸载等到线程退出才算完。
- 起工作线程之前主进程部分自己也用 koffi 加载一次 `onnxruntime.dll`，到进程结束始终不释放(`main.ts`)：被终止的线程里会话和运行库的线程池未释放，运行库若随该线程卸载，这些线程将无可执行代码。加载不了时记一行警告，线程照常起，原因由它报(`broken`)。

**用显卡**(设置 `gpu`，`ocr-onnx.ts`、`ort.ts`)：

- 开着关着用的是同一份运行库，仅创建会话时的选项不同。关着时只用处理器，不加载 `DirectML.dll`。
- 打开时运行库从自己所在的文件夹加载随程序带的 `DirectML.dll`(1.15.4)，不用 Windows 自带的：识别模型要 DirectML 1.15，1.4.0、1.8.0、1.10.1、1.12.1、1.13.1、1.14.2 均已测试，无法运行这些模型；按微软的版本表，Windows 10 自带 1.0 或 1.1，Windows 11 21H2 是 1.6、22H2 是 1.8。
- 随程序附带的版本不在、系统里也没有(Windows 10 1903 之前)时，运行库去加载它会导致整个进程崩溃，所以加执行提供程序之前先用 koffi 加载一次随程序带的那一份(`directmlDll`)，加载不了时按显卡用不了处理。
- 建会话时算子设为依次执行、关闭内存规划(DirectML 的要求)，加上名为 `DML` 的执行提供程序；有几块显卡时用性能高的那一块，不一定是头显所连接的显卡。DirectML 跑不了的算子由运行库交给处理器。
- 模型在显卡上加载不了(没有能用的显卡、`DirectML.dll` 加载不了)时改由处理器运行，记一行警告。出过一次之后，这个工作线程里新加载的模型都用处理器，警告不再记；换了新线程(组件重新加载、线程出错)时重新尝试使用显卡。处理器也加载不了的模型按模型的错误报，显卡不算用不了。
- 加载之后跑的时候出错(比如显卡设备丢失)不换处理器：这次识别按失败回，释放加载着的模型，下一次截图时重新在显卡上加载。
- 加载模型后的头一次识别要在显卡上准备各个算子，没遇到过的输入尺寸也要，比之后的慢。在 RTX 5080 和 Core Ultra 9 285K(4 个线程)上用通用(标准)那一组测：2268 × 2520、58 行的图，处理器约 1.9 秒，显卡头一次约 1.8 秒、之后约 0.8 秒；1280 × 720、8 行的图，处理器约 0.3 秒，显卡头一次约 1–1.7 秒、之后约 0.15 秒。识别出的文字和四边形完全一样。

**一次识别**(`ocr-flow.ts` 的 `readText`)：

1. 照设置 `denoise`、`contrast`、`sharpen` 处理位图(见下面「识别前的处理」)，再把整张图缩放到检测模型的输入尺寸(`detSize`：短边不足 64 像素的等比放大，长边超过 1920 像素的等比缩小，两边取 32 的倍数)，排成 `[1, 3, 高, 宽]` 的输入，输入检测模型，得到和输入同宽高的概率图；输出不是这个形状时报错。
2. 后处理(`ocr-db.ts` 的 `boxesOf`)：概率大于 0.3 的像素算文字，按 8 连通分成块，每块取面积最小的外接矩形，矩形里平均概率低于 0.6 的予以舍弃，矩形向外扩一圈(距离 = 面积 × 1.5 ÷ 周长)，换回原图的坐标。一张图最多 1000 个框。
3. 把每个四边形围着的一行取成矩形的位图(`warp`，透视变换)；高不小于宽的 1.5 倍的按竖排，逆时针转 90°。四边形的上边(`cornersOf`)是两对边里较平的那一对(和水平方向的夹角不超过 45°)中靠上的一条，自左而右：倾斜的竖排行无论倾斜方向均从上端读取；倾斜超过 45° 的横排一行会被当成竖排。
4. 各行按宽高比排好，6 行一批(`REC_BATCH`)缩放到高 48 像素过识别模型；输出是每一步在各类别上的概率，解码(`ocr-ctc.ts` 的 `decode`)时每步取概率最大的类别，舍弃和前一步相同的类别及空白符。类别数不是字典项数加 2 时报错(模型和字典不匹配)。从右往左写的那一组(`ocr-models.ts` 的 `RTL_PACKS`：`arabic`)，模型按图里自左而右的先后给出各字，解码后反转顺序(`rightToLeft`)：连着的拉丁字母、数字和夹在中间的空格、`:*./%+-` 当成一块，块内顺序保持不变；给出的各行带着 `rtl`。
5. 一行的置信度(留下各步的最大概率的平均)低于 0.5(`REC_MIN_SCORE`)的行和无文字的行予以舍弃。
6. 处理位图的每一段之后、检测之后、每批识别之后各让出线程一次并检查本次识别是否仍需继续，取消和关掉在这些时候生效。

不判断一行是不是倒着的：旋转 180° 的文字无法识别。

**识别前的处理**(`ocr-enhance.ts` 的 `enhancing`)：三项处理各由一项设置控制，在工作线程里按下面的次序做，都不开时用原样的位图。处理不改变宽高，检测和识别用的都是处理过的那张；译文的底色和字色取自没处理过的截图。用的时间算在日志里检测的毫秒数中。降噪和锐化每 256 行(`BAND_ROWS`)算一段，提高对比度是一段，每段之后检查本次识别是否仍需继续。在 Core Ultra 9 285K 上处理 2268 × 2520 的图，三项各约 0.05–0.1 秒。

1. `denoise`：每个颜色通道取 3 × 3 邻域的中位数。去除孤立噪点，笔画的边不模糊；只有一个像素粗的笔画也会被去除。
2. `contrast`：亮度的范围拉开到 0–255，三个通道用同一个变换；范围的两端是相邻两个像素均可达到的最暗和最亮，孤立的噪点不算，成片区域无论占比均计入(大图里文字常常不到全部像素的 0.5%，按比例裁去两端会把它和背景一起截断至 255)。范围不到 16(`MIN_SPAN`)的图不做处理；截图里已经有接近全黑和全白的两片时范围原本已较宽，画面几乎不变。
3. `sharpen`：像素加上它和 3 × 3 高斯模糊值之差(`SHARPEN_AMOUNT` 倍，1)。

## 段落

`paragraphs.ts` 的 `paragraphsOf(lines, rule)`(`rule` 是并成段落的条件 `Thresholds`，null 时每行各一段)：离得近、字差不多大、方向相同的行连在一起，相连的行合并为一段，段里的文字按阅读顺序拼接。一行的「沿」是文字排下去的方向，「跨」是换行的方向；数值都是相对行高的倍数。

| `merge` | 隔行相邻：两行之间空的不超过 | 隔行相邻：沿方向重叠不少于短的那行的 | 同一行里相邻：两段之间空的不超过 | 行高之比(小比大)不小于 |
|---|---|---|---|---|
| `none` | 每行各一段 | | | |
| `narrow` | 0.3 | 0.5 | 0.5 | 0.7 |
| `standard`(默认) | 0.7 | 0.3 | 1 | 0.6 |
| `wide` | 1.5 | 0.1 | 2 | 0.5 |
| `custom` | 设置 `mergeLineGap` | 0.3 | 1 | 0.6 |

- 两行在跨方向上重叠不少于半个行高(`custom` 时是设置 `mergeSameRow`；行高不同时按小的那个)算在同一行里，连不连、接起来时按左右还是按上下均依据此条判断；方向夹角的正弦超过 0.26(约 15°；`custom` 时是设置 `mergeTilt` 的正弦)的不连。
- 不止一个字的行，高不小于宽的 1.5 倍(`custom` 时是设置 `mergeVerticalRatio`)时按竖排(沿是从上到下，跨是从右到左)；横排和竖排的行不连。只有一个字的行从形状看不出排向，沿用与其可相连、看得出排向的行里离它最近的那一行的排向(`settled`；一样近时照排在前面的，新确定排向的行继续用于其他只有一个字的行)，没有这样的行时按横排；所以夹在横排一行和竖排一列之间的一个字仅归入其中一侧，不把两边连成一段。
- 从右往左写的行(`rtl`)：同一行里的几个框自右而左接，并排的几段自右而左排；换行还是自上而下。
- 文字相接时，衔接处两边都是汉字、假名、全角标点时直接相连，否则中间加一个空格。
- 各段自上而下排，上边相差不超过半个行高(`custom` 时是行高的 1 − `mergeSameRow` 倍)的自左而右排。

## 跳过

`skip.ts` 的 `skipOf(文字, 目标语言)`，只看文字的种类，不识别语言：

| 情况 | 结果 |
|---|---|
| 没有汉字、假名、谚文，字母不到 2 个 | 跳过(数字和符号) |
| 没有汉字、假名、谚文，字母 2 个以上(拉丁字母、西里尔字母等) | 翻译 |
| 目标是日语，文字里有假名 | 跳过 |
| 目标是韩语，谚文不少于全部字母的一半 | 跳过 |
| 目标是中文各项或粤语，字母全是汉字 | 跳过 |
| 其余 | 翻译 |

所以目标是英语时法语、德语的原文照常翻译；目标是简体中文时繁体的原文(全是汉字)被跳过。跳过的段在译文页上不画，保留原文显示，结果面板里写「无需翻译」。

## 译文页和悬浮窗口

**译文页**(`canvas.ts`)是本组件的画布页面，入口 `canvas.js`，纹理倍数 1，帧率上限 10(`SHEET_FPS`)。它收主进程部分发来的一版内容(`Sheet`：版本 `rev`、页面宽高、底色的不透明度 `backdrop`、各块)：

- 一块(`Block`)是一段在页面里的位置(`spotOf`：段落四边形的四个角各自经 `toRect` 换到取景矩形上，取外接矩形、夹进页面；有角无法转换、夹完不到一个像素的段不画，只在结果面板里)、原文一行的高、对齐、底色、字色、要画的文字(译文，切换之后是原文)。
- 底色和字色(`palette.ts`)默认取自截图：底色是这块区域里最多的颜色，字色是和它亮度差得多的像素的平均；取不出字色、或在译文用的底色上对比度不到 4.5 时字色按底色用黑或白。设置里已指定的颜色直接使用，指定的字色不看对比度。
- 对齐是设置 `align`；`auto` 时依据原文确定(`sideOf`)：段里各排的左边、中间、右边依次看，第一个相差不超过半个行高者即为结果(从右往左写的文字依次看右边、中间、左边)；只有一排、是竖排、哪个都不齐时靠书写的起始边。
- 还没有译文的块画一个虚线框。有译文的块以底色覆盖原文(不透明度是设置 `backdrop`，文字不随之变淡)，字号取这一块里放得下的最大整数(不超过原文行高的 0.9 倍，不小于 10 像素，`fit.ts`)；最小的字号也放不下时把这一块向下延伸至正下方最近一块的上边(下面没有别的块时到页面的下边)，在延伸出的高度里重新确定字号；仍放不下的部分在下边截断，末尾画省略号——完整的译文在结果面板里。
- 绘制完成后等待两个动画帧再回执(`drawn`)：画的是哪一版、这时页面的宽高。页面的宽高变了时再回执一次。页面加载好时(头一次开，或宿主让这一页重载之后)报 `sheet-ready`，主进程部分把最近一版再发一次。

**悬浮窗口**(`layer.ts` 的 `Layer`)：键 `yanuo.screen-translate:result`，排序 5(画在面板上面、角标下面；角标是 6)。页面交出来的帧是预乘透明度的，悬浮窗口设了 `VROverlayFlags_IsPremultiplied`，半透明的底色才不会变暗。

1. 连上 SteamVR 之后头一次截图时开译文页(`ctx.canvas.open('canvas.js', …)`)，之后每次截图只改它的宽高(`resize`)。断开、组件停用时用把手的 `close()` 关掉这一页(页面销毁，不进保留期)。页面开不了(状态 `failed`)或被宿主回收(`gone`)时记一行日志、归还持有的帧、把手关掉，下一次截图时开新的页面。在这之前这一次截图的译文还没显示的只在结果面板里；已经显示着的画面留在悬浮窗口上、不再更新，到清空或再截图时隐藏。
2. 每发一版内容(`rev` 加 1)就让页面画着，并等待匹配的回执：版本是最近一版、宽高与请求值的差各不超过 4 像素(`SIZE_SLACK`，屏幕缩放不是整数倍时宿主会把离屏窗口改几个像素)。
3. 页面只在画面变了时出帧，带着这一版的那一帧可能在回执之前就到了。所以收到回执时让页面暂停绘制后恢复(由停到画时宿主让页面重画一帧)，回执之后到的、宽高比匹配的帧才算这一版的画面。
4. 帧仅保留最新一帧，复制到常驻纹理(和显示方同一份 D3D 代码，帧的尺寸变了就重建纹理)，复制完交给 SteamVR(`SetOverlayTexture`)。这一版的帧复制完、SteamVR 接受纹理(返回 0)，悬浮窗口才显示；页面无内容、取景框显示着(不许显示)时隐藏。一帧复制不了(共享纹理的句柄打不开、纹理建不出来)时这一帧不用、记一行错误(同样的原因只记一次)，保持连接；只有显卡设备丢失才断开重连。SteamVR 不收纹理时记一行带错误码的错误(同一个码只记一次)，译文不显示。
5. 显示之后页面多画 500 毫秒(`LINGER_MS`)就停画，下一次发内容时恢复。
6. 内容发出去 3 秒(`ACK_MS`，页面还在加载时不算时间)未收到匹配的回执、回执到了 2 秒(`FRAME_MS`)没有它之后的帧复制完，各记一行错误并停画；这时译文的悬浮窗口不显示，结果在面板里。

## 结果面板、主窗口部分和频道

**结果面板**(`panel.ts`)：标题和收起按钮、状态行(本次截图的进度或没做成的原因，翻译中带「已有结果的段数 / 总段数」，译文页画着原文时后面写「当前显示原文」)、两个按钮、各段的列表(原文；有译文的显示译文，否则显示「…」「无需翻译」「文字过长，未翻译」「没有可用的翻译服务，请在「翻译」中选择」或「翻译失败：<错误文字>」)。

- 「清空」经总线交给主进程部分。
- 「留在空间中」/「附着到左手」经远程服务 `panels` 交给显示方：`set(这块面板的 id, { anchor })`(清单 `uses` 里写了 `panels`，面板页面才可访问)。没有显示方时这个按钮是灰的。

**主窗口部分**(`window.ts`)往组件详情的插槽 `component-details` 放两节，排在设置各节的前面：

- 「模型文件」(`ModelSection.vue`，共用控件 `components/_shared/window/ModelFiles.vue`)：各组识别模型的下载、取消、删除，设置里选的那一组排在最前；识别用的运行库不能用的原因写在最上面。
- 「提示词」(`PromptSection.vue`)：写着现在生效的是哪个翻译服务(没有时提示去「翻译」里选；其未就绪时提示暂时无法翻译；它不用提示词时写明)，下面改提示词：保存，或恢复默认。

**总线频道**(`channels.ts`，都以 `yanuo.screen-translate/` 开头)：

| 频道 | 方向 | 内容 |
|---|---|---|
| `state` | 主进程 → 结果面板、主窗口 | 状态 `Shared`：是否已连接 SteamVR、这次截图(`ShotState`)、设置里选的那组模型、各组模型的进度、正在下载的模型组、最近一次下载失败的原因、运行库不能用的原因、提示词和它是不是默认的、生效的翻译服务(组件 id、名字、用不用提示词) |
| `get` | 结果面板、主窗口 → 主进程 | 请求状态 |
| `op` | 结果面板 → 主进程 | `{ op: 'clear' }` |
| `models` | 主窗口 → 主进程 | `{ action: 'cancel' }` 或 `{ action: 'download' / 'remove', pack }` |
| `prompt` | 主窗口 → 主进程 | `{ text }` 保存并启用；`null` = 恢复默认值 |
| `sheet` | 主进程 → 译文页 | 一版内容(`Sheet`) |
| `drawn` | 译文页 → 主进程 | 回执：`{ rev, width, height }` |
| `sheet-ready` | 译文页 → 主进程 | 页面加载好了，请求当前内容 |

收到的都按 `unknown` 收窄(`readState`、`readOp`、`readModels`、`readPromptPatch`、`readSheet`、`readDrawn`)，格式不对的不用。下载时状态栏有一项显示进度。

## 设置

清单 `config` 分四节，收窄在 `settings.ts` 的 `readSettings`：不合格的值按默认值，数字限制在范围内(范围和默认值在 `RANGES`、`COLORS`，和清单里写的一样)。颜色是写成 `#rrggbb` 的文字(不区分大小写)，写得不对的用默认的颜色。`textColorValue`、`backColorValue` 只在对应的一项选了 `custom` 时显示在设置里，`mergeLineGap` 等四项只在 `merge` 选了 `custom` 时显示(清单里的 `visible`)。

基础设置：

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `target` | 下拉 | `auto` | 目标语言。`auto` 用界面语言；其余是语言标签：`ja`、`en`、`zh-Hans`、`zh-Hant`、`ko`、`yue`、`fr`、`de`、`es`、`ru` |
| `eye` | 单选 | `left` | 截哪只眼的图像 |
| `merge` | 单选 | `standard` | 段落合并的范围：`none`、`narrow`、`standard`、`wide`，或 `custom`(条件见「识别」一节) |
| `reader` | 下拉 | `standard` | 识别用哪组模型(八项，见「识别文字」) |
| `blockInput` | 开关 | 开 | 取景框显示期间握把和扳机不传给游戏 |
| `threads` | 数字，1–8 | 4 | 识别用的线程数(一个模型里用的) |

译文显示：

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `pin` | 单选 | `world` | 译文放在哪：`world` 留在截图时的位置，`head` 跟着头显、固定在视野正中 |
| `backdrop` | 滑块，0–1 | 1 | 译文底色的不透明度 |
| `align` | 单选 | `auto` | 文字的对齐：`auto`、`left`、`center`、`right` |
| `textColor`、`textColorValue` | 单选、文字框 | `auto`、`#000000` | 字色：`auto` 取自截图，`custom` 用 `textColorValue` |
| `backColor`、`backColorValue` | 单选、文字框 | `auto`、`#ffffff` | 底色：`auto` 取自截图，`custom` 用 `backColorValue` |
| `triggerToggle` | 开关 | 关 | 取景框没显示时按扳机，译文在原文和译文之间切换 |

取景：

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `markColor` | 文字框 | `#ffffff` | 取景时角标的颜色 |
| `markOpacity` | 滑块，0.1–1 | 1 | 角标的不透明度 |
| `gripForce` | 滑块，0–1 | 0.5 | 握把的力度到了它才算按住，低于 0.15 时按 0.15；只对报力度的手柄有用 |
| `holdMs` | 数字，0–2000 | 250 | 两只握把按住这么久(毫秒)出现取景框 |

识别：

| key | 控件 | 默认 | 说明 |
|---|---|---|---|
| `contrast`、`sharpen`、`denoise` | 开关 | 关 | 识别之前对截下的位图提高对比度、锐化、降噪 |
| `gpu` | 开关 | 关 | 识别用显卡跑 |
| `mergeLineGap` | 数字，0–3 | 0.7 | `merge` 是 `custom` 时：两行之间空的不超过行高的该倍数时合并 |
| `mergeSameRow` | 数字，0.1–1 | 0.5 | `merge` 是 `custom` 时：跨方向上重叠不少于行高的这么多倍算在同一行里 |
| `mergeTilt` | 数字，0–45 | 15 | `merge` 是 `custom` 时：两行方向的夹角超过这么多度的不连 |
| `mergeVerticalRatio` | 数字，1–3 | 1.5 | `merge` 是 `custom` 时：高不小于宽的这么多倍的行按竖排 |

设置变了组件重新加载：工作线程退出，和 SteamVR 的连接重建，译文页关掉、下一次截图时开新的，这次截图的结果被清除。界面语言变了时 `target` 是 `auto` 的随之变化，不重新加载。

翻译服务不在这里选：用的是远程服务 `translator` 生效的翻译服务，即「翻译」组件的设置「翻译服务」所选的翻译服务；没选过、而开着的翻译服务恰好一个时用的是它，所选翻译服务未启用时没有生效的(见 [语音](voice.md#别的组件用翻译服务))。清单对它写的是 `uses`：没有翻译服务开着时组件照常加载，取景和识别可用，各段显示没有翻译服务。译文的缓存 200 条(`CACHE_SIZE`)，目标语言、提示词、原文都一样的不重复翻译。

## 提示词

随每段原文一起交给翻译服务的一段说明，告诉它文字是从 VR 画面里识别出来的、可能有识别错误。默认是一条英文(`prompt.ts` 的 `DEFAULT_PROMPT`)，不按目标语言分。用户在组件详情的「提示词」一节改：存在组件数据的 `prompt` 键里，最长 1000 个字(`PROMPT_CHARS`)，去除首尾空白后是空的按默认的。用不用得上由翻译服务决定：它发布的状态 `prompt` 为真才附带(预装的三个翻译服务里是 DeepSeek 的翻译服务)，为假时给的是空串。

## 日志

写进运行日志的行(来源是 `yanuo.screen-translate`)：

| 行 | 级别 | 什么时候 |
|---|---|---|
| `steamvr connected`、`steamvr disconnected` | info | 连上、断开 |
| `vr: <错误>` | error | 连接失败(同一个错误只记一次)、每帧循环里出错 |
| `cannot add steamvr app manifest: <码>`、`cannot identify as <应用键>: <码>`、`action manifest failed: <码>` | warn | 身份识别的三个步骤中有一步失败 |
| `eye image is not available: <码>` | warn | SteamVR 给不出眼睛的图像 |
| `corner texture failed: <码>` | warn | 角标图像设置失败 |
| `capture replaced, dropped <n> pending segments` | info | 前一次没做完时又截了一次 |
| `capture failed (<原因>): <说明>` | `view` 和 `capture failed (image): steamvr disconnected` 是 warn，别的是 error | 这次截图没做成 |
| `onnxruntime <版本> loaded` | info | 工作线程把运行库加载好了 |
| `cannot use the graphics card, recognition runs on the processor: <错误>` | warn | 设置里用显卡，但模型在显卡上加载不了，改用处理器(一个工作线程最多一行) |
| `cannot load onnxruntime: <错误>`、`recognition thread stopped: <原因>` | error | 运行库加载不了；线程出错或退出 |
| `the recognition thread is replaced: <原因>` | warn | 换工作线程 |
| `the recognition thread could not release its models: <错误>`、`the recognition thread did not exit in <毫秒> ms, terminating it`、`the recognition thread failed while closing: <错误>` | warn | 停掉线程时：模型或运行库无法释放；等待退出超时，终止它；它在清理时出错 |
| `cannot stop the recognition thread: <错误>`、`cannot unload the models: <错误>` | error | 被替换的线程无法停止；闲置后无法释放模型 |
| `read <n> lines: detection <毫秒> ms, recognition <毫秒> ms` | info | 一次识别完成 |
| `read <n> segments, translating to <目标语言>` | info | 并成段落，开始翻译 |
| `<n> segments found, only the first 40 are kept` | warn | 段落多过上限 |
| `cannot translate: <原因>` | warn | 没有能用的翻译服务(一次截图一行) |
| `translation failed: <错误>` | warn | 一段翻译出错 |
| `3 segments in a row failed, the other <n> are not sent to the translator` | warn | 连着三段出错 |
| `capture stopped: <错误>` | error | 截图的流程里未预期的错误 |
| `the translation page did not draw revision …`、`… but no frame of it arrived …`、`the translation page cannot open: <原因>` | error | 译文页没回执、回执之后没有帧、页面开不了 |
| `the translation page is gone: <原因>` | warn | 译文页被宿主回收，下一次截图时开新的 |
| `the translation page got content it cannot read` | error | 译文页收到的内容格式不对，这一版不画 |
| `cannot copy a frame of the translation page: <错误>`、`SteamVR rejected the translation texture: error <码>` | error | 译文页的一帧复制不了；SteamVR 不收译文的纹理 |
| `cannot keep onnxruntime loaded: <错误>` | warn | 主进程部分自己加载不了运行库 |
| `downloaded <文件> from <站点>` | info | 下好一个模型文件 |
| `cannot clear the download record: <错误>` | warn | 组件数据里「正在下载的模型组」记录无法清除 |
| `download failed: …`、`download: …`、`cannot delete the models: …`、`cannot read the prompt: …`、`cannot save the prompt: …` | error | 下载、删除模型、读取和保存提示词出错 |

翻译服务自己的日志里另有每次请求的一行。

## 测试

| 测试 | 查什么 |
|---|---|
| `test/screen-translate-gesture.test.ts` | 手势状态机 |
| `test/screen-translate-canvas.test.ts` | 译文页(在假的页面里)：各块的底色、不透明度、对齐，虚线框，放不下时的省略号，回执 |
| `test/screen-translate-frame.test.ts` | 取景矩形、像素和矩形之间的换算(含上下的约定那一条)、译文平面、角标的姿态、译文页的尺寸 |
| `test/screen-translate-plane.test.ts` | 由距离倒数拟合平面：离群点、远近两层、点数不足 |
| `test/screen-translate-match.test.ts` | 双眼匹配：窗口的选取、首次匹配和细化、重复的图案 |
| `test/screen-translate-session.test.ts` | 连接、每帧循环、屏蔽、角标、取图(`Grab`)、动作清单和绑定文件、译文的悬浮窗口(`Layer`)、断开 |
| `test/screen-translate-shot.test.ts` | 截图流程：各阶段、作废、各种没做成、识别的时限、连着出错、断开 |
| `test/screen-translate-blocks.test.ts` | 跳过、取色、字号、译文页上的块、设置和提示词的收窄、频道和状态的收窄 |
| `test/screen-translate-main.test.ts` | 入口的装配和清单：从取景手势走到译文显示出来，扳机切换、跟随视线、显卡加速的接线，SteamVR、显卡、工作线程、翻译服务、译文页都用假的；清单里各设置项的选项、范围、默认值和源码里的一样 |
| `test/screen-translate-window.test.ts` | 主窗口部分和结果面板 |
| `test/paragraphs.test.ts` | 行并成段 |
| `test/ocr-enhance.test.ts`、`test/ocr-image.test.ts`、`test/ocr-db.test.ts`、`test/ocr-ctc.test.ts` | 识别前的三样处理、图像处理、检测的后处理、识别的解码 |
| `test/ocr-worker.test.ts` | 识别的流程、线程中的消息接收端、模型的持有、调用端(模型、运行库、线程都用假的) |
| `test/ocr-models.test.ts` | 模型表、下载地址的形式、设置的收窄、清单里 `reader` 的选项 |
| `test/ort-abi.test.ts`、`test/ort-run.test.ts` | 依据 `vendor/onnxruntime/onnxruntime_c_api.h` 核对 `ort-api.ts` 和 `ort.ts` 的声明；`loadRuntime` 建出来的每个对象成功和出错时均恰好释放一次(假的 koffi) |
| `test/vendor-ocr.test.ts` | 下载脚本里不联网的部分 |
| `test/vr-abi.test.ts`、`test/d3d-abi.test.ts` | 共用的 OpenVR 和 D3D 声明(含眼睛的视锥、图像和纹理的读回) |

共用的假对象在 `test/screen-translate-helpers.ts`。译文页真实的排版(字体、换行、量字号)没有单元测试。冒烟检查(`npm run smoke`)里没有这个组件的一轮。

## 还要戴头显确认的

下面这些只有在连着头显的 SteamVR 里才能确认，代码是按推断写的，单元测试用的都是假的 SteamVR 和显卡：

- **图像的上下**：`GetProjectionRaw` 的 `top`、`bottom` 的符号和镜像纹理的行方向。核对办法：打印这四个值；`top ≠ −bottom` 时在图像偏上、偏下各框一处已知的文字。译文整体上下平移了 `(top + bottom) / (bottom − top) × 图像高度`，说明第 0 行在朝上的正切 `bottom` 处；上下颠倒，说明第 0 行在朝上的正切 `top` 处。两种都只改 `frame.ts` 的 `projection`，并更新 `test/screen-translate-frame.test.ts` 里上下约定的用例。
- **眼睛的图像**：`GetMirrorTextureD3D11` 的纹理格式、是不是多重采样、无类型的格式复制到 UNORM 的读回用纹理是否可行；像素是 sRGB 还是线性的(现在不做伽马换算)；SteamVR 刚启动时是返回错误码还是给一张黑图(黑图无法通过返回值判断，结果会是「未识别到文字」)。
- **悬浮窗口进不进图像**：角标、上一次的译文、显示方的面板会不会出现在镜像纹理里，隐藏后等待 3 帧是否足够。前一次截图还在收起或取图时又出了取景框，取景的角标可能被截进图像。
- **译文显示得出来**：译文页的回执、回执之后重画的那一帧、复制、`SetOverlayTexture` 这条路没有在真实的程序里看过；停画期间页面里的动画帧回调和字体加载是否继续执行尚未验证。
- **译文的位置**：译文平面推到 1.5 米处时另一只眼看到的视差有多大，译文和原文对得上的程度；跟随视线时译文随头显移动是否稳定、放在视野正中是否遮挡视线；`align` 是 `auto` 时在真实的截图上识别是否准确(相差半个行高的界线是初值)。
- **译文的底色**：底色半透明时颜色对不对(`VROverlayFlags_IsPremultiplied` 有没有起作用；没起作用时浅色的底色会偏暗)；底色很透明时，截断处的省略号会不会和最后一行的字叠在一起。
- **角标的颜色和不透明度**：`markOpacity` 小于 1 时角标的颜色对不对(图像不是预乘的，按 SteamVR 当成非预乘的来写)。
- **扳机切换**：`triggerToggle` 开着时，在游戏里扣扳机、用扳机点面板造成的误切换有多少。
- **手势**：握把按住 0.25 秒在游戏里的误触发有多少；Index 手柄握把的力度、Touch 手柄握把的行程读不读得到(`Squeeze`)，没绑它的手柄是不是报没有值，默认的 0.5 握起来是否合适，松开的界线 0.1、按住之后的余量 0.1 是否合适(若手放在握把上时的读数超过 0.1，屏蔽不会结束)；`Frame` 和 `Squeeze` 的 `activeOrigin` 在同一个按键上是不是一样、在不同的按键上是不是不同，没握着时 `Squeeze` 的来源能否提供(给不出时力度是 0 也会按 `Frame` 算按住)；Index 手柄握把的力度参数(`force_input`、`touchy_click`)合不合适；屏蔽开着时取景框出现的那一刻游戏里握着的东西松手。
- **动作集的优先级**：这个组件和显示方都在自己的动作集上以最高优先级屏蔽按键，两个进程同时这样做时 SteamVR 如何排序；最高优先级的屏蔽对别的悬浮窗口应用(显示方、游玩空间)是否有效，抓取面板、手柄输入和取景会不会互相误触发。
- **译文的最后一帧**：译文页每次画好后只复制一帧。显示方把同一帧隔 30 毫秒再复制一次(帧交来时页面可能还没画完，静止的画面会停在旧内容上)，译文页会不会同样停在上一版画面。
- **默认绑定**：临时登记的应用清单下，`actions.json` 里的默认绑定 SteamVR 是否采用。不采用时要在 SteamVR 的手柄设置里给「FoxPanel 截图翻译」手动绑握把和扳机。
- **识别**：降噪、提高对比度、锐化对识别有没有帮助和各自的数值(`ocr-enhance.ts` 顶部)；各组模型在 VR 截图上的效果和耗时(检测输入的上限 1920 像素、置信度下限 0.5、段落各档的数值、`custom` 的四项设成多少合适、线程数默认 4 都是初值)；PP-OCRv5 的各文字识别模型配 PP-OCRv6 small 检测模型的效果；阿拉伯文识别出来的是逻辑顺序还是视觉顺序；工作线程加载着模型时的内存占用。
- **翻译**：带提示词时 DeepSeek 翻译服务的实际效果；长段落分几次翻译时前后句的衔接；处理器繁忙时本地翻译服务(一次最多 10 秒)能否完成 160 个汉字。
- **显卡加速**：只在一台机器上用 Node.js 直接运行过。游戏和 SteamVR 占用显卡时的耗时、对游戏帧率的影响、显存占用没有测过；别的厂商的显卡、核显独显都有的笔记本、程序里的组件进程也没有试过。
- **安装包**：`onnxruntime.dll` 依赖的 Visual C++ 运行库安装包不带，没装运行库的机器上识别引擎加载不了；打包后的程序里工作线程按地址加载 koffi 没有实测。
