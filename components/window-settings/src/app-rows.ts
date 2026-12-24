// 设置页里界面语言和应用设置的各行：值取自宿主保存的设置，界面上的改动直接交给宿主保存。
// 默认值、可选值、范围与核心一致(test/app-defaults.test.ts)。

import { fox, store } from '@konkon-lab/foxpanel-window';
import type { CloseAction, LanguageSetting, Text, ThemeMode, WindowSettingRow } from '@konkon-lab/foxpanel-sdk';
import { textFrom } from '../../_shared/window/i18n.ts';
import own from './locales.ts';

const text = (key: keyof typeof own['zh-Hans']): Text => textFrom(own, key);

// 值为开关的一项
type Flag = 'admin' | 'autoCheck' | 'autoDownload' | 'prerelease';
const flagRow = (key: Flag, initial: boolean): WindowSettingRow => ({
  def: { type: 'toggle', key, label: text(`app.${key}`), description: text(`app.${key}Hint`), default: initial },
  get: () => store.settings.app[key],
  set: v => fox.setApp({ [key]: v === true }),
});

// 从几个值中选一个的一项
interface Choice<T extends string> {
  key: string;
  label: Text;
  description: Text;
  default: T;
  options: { value: T; label: Text }[];
  radio?: boolean;
}
const choiceRow = <T extends string>(c: Choice<T>, get: () => T, save: (v: T) => Promise<void>): WindowSettingRow => ({
  def: { type: 'select', ...c },
  get,
  async set(v) {
    const picked = c.options.find(o => o.value === v);
    if (picked) await save(picked.value);
  },
});

const language = choiceRow<LanguageSetting>({
  key: 'language', label: text('app.language'), description: text('app.languageHint'), default: 'system',
  options: [
    { value: 'system', label: text('app.languageSystem') }, { value: 'zh-Hans', label: '简体中文' }, { value: 'zh-Hant', label: '繁體中文' },
    { value: 'ja', label: '日本語' }, { value: 'en', label: 'English' }, { value: 'ko', label: '한국어' },
  ],
}, () => store.settings.language, v => fox.setLanguage(v));

const closeAction = choiceRow<CloseAction>({
  key: 'closeAction', label: text('app.closeAction'), description: text('app.closeActionHint'), default: 'ask',
  options: [{ value: 'ask', label: text('app.closeAsk') }, { value: 'tray', label: text('app.closeTray') }, { value: 'quit', label: text('app.closeQuit') }],
}, () => store.settings.app.closeAction, v => fox.setApp({ closeAction: v }));

const theme = choiceRow<ThemeMode>({
  key: 'theme', label: text('app.theme'), description: text('app.themeHint'), default: 'system', radio: true,
  options: [{ value: 'light', label: text('app.themeLight') }, { value: 'dark', label: text('app.themeDark') }, { value: 'system', label: text('app.themeSystem') }],
}, () => store.settings.app.theme, v => fox.setApp({ theme: v }));

const zoom: WindowSettingRow = {
  def: { type: 'number', key: 'zoom', label: text('app.zoom'), description: text('app.zoomHint'), default: 1, min: 0.5, max: 1.5, step: 0.05, slider: true },
  get: () => store.settings.app.zoom,
  set: v => fox.setApp({ zoom: Number(v) }),
};

// 「常规」「外观」「更新与关于」三节里的行，按显示的先后
export const generalRows: WindowSettingRow[] = [language, closeAction, flagRow('admin', false)];
export const lookRows: WindowSettingRow[] = [theme, zoom];
export const aboutRows: WindowSettingRow[] = [flagRow('autoCheck', true), flagRow('autoDownload', true), flagRow('prerelease', true)];
