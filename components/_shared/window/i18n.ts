// 预装主窗口组件的文案：注册到宿主(ctx.i18n.define)，仅接受已有键的 t，并列名字的连接，组件形式的名字，把一条文案取成各语言的 Text。
import { locale, t as hostT, textOf } from '@konkon-lab/foxpanel-window';
import type { ComponentForm, ComponentRow, ComponentShape, Messages, Text, WindowContext } from '@konkon-lab/foxpanel-sdk';
import shared from './locales.ts';

type Params = Readonly<Record<string, string | number>>;
type KeysOf<M> = M extends Messages<infer K> ? K : never;

// 把几组文案的每种语言都注册到宿主
export function defineAll(ctx: WindowContext, ...bundles: Messages[]): void {
  for (const b of bundles) for (const [lang, messages] of Object.entries(b)) ctx.i18n.define(lang as keyof Messages, messages);
}

// 仅接受这几组文案中的键的 t
export function typedT<B extends Messages[]>(..._bundles: B): (key: KeysOf<B[number]>, params?: Params) => string {
  return (key, params) => hostT(key, params);
}

// 共用代码自己用的 t
export const t = typedT(shared);

// 并列的名字连成一段，分隔符随界面语言
export const listText = (names: readonly string[]): string => names.join(t('comp.comma'));

// 组件形式的固定名称(共用文案中的 comp.form.*；缺少某一形式时类型检查报错)
export const formText = (form: ComponentForm): string => t(`comp.form.${form}`);

// 界面上显示的组件形式的名字：插槽、数据起了名字(label)时是那个名字，按界面语言取；未命名时使用形式的固定名称，部件和数据后附 of
export function formName(c: ComponentShape & { label?: Text }): string {
  if (c.label !== undefined) return textOf(c.label, locale.value);
  const fixed = formText(c.form);
  return (c.form === 'part' || c.form === 'data') && c.of !== undefined ? `${fixed} · ${c.of}` : fixed;
}

// 只知道形式的组件(等确认的安装、市场里的包)的形式的名字：rows(组件列表)里形式和 of 都相同的一行起了名字时用那个名字
export function formNameIn(shape: ComponentShape, rows: readonly ComponentRow[]): string {
  const label = rows.find(r => r.form === shape.form && r.of === shape.of && r.label !== undefined)?.label;
  return formName(label === undefined ? shape : { ...shape, label });
}

// 文案表里的一条在各语言下的文字(页面标题这类要 Text 的地方用)
export function textFrom<K extends string>(bundle: Messages<K>, key: K): Text {
  return Object.fromEntries(Object.entries(bundle).map(([lang, messages]) => [lang, messages[key]]));
}
