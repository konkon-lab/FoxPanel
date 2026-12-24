// 游玩空间组件(独立进程)：经 ctx.xr 用 SteamVR，通过手柄拖动键移动和旋转游玩空间，按键切换高度、还原。
// 移动仅作预览，组件停止或程序退出时还原(启用 keepOnExit 时写入配置)。动作清单在组件文件夹的 vr/actions.json。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { numberSetting, toggleSetting } from '../../_shared/settings.ts';
import { Room } from './room.ts';
import { Session } from './session.ts';

// 取用 VR 运行时(要原始空间的姿态)，卸载时按设置还原或保留偏移后放掉
export function mount(ctx: MainContext): void {
  const log: MainContext['log'] = (text, level) => ctx.log(text, level);
  const height = numberSetting(ctx.config, 'height');
  const keep = toggleSetting(ctx.config, 'keepOnExit');
  const xr = ctx.xr.acquire({ spaces: ['raw'], frames: true });
  const session = new Session({ log, room: new Room({ log }, { height }, xr), keep }, xr);
  session.start();
  ctx.effect(() => () => session.stop().finally(() => xr.release()));
}

export default {
  name: 'yanuo.playspace',
  apply: (ctx: MainContext): void => mount(ctx),
};
