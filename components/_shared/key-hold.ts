// 按住连发：自己画键的键盘部件(按键渲染、九宫格)共用。

const DELAY_MS = 420;   // 按住超过此时长后开始连发
const EVERY_MS = 55;    // 连发的间隔

// 一个键区的按住状态，同时只有一个键按着
export interface KeyHold {
  // 按下一个键：立即执行一次 run(false)，按住期间重复执行 run(true)；repeat 为真 = 按住连发的
  press(run: (repeat: boolean) => void): void;
  // 松开、移出键区或卸载键区时调用：停止连发
  release(): void;
}

export function keyHold(): KeyHold {
  let delay: ReturnType<typeof setTimeout> | undefined;
  let every: ReturnType<typeof setInterval> | undefined;
  const release = (): void => {
    clearTimeout(delay);
    clearInterval(every);
  };
  return {
    press(run) {
      release();
      run(false);
      delay = setTimeout(() => { every = setInterval(() => run(true), EVERY_MS); }, DELAY_MS);
    },
    release,
  };
}
