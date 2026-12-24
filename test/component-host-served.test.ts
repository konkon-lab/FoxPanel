// 组件进程里组件登记的远程服务(src/component-host/served.ts)：生效没有、被用着没有(used)和两者的回调
import test from 'node:test';
import assert from 'node:assert/strict';
import { Owned } from '../src/component-host/owned.ts';
import { ServedTable } from '../src/component-host/served.ts';
import type { AppInfo } from '../src/shared/public/main.ts';

type Row = AppInfo['components'][number];

// 应用信息里的一个组件：active 是在用，requires 是清单里写的服务
function row(id: string, active: boolean, requires: NonNullable<Row['manifest']['requires']> = {}): Row {
  return { id, name: id, dir: '', manifest: { id, name: id, version: '1.0.0', requires }, on: active, active, serves: [] } as unknown as Row;
}
const infoOf = (...components: Row[]): AppInfo => ({ version: '0.0.0', packaged: false, locale: 'zh-Hans', components });

// 一张登记表和 a.local 对 translator 的一次登记；setInfo 更换应用信息并通知登记表；events 记 watch 和 watchUsed 的回调，按先后
function rig(info: AppInfo = infoOf()) {
  const errors: string[] = [];
  const table = new ServedTable(() => info, (id, what, fn) => {
    try {
      fn();
    } catch (e) {
      errors.push(`${id} ${what} ${String(e)}`);
    }
  });
  const owner = new Owned();
  const link = { opened: 0, published: [] as unknown[], closed: 0 };
  const serving = table.serve('translator', 'a.local', {}, owner, {
    open: () => { link.opened++; },
    publish: s => { link.published.push(s); },
    close: () => { link.closed++; },
  });
  const events: string[] = [];
  serving.watch(on => events.push(`active ${on}`));
  serving.watchUsed(used => events.push(`used ${used}`));
  const setInfo = (next: AppInfo): void => {
    info = next;
    table.infoChanged();
  };
  return { table, owner, link, serving, events, errors, setInfo };
}

const USER = row('b.user', true, { translator: { optional: true } });

test('被用着：生效并且有在用的组件在清单 requires 里写了这个名字(必需、可选均算)；宿主没通知生效之前为假，登记时不回调', () => {
  const r = rig(infoOf(USER));
  assert.deepEqual([r.serving.active, r.serving.used, r.events], [false, false, []]);
  r.table.setActive('translator', 'a.local', true);
  assert.deepEqual([r.serving.active, r.serving.used, r.events], [true, true, ['active true', 'used true']]);
  r.setInfo(infoOf(row('c.req', true, { translator: {} })));
  assert.deepEqual([r.serving.used, r.events.length], [true, 2]);
});

test('开关使用方：在用的使用方从有到无、从无到有时回调，没变不回调；关着的、写别的名字的不算', () => {
  const r = rig(infoOf());
  r.table.setActive('translator', 'a.local', true);
  assert.deepEqual([r.serving.used, r.events], [false, ['active true']]);
  r.setInfo(infoOf(row('b.user', false, { translator: { optional: true } }), row('c.other', true, { synthesizer: { optional: true } })));
  assert.deepEqual([r.serving.used, r.events.length], [false, 1]);
  r.setInfo(infoOf(USER));
  r.setInfo(infoOf(USER, row('c.req', true, { translator: {} })));
  assert.deepEqual([r.serving.used, r.events], [true, ['active true', 'used true']]);
  r.setInfo(infoOf(row('b.user', false, { translator: { optional: true } })));
  assert.deepEqual([r.serving.used, r.events.at(-1), r.events.length], [false, 'used false', 3]);
});

test('换选用、转为待命：不生效时不算被用着；生效没有的回调先于被用着没有的，回调里读到的都是新的', () => {
  const r = rig(infoOf(USER));
  const seen: string[] = [];
  r.serving.watch(() => seen.push(`${r.serving.active} ${r.serving.used}`));
  r.table.setActive('translator', 'a.local', true);
  r.table.setActive('translator', 'a.local', true);
  r.table.setActive('translator', 'a.local', false);
  assert.deepEqual(r.events, ['active true', 'used true', 'active false', 'used false']);
  assert.deepEqual(seen, ['true true', 'false false']);
  r.setInfo(infoOf(USER, row('c.req', true, { translator: {} })));
  assert.deepEqual([r.serving.used, r.events.length], [false, 4]);
});

test('先变真、后订阅：订阅时不回调，订阅方自己读得到 used', () => {
  const r = rig(infoOf(USER));
  r.table.setActive('translator', 'a.local', true);
  const late: boolean[] = [];
  r.serving.watchUsed(used => late.push(used));
  assert.deepEqual([r.serving.used, late], [true, []]);
  r.setInfo(infoOf());
  assert.deepEqual(late, [false]);
});

test('撤销登记、组件卸载、同名再登记：前一次的把手 used 为假，回调不再调用；返回的取消函数单独取消', () => {
  const r = rig(infoOf(USER));
  r.table.setActive('translator', 'a.local', true);
  const extra: boolean[] = [];
  const stop = r.serving.watchUsed(used => extra.push(used));
  stop();
  r.setInfo(infoOf());
  assert.deepEqual([r.events.at(-1), extra], ['used false', []]);
  r.setInfo(infoOf(USER));
  r.serving.close();
  assert.deepEqual([r.serving.active, r.serving.used, r.link.closed], [false, false, 1]);
  const count = r.events.length;
  r.setInfo(infoOf());
  r.table.setActive('translator', 'a.local', false);
  assert.equal(r.events.length, count);

  const again = rig(infoOf(USER));
  again.table.setActive('translator', 'a.local', true);
  const next = again.table.serve('translator', 'a.local', {}, again.owner, { open: () => undefined, publish: () => undefined, close: () => undefined });
  assert.deepEqual([again.serving.used, next.used], [false, false]);
  again.table.setActive('translator', 'a.local', true);
  assert.deepEqual([again.serving.used, next.used, again.events], [false, true, ['active true', 'used true']]);
  again.serving.publish('stale');
  assert.deepEqual(again.link.published, []);

  const gone = rig(infoOf(USER));
  gone.owner.release(fn => fn());
  gone.table.setActive('translator', 'a.local', true);
  assert.deepEqual([gone.serving.used, gone.events, gone.link.closed], [false, [], 1]);
});

test('组件卸载后的登记：不发消息，不替换重新加载的组件的登记，把手不起作用', () => {
  const r = rig(infoOf(USER));
  const old = new Owned();
  old.release(fn => fn());
  const sent: string[] = [];
  const late = r.table.serve('translator', 'a.local', {}, old, { open: () => sent.push('open'), publish: () => sent.push('publish'), close: () => sent.push('close') });
  const events: boolean[] = [];
  late.watch(on => events.push(on));
  late.watchUsed(used => events.push(used));
  r.table.setActive('translator', 'a.local', true);
  late.publish(1);
  late.close();
  assert.deepEqual([sent, events, late.active, late.used], [[], [], false, false]);
  assert.deepEqual([r.link.opened, r.link.closed, r.serving.active, r.serving.used], [1, 0, true, true]);
});

test('回调抛出的异常交给 guard 记下，别的登记照常回调', () => {
  const r = rig(infoOf(USER));
  r.serving.watchUsed(() => { throw new Error('boom'); });
  const other = r.table.serve('synthesizer', 'a.local', {}, r.owner, { open: () => undefined, publish: () => undefined, close: () => undefined });
  const seen: boolean[] = [];
  other.watchUsed(used => seen.push(used));
  r.table.setActive('translator', 'a.local', true);
  r.table.setActive('synthesizer', 'a.local', true);
  r.setInfo(infoOf(row('b.user', true, { translator: { optional: true }, synthesizer: { optional: true } })));
  assert.deepEqual([r.errors, seen], [['a.local relay translator Error: boom'], [true]]);
});
