// 联想表：librime-predict 的 predict.txt 整理成输入法组件查的表(components/ime/src/predict.ts 读)。
// predict.txt 每行为 上一个词\t联想词\t权重；表每行为 上一个词\t联想词\t联想词…，一个词一行，行按词的 UTF-8 字节排序。

const START = '$';              // predict.txt 里句首的联想记在这个词下，表里不收
export const PREDICT_WORDS = 10;   // 一个词最多保留的联想词数

// 繁体转成简体后写法相同的词并成一行：同一个联想词取最大的权重，按权重从大到小保留前 PREDICT_WORDS 个。
// 有不合格式的行时抛出
export function predictTable(source: string): string {
  const table = new Map<string, Map<string, number>>();
  for (const line of source.split(/\r?\n/)) {
    if (!line) continue;
    const [key, word, weight, ...rest] = line.split('\t');
    const value = Number(weight);
    if (!key || !word || rest.length || !Number.isFinite(value)) throw new Error(`predict.txt 的行不合格式：${line}`);
    if (key === START) continue;
    let words = table.get(key);
    if (!words) table.set(key, words = new Map<string, number>());
    words.set(word, Math.max(words.get(word) ?? 0, value));
  }
  const rows = [...table].map(([key, words]) => ({
    key: Buffer.from(key),
    line: [key, ...[...words].sort((a, b) => b[1] - a[1]).slice(0, PREDICT_WORDS).map(([word]) => word)].join('\t'),
  }));
  rows.sort((a, b) => Buffer.compare(a.key, b.key));
  return rows.map(row => `${row.line}\n`).join('');
}
