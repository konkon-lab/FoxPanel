import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceLinks } from '../components/window-deps/src/links.ts';
import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';

type Uses = NonNullable<ComponentRow['requires']>;
const use = (name: string, id: string | null): Uses[number] => ({ name, id, on: id !== null });
const row = (id: string, more: Partial<ComponentRow> = {}): ComponentRow => ({ id, ...more }) as ComponentRow;

test('依赖图的线：提供服务的组件 → 必需它的组件，选用的组件 → 选用它的组件', () => {
  const rows = [
    row('osc', { provides: ['osc'] }),
    row('chatbox', { requires: [use('osc', 'osc')] }),
    row('synth', { provides: ['synthesizer'] }),
    row('tts', { picks: [use('synthesizer', 'synth')] }),
    row('plain'),
  ];
  assert.deepEqual(serviceLinks(rows), [{ from: 'osc', to: 'chatbox' }, { from: 'synth', to: 'tts' }]);
  assert.deepEqual(serviceLinks([]), []);
});

test('依赖图的线：同一对组件之间只连一条', () => {
  const rows = [
    row('synth', { provides: ['synthesizer', 'voices'] }),
    row('other', { provides: ['osc'] }),
    // 必需的服务和选用的组件指到同一个组件
    row('both', { requires: [use('synthesizer', 'synth')], picks: [use('synthesizer', 'synth')] }),
    // 两个设置项选了同一个组件
    row('twice', { picks: [use('synthesizer', 'synth'), use('synthesizer', 'synth')] }),
    // 必需的两个服务由同一个组件提供，另一个服务由别的组件提供
    row('two', { requires: [use('synthesizer', 'synth'), use('osc', 'other'), use('voices', 'synth')] }),
  ];
  assert.deepEqual(serviceLinks(rows), [
    { from: 'synth', to: 'both' },
    { from: 'synth', to: 'twice' },
    { from: 'synth', to: 'two' },
    { from: 'other', to: 'two' },
  ]);
});

test('依赖图的线：没有提供者、没选、另一端不在图中的不绘制连线', () => {
  const rows = [
    row('synth', { provides: ['synthesizer'] }),
    row('tts', { requires: [use('osc', null), use('usage', 'stopped')], picks: [use('synthesizer', null), use('translation', 'stopped'), use('synthesizer', 'synth')] }),
  ];
  assert.deepEqual(serviceLinks(rows), [{ from: 'synth', to: 'tts' }]);
});
