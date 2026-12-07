import test from 'node:test';
import assert from 'node:assert/strict';
import { startOnClick } from '../components/windows-ime/src/focus.ts';

class Mouse {
  down = true;
  window = 1n;
  foreground(): bigint { return this.window; }
  leftDown(): boolean { return this.down; }
}

test('首键请求焦点期间鼠标已松开，在原窗口立即重试一次', async () => {
  const mouse = new Mouse();
  let calls = 0;
  const started = await startOnClick(mouse, () => {
    calls++;
    if (!mouse.down) return true;
    mouse.down = false;
    return false;
  }, () => true);
  assert.equal(started, true);
  assert.equal(calls, 2);
});

test('首键请求成功时直接交键；没有按住鼠标的失败请求只试一次', async () => {
  for (const down of [false, true]) {
    const mouse = new Mouse();
    mouse.down = down;
    let calls = 0;
    assert.equal(await startOnClick(mouse, () => { calls++; return down; }, () => true), down);
    assert.equal(calls, 1);
  }
});

test('按住键帽时等待松键，原窗口和会话都还在才重试', async () => {
  for (const change of ['release', 'window', 'reset']) {
    const mouse = new Mouse();
    let current = true;
    let calls = 0;
    const result = startOnClick(mouse, () => ++calls === 2, () => current);
    assert.equal(calls, 1);
    mouse.down = false;
    if (change === 'window') mouse.window = 2n;
    if (change === 'reset') current = false;
    assert.equal(await result, change === 'release');
    assert.equal(calls, change === 'release' ? 2 : 1);
  }
});

test('首次请求期间已切到其他窗口，即使松键也不请求其焦点', async () => {
  const mouse = new Mouse();
  let calls = 0;
  assert.equal(await startOnClick(mouse, () => {
    calls++;
    mouse.window = 2n;
    mouse.down = false;
    return false;
  }, () => true), false);
  assert.equal(calls, 1);
});
