// 设置里的整数的收窄。

// raw 是 min 到 max 之间(含两端)的整数时用它，别的值用 fallback
export function intSetting(raw: unknown, min: number, max: number, fallback: number): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max ? raw : fallback;
}
