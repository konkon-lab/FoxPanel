// 游玩空间组件(独立进程)：自动连接 SteamVR，通过手柄拖动键移动和旋转游玩空间，按键切换高度、还原。
// 移动仅作预览，组件停止或程序退出时还原(启用 keepOnExit 时写入配置)。
// SteamVR 应用清单和动作清单在组件文件夹的 vr/ 里；openvr_api.dll 在程序目录的 vendor/openvr。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { useOpenVrDll } from '../../_shared/openvr/entry.ts';
import { isObject } from '../../_shared/util.ts';
import type { SpaceBackend } from './api.ts';
import { Room, type RoomOptions } from './room.ts';
import { Session } from './session.ts';

export const APP_KEY = 'yanuo.playspace';            // 本组件在 SteamVR 中的应用键(与 vr/manifest.vrmanifest 一致)
const HEIGHT_DEFAULT = 0.5;                           // 高度切换的升高量的默认值(米)

// 组件的设置：height(米)
export function readOptions(raw: unknown): RoomOptions {
  const config = isObject(raw) ? raw : {};
  const height = typeof config['height'] === 'number' && Number.isFinite(config['height']) ? config['height'] : HEIGHT_DEFAULT;
  return { height };
}

export const readKeep = (raw: unknown): boolean => isObject(raw) && raw['keepOnExit'] === true;

export interface MountOptions {
  dir?: string;              // 组件文件夹；未指定时为本文件所在的文件夹
  backend?: SpaceBackend;    // 探测和连接的方式；未指定时使用原生实现
}

export function mount(ctx: MainContext, options: MountOptions = {}): void {
  useOpenVrDll(path.join(ctx.appDir, 'vendor', 'openvr', 'openvr_api.dll'));
  const dir = options.dir ?? path.dirname(fileURLToPath(import.meta.url));
  const log: MainContext['log'] = (text, level) => ctx.log(text, level);
  const session = new Session({
    log,
    room: new Room({ log }, readOptions(ctx.config)),
    appManifest: path.join(dir, 'vr', 'manifest.vrmanifest'),
    appKey: APP_KEY,
    actionManifest: path.join(dir, 'vr', 'actions.json'),
    keep: () => readKeep(ctx.config),
  }, options.backend);
  session.start();
  ctx.effect(() => () => session.stop());
}

export default {
  name: 'yanuo.playspace',
  apply: (ctx: MainContext): void => mount(ctx),
};
