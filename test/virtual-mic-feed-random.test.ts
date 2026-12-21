// 续写(src/main/virtual-mic/feed.ts)在固定种子的随机调用下的不变量：一个使用方出声，别的送静音，
// 查已写的采样、各段的先后、取消后的截断、相邻采样之间的突变，最后都放完。
import test from 'node:test';
import assert from 'node:assert/strict';
import { DRY_LIMIT_MS } from '../src/main/virtual-mic/feed.ts';
import { OFFSET, RING_SAMPLES } from '../src/main/virtual-mic/layout.ts';
import { F, G, filled, rig, seeded } from './virtual-mic-feed-rig.ts';

// 随机的调用里出声的使用方第 id 段的值：每段一个值，正负相间，绝对值在 [LOUD, LOUD + 120] 里。淡入、淡出中的采样绝对值都比 LOUD 小，
// 不淡的采样认得出是第几段(少于 242 段时)
const LOUD = 29_880;
const loudOf = (id: number): number => (id % 2 ? 1 : -1) * (LOUD + ((id >> 1) % 121));
const loudId = (v: number): number | null => (Math.abs(v) >= LOUD ? 2 * (Math.abs(v) - LOUD) + (v > 0 ? 1 : 0) : null);
// 只有一个使用方出声时相邻两个采样最多差这么多：淡入、淡出每个采样变 1/240，一段的淡出接下一段的淡入时两头相加
const LOUD_STEP = 2 * Math.ceil((LOUD + 120) / F);
const GUARD_MAX = 3 * 960;   // 随机的调用里驱动一包最多 960 个：能改的范围的开头离读位置不超过这么多

test('随机的调用(固定种子)：已写的采样不在读位置附近改，驱动取到的都是为那个位置写的，写位置不低于读位置、不超出领先量；出声的使用方各段按开始的先后放出，取消时能改的范围之后取消了的段不再原样出声，放出的不比收下的多，前后两个采样之间没有突变；最后都放完', () => {
  // 后三个种子走到少见的情形：109 取消刚另起了一条的一段，878 别的使用方重写到另起一节之前的淡出，2484 取消在能改的范围里才开始的一段
  for (const seed of [1, 2, 3, 4, 5, 6, 109, 878, 2484]) {
    const random = seeded(seed);
    const pick = (n: number): number => Math.floor(random() * n);
    const { driver, feed, faults } = rig(BigInt(pick(RING_SAMPLES)));
    const owners = ['a', 'b', 'c'];
    const loud = owners[seed % owners.length] ?? 'a';   // 只有它出声，别的使用方送静音
    const pcm = (owner: string, id: number, n: number): Int16Array => filled(n, owner === loud ? loudOf(id) : 0);
    const begun = new Map(owners.map(o => [o, 0]));
    const problems: string[] = [];
    const stopped = new Set<number>();           // 出声的使用方取消了的段
    const limits = new Map<number, number>();    // 取消了的段 → 从这个位置起不该再有它不淡的采样
    let epoch = Number(driver.mem.u64(OFFSET.writeCount));   // 这次接上之后写的位置都不早于它，之前写的取消时改不到
    let accepted = 0;   // 出声的使用方收下的采样数
    let played = 0;     // 驱动取到的不是静音的采样数
    let order = 0;      // 取到的不淡的采样里最后的段号
    let last = { p: -2, v: 0 };
    // 出声的使用方取消了这几段：接上了、有程序在录时马上截断，记下截断处的上限
    const stop = (ids: readonly number[]): void => {
      for (const id of ids) {
        if (stopped.has(id)) continue;
        stopped.add(id);
        if (feed.attached && driver.capturing) limits.set(id, Math.max(epoch, Number(driver.read) + GUARD_MAX));
      }
    };
    // 驱动取 n 个，逐个查
    const take = (n: number): void => {
      const from = Number(driver.read);
      const got = driver.take(n);
      for (let k = 0; k < Number(driver.read) - from; k++) {
        const p = from + k;
        const v = got[k] ?? 0;
        if (p === last.p + 1 && Math.abs(v - last.v) > LOUD_STEP) problems.push(`${p} 处从 ${last.v} 跳到 ${v}`);
        last = { p, v };
        if (v !== 0) played++;
        const id = loudId(v);
        if (id === null) continue;
        if (id < order) problems.push(`${p} 处第 ${id} 段在第 ${order} 段之后`);
        order = Math.max(order, id);
        if (p >= (limits.get(id) ?? Infinity)) problems.push(`${p} 处取消了的第 ${id} 段还原样出声`);
      }
    };
    let now = 0;
    for (let step = 0; step < 3000; step++) {
      const owner = owners[pick(owners.length)] ?? 'a';
      const top = begun.get(owner) ?? 0;
      const id = random() < 0.6 ? Math.max(1, top - pick(4)) : 1 + pick(top + 1);   // 多半是最近的几段
      const r = random();
      if (r < 0.05) {
        begun.set(owner, top + 1);
        feed.begin(owner, top + 1, now);
      } else if (r < 0.2) {
        const n = pick(random() < 0.7 ? 4800 : 24_000);
        if (feed.audio(owner, id, pcm(owner, id, n), now) === 'ok' && owner === loud) accepted += n;
      } else if (r < 0.25) {
        const n = pick(960);   // 按实时送：最近的一段的一小块，到了马上续写
        if (feed.audio(owner, top, pcm(owner, top, n), now) === 'ok' && owner === loud) accepted += n;
        feed.pump(now);
      } else if (r < 0.32) feed.end(owner, id);
      else if (r < 0.4) {
        begun.set(owner, top + 1);   // 一整段短的：同一使用方的各段一段接一段写出去
        const n = 1 + pick(3000);
        feed.begin(owner, top + 1, now);
        if (feed.audio(owner, top + 1, pcm(owner, top + 1, n), now) === 'ok' && owner === loud) accepted += n;
        feed.end(owner, top + 1);
      } else if (r < 0.45) {
        if (feed.cancel(owner, id) && owner === loud) stop([id]);
      } else if (r < 0.46) {
        feed.forget(owner);
        if (owner === loud) stop(Array.from({ length: top }, (_, k) => k + 1));
      } else if (r < 0.47) {
        if (driver.capturing) driver.stop();
        else driver.start();
      } else if (r < 0.475) {
        driver.packet = [160, 480, 960][pick(3)] ?? 480;
        driver.publish();
      } else if (r < 0.48) {
        feed.attach(feed.attached ? null : driver.mem, 1);
        if (feed.attached) epoch = Number(driver.mem.u64(OFFSET.writeCount));
      } else if (r < 0.49) {
        if (id > top) assert.equal(feed.has(owner, id), false);
      } else if (r < 0.75) {
        now += random() < 0.01 ? DRY_LIMIT_MS : 1 + pick(40);
        feed.pump(now);
      } else if (driver.capturing) {
        // 有时取到离写到的最远处还有 GUARD_SAMPLES 上下：接着送的一段写位置就在能改的范围开头附近
        const ahead = Number(driver.mem.u64(OFFSET.writeCount) - driver.read);
        take(random() < 0.2 ? Math.max(0, ahead - G - pick(F)) : pick(1500));
      }
      assert.deepEqual(faults, [], `种子 ${seed} 第 ${step} 步`);
      assert.deepEqual(problems, [], `种子 ${seed} 第 ${step} 步`);
    }
    assert.ok((begun.get(loud) ?? 0) < 242, `种子 ${seed}：段号认得出`);
    for (const owner of owners) for (let id = 1; id <= (begun.get(owner) ?? 0); id++) feed.end(owner, id);
    if (!feed.attached) feed.attach(driver.mem, 1);
    if (!driver.capturing) driver.start();
    for (let i = 0; i < 10_000 && feed.busy; i++) {
      now += 20;
      feed.pump(now);
      take(960);
    }
    assert.equal(feed.busy, false, `种子 ${seed}`);
    assert.deepEqual(faults, [], `种子 ${seed}`);
    assert.deepEqual(problems, [], `种子 ${seed}`);
    assert.ok(played <= accepted, `种子 ${seed}：放出 ${played} 个，收下 ${accepted} 个`);
  }
});
