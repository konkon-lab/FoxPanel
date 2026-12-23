// 五层的依赖方向：预装组件清单里用到的服务，其提供者在下面的层，或在同一层里允许的范围内(归属表和规则在 test/layers.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { componentSources } from '../scripts/pack-component.ts';
import { readPreinstalled } from '../src/main/components/settings.ts';
import { parseManifest, wantsOf } from '../src/shared/manifest.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import { FEATURES, placedIds, PLATFORM_EDGES, placeOf, verdict, type Edge } from './layers.ts';

const PRE = path.resolve(import.meta.dirname, '..', 'components');

const manifests: Manifest[] = [...componentSources(PRE).values()].map(({ dir }) => {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')));
  return r.ok ? r.manifest : assert.fail(`${dir}：${r.errors.join('；')}`);
});

// 清单里用到的服务名：必需的、会用的、提供数据的，和选用组件的设置项要的
const namesOf = (m: Manifest): string[] => [...new Set([
  ...wantsOf(m),
  ...m.settings.flatMap(d => (d.type === 'provider' ? [d.service] : [])),
])];

// 全部依赖：一个服务名有几个提供者就有几处，提供者是自己的不算
const edges: Edge[] = manifests.flatMap(m => namesOf(m).flatMap(name => manifests
  .filter(p => p.id !== m.id && p.provides?.includes(name))
  .map(p => ({ user: m.id, provider: p.id, name }))));

test('归属表：每个预装组件恰好登记一次，没有预装列表以外的 id；登记的平台服务层组件都在平台服务层', () => {
  assert.deepEqual(placedIds().sort(), [...readPreinstalled(PRE).ids].sort());
  for (const [user] of PLATFORM_EDGES) assert.equal(placeOf(user)?.layer, 'platform', user);
  assert.equal(placeOf('yanuo.none'), undefined);
});

test('判定：下层的可以用，上层的不可以；同层按功能层、能力层和接入层、平台服务层各自的约定', () => {
  const of = (user: string, provider: string, name = 'x'): string | null => verdict({ user: `yanuo.${user}`, provider: `yanuo.${provider}`, name });
  // 往下和往上
  assert.deepEqual([of('mt', 'mt-local'), of('mt-bailian', 'aliyun'), of('chatbox', 'osc'), of('aliyun', 'usage')], [null, null, null, null]);
  assert.deepEqual([of('osc', 'ime'), of('usage', 'aliyun'), of('aliyun', 'mt-bailian'), of('mt-local', 'mt')], Array(4).fill('往上依赖'));
  // 功能层：不同的功能，一个功能自己的组件，扩展用功能自己的服务，扩展之间，功能用扩展
  assert.equal(of('screen-translate', 'mt'), '不同的功能之间互不依赖');
  assert.deepEqual([of('candidates', 'ime', 'keyboard'), of('asr', 'ime', 'keyboard')], [null, null]);
  assert.equal(of('chatbox', 'mt', 'translation'), '扩展彼此之间互不依赖');
  assert.deepEqual([of('ime', 'mt', 'translation'), of('ime', 'mt', 'x')], [null, '功能只经它开出的扩展点使用扩展']);
  // 能力层、接入层
  assert.deepEqual([of('mt-local', 'mt-bailian'), of('aliyun', 'deepseek')], ['这一层的组件互不依赖', '这一层的组件互不依赖']);
  // 平台服务层：按「组件 → 服务」逐条登记
  assert.deepEqual([of('telemetry', 'steamvr', 'panels'), of('usage', 'steamvr', 'panels'), of('telemetry', 'usage', 'usage')],
    [null, '平台服务层的同层依赖没有登记', '平台服务层的同层依赖没有登记']);
  assert.equal(of('none', 'ime'), '归属没有登记');
});

test('预装清单：用到的每个服务名都有别的预装组件提供，依赖方向合规', () => {
  const orphans = manifests.flatMap(m => namesOf(m).filter(name => !edges.some(e => e.user === m.id && e.name === name)).map(name => `${m.id} → ${name}`));
  assert.deepEqual(orphans, [], '没有预装组件提供的服务名');
  const count = manifests.reduce((n, m) => n + namesOf(m).length, 0);
  assert.ok(count >= 40, `只核对了 ${count} 个名字`);
  assert.deepEqual(edges.flatMap(e => {
    const why = verdict(e);
    return why === null ? [] : [`${e.user} → ${e.name}(${e.provider})：${why}`];
  }), []);
});

test('登记的内容都在用：扩展点由所属功能的组件使用、由它的扩展提供；平台服务层的每条同层依赖都在清单里', () => {
  for (const [feature, f] of Object.entries(FEATURES)) {
    for (const name of f.points) {
      const using = edges.filter(e => e.name === name);
      assert.ok(using.some(e => f.own.includes(e.user)), `${feature} 的扩展点 ${name} 没有使用方`);
      assert.deepEqual(using.map(e => e.provider).filter(id => !f.extensions.includes(id)), [], `${feature} 的扩展点 ${name} 的提供者不是它的扩展`);
    }
  }
  for (const [user, service] of PLATFORM_EDGES) {
    assert.ok(edges.some(e => e.user === user && e.name === service && placeOf(e.provider)?.layer === 'platform'), `${user} → ${service} 不在用`);
  }
});
