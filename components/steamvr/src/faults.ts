// 一块面板的出错次数：每次出错后暂停一段时间再重试，短时间内多次出错则停用。平常的面板(stage.ts)和手柄输入面板(pad-view.ts)共用。

const FAULT_WINDOW_MS = 10_000;        // 统计出错次数的时长(毫秒)
const FAULT_LIMIT = 3;                 // 该时长内出错达到该次数即停用
const FAULT_REST_MS = 1000;            // 出错后暂停的时长(毫秒)：期间不打开页面、不操作悬浮窗口、不提交纹理

export class Faults {
  private times: number[] = [];        // FAULT_WINDOW_MS 内各次出错的时间(ms)
  private restUntil = 0;               // 暂停的截止时间(ms)

  // 记录一次出错并开始暂停；返回是否达到停用的次数
  add(now: number): boolean {
    this.times = [...this.times.filter(t => now - t < FAULT_WINDOW_MS), now];
    this.restUntil = now + FAULT_REST_MS;
    return this.times.length >= FAULT_LIMIT;
  }

  // 是否处于出错后的暂停期
  resting(now: number): boolean {
    return now < this.restUntil;
  }

  // 清除记录并结束暂停
  clear(): void {
    this.times = [];
    this.restUntil = 0;
  }
}
