// 游玩空间组件(独立进程)：经 ctx.xr 用 SteamVR，通过手柄拖动键移动和旋转游玩空间，按键切换高度、还原。
// 移动仅作预览，组件停止或程序退出时还原(启用 keepOnExit 时写入配置)。动作清单在组件文件夹的 vr/actions.json。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';
import { Room, type RoomOptions } from './room.ts';
import { Session } from './session.ts';

const HEIGHT_DEFAULT = 0.5;                           // 高度切换的升高量的默认值(米)

// 组件的设置：height(米)
export function readOptions(raw: unknown): RoomOptions {
  const config = isObject(raw) ? raw : {};
  const height = typeof config['height'] === 'number' && Number.isFinite(config['height']) ? config['height'] : HEIGHT_DEFAULT;
  return { height };
}

export const readKeep = (raw: unknown): boolean => isObject(raw) && raw['keepOnExit'] === true;

// 取用 VR 运行时(要原始空间的姿态)，卸载时按设置还原或保留偏移后放掉
export function mount(ctx: MainContext): void {
  const log: MainContext['log'] = (text, level) => ctx.log(text, level);
  const xr = ctx.xr.acquire({ spaces: ['raw'], frames: true });
  const session = new Session({ log, room: new Room({ log }, readOptions(ctx.config), xr), keep: () => readKeep(ctx.config) }, xr);
  session.start();
  ctx.effect(() => () => session.stop().finally(() => xr.release()));
}

export default {
  name: 'yanuo.playspace',
  apply: (ctx: MainContext): void => mount(ctx),
};
