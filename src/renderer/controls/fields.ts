// 设置项控件的数据：下拉选项(清单里的 + 取自 list 设置的各行)、音频设备列表、能选用的组件，改一项设置并保存。
// setConfig 经 @konkon-lab/foxpanel-window 交给组件，其余是 SettingControl 的内部实现。

import { ref } from 'vue';
import { fox, store } from '../store.ts';
import { locale, t } from '../i18n/index.ts';
import { textOf } from '../../shared/manifest.ts';
import type { SettingDef } from '../../shared/public/manifest.ts';
import type { DropOption } from './drop-option.ts';
import { chosenNameIn, listedNameIn, type NameSource } from '../../shared/names.ts';

// 选项标签「名字 · 说明」分成名字和小字
function split(label: string): { label: string; sub?: string } {
  const at = label.indexOf(' · ');
  return at < 0 ? { label } : { label: label.slice(0, at), sub: label.slice(at + 3) };
}

// 下拉选项：清单里的是「预置」，取自表格(config 里的 list 设置)的各行是「自定义」，有自定义时分两组。
// optionsFrom 声明了 sub(表格里当小字的那一列)时自定义选项带小字，那一格留空的显示「自动」
export function selectOptions(d: SettingDef, config: Record<string, unknown>): DropOption[] {
  if (d.type !== 'select') return [];
  const preset: DropOption[] = d.options.map(o => ({ value: o.value, ...split(textOf(o.label, locale.value)) }));
  const from = d.optionsFrom;
  const rows = from ? config[from.setting] : undefined;
  const sub = from?.sub;
  const custom: DropOption[] = from && Array.isArray(rows)
    ? (rows as Record<string, string>[]).filter(r => r[from.value] && !preset.some(o => o.value === r[from.value]))
      .map(r => ({ value: r[from.value] ?? '', label: r[from.label] || (r[from.value] ?? ''), ...(sub ? { sub: r[sub] || t('core.auto') } : {}) }))
    : [];
  if (!custom.length) return preset;
  return [...custom.map(o => ({ ...o, group: t('core.customGroup') })), ...preset.map(o => ({ ...o, group: t('core.presetGroup') }))];
}

// 音频设备(主窗口能列出来，不能打开)；变了自动刷新
const devices = ref<MediaDeviceInfo[]>([]);
let watching = false;
async function loadDevices(): Promise<void> {
  devices.value = await navigator.mediaDevices.enumerateDevices();
}

// 输出 / 输入设备选项；空值 = 系统默认
export function deviceOptions(kind: 'audioOutput' | 'audioInput'): DropOption[] {
  if (!watching) {
    watching = true;
    void loadDevices();
    navigator.mediaDevices.addEventListener('devicechange', () => void loadDevices());
  }
  const want = kind === 'audioOutput' ? 'audiooutput' : 'audioinput';
  const list = devices.value.filter(x => x.kind === want && x.deviceId !== 'default' && x.deviceId !== 'communications');
  return [{ value: '', label: t('core.systemDefault') }, ...list.map(x => ({ value: x.deviceId, label: x.label || x.deviceId.slice(0, 8) }))];
}

// 选用组件的选项：装着的、清单 provides 里有这个服务的组件，按组件顺序，不列 owner(设置项属于的组件)自己；空值 = 未选择。
// 组合包的子组件显示主组件的名字；这样显示出来有重名的几项各显示「主组件的名字 · 自己的名字」
export function providerOptions(service: string, owner: string): DropOption[] {
  const src: NameSource = { rows: store.comps.rows, packs: store.comps.packs, names: store.settings.components.names, locale: locale.value };
  const rows = src.rows.filter(r => r.id !== owner && r.provides?.includes(service));
  const labels = rows.map(r => chosenNameIn(r, src));
  const repeated = (label: string): boolean => labels.indexOf(label) !== labels.lastIndexOf(label);
  return [{ value: '', label: t('core.unpicked') }, ...rows.map((r, i) => {
    const label = labels[i] ?? '';
    return { value: r.id, label: repeated(label) ? listedNameIn(r, src) : label };
  })];
}

// 一个设置项的下拉选项(下拉、音频设备或选用的组件)；config、owner = 设置项属于的组件的全部设置和 id
export function optionsOf(d: SettingDef, config: Record<string, unknown>, owner: string): DropOption[] {
  if (d.type === 'audioOutput' || d.type === 'audioInput') return deviceOptions(d.type);
  if (d.type === 'provider') return providerOptions(d.service, owner);
  return selectOptions(d, config);
}

// 下拉里显示的值：选用的组件不在选项里(没装着、不再提供这个服务)时按未选择显示，别的设置项原样
export function shownValue(d: SettingDef, value: unknown, options: readonly DropOption[]): string {
  const text = String(value ?? '');
  return d.type === 'provider' && !options.some(o => o.value === text) ? '' : text;
}

// 改组件 id 的一项设置并保存
export function setConfig(id: string, key: string, value: unknown): void {
  void fox.compSet({ kind: 'configs', id, values: { [key]: value } });
}
