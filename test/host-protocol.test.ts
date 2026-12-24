import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ENVELOPES, envelopeOf, isReceived, signatureOf, type HostComponent, type Kind } from '../src/shared/host-protocol.ts';

// 组件进程和宿主之间的约定：发给宿主的消息的信封(各种类归哪一部分处理，必带的字段缺少或类型不对时不是消息)、组件条目的签名。

const kinds = Object.keys(ENVELOPES) as Kind[];
const sends = (t: Kind): boolean => envelopeOf(t).sender === true;
const asks = (t: Kind): boolean => envelopeOf(t).req === true;

// 一条信封合格的消息；over 里的字段替换原有的
const envelope = (t: Kind, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  t, ...(sends(t) ? { component: 'a.x' } : {}), ...(asks(t) ? { req: 1 } : {}), ...over,
});

test('信封合格的消息：每一种都接受，其余字段不核对', () => {
  for (const t of kinds) {
    assert.equal(isReceived(envelope(t)), true, t);
    assert.equal(isReceived(envelope(t, { id: 5, name: null, more: {} })), true, t);
  }
  // 日志和异常来自进程自身时组件 id 是空串
  assert.equal(isReceived({ t: 'log', component: '', text: 'x' }), true);
});

test('发送组件的 id 不是字符串、必带的请求号不是整数的不接受；不带组件、不必带请求号的种类不核对这两个字段', () => {
  for (const t of kinds) {
    for (const component of [undefined, 5, null, {}]) assert.equal(isReceived(envelope(t, { component })), !sends(t), `${t} ${String(component)}`);
    for (const req of [undefined, '1', 1.5, Number.NaN, null]) assert.equal(isReceived(envelope(t, { req })), !asks(t), `${t} ${String(req)}`);
  }
});

test('不是消息的值、种类不认识的不接受', () => {
  for (const raw of [null, undefined, 'log', 5, [], {}, { t: 5 }, { t: 'nope', component: 'a.x' }, { t: 'toString' }, { t: '__proto__' }]) assert.equal(isReceived(raw), false);
});

test('各种类归属的部分：远程服务、页面、应用信息和通用请求、VR 运行时、诊断订阅、组件状态、状态栏项、虚拟麦克风各处理自己的消息，进程自身的事由组件进程的宿主端处理', () => {
  const of = (part: string): Kind[] => kinds.filter(t => ENVELOPES[t].part === part).sort();
  assert.deepEqual(of('relay'), ['rvCall', 'rvClose', 'rvEvery', 'rvResult', 'rvServe', 'rvState', 'rvUse']);
  assert.deepEqual(of('pages'), ['pnCanvas', 'pnClose', 'pnFps', 'pnInput', 'pnOpen', 'pnPaint', 'pnRelease', 'pnRepaint', 'pnResize']);
  assert.deepEqual(of('app'), ['clipRead', 'clipWrite', 'setOn']);
  assert.deepEqual(of('xr'), ['xrAcquire', 'xrRelease']);
  for (const own of ['diagnostics', 'state', 'status'] as const) assert.deepEqual(of(own), [own]);
  assert.deepEqual(of('virtualMic'), ['vmAudio', 'vmBegin', 'vmCancel', 'vmEnd', 'vmForget']);
  assert.deepEqual(of('host'), ['bus', 'exception', 'loaded', 'log', 'stopped', 'storage']);
});

test('进程停止期间仍处理的种类：组件数据、日志、异常、VR 运行时取用的放掉', () => {
  assert.deepEqual(kinds.filter(t => envelopeOf(t).stopping).sort(), ['exception', 'log', 'storage', 'xrRelease']);
});

// 源码里一个消息联合列出的种类
function unionKinds(file: string, name: string): string[] {
  const source = fs.readFileSync(new URL(`../src/shared/${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const start = source.indexOf(`export type ${name} =\n`);
  assert.ok(start >= 0, name);
  return [...source.slice(start, source.indexOf(';\n\n', start)).matchAll(/^ {2}\| \{ t: '(\w+)'/gm)].map(m => String(m[1]));
}

// 文档里 heading 之后的第一张表第一列列出的种类
function tableKinds(doc: string, heading: string): string[] {
  const start = doc.indexOf(heading);
  assert.ok(start >= 0, heading);
  const table = doc.slice(doc.indexOf('\n| `t` |', start)).split('\n\n')[0] ?? '';
  return table.split('\n').flatMap(row => [...(row.split(' | ')[0] ?? '').matchAll(/`(\w+)`/g)].map(m => String(m[1]))).slice(1);
}

test('文档的两张消息表各列出全部种类，一种一次', () => {
  const doc = fs.readFileSync(new URL('../docs/component-process.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.deepEqual(tableKinds(doc, '\n组件进程 → 核心(`FromProcess`)').sort(), [...kinds].sort());
  assert.deepEqual(tableKinds(doc, '\n核心 → 组件进程(`ToProcess`)').sort(), [...unionKinds('host-protocol.ts', 'ToProcess'), ...unionKinds('xr-thread.ts', 'XrToProcess')].sort());
});

test('组件条目的签名：内容相同的两份条目签名相同；设置、必需的服务交出的设置、requires、入口文件的路径和修改时间变化时签名不同', () => {
  const entry = (): HostComponent => ({ id: 'a.x', file: 'a.js', mtime: 1, requires: { account: {} }, config: { size: 1 }, exposed: { account: { key: 'k' } } });
  const sig = signatureOf(entry());
  assert.equal(signatureOf(entry()), sig);
  const changed: Partial<HostComponent>[] = [
    { config: { size: 2 } }, { config: {} }, { exposed: { account: { key: 'k2' } } }, { exposed: {} }, { mtime: 2 }, { file: 'b.js' },
    { requires: {} }, { requires: { account: { optional: true } } },
  ];
  for (const over of changed) assert.notEqual(signatureOf({ ...entry(), ...over }), sig, JSON.stringify(over));
});
