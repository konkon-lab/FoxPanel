# 游玩空间

预装组件 `yanuo.playspace`(`components/playspace/`，装上时关着，独立进程)：在 SteamVR 里用手柄挪动、旋转游玩空间，切换视角高度，按键还原。没有面板，也没有主窗口部分，操作完全依赖 SteamVR 中绑定的手柄按键。

## 组成

| 文件 | 内容 |
|---|---|
| `src/main.ts` | 入口：读设置，建 `Room` 和 `Session` |
| `src/session.ts` | 和 SteamVR 的连接：探测、连接、每帧读事件、姿态和按键，断开 |
| `src/room.ts` | 一次连接里的游玩空间：开始时的配置、挪动、预览、还原和保留、追踪空间换了 |
| `src/space.ts` | 换算(纯函数)：平移和绕竖直轴转、安全边界、上限 |
| `src/gesture.ts` | 世界怎么动(纯函数)：拖动、高度切换 |
| `src/api.ts`、`src/vr.ts` | 用到的 SteamVR 能力的接口和原生实现：姿态、事件、动作用 `components/_shared/openvr/` 的公共部分(见 [SteamVR 悬浮面板](steamvr.md))，这里只有空间配置的读写和「追踪正常才算有效」的姿态 |
| `vr/manifest.vrmanifest`、`vr/actions.json` | SteamVR 应用清单(应用键 `yanuo.playspace`)和动作清单 |

## 原点和挪动

SteamVR 的空间配置里记录站立空间的原点在原始空间(驱动的坐标系，不随游玩空间挪动)里的姿态，下文简称原点。组件连上时把工作副本恢复成生效的配置(`RevertWorkingCopy`)，读出原点和安全边界，记作开始时的。这个追踪空间没做过房间设置时工作副本里没有原点(`GetWorkingStandingZeroPoseToRawTrackingPose` 返回假)，转而使用生效着的原始空间到站立空间的变换(`IVRSystem::GetRawZeroPoseToStandingAbsoluteTrackingPose`)的逆，这时没有安全边界；预览照样生效。

挪动游玩空间 = 在原始空间里对游戏世界做一次刚体变换 T：新的原点 = T ∘ 原点。设备的姿态按原始空间取，挪动不会反过来影响拖动的手。

- 交给 SteamVR：设好工作副本里的原点(`SetWorkingStandingZeroPoseToRawTrackingPose`)和安全边界(`SetWorkingCollisionBoundsInfo`)，再 `ShowWorkingSetPreview`：马上生效，不写进配置文件。移回初始位置时执行还原(`RevertWorkingCopy` + `HideWorkingSetPreview`)。来回挪一次的舍入误差(每个数 1e-6 以内)视为未移动。
- 安全边界在配置里按站立空间记，原点挪了它会随游戏世界移动。交给 SteamVR 的是开始时的边界换算到新的原点下的，墙留在真实房间里。地上的游玩区矩形只有尺寸，随原点移动。
- 上限：原点离原始空间的原点不超过 8000 米，SteamVR 按单精度浮点数记位置，这以内相邻两个数差不到 1 毫米；超出上限的移动不执行，日志记一行 `play space offset reached the limit`(连续超出时仅记录一次)。写进配置的不超过 100 米。

## 手柄

动作集 `/actions/space`(`usage: leftright`)，三个动作都是 `optional`，**默认不绑键**：在 SteamVR 的手柄绑定界面里找「FoxPanel 游玩空间」自行绑定。

| 动作 | 作用 |
|---|---|
| `/actions/space/in/Drag` | 按住拖动：一只手按着时世界随该手平移；两只手按着时跟着两手的中点平移，并按两手连线在水平面上转过的角度绕中点转 |
| `/actions/space/in/SwitchHeight` | 按下时切换高度 |
| `/actions/space/in/Reset` | 按下时还原 |

- 拖动的手变了(按下、松开、换手、追踪丢失)的那一帧仅记录位置，不移动；一帧里有一只手挪了 0.5 米以上当作追踪跳变，这一帧不动。两手的水平距离不到 5 厘米时连线没有方向，只平移不转。
- 动作集以优先级 0 更新，同样的按键照样交给游戏，也照样交给别的组件：拖动键绑在握把上时，两只手一起按住同时是截图翻译的取景手势，两个组件互不协调。
- 和显示方是同一个可执行文件，SteamVR 无法区分两个进程是不同的应用。连上后组件临时登记自己的应用清单(`AddApplicationManifest`，`bTemporary` 为真，不留在 SteamVR 里)，用 `IdentifyApplication` 把本进程识别为 `yanuo.playspace`，再设动作清单。这几步在 `components/_shared/openvr/app.ts` 的 `identify`，截图翻译同样用它；失败只记警告(`cannot identify as yanuo.playspace: <错误码>` 等)，挪动照常。

## 高度切换、还原

- 高度切换：开着时视角升高设置 `height` 米(负数是降低)，再次按下恢复原高度。
- 还原：原点回到开始时的，高度切换关掉。

## 连接和断开

- 没连着时每 5 秒查一次：以后台应用类型试着初始化(不会启动 SteamVR)，SteamVR 在运行就以悬浮窗口应用类型连接。两种方式都读不出原点时不进行控制并断开，日志 `vr: cannot read the play space origin`。同一个错误连续出现只记一次。
- 连着时每 1/90 秒一帧：取事件(有退出事件就断开)、两只手在原始空间里的姿态、头显的追踪空间编号、两只手的拖动键和两个按下的键，交给 `Room`。
- 头显的追踪空间编号换成另一个非 0 的(重新做了房间设置、换了一套定位)：取消预览，按新配置重新计算，丢弃之前的偏移，日志 `tracking universe changed to <编号>, play space offset dropped`；读不到新的原点时断开。连上时读到 0 的，第一次读到非 0 的编号仅记录。
- 编号没变、但收到重新居中、房间设置写入、边界数据换了的事件时，重新读取空间配置(最多 1 秒一次)：原点或边界变了就放弃偏移、以新配置为起点，日志 `play space configuration changed, offset dropped`；没变时偏移和预览保持。
- 组件停止(关掉、卸载、程序退出)：挪过时，设置 `keepOnExit` 关着(默认)就还原；开着就把现在的原点和换算过的边界写进配置，超出写配置的上限时还原并记 `play space offset is beyond 100 m, not saved`，写不进去时还原并记 `play space offset could not be saved`，连接期间配置已被别的程序或房间设置更改时不覆盖、记 `play space configuration changed, offset not saved`；均取消预览，再断开。
- SteamVR 退出：不再调它，直接断开。一帧里出错(读事件、姿态等)：先和组件停下时一样还原或保留，再断开。
- 日志：`steamvr connected` / `steamvr disconnected`。

用 null driver(没有头显、没有手柄)确认过：`IdentifyApplication` 后 SteamVR 把这个进程识别为 `yanuo.playspace`(vrserver 日志里 `SetApplicationPid appkey=yanuo.playspace`)，动作清单记在它名下；没做过房间设置的追踪空间里预览照样生效，别的进程读到的原始空间到站立空间的变换随之变化；预览着的进程被强行结束后 SteamVR 取消预览，变换恢复为初始值。还要戴头显确认的：手柄拖动的手感、绑定界面里的那一项、安全边界换算后在头显里是不是留在原处。

## 设置

| 键 | 内容 | 默认 |
|---|---|---|
| `height` | 高度切换的升高量(米，-1.5–1.5) | 0.5 |
| `keepOnExit` | 退出时把挪动写进配置 | 关 |

## 测试

`test/playspace.test.ts`：边界换算、上限，拖动和高度切换的手势，设置，`Room` 对假 SteamVR 的调用(预览、还原、保留、拖动、高度切换、追踪空间换了)，`Session` 的接线(探测、连上、停下、SteamVR 退出、出错)，动作清单里的名字，入口。`test/vr-abi.test.ts` 依据 `openvr_capi.h` 核对 `vr.ts` 的结构体、函数原型和常量，并用假的函数表查安全边界的读写、分配的内存都释放。都不加载 `openvr_api.dll`。
