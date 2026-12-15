import test from 'node:test';
import assert from 'node:assert/strict';
import { titleBar, type Point, type TitleBarWindow } from '../src/main/title-bar.ts';

const CAPTION = 2;     // 命中的部位：标题
const CLOSE = 20;      // 命中的部位：关闭按钮
const DOWN = 0x201;    // 鼠标消息：主键按下

// 模拟的窗口和桌面：鼠标位置(lost 为真时无法获取)、主键、窗口位置由测试设置，tick() 执行一次定时函数
function desk(): { win: TitleBarWindow; cursor: Point; state: { primary: boolean; lost: boolean; at: Point | null; closed: number; ticking: boolean; ms: number }; tick(): void } {
  const cursor = { x: 0, y: 0 };
  const state = { primary: true, lost: false, at: { x: 100, y: 200 } as Point | null, closed: 0, ticking: false, ms: 0 };
  let run: (() => void) | undefined;
  return {
    cursor,
    state,
    tick: () => run?.(),
    win: {
      cursor: () => (state.lost ? null : { ...cursor }),
      position: () => (state.at ? { ...state.at } : null),
      move: to => { state.at = to; },
      close: () => { state.closed++; },
      primaryDown: () => state.primary,
      every(fn, ms) {
        run = fn;
        state.ticking = true;
        state.ms = ms;
        return () => {
          run = undefined;
          state.ticking = false;
        };
      },
    },
  };
}

test('主键按住标题：窗口随鼠标移动的距离同步移动，主键松开时停止', () => {
  const d = desk();
  const bar = titleBar(d.win);
  Object.assign(d.cursor, { x: 500, y: 300 });
  bar.pressed(CAPTION, DOWN);
  assert.deepEqual([d.state.ticking, d.state.ms], [true, 16]);
  Object.assign(d.cursor, { x: 520, y: 290 });
  d.tick();
  assert.deepEqual(d.state.at, { x: 120, y: 190 });
  Object.assign(d.cursor, { x: 400, y: 400 });
  d.tick();
  assert.deepEqual(d.state.at, { x: 0, y: 300 });
  d.state.primary = false;
  Object.assign(d.cursor, { x: 900, y: 900 });
  d.tick();
  assert.deepEqual([d.state.ticking, d.state.at], [false, { x: 0, y: 300 }]);
});

test('主键按下关闭按钮就关窗口；按在别的部位什么都不做', () => {
  const d = desk();
  const bar = titleBar(d.win);
  bar.pressed(1, DOWN);
  bar.pressed(8, DOWN);
  assert.deepEqual([d.state.ticking, d.state.closed], [false, 0]);
  bar.pressed(CLOSE, DOWN);
  assert.deepEqual([d.state.ticking, d.state.closed], [false, 1]);
});

test('其他鼠标消息(另一键按下、抬起)不移动也不关闭窗口，进行中的拖动不受影响', () => {
  const d = desk();
  const bar = titleBar(d.win);
  for (const message of [0x204, 0x207, 0x202, 0xa1]) {
    bar.pressed(CAPTION, message);
    bar.pressed(CLOSE, message);
  }
  assert.deepEqual([d.state.ticking, d.state.closed], [false, 0]);
  bar.pressed(CAPTION, DOWN);
  bar.pressed(CLOSE, 0x204);
  assert.deepEqual([d.state.ticking, d.state.closed], [true, 0]);
});

test('在标题上连续按下：每次按下均重新开始拖动，位移从该次按下时计算', () => {
  const d = desk();
  const bar = titleBar(d.win);
  Object.assign(d.cursor, { x: 500, y: 300 });
  bar.pressed(CAPTION, DOWN);
  Object.assign(d.cursor, { x: 510, y: 300 });
  d.tick();
  bar.pressed(CAPTION, DOWN);
  Object.assign(d.cursor, { x: 515, y: 300 });
  d.tick();
  assert.deepEqual([d.state.ticking, d.state.at], [true, { x: 115, y: 200 }]);
});

test('无法获取鼠标位置：按下时无法获取则不开始拖动；拖动中无法获取则停止，窗口保持原位', () => {
  const d = desk();
  const bar = titleBar(d.win);
  d.state.lost = true;
  bar.pressed(CAPTION, DOWN);
  assert.equal(d.state.ticking, false);
  d.state.lost = false;
  Object.assign(d.cursor, { x: 500, y: 300 });
  bar.pressed(CAPTION, DOWN);
  Object.assign(d.cursor, { x: 510, y: 300 });
  d.tick();
  d.state.lost = true;
  d.tick();
  assert.deepEqual([d.state.ticking, d.state.at], [false, { x: 110, y: 200 }]);
});

test('窗口不存在时按下标题不开始拖动；调用 stop 或按下关闭按钮时，进行中的拖动停止', () => {
  const d = desk();
  const bar = titleBar(d.win);
  d.state.at = null;
  bar.pressed(CAPTION, DOWN);
  assert.equal(d.state.ticking, false);
  d.state.at = { x: 10, y: 10 };
  bar.pressed(CAPTION, DOWN);
  bar.stop();
  assert.equal(d.state.ticking, false);
  bar.pressed(CAPTION, DOWN);
  bar.pressed(CLOSE, DOWN);
  assert.deepEqual([d.state.ticking, d.state.closed], [false, 1]);
});
