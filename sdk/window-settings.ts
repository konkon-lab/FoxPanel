// 设置页的约定：主窗口的服务 settings，由预装的设置页组件提供，要 inject。节和配置项在不在设置页改。

import type { Text } from '../src/shared/public/base.ts';
import type { SettingDef } from '../src/shared/public/manifest.ts';

export interface SettingsSection {
  id: string;
  title: Text;
  order: number;
}
export interface WindowSettingsService {
  readonly sections: { readonly general: SettingsSection; readonly look: SettingsSection; readonly about: SettingsSection };
  edits(owner: string, def: SettingDef): boolean;   // 这个配置项登记到了设置页并在那里改
}

declare module '../src/shared/public/window.ts' {
  interface WindowServices {
    settings: WindowSettingsService;   // 要 inject
  }
}
