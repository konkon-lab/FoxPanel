// 虚拟麦克风里组件发来的调用的收窄和分发(Router)：编号和麦克风的检查、采样的复制、警告的限频、组件卸载时的取消。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AudioResult, Feed } from '../src/main/virtual-mic/feed.ts';
import { MAX_MICS } from '../src/main/virtual-mic/mics.ts';
import { CHUNK_MAX_BYTES, Router } from '../src/main/virtual-mic/router.ts';

// 只记调用的假 Feed：begin、audio 的结果由测试定。forget 之后那个使用方的段留着(当作还在淡出)，测试从 clips 里去掉一项当作它放完了；
// dropOnEnd、dropOnCancel 为真时 end、cancel 马上去掉那一段(真的 Feed 对什么都没写出过、写出的都还能改的段是这样)
class FakeFeed {
  calls: string[] = [];
  clips = new Set<string>();   // 「使用方/编号」
  asked = 0;                   // has 被调的次数
  beginOk = true;
  audioResult: AudioResult = 'ok';
  dropOnEnd = false;
  dropOnCancel = false;
  samples: Int16Array[] = [];
  begin(owner: string, id: number): boolean {
    this.calls.push(`begin ${owner} ${id}`);
    if (this.beginOk) this.clips.add(`${owner}/${id}`);
    return this.beginOk;
  }
  audio(owner: string, id: number, pcm: Int16Array): AudioResult {
    this.calls.push(`audio ${owner} ${id} ${pcm.length}`);
    this.samples.push(pcm);
    return this.audioResult;
  }
  end(owner: string, id: number): boolean {
    this.calls.push(`end ${owner} ${id}`);
    if (this.dropOnEnd) this.clips.delete(`${owner}/${id}`);
    return true;
  }
  cancel(owner: string, id: number): boolean {
    this.calls.push(`cancel ${owner} ${id}`);
    if (this.dropOnCancel) this.clips.delete(`${owner}/${id}`);
    return true;
  }
  forget(owner: string): void {
    this.calls.push(`forget ${owner}`);
  }
  has(owner: string, id: number): boolean {
    this.asked++;
    return this.clips.has(`${owner}/${id}`);
  }
}

// 麦克风 0 接着 feed、其余没接上的 Router；时钟、日志(内容和来源)、started 次数都能看到
function rig(): { r: Router; feed: FakeFeed; logs: { text: string; source: string }[]; started: { n: number }; clock: { now: number } } {
  const feed = new FakeFeed();
  const logs: { text: string; source: string }[] = [];
  const started = { n: 0 };
  const clock = { now: 0 };
  const r = new Router({
    feed: mic => (mic === 0 ? (feed as unknown as Feed) : null),
    now: () => clock.now,
    started: () => void started.n++,
    log: (text, _level, source = '') => void logs.push({ text, source }),
  });
  return { r, feed, logs, started, clock };
}

const bytes = (n: number, v: number): Uint8Array => new Uint8Array(new Int16Array(n).fill(v).buffer);

test('begin：编号、麦克风不合格，那支没接上，编号还在用，Feed 不收：都返回 false；交给 Feed 的使用方是「组件 id#序号」', () => {
  const { r, feed, logs, started } = rig();
  assert.equal(r.begin('x', 0, 0), false);
  assert.equal(r.begin('x', 1.5, 0), false);
  assert.equal(r.begin('x', 1, MAX_MICS), false);
  assert.equal(r.begin('x', 1, 1), false);
  assert.match(logs.at(-1)?.text ?? '', /microphone 1 is not ready/);
  assert.equal(r.begin('x', 1, 0), true);
  assert.equal(started.n, 1);
  assert.equal(r.begin('x', 1, 0), false);   // 编号还在用(没放完)
  assert.match(logs.at(-1)?.text ?? '', /clip 1 is still queued/);
  feed.beginOk = false;
  assert.equal(r.begin('x', 2, 0), false);
  assert.equal(r.begin('y', 1, 0), false);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'begin x#1 2', 'begin y#1 1']);
});

test('audio：只收已开始的一段；不是偶数字节、超过上限、不是二进制的丢掉；复制成对齐的 16 位采样', () => {
  const { r, feed, logs } = rig();
  r.audio('x', 1, bytes(10, 1));       // 没开始的一段：不理会，也不记日志
  assert.equal(feed.calls.length, 0);
  assert.equal(logs.length, 0);
  r.begin('x', 1, 0);
  r.audio('x', 1, new Uint8Array(3));
  r.audio('x', 1, new Uint8Array(CHUNK_MAX_BYTES + 2));
  r.audio('x', 1, 'pcm');
  assert.equal(feed.calls.length, 1);
  // 偏移是奇数的视图也收：复制进新的缓冲
  const raw = new Uint8Array(9);
  raw.set([0, 0x34, 0x12, 0xff, 0x7f, 0x00, 0x80, 0x01, 0x00], 0);
  r.audio('x', 1, raw.subarray(1, 9));
  r.audio('x', 1, new Int16Array([5, 6]).buffer);
  assert.deepEqual(feed.calls.slice(1), ['audio x#1 1 4', 'audio x#1 1 2']);
  assert.deepEqual([...(feed.samples[0] ?? [])], [0x1234, 0x7fff, -32768, 1]);
  assert.equal(feed.samples[0]?.byteOffset, 0);
});

test('没收下的调用记一行警告：来源是组件 id，内容是原因；同一个组件、同一个原因 10 秒内只记一行', () => {
  const { r, feed, logs, clock } = rig();
  r.begin('x', 1, 0);
  feed.audioResult = 'full';
  r.audio('x', 1, bytes(4, 1));
  r.audio('x', 1, bytes(4, 1));
  assert.deepEqual(logs, [{ text: 'virtual microphone: audio for clip 1 dropped: too much audio is queued for this component', source: 'x' }]);
  feed.audioResult = 'ended';
  r.audio('x', 1, bytes(4, 1));
  assert.match(logs.at(-1)?.text ?? '', /already ended/);
  assert.equal(logs.length, 2);
  clock.now = 9_999;
  feed.audioResult = 'full';
  r.audio('x', 1, bytes(4, 1));
  assert.equal(logs.length, 2);
  clock.now = 10_000;
  r.audio('x', 1, bytes(4, 1));
  assert.equal(logs.length, 3);
  r.begin('y', 1, 9);
  assert.deepEqual(logs.map(l => l.source), ['x', 'x', 'x', 'y']);
});

test('送完的一段放完之前还能取消；淡出完之前编号还在用，Feed 里没了就能再用(不等 sweep)', () => {
  const { r, feed } = rig();
  r.begin('x', 1, 0);
  r.end('x', 1);
  r.cancel('x', 1);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'end x#1 1', 'cancel x#1 1']);
  r.sweep();
  assert.equal(r.begin('x', 1, 0), false);   // 还在淡出
  feed.clips.delete('x#1/1');
  assert.equal(r.begin('x', 1, 0), true);
});

test('Feed 马上去掉的段(送完时什么都没写出过、取消时写出的都还能改)：记录跟着去掉，编号马上能再用，之后才到的采样不理会、不记日志', () => {
  const { r, feed, logs } = rig();
  feed.dropOnEnd = true;
  feed.dropOnCancel = true;
  r.begin('x', 1, 0);
  r.end('x', 1);
  r.audio('x', 1, bytes(4, 1));
  r.begin('x', 2, 0);
  r.cancel('x', 2);
  r.audio('x', 2, bytes(4, 1));
  assert.deepEqual(feed.calls, ['begin x#1 1', 'end x#1 1', 'begin x#1 2', 'cancel x#1 2']);
  assert.equal(r.begin('x', 1, 0), true);
  assert.equal(r.begin('x', 2, 0), true);
  assert.equal(logs.length, 0);
});

test('取消过的段还在淡出：之后才到的采样不交给 Feed、不记日志，编号还在用；送完了还在放的段又送来采样时记一行', () => {
  const { r, feed, logs } = rig();
  r.begin('x', 1, 0);
  r.cancel('x', 1);
  r.audio('x', 1, bytes(4, 1));
  assert.deepEqual(feed.calls, ['begin x#1 1', 'cancel x#1 1']);
  assert.equal(logs.length, 0);
  assert.equal(r.begin('x', 1, 0), false);
  r.begin('x', 2, 0);
  r.end('x', 2);
  feed.audioResult = 'ended';   // 真的 Feed 对送完了的段这样回
  r.audio('x', 2, bytes(4, 1));
  assert.deepEqual(logs.map(l => l.text), [
    'virtual microphone: clip 1 is still queued',
    'virtual microphone: audio for clip 2 dropped: the clip has already ended',
  ]);
});

test('forget：这一次加载的段交给各支取消(在旧的键下淡出)，之后的调用算下一次加载：新的键、编号从空的起、日志重新计；别的组件不动', () => {
  const { r, feed, logs, started } = rig();
  const feeds = [feed as unknown as Feed];
  r.begin('x', 1, 0);
  r.begin('y', 1, 0);
  r.audio('x', 1, 'pcm');                    // 记一行
  const n = started.n;
  r.forget('x', feeds);
  assert.equal(started.n, n + 1);
  assert.ok(feed.has('x#1', 1), '旧的那一段还在淡出');
  r.audio('x', 1, bytes(4, 1));              // 新的一次里没有这一段：不理会
  assert.equal(r.begin('x', 1, 0), true);    // 编号从空的起
  r.audio('x', 1, 'pcm');                    // 日志重新计：又记一行
  r.end('y', 1);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'begin y#1 1', 'forget x#1', 'begin x#2 1', 'end y#1 1']);
  assert.deepEqual(logs.map(l => l.source), ['x', 'x']);
  r.forget('z', feeds);                       // 没送过声音的组件：没有要取消的
  assert.ok(!feed.calls.some(c => c.startsWith('forget z')));
});

test('重新加载时宿主和组件进程各 forget 一次：两次之间到的旧调用进下一个键，第二次一并取消；重新加载的那一份用再下一个键', () => {
  const { r, feed } = rig();
  const feeds = [feed as unknown as Feed];
  r.begin('x', 1, 0);
  r.forget('x', feeds);          // 宿主交出新的组件列表
  r.begin('x', 2, 0);            // 旧的那一份卸载之前发出的
  r.forget('x', feeds);          // 组件进程里旧的那一份卸载了
  assert.equal(r.begin('x', 2, 0), true);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'forget x#1', 'begin x#2 2', 'forget x#2', 'begin x#3 2']);
});

test('sweep 去掉 Feed 里已经没了的段的记录', () => {
  const { r, feed } = rig();
  r.begin('x', 1, 0);
  r.begin('x', 2, 0);
  feed.clips.delete('x#1/1');
  feed.asked = 0;
  r.sweep();
  assert.equal(feed.asked, 2);
  feed.asked = 0;
  r.sweep();
  assert.equal(feed.asked, 1);   // 只剩还在的那一段
});
