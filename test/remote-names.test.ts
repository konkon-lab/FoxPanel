// 远程服务的声明：组件的代码里用到、提供的远程服务名都写在它的清单里。按打包后的入口核对，经 _shared 间接用到的也算
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { EntryName } from '../src/shared/entries.ts';
import { everyServices, providesOf, wantsOf } from '../src/shared/manifest.ts';
import { bundleEntry, componentCodes, relayCalls } from './component-bundles.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
// 页面里的入口：可以另外使用本组件自己提供的服务(由本组件的主进程部分提供)
const PAGE_ENTRIES: readonly EntryName[] = ['page', 'media', 'panel', 'canvas'];

test('取远程服务的调用：只认直接带字面量的写法，其余记进核对不了的', () => {
  const { calls, odd } = relayCalls(`
    const a = ctx.relay.use("a"), b = this.ctx.relay.every(\`b\`, { waitMs: 1 });
    ctx.relay.serve('c', {});
    // ctx.relay.use('comment')
    const text = "ctx.relay.use('text')";
  `);
  assert.deepEqual(calls, [{ how: 'use', name: 'a' }, { how: 'every', name: 'b' }, { how: 'serve', name: 'c' }]);
  assert.deepEqual(odd, []);
  for (const code of ['ctx.relay.use(name)', 'const r = ctx.relay;', 'const { relay } = ctx;', "ctx['relay'].use('a')", 'ctx.relay.use(`a${b}`)', 'ctx.relay.drop("a")', 'const use = ctx.relay.use;']) {
    const r = relayCalls(code);
    assert.deepEqual([r.calls.length, r.odd.length], [0, 1], code);
  }
});

test('每个入口用到的远程服务名在清单里，提供的在 provides 里；用 every 的在清单里写了 every，反之用 use；扫描到的名字和 SDK 的 RemoteMap 一致', async () => {
  const every = everyServices(componentCodes().map(c => c.manifest));
  const entries = componentCodes().flatMap(c => [...c.entries].map(([entry, file]) => ({ manifest: c.manifest, entry, file })));
  assert.ok(entries.length >= 55, '扫到的入口太少');
  const problems: string[] = [];
  const names = new Set<string>();
  let count = 0;
  for (const { manifest, entry, file } of entries) {
    const at = `${manifest.id} 的 ${entry} 入口`;
    const { calls, odd } = relayCalls((await bundleEntry(file)).text);
    problems.push(...odd.map(code => `${at}：取远程服务的把手须直接写 ctx.relay.use('名字')：${code}`));
    const own = providesOf(manifest);
    const usable = [...wantsOf(manifest), ...(PAGE_ENTRIES.includes(entry) ? own : [])];
    for (const { how, name } of calls) {
      count++;
      names.add(name);
      if (how === 'serve' ? !own.includes(name) : !usable.includes(name)) problems.push(`${at}：${how}('${name}') 在清单里没有声明`);
      if (how === 'every' && manifest.requires?.[name]?.every !== true) problems.push(`${at}：every('${name}') 在清单的 requires 里没有写 every`);
      if (how === 'use' && every.has(name)) problems.push(`${at}：use('${name}') 用的是全部提供者都用的服务`);
    }
  }
  assert.deepEqual(problems, []);
  assert.ok(count >= 25, `只扫到 ${count} 处调用`);
  // SDK 的名单由 sdk-exports.test.ts 按类型核对
  const { RemoteMap } = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'sdk-exports.json'), 'utf8')) as { RemoteMap: string[] };
  assert.deepEqual([...names].sort(), RemoteMap);
});

test('预装组件里全部提供者都用的服务只有发送目标', () => {
  assert.deepEqual([...everyServices(componentCodes().map(c => c.manifest))], ['output']);
});
