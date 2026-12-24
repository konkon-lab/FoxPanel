// 虚拟麦克风里组件发来的调用的收窄和分发(Router)：编号和麦克风的检查、采样的复制、警告的限频、组件卸载时的取消。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AudioResult, Feed } from '../src/main/virtual-mic/feed.ts';
import { MAX_MICS } from '../src/main/virtual-mic/mics.ts';
import { CHUNK_MAX_BYTES, Router } from '../src/main/virtual-mic/router.ts';

// 假的一支麦克风：记录有效的调用，段的情况由 clips 保存。begin 的结果、排队是否已满由测试定。取消、forget 之后的段仍存在(视为在淡出)，
// 测试从 clips 中移除一项视为其播放完毕；dropOnEnd、dropOnCancel 为真时 end、cancel 立即移除该段(真的 Feed 对未写出过采样的段如此)
class FakeFeed {
  attached = true;
  calls: string[] = [];
  clips = new Map<string, 'open' | 'ended' | 'cancelled'>();   // 「使用方/编号」→ 该段的情况
  beginOk = true;
  full = false;
  dropOnEnd = false;
  dropOnCancel = false;
  samples: Int16Array[] = [];
  begin(owner: string, id: number): boolean {
    this.calls.push(`begin ${owner} ${id}`);
    if (this.beginOk) this.clips.set(`${owner}/${id}`, 'open');
    return this.beginOk;
  }
  audio(owner: string, id: number, pcm: Int16Array): AudioResult {
    const clip = this.clips.get(`${owner}/${id}`);
    if (!clip) return 'unknown';
    if (clip !== 'open') return clip;
    if (pcm.length === 0) return 'ok';
    if (this.full) return 'full';
    this.calls.push(`audio ${owner} ${id} ${pcm.length}`);
    this.samples.push(pcm);
    return 'ok';
  }
  end(owner: string, id: number): boolean {
    if (this.clips.get(`${owner}/${id}`) !== 'open') return false;
    this.calls.push(`end ${owner} ${id}`);
    if (this.dropOnEnd) this.clips.delete(`${owner}/${id}`);
    else this.clips.set(`${owner}/${id}`, 'ended');
    return true;
  }
  cancel(owner: string, id: number): boolean {
    if (!this.has(owner, id) || this.clips.get(`${owner}/${id}`) === 'cancelled') return false;
    this.calls.push(`cancel ${owner} ${id}`);
    if (this.dropOnCancel) this.clips.delete(`${owner}/${id}`);
    else this.clips.set(`${owner}/${id}`, 'cancelled');
    return true;
  }
  forget(owner: string): void {
    this.calls.push(`forget ${owner}`);
    for (const key of this.clips.keys()) if (key.startsWith(`${owner}/`)) this.clips.set(key, 'cancelled');
  }
  has(owner: string, id: number): boolean {
    return this.clips.has(`${owner}/${id}`);
  }
}

// 两支麦克风的 Router：编号 0 的 feed 已连接，编号 1 的 other 未连接；时钟、日志(内容和来源)、started 次数均可见
function rig() {
  const feed = new FakeFeed();
  const other = new FakeFeed();
  other.attached = false;
  const logs: { text: string; source: string }[] = [];
  const started = { n: 0 };
  const clock = { now: 0 };
  const r = new Router({
    feeds: [feed, other] as unknown as Feed[],
    now: () => clock.now,
    started: () => void started.n++,
    log: (text, _level, source = '') => void logs.push({ text, source }),
  });
  return { r, feed, other, logs, started, clock };
}

const bytes = (n: number, v: number): Uint8Array => new Uint8Array(new Int16Array(n).fill(v).buffer);

test('begin：编号、麦克风不合格，那支没接上，编号还在用，Feed 不收：都返回 false；交给 Feed 的使用方是「组件 id#序号」', () => {
  const { r, feed, logs, started } = rig();
  assert.equal(r.begin('x', 0, 0), false);
  assert.equal(r.begin('x', 1.5, 0), false);
  assert.equal(r.begin('x', 1, MAX_MICS), false);
  assert.equal(r.begin('x', 1, MAX_MICS - 1), false);   // 编号合格而没有这一支
  assert.equal(r.begin('x', 1, 1), false);
  assert.match(logs.at(-1)?.text ?? '', /microphone 1 is not ready/);
  assert.equal(r.begin('x', 1, 0), true);
  assert.equal(started.n, 1);
  assert.equal(r.begin('x', 1, 0), false);   // 编号还在用(没放完)
  assert.match(logs.at(-1)?.text ?? '', /clip 1 is still queued/);
  feed.beginOk = false;
  assert.equal(r.begin('x', 2, 0), false);
  assert.equal(logs.at(-1)?.text, 'virtual microphone: clip 2 refused: too many clips are queued for this component');
  assert.equal(r.begin('y', 1, 0), false);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'begin x#1 2', 'begin y#1 1']);
});

test('编号跨各支唯一：同一编号在另一支上还有段(含那支断开之后)时 begin 拒绝，后续的调用仍归那一支；放完后可用于别的支', () => {
  const { r, feed, other, logs } = rig();
  r.begin('x', 1, 0);
  other.attached = true;
  assert.equal(r.begin('x', 1, 1), false);
  feed.attached = false;
  assert.equal(r.begin('x', 1, 1), false);
  assert.deepEqual(logs, [{ text: 'virtual microphone: clip 1 is still queued', source: 'x' }]);
  r.audio('x', 1, bytes(4, 1));
  r.end('x', 1);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'audio x#1 1 4', 'end x#1 1']);
  feed.clips.clear();
  assert.equal(r.begin('x', 1, 1), true);
  r.audio('x', 1, bytes(6, 1));
  r.cancel('x', 1);
  assert.deepEqual(other.calls, ['begin x#1 1', 'audio x#1 1 6', 'cancel x#1 1']);
  assert.equal(feed.calls.length, 3);
});

test('audio：只收已开始的一段；不是偶数字节、超过上限、不是二进制的丢掉；复制成对齐的 16 位采样', () => {
  const { r, feed, logs } = rig();
  // 未开始的一段：采样(含格式不符的)予以忽略，不记日志
  r.audio('x', 2, bytes(10, 1));
  r.begin('x', 1, 0);
  r.audio('x', 2, bytes(10, 1));
  r.audio('x', 2, 'pcm');
  assert.equal(feed.calls.length, 1);
  assert.equal(logs.length, 0);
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
  r.begin('x', 2, 0);
  r.end('x', 2);
  feed.full = true;
  r.audio('x', 1, bytes(4, 1));
  r.audio('x', 1, bytes(4, 1));
  assert.deepEqual(logs, [{ text: 'virtual microphone: audio for clip 1 dropped: too much audio is queued for this component', source: 'x' }]);
  r.audio('x', 2, bytes(4, 1));
  assert.match(logs.at(-1)?.text ?? '', /already ended/);
  assert.equal(logs.length, 2);
  clock.now = 9_999;
  r.audio('x', 1, bytes(4, 1));
  assert.equal(logs.length, 2);
  clock.now = 10_000;
  r.audio('x', 1, bytes(4, 1));
  assert.equal(logs.length, 3);
  r.begin('y', 1, 9);
  assert.deepEqual(logs.map(l => l.source), ['x', 'x', 'x', 'y']);
});

test('已送完的一段在播放完毕之前仍可取消；淡出结束之前编号仍被占用，Feed 中不存在该段后编号可再次使用', () => {
  const { r, feed } = rig();
  r.begin('x', 1, 0);
  r.end('x', 1);
  r.cancel('x', 1);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'end x#1 1', 'cancel x#1 1']);
  assert.equal(r.begin('x', 1, 0), false);   // 还在淡出
  feed.clips.delete('x#1/1');
  assert.equal(r.begin('x', 1, 0), true);
});

test('Feed 立即移除的段(送完时从未写出采样、取消时写出的均可修改)：编号立即可再次使用，之后到达的采样予以忽略、不记日志', () => {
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

test('已取消的段尚在淡出时：之后到达的采样(含格式不符的)予以忽略、不记日志，重复取消不触发续写，编号仍被占用；已送完、尚在播放的段收到采样时记一行', () => {
  const { r, feed, logs, started } = rig();
  r.begin('x', 1, 0);
  r.cancel('x', 1);
  const n = started.n;
  r.audio('x', 1, bytes(4, 1));
  r.audio('x', 1, 'pcm');
  r.cancel('x', 1);
  assert.equal(started.n, n);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'cancel x#1 1']);
  assert.equal(logs.length, 0);
  assert.equal(r.begin('x', 1, 0), false);
  r.begin('x', 2, 0);
  r.end('x', 2);
  r.audio('x', 2, bytes(4, 1));
  assert.deepEqual(logs.map(l => l.text), [
    'virtual microphone: clip 1 is still queued',
    'virtual microphone: audio for clip 2 dropped: the clip has already ended',
  ]);
});

test('forget：这一次加载的段交给各支取消(在旧的键下淡出)，之后的调用算下一次加载：新的键、编号从空的起、日志重新计；别的组件不动', () => {
  const { r, feed, logs, started } = rig();
  r.begin('x', 1, 0);
  r.begin('y', 1, 0);
  r.audio('x', 1, 'pcm');                    // 记一行
  const n = started.n;
  r.forget('x');
  assert.equal(started.n, n + 1);
  assert.ok(feed.has('x#1', 1), '旧的那一段还在淡出');
  r.audio('x', 1, bytes(4, 1));              // 新的一次里没有这一段：不理会
  assert.equal(r.begin('x', 1, 0), true);    // 编号从空的起
  r.audio('x', 1, 'pcm');                    // 日志重新计：又记一行
  r.end('y', 1);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'begin y#1 1', 'forget x#1', 'begin x#2 1', 'end y#1 1']);
  assert.deepEqual(logs.map(l => l.source), ['x', 'x']);
  r.forget('z');                       // 没送过声音的组件：没有要取消的
  assert.ok(!feed.calls.some(c => c.startsWith('forget z')));
});

test('重新加载时宿主和组件进程各 forget 一次：两次之间到的旧调用进下一个键，第二次一并取消；重新加载的那一份用再下一个键', () => {
  const { r, feed } = rig();
  r.begin('x', 1, 0);
  r.forget('x');          // 宿主交出新的组件列表
  r.begin('x', 2, 0);            // 旧的那一份卸载之前发出的
  r.forget('x');          // 组件进程里旧的那一份卸载了
  assert.equal(r.begin('x', 2, 0), true);
  assert.deepEqual(feed.calls, ['begin x#1 1', 'forget x#1', 'begin x#2 2', 'forget x#2', 'begin x#3 2']);
});
