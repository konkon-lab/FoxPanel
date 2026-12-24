// 本地的合成服务的主窗口部分：读本组件的状态、经总线发送操作；提示里引用的设置项和按钮的名字和它们自己的写法一样；字节数的写法。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import './window-a-stub.ts';
import type { BusService } from '@konkon-lab/foxpanel-sdk';
import { shallowRef } from 'vue';
import { MODELS } from '../components/tts-local/src/channels.ts';
import { PACKS, type LocalState } from '../components/tts-local/src/state.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { LOCALES } from '../src/shared/public/base.ts';

const { default: own } = await import('../components/tts-local/src/locales.ts');
const { gb } = await import('../components/_shared/window/model-files.ts');
const view = await import('../components/tts-local/src/view.ts');

test('主窗口部分：读本组件的状态，校验通过后才更新，不合格或为 null 时保留上一份；操作发给主进程部分', () => {
  const sent: [string, unknown][] = [];
  const value = shallowRef<unknown>(null);
  const listener = (data: unknown): void => { value.value = data; };
  view.send(MODELS, 'early');   // 未接上时不发送
  view.connect({
    state: { value },
    bus: {
      on: () => assert.fail('不听总线'),
      send: (channel: string, data?: unknown) => { sent.push([channel, data]); },
    } as unknown as BusService,
  });
  assert.deepEqual([sent, view.local.value], [[], null]);
  const state: LocalState = {
    size: '1.7b', library: { packs: PACKS.map(pack => ({ pack, total: 2, have: 1, ready: false, removable: true })), downloading: 'speak', downloadFault: null },
    loading: false, engineFault: null,
    voices: [{ id: 'a', name: '甲', description: '', preset: true }], voice: 'a', designing: false, takes: 0, designFault: null, playing: null,
  };
  listener(state);
  // 忽略格式不正确的状态：缺项的、某项类型不正确的
  listener({ size: '1.7b' });
  listener({ ...state, takes: '3' });
  listener({ ...state, library: { ...state.library, packs: [{ pack: 'speak', total: 2, have: 1, ready: false }] } });
  for (const engineFault of [{ fault: { kind: 'other', text: 'x' } }, { pack: 'speak', fault: null }, 'x']) listener({ ...state, engineFault });
  listener({ ...state, designFault: { kind: 'disk', free: 1, need: 2 } });
  listener(null);
  assert.deepEqual(view.local.value, state);
  const failed: LocalState = {
    ...state, playing: { take: 1 }, designFault: { kind: 'memory', free: 1, need: 2 }, engineFault: { pack: 'speak', fault: { kind: 'other', text: 'x' } },
  };
  listener(failed);
  assert.deepEqual(view.local.value, failed);
  view.send(MODELS, { action: 'cancel' });
  assert.deepEqual(sent.at(-1), [MODELS, { action: 'cancel' }]);
});

test('文案：显存不够时提到的设置项、设计音色前要下载的模型，和界面上的名字一样', () => {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'tts-local', 'component.json'), 'utf8')));
  if (!r.ok) assert.fail(r.errors.join('；'));
  const size = r.manifest.settings.find(d => d.key === 'size');
  const small = size?.type === 'select' ? size.options.find(o => o.value === '0.6b')?.label : undefined;
  assert.ok(typeof small === 'object');
  for (const lang of LOCALES) {
    const texts = own[lang];
    assert.ok(texts['tl.lowMemorySmall'].includes(small[lang] ?? '没有'), `${lang} ${texts['tl.lowMemorySmall']}`);
    assert.ok(texts['tl.needDesign'].toLowerCase().includes(texts['tl.design'].toLowerCase()), `${lang} ${texts['tl.needDesign']}`);
  }
});

test('字节数：按 1024 换算为 GB，小数位数可指定', () => {
  assert.deepEqual([gb(2_370_598_880), gb(1024 ** 3 * 3.25, 1), gb(0)], ['2.21 GB', '3.3 GB', '0.00 GB']);
});
