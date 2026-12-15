// 不能激活的窗口的标题栏：标题栏上的鼠标按下无法交由系统标题栏处理，窗口无法拖动、关闭按钮无法点击。
// 这里按鼠标按下的部位处理：主键按住标题时窗口随鼠标移动，主键按下关闭按钮时关窗口(不等抬起)。不导入 electron。

const HIT_CAPTION = 2;         // 命中的部位：标题
const HIT_CLOSE = 20;          // 命中的部位：关闭按钮
const PRIMARY_DOWN = 0x201;    // 鼠标消息：主键按下(在标题栏上连按时每一下都是它)
const FOLLOW_MS = 16;          // 移动窗口时跟随鼠标的间隔(毫秒)

// 屏幕上的一点；鼠标位置和窗口位置用同一种单位
export interface Point {
  x: number;
  y: number;
}

// 标题栏用到的窗口和桌面
export interface TitleBarWindow {
  cursor(): Point | null;                           // 鼠标这一刻的位置；取不到时为 null
  position(): Point | null;                         // 窗口左上角；窗口已关闭时为 null
  move(to: Point): void;
  close(): void;
  primaryDown(): boolean;                           // 鼠标主键(系统设置交换左右键时为右键)处于按下状态
  every(run: () => void, ms: number): () => void;   // 按间隔执行，返回停下它的函数
}

export interface TitleBar {
  pressed(hit: number, message: number): void;   // 鼠标按在没激活的窗口上：hit 是按下的部位，message 是那条鼠标消息
  stop(): void;                                  // 停止正在进行的窗口移动
}

export function titleBar(win: TitleBarWindow): TitleBar {
  let halt: (() => void) | undefined;   // 停下跟随鼠标

  const stop = (): void => {
    halt?.();
    halt = undefined;
  };

  // 窗口随鼠标移动，主键松开或无法获取鼠标位置时停止；窗口已关闭或起始时无法获取鼠标位置时不移动
  const follow = (): void => {
    const origin = win.position();
    const from = win.cursor();
    if (!origin || !from) return;
    halt = win.every(() => {
      const now = win.primaryDown() ? win.cursor() : null;
      if (!now) return stop();
      win.move({ x: origin.x + now.x - from.x, y: origin.y + now.y - from.y });
    }, FOLLOW_MS);
  };

  return {
    pressed(hit, message) {
      if (message !== PRIMARY_DOWN) return;
      stop();
      if (hit === HIT_CLOSE) win.close();
      else if (hit === HIT_CAPTION) follow();
    },
    stop,
  };
}
