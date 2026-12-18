// VR 运行时通道里各 ubyte 字段的取值(xr-protocol.fbs 里的 kind、space、place_kind 等)，和 SDK 里的字符串之间的换算。

import type { XrDevice, XrEvent, XrHand, XrSession, XrSpace } from '@konkon-lab/foxpanel-sdk';

export const SPACES: readonly XrSpace[] = ['standing', 'raw', 'anchored'];
export const DEVICES: readonly XrDevice[] = ['head', 'left', 'right'];
export const HANDS: readonly XrHand[] = ['left', 'right'];
export const SESSIONS: readonly XrSession[] = ['off', 'tracking'];

// 数组里的序号；不在里面时为 -1
export const codeOf = <T>(list: readonly T[], value: T): number => list.indexOf(value);
// 序号对应的值；越界时为 null
export const valueOf = <T>(list: readonly T[], code: number): T | null => list[code] ?? null;

// Event.kind：前面几种是 XrEvent，后面是一次性指令的结果
export const EVENT_KINDS: readonly XrEvent['kind'][] = ['connected', 'disconnected', 'universe', 'standingReset', 'roomSetup', 'overflow'];
export const RESULT_HIT = 100;       // hit 的结果：found、u、v、point
export const RESULT_ROOM = 101;      // room 的结果：found、room
export const RESULT_COMMIT = 102;    // commit 的结果：found = 写进去了
export const RESULT_EYE = 103;       // eye 的结果：found、eye(图像所在的共享内存段和它的参数)

// EyeInfo.order：像素四个通道在内存里的次序
export type PixelOrder = 'rgba' | 'bgra';
export const ORDERS: readonly PixelOrder[] = ['rgba', 'bgra'];
export const ORDER_UNKNOWN = 255;    // 不认识的次序(解码成 null)

// Layer.source_kind
export const SOURCE_PANEL = 0;
export const SOURCE_CANVAS = 1;
export const SOURCE_IMAGE = 2;

// Layer.place_kind：0 = 还没放；1 = 空间里的绝对位置(place_target 是 SPACES 里的序号)；2 = 相对设备(place_target 是 DEVICES 里的序号)
export const PLACE_NONE = 0;
export const PLACE_SPACE = 1;
export const PLACE_DEVICE = 2;

// Command.kind
export const CMD_IMAGE = 0;          // name、width、height、pixels
export const CMD_PULSE = 1;          // hand、name(振动动作)、seconds、strength
export const CMD_HIT = 2;            // request、name(悬浮层的键)、source、dir、space
export const CMD_BINDINGS = 3;       // name(动作集)
export const CMD_ROOM = 4;           // request
export const CMD_PREVIEW = 5;        // room
export const CMD_COMMIT = 6;         // request
export const CMD_REVERT = 7;
export const CMD_EYE = 8;            // request、eye、box、space
