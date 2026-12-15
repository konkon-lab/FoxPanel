// 识别模型输出的解码。模型的输出是每一步在各类别上的概率(各步之和为 1)，类别 0 是空白符，1 起依次是字典的各项，最后一个是空格。

export const REC_MIN_SCORE = 0.5;   // 置信度低于此值的行予以舍弃(0–1)

const BLANK = 0;   // 空白符的类别

// 字典文件的内容 → 各项：一行一项，最后一行后面的换行不算一项。一项可以是几个码位，不按字符拆
export function dictOf(text: string): string[] {
  const items = text.split('\n');
  if (items.at(-1) === '') items.pop();
  return items;
}

// 从右往左书写的行中不随之反转顺序的字符：拉丁字母、数字及其间的空格、标点
const UPRIGHT = /[a-zA-Z0-9 :*./%+-]/;

// 从右往左写的一行：模型按图里自左而右的先后给出各项，反转后即为阅读顺序；连续的 UPRIGHT 项视为一组，组内顺序保持不变
export function rightToLeft(items: readonly string[]): string[] {
  const runs: string[][] = [];
  let upright = false;   // 最近一块是不是 UPRIGHT 的
  for (const item of items) {
    const now = UPRIGHT.test(item);
    const last = runs.at(-1);
    if (now && upright && last) last.push(item);
    else runs.push([item]);
    upright = now;
  }
  return runs.reverse().flat();
}

// 一行的各步概率(steps × classes，按步排) → 文字和置信度：每步取概率最大的类别，舍弃与前一步相同的类别和空白符，
// 置信度是留下各步的最大概率的平均，一步都没留下时为 0。rtl 为真时文字按从右往左写的一行排。classes 不是字典项数加 2 时抛出
export function decode(probs: Float32Array, steps: number, classes: number, dict: readonly string[], rtl: boolean): { text: string; score: number } {
  if (classes !== dict.length + 2) throw new Error(`the recognition model has ${classes} classes, the dictionary needs ${dict.length + 2}`);
  if (probs.length !== steps * classes) throw new Error(`${probs.length} values are not ${steps} steps of ${classes} classes`);
  const items: string[] = [];
  let sum = 0;
  let kept = 0;
  let before = BLANK;
  for (let t = 0; t < steps; t++) {
    const from = t * classes;
    let best = 0;
    let top = probs[from] ?? 0;
    for (let c = 1; c < classes; c++) {
      const p = probs[from + c] ?? 0;
      if (p > top) {
        top = p;
        best = c;
      }
    }
    if (best !== BLANK && best !== before) {
      items.push(best === classes - 1 ? ' ' : dict[best - 1] ?? '');
      sum += top;
      kept++;
    }
    before = best;
  }
  return { text: (rtl ? rightToLeft(items) : items).join(''), score: kept ? sum / kept : 0 };
}
