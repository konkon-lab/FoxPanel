// 本组件的 t(仅接受本组件文案的键)；文案在 window.ts 里注册。
import { typedT } from '../../_shared/window/i18n.ts';
import shared from '../../_shared/window/locales.ts';
import { messages as modelFiles } from '../../_shared/window/model-files.ts';
import own from './locales.ts';

export const messages = [own, modelFiles, shared];
export const t = typedT(own);
