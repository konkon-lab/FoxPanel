// 主窗口里的服务：组件的主窗口部分取得、提供的服务名都写在它的清单里(按打包后的入口核对，经 _shared 间接用到的也算)；
// 登记表里的各项画到页面上时的 key。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { WindowTableEntry } from '@konkon-lab/foxpanel-sdk';
import { keyed } from '../components/_shared/window/keyed.ts';
import { isProviderOf, wantsOf } from '../src/shared/manifest.ts';
import { bundleEntry, componentCodes } from './component-bundles.ts';

// 代码里 ctx.inject([…])、插件的 inject: […] 写的服务名，和 ctx.provide('…') 的服务名
function services(text: string): { used: string[]; provided: string[] } {
  const lists = [...text.matchAll(/\.inject\(\s*\[([^\]]*)\]/g), ...text.matchAll(/\binject:\s*\[([^\]]*)\]/g)];
  const used = lists.flatMap(m => [...(m[1] ?? '').matchAll(/["'`]([\w-]+)["'`]/g)].flatMap(x => x[1] ?? []));
  return { used, provided: [...text.matchAll(/\.provide\(\s*["'`]([\w-]+)["'`]/g)].flatMap(m => m[1] ?? []) };
}

test('主窗口的服务：从代码里认出取得和提供的服务名', () => {
  assert.deepEqual(services(`
    ctx.inject(["a", 'b'], sub => {});
    const plugin = { inject: ["c"], apply() {} };
    ctx.provide("d", service);
  `), { used: ['a', 'b', 'c'], provided: ['d'] });
});

test('主窗口的服务：每个组件的主窗口部分取得的服务名写在清单 requires 里，提供的写在 provides 里', async () => {
  const problems: string[] = [];
  const users = new Map<string, string[]>();
  for (const { manifest, entries } of componentCodes()) {
    const file = entries.get('window');
    if (!file) continue;
    const { used, provided } = services((await bundleEntry(file)).text);
    for (const name of new Set(used)) {
      users.set(name, [...(users.get(name) ?? []), manifest.id]);
      if (!wantsOf(manifest).includes(name)) problems.push(`${manifest.id}：取得的服务 ${name} 没有写在 requires 里`);
    }
    for (const name of provided) if (!isProviderOf(manifest, name)) problems.push(`${manifest.id}：提供的服务 ${name} 没有写在 provides 里`);
  }
  assert.deepEqual(problems, []);
  // 往组件详情放内容的九个(含日志)，打开详情的仪表盘、市场、设置，和必需它的两个
  assert.equal(users.get('components')?.length, 14);
  assert.deepEqual(users.get('dashboard'), ['yanuo.usage']);
});

test('登记表里的各项画到页面上时：key 按登记的组件和它自己的次序，别的组件增减时不变', () => {
  const entry = (owner: string, order: number): WindowTableEntry => ({ owner, order, area: '', component: {} });
  const own = [entry('x.b', -20), entry('x.b', -10)];
  assert.deepEqual(keyed([...own, entry('x.c', 0)]).map(s => [s.key, s.order]), [['x.b:0', -20], ['x.b:1', -10], ['x.c:0', 0]]);
  assert.deepEqual(keyed([entry('x.a', -100), ...own]).map(s => s.key), ['x.a:0', 'x.b:0', 'x.b:1']);
});
