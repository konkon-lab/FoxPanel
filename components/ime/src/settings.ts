// 键盘设置(存在输入法组件的数据里)：默认值、读进来时的校验。

import type { KeyboardSettings } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';

// lang 为空串 = 没选过语言，当前语言取第一个开着的
export const DEFAULT_KEYBOARD: KeyboardSettings = {
  showTyping: true, autoSend: false, pinMessage: false, predict: true, holdToDictate: true, lang: '', modes: {},
};

const SWITCHES = ['showTyping', 'autoSend', 'pinMessage', 'predict', 'holdToDictate'] as const;

// 保留设置(或设置补丁)中格式正确的项，其余舍弃；modes 中非字符串的项予以舍弃。
// 语言和模式是否与现有语言匹配由键盘服务检查
export function parseSettings(raw: unknown): Partial<KeyboardSettings> {
  if (!isObject(raw)) return {};
  const out: Partial<KeyboardSettings> = {};
  for (const key of SWITCHES) {
    const v = raw[key];
    if (typeof v === 'boolean') out[key] = v;
  }
  const { lang, modes } = raw;
  if (typeof lang === 'string' && lang) out.lang = lang;
  if (isObject(modes)) out.modes = Object.fromEntries(Object.entries(modes).filter((e): e is [string, string] => typeof e[1] === 'string'));
  return out;
}

// 完整的设置：以 raw 中格式正确的项覆盖 base
export const normalizeKeyboard = (raw: unknown, base: KeyboardSettings = DEFAULT_KEYBOARD): KeyboardSettings => ({ ...base, ...parseSettings(raw) });
