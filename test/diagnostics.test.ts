import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Diagnostics, exceptionSummary } from '../src/main/diagnostics.ts';
import { reportBody, reportDiagnostics } from '../components/telemetry/src/diagnostics.ts';
import type { ToProcess } from '../src/shared/host-protocol.ts';
import type { Diagnostic, DiagnosticsService } from '@konkon-lab/foxpanel-sdk';

const ID = 't.reader';
const error = { type: 'error', process: 'main', reason: 'TypeError' } as const;
const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });

function rig(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-diagnostics-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'diagnostics.json');
  const clock = { now: Date.now() };   // 从当前时间起：上报的组件按系统时间舍弃过期的记录
  const logged: string[] = [];
  const open = (v = '1.0.0-beta.2'): Diagnostics => new Diagnostics(file, v, text => { logged.push(text); }, () => clock.now);
  t.after(() => assert.deepEqual(logged, []));
  const book = open();
  const source: DiagnosticsService = {
    run: book.run,
    on(fn) {
      book.watch(ID, 1, e => fn(e, () => book.ack(ID, 1, e.id)));
      return () => book.stop(ID, 1);
    },
    reset: () => book.reset(ID),
  };
  return { file, open, book, source, clock, logged };
}

test('异常摘要只保留异常类别和入口行列号，过滤目录、消息、用户数据和附加字段', t => {
  const { book, source, file } = rig(t);
  const stack = 'TypeError: secret\n    at privateUser (C:\\Users\\privateUser\\main.js:12:34)\n    at /secret/token.js:22:3';
  const summary = exceptionSummary(stack);
  assert.deepEqual(summary, { reason: 'TypeError', frames: ['main.js:12:34'] });
  const sent: Diagnostic[] = [];
  source.on(e => sent.push(e));
  const raw = { ...error, ...summary, component: 't.worker', componentVersion: '1.2.3 secret', privateData: 'secret' };
  book.add(raw);
  const first = sent[0];
  assert.ok(first);
  const body = reportBody('device', first);
  assert.equal(body.payload.properties.session, source.run);
  assert.equal(body.payload.properties.component, 't.worker');
  assert.match(body.payload.properties.fingerprint, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(body) + fs.readFileSync(file, 'utf8'), /privateUser|secret|token\.js/);
  assert.equal(reportBody('device', { ...first, time: 0, id: 'other' }).payload.properties.fingerprint, body.payload.properties.fingerprint);
});

test('异常摘要的入口坐标：组件入口地址附带的修改时间不影响提取；页面的控制台消息取出错脚本的文件名和行号，未知文件不记录', () => {
  const stack = 'RangeError: x\n    at Module.f (file:///C:/data/t.a/main.js?t=1234.5:7:9)\n    at file:///C:/app/dist/component-host.js:1:20';
  assert.deepEqual(exceptionSummary(stack), { reason: 'RangeError', frames: ['main.js:7:9', 'component-host.js:1:20'] });
  const at = (url: string): string[] | undefined => exceptionSummary('TypeError: x', { url, line: 12 }).frames;
  assert.deepEqual(at('fox://component/t.a/page.js?v=3'), ['page.js:12']);
  assert.deepEqual(at('fox://component/t.a/canvas.js'), ['canvas.js:12']);
  assert.deepEqual(at('fox://component/t.a/private.js'), []);
  assert.deepEqual(at(''), []);
});

test('订阅从启用后开始，未确认的记录重启后续读，旧订阅的确认无效，关闭期间不回放', t => {
  const { open, book } = rig(t);
  const seen: Diagnostic[] = [];
  const receive = (e: Diagnostic): void => { seen.push(e); };
  book.add(error);
  book.watch(ID, 1, receive);
  assert.equal(seen.length, 0);
  book.gone('renderer', 'clean-exit', 0);
  book.gone('gpu', 'killed', 0);
  book.gone('gpu', 'crashed', -1);
  book.gone('renderer', 'oom', 2);
  assert.deepEqual(seen.map(e => e.reason), ['crashed']);
  book.close();
  const next = open('2.0.0');
  next.watch(ID, 2, receive);
  assert.deepEqual(seen[0], seen[1]);
  next.ack(ID, 1, seen[0]!.id);
  next.ack(ID, 2, 'wrong');
  assert.equal(seen.length, 2);
  next.ack(ID, 2, seen[0]!.id);
  assert.equal(seen[2]?.reason, 'oom');
  assert.equal(seen[2]?.version, '1.0.0-beta.2');
  next.planned(new Set());
  next.add(error);
  next.watch(ID, 3, receive);
  next.reset(ID);
  next.add(error);
  next.watch(ID, 4, receive);
  assert.equal(seen.length, 3);
  next.add(error);
  assert.equal(seen[3]?.run, next.run);
});

test('组件进程发来的订阅操作：记录逐条交付给该进程，确认后交付下一条；编号不合格的、不在该进程里的组件的不处理', t => {
  const { book } = rig(t);
  const posted: ToProcess[] = [];
  const host = { runs: (id: string) => id !== 'a.away', post: (m: ToProcess) => void posted.push(m) };
  const say = (component: string, action: unknown, over: Record<string, unknown> = {}): void => book.message({ t: 'diagnostics', component, token: 1, action, ...over }, host);
  say('a.away', 'watch');
  for (const token of ['1', 1.5, null]) say(ID, 'watch', { token });
  book.add(error);
  assert.equal(posted.length, 0);
  say(ID, 'watch');
  book.add({ ...error, reason: 'RangeError' });
  book.add({ ...error, reason: 'SyntaxError' });
  const given = (): unknown[] => posted.map(m => (m.t === 'diagnostic' ? [m.component, m.token, m.event.reason] : m.t));
  assert.deepEqual(given(), [[ID, 1, 'RangeError']]);
  const [first] = posted;
  assert.ok(first?.t === 'diagnostic');
  say(ID, 'ack', { event: 5 });
  say(ID, 'ack', { event: first.event.id });
  assert.deepEqual(given().slice(1), [[ID, 1, 'SyntaxError']]);
});

test('组件不再运行时停止其订阅、保留进度，重新加载时不处理；不再启用的组件清除进度', t => {
  const { book } = rig(t);
  const seen: (string | undefined)[] = [];
  const watch = (token: number): void => book.watch(ID, token, e => {
    seen.push(e.reason);
    book.ack(ID, token, e.id);
  });
  watch(1);
  book.componentLeft(ID, 'reloading');
  book.add(error);
  book.componentLeft(ID, 'removed');
  book.add({ ...error, reason: 'RangeError' });
  assert.deepEqual(seen, ['TypeError']);
  book.planned(new Set([ID]));
  watch(2);
  assert.deepEqual(seen, ['TypeError', 'RangeError']);
  book.componentLeft(ID, 'removed');
  book.planned(new Set());
  book.add({ ...error, reason: 'SyntaxError' });
  watch(3);
  assert.deepEqual(seen, ['TypeError', 'RangeError']);
});

test('异常中断属于上次运行，正常关闭不多记一次；损坏的文件另存一份后从空记录开始', t => {
  const { open, book, file, logged } = rig(t);
  const seen: Diagnostic[] = [];
  book.watch(ID, 1, e => seen.push(e));
  const after = open('2.0.0');
  after.watch(ID, 2, e => seen.push(e));
  assert.equal(seen[0]?.run, book.run);
  assert.equal(seen[0]?.type, 'interrupted');
  after.ack(ID, 2, seen[0]!.id);
  after.close();
  open().watch(ID, 3, e => seen.push(e));
  assert.equal(seen.length, 1);
  fs.writeFileSync(file, '{');
  open().close();
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.equal(fs.readFileSync(`${file}.bad`, 'utf8'), '{');
  assert.match(logged.splice(0).join('\n'), /^cannot read .*diagnostics\.json .*$/);
});

test('诊断记录无法写入时只记一行日志', t => {
  const { book, file, logged } = rig(t);
  fs.rmSync(path.dirname(file), { recursive: true });
  book.add(error);
  book.add(error);
  assert.deepEqual(logged.splice(0), ['cannot save diagnostics']);
});

test('诊断最多保留 128 条，超过七天的记录不再交付', t => {
  const { book, open, clock } = rig(t);
  book.watch(ID, 1, () => {});
  book.stop(ID);
  for (let i = 0; i < 130; i++) book.gone('renderer', 'crashed', i);
  book.close();
  const next = open();
  const seen: Diagnostic[] = [];
  next.watch(ID, 2, e => seen.push(e));
  assert.equal(seen[0]?.exitCode, 2);
  clock.now += 7 * 86_400_000;
  next.ack(ID, 2, seen[0]!.id);
  assert.equal(seen.length, 1);
});

test('系统时间回拨：已确认和订阅之前的记录不重发，未确认的记录照常交付，错误计数重新开始', t => {
  const { book, open, clock } = rig(t);
  const codes: (number | undefined)[] = [];
  book.gone('gpu', 'crashed', 0);                       // 订阅之前
  book.watch(ID, 1, e => { codes.push(e.exitCode); book.ack(ID, 1, e.id); });
  book.gone('gpu', 'crashed', 1);
  for (let i = 0; i < 30; i++) book.add(error);
  assert.equal(codes.length, 21);
  book.stop(ID);
  book.gone('gpu', 'crashed', 2);                       // 尚未交付
  clock.now -= 86_400_000;
  book.close();
  const next = open();
  const later: Diagnostic[] = [];
  next.watch(ID, 2, e => { later.push(e); next.ack(ID, 2, e.id); });
  assert.deepEqual(later.map(e => e.exitCode), [2]);
  next.add(error);
  assert.equal(later.length, 2);
});

test('系统时间回拨后同一次运行中的错误计数重新开始', t => {
  const { book, source, clock } = rig(t);
  let n = 0;
  source.on((_e, ack) => { n++; ack(); });
  for (let i = 0; i < 30; i++) book.add(error);
  assert.equal(n, 20);
  clock.now -= 86_400_000;
  book.add(error);
  assert.equal(n, 21);
});

test('同一分钟的错误风暴限制写盘，崩溃仍然记录', t => {
  const { book, source, clock } = rig(t);
  const seen: Diagnostic[] = [];
  source.on((e, ack) => { seen.push(e); ack(); });
  for (let i = 0; i < 100; i++) book.add(error);
  book.gone('gpu', 'crashed', 1);
  assert.equal(seen.length, 21);
  assert.equal(seen.at(-1)?.process, 'gpu');
  clock.now += 60_000;
  book.add(error);
  assert.equal(seen.length, 22);
});

test('本机接收诊断事件，成功确认后重新启动不重发', { timeout: 5000 }, async t => {
  const { book, open, source } = rig(t);
  let request = '';
  let body = '';
  const server = createServer((req, res) => {
    request = `${req.method} ${req.url} ${req.headers['content-type']}`;
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => { body += chunk; });
    req.on('end', () => { res.writeHead(200).end('{"deviceId":"device","sessionId":"native"}'); });
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/track`;
  const event = await new Promise<Diagnostic>((resolve, reject) => {
    const stop = reportDiagnostics({
      ...source,
      on: fn => source.on((e, ack) => fn(e, () => { ack(); resolve(e); })),
    }, url, 'device', () => reject(new Error('未送达')));
    t.after(stop);
    book.gone('renderer', 'oom', 2);
  });
  assert.equal(request, 'POST /track application/json');
  assert.equal(body, JSON.stringify(reportBody('device', event)));
  book.close();
  open().watch(ID, 2, () => assert.fail('重复交付'));
});

test('离线重试保留事件标识和原始会话，成功后按序继续，停止时取消重试', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { book, source } = rig(t);
  const sent: string[] = [];
  let warnings = 0;
  let failed = true;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent.push(String(init.body));
    return new Response('{"deviceId":"device","sessionId":"native"}', { status: failed ? 401 : 200 });
  });
  const stop = reportDiagnostics(source, 'https://example.org/track', 'device', () => { warnings++; });
  book.add(error);
  book.gone('renderer', 'oom', 2);
  await tick();
  assert.equal(sent.length, 1);
  assert.equal(warnings, 1);
  failed = false;
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(sent.length, 3);
  assert.equal(sent[0], sent[1]);
  assert.match(sent[2]!, /"name":"crash"/);
  failed = true;
  book.add(error);
  await tick();
  stop();
  t.mock.timers.tick(3_600_000);
  assert.equal(sent.length, 4);
  assert.equal(warnings, 1);
});
