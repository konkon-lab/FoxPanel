// 主窗口状态的初始数据和订阅(src/renderer/store.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import type { LogEntry } from '../src/shared/public/base.ts';
import type { InitPayload, Settings } from '../src/shared/public/fox.ts';

const settings = (language: Settings['language']): Settings => ({ language }) as Settings;

// 模拟 window.fox：logList 由测试决定何时返回；pushSettings 模拟主进程推来的设置，尚未登记监听时丢失
let logsReady: (lines: LogEntry[]) => void = () => undefined;
let pushSettings: (s: Settings) => void = () => undefined;
Object.assign(globalThis, {
  window: {
    fox: {
      init: () => Promise.resolve({ settings: settings('ja'), version: '1.0.0', dataDir: 'D:/data' } as InitPayload),
      logList: () => new Promise<LogEntry[]>(resolve => { logsReady = resolve; }),
      compList: () => Promise.resolve({ rows: [], packs: [], broken: [], devMode: false, host: 'idle' }),
      updateState: () => Promise.resolve({ state: 'idle' }),
      onStats: () => undefined, onLog: () => undefined, onCompList: () => undefined, onUpdate: () => undefined,
      onSettings: (fn: (s: Settings) => void) => { pushSettings = fn; },
    },
  },
});
const { initStore, store } = await import('../src/renderer/store.ts');

test('主窗口取初始数据期间设置有变化：以推来的为准', async () => {
  const done = initStore();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.settings.language, 'ja');
  pushSettings(settings('en'));
  logsReady([]);
  await done;
  assert.deepEqual([store.ready, store.settings.language], [true, 'en']);
});
