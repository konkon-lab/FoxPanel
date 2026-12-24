// SteamVR 组件的设置(清单 config)的收窄。值不合格时抛出，组件加载失败。

import type { DisplayOptions } from '@konkon-lab/foxpanel-sdk';
import { sharedSettings, type DisplaySettings } from '../../_shared/panels/layout.ts';
import { choiceSetting, textSetting, toggleSetting } from '../../_shared/settings.ts';
import type { HitSettings } from './session.ts';

type Config = Readonly<Record<string, unknown>>;

// 抓取延迟的选项(清单的下拉只存文字)和对应的秒数
const GRAB_DELAYS = { '0': 0, '0.15': 0.15, '0.4': 0.4 } as const;

export interface Settings {
  display: DisplaySettings;   // 布局用到的设置，也发布在远程服务 panels 的状态里
  hit: HitSettings;           // 指针落点的算法
  everyFrame: boolean;        // 每个显示帧都把画面提交给 SteamVR；为假时仅在画面变化时提交
  native: boolean;            // 附着的面板由运行时贴在设备上；为假时每帧自行计算位置
  follow: boolean;            // 固定于空间的面板随游玩空间移动
  padPanel: string;           // 手柄输入面板的面板 id；空串 = 不使用手柄输入
}

const readOptions = (config: Config): DisplayOptions => ({
  blockInput: toggleSetting(config, 'blockInput'),
  grabDelay: GRAB_DELAYS[choiceSetting(config, 'grabDelay', ['0', '0.15', '0.4'])],
  stretch: toggleSetting(config, 'stretch'),
  snap: toggleSetting(config, 'snap'),
  recenter: choiceSetting(config, 'recenter', ['never', 'away', 'always']),
});

export const readSettings = (config: Config): Settings => ({
  display: { options: readOptions(config), ...sharedSettings(config) },
  hit: { check: toggleSetting(config, 'hitCheck'), native: choiceSetting(config, 'hitTest', ['js', 'native']) === 'native' },
  everyFrame: choiceSetting(config, 'textureSubmit', ['always', 'changed']) === 'always',
  native: choiceSetting(config, 'attach', ['native', 'js']) === 'native',
  follow: toggleSetting(config, 'followSpace'),
  padPanel: textSetting(config, 'padPanel'),
});
