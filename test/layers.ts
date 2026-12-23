// 五层的归属表(docs/architecture.md 的「五层」)，供 test/layers.test.ts 检查清单里的依赖方向。
// 清单里没有层这个字段：每个预装组件在这里登记一次；平台服务层的同层依赖逐条登记在 PLATFORM_EDGES。

// 自上而下的四层；核心不是组件，不在这里
export const LAYER_ORDER = ['feature', 'capability', 'access', 'platform'] as const;
export type Layer = (typeof LAYER_ORDER)[number];

// 一个功能：它自己的组件、它的扩展、它开给扩展实现的服务名(扩展点)
export interface Feature {
  own: readonly string[];
  extensions: readonly string[];
  points: readonly string[];
}

export const FEATURES: Readonly<Record<string, Feature>> = {
  keyboard: {
    own: [
      'yanuo.ime', 'yanuo.keys', 'yanuo.shell-classic', 'yanuo.candidates', 'yanuo.textfield', 'yanuo.layout-d68', 'yanuo.layout-t9',
      'yanuo.side-quick', 'yanuo.side-numpad', 'yanuo.side-symbols', 'yanuo.side-phrases', 'yanuo.button-paste', 'yanuo.button-theme',
      'yanuo.lang-zh', 'yanuo.lang-en', 'yanuo.lang-ja', 'yanuo.lang-ko', 'yanuo.lang-t9', 'yanuo.lang-xiaohe',
    ],
    extensions: ['yanuo.chatbox', 'yanuo.tts', 'yanuo.asr', 'yanuo.mt', 'yanuo.windows-ime', 'yanuo.pad-input'],
    points: ['output', 'dictation', 'translation', 'keyboard-engine'],
  },
  'screen-translate': { own: ['yanuo.screen-translate'], extensions: [], points: [] },
  playspace: { own: ['yanuo.playspace'], extensions: [], points: [] },
};

// 功能层以下各层的组件
export const LOWER: Readonly<Record<Exclude<Layer, 'feature'>, readonly string[]>> = {
  capability: [
    'yanuo.tts-bailian', 'yanuo.asr-bailian', 'yanuo.mt-bailian', 'yanuo.tts-deepseek', 'yanuo.asr-deepseek', 'yanuo.mt-deepseek',
    'yanuo.tts-local', 'yanuo.asr-local', 'yanuo.mt-local',
  ],
  access: ['yanuo.aliyun', 'yanuo.deepseek'],
  platform: [
    'yanuo.steamvr', 'yanuo.osc', 'yanuo.usage', 'yanuo.telemetry',
    'yanuo.window-shell', 'yanuo.window-dashboard', 'yanuo.window-components', 'yanuo.window-market',
    'yanuo.window-packages', 'yanuo.window-deps', 'yanuo.window-logs', 'yanuo.window-settings',
  ],
};

// 平台服务层允许的同层依赖：[使用的组件, 服务名]
export const PLATFORM_EDGES: readonly (readonly [user: string, service: string])[] = [
  ['yanuo.telemetry', 'panels'],
  ['yanuo.telemetry', 'components'],
  ['yanuo.usage', 'components'],
  ['yanuo.usage', 'dashboard'],
  ['yanuo.window-components', 'settings'],
  ['yanuo.window-components', 'market'],
  ['yanuo.window-dashboard', 'components'],
  ['yanuo.window-market', 'components'],
  ['yanuo.window-packages', 'components'],
  ['yanuo.window-deps', 'components'],
  ['yanuo.window-logs', 'components'],
  ['yanuo.window-settings', 'components'],
];

// 一个组件在哪里：功能层的带上所属的功能、是不是扩展
export type Place = { layer: 'feature'; feature: string; extension: boolean } | { layer: Exclude<Layer, 'feature'> };

// 归属表里的全部 id，登记几次就有几个
export const placedIds = (): string[] => [
  ...Object.values(FEATURES).flatMap(f => [...f.own, ...f.extensions]),
  ...Object.values(LOWER).flat(),
];

export function placeOf(id: string): Place | undefined {
  for (const [feature, f] of Object.entries(FEATURES)) {
    if (f.own.includes(id)) return { layer: 'feature', feature, extension: false };
    if (f.extensions.includes(id)) return { layer: 'feature', feature, extension: true };
  }
  for (const layer of ['capability', 'access', 'platform'] as const) {
    if (LOWER[layer].includes(id)) return { layer };
  }
  return undefined;
}

// 一处依赖：user 用到服务 name，由 provider 提供
export interface Edge {
  user: string;
  provider: string;
  name: string;
}

// 这处依赖违反了哪条规则；合规为 null
export function verdict({ user, provider, name }: Edge): string | null {
  const from = placeOf(user);
  const to = placeOf(provider);
  if (!from || !to) return '归属没有登记';
  const down = LAYER_ORDER.indexOf(to.layer) - LAYER_ORDER.indexOf(from.layer);
  if (down > 0) return null;
  if (down < 0) return '往上依赖';
  if (from.layer === 'feature' && to.layer === 'feature') {
    if (from.feature !== to.feature) return '不同的功能之间互不依赖';
    if (!to.extension) return null;
    if (from.extension) return '扩展彼此之间互不依赖';
    return FEATURES[to.feature]?.points.includes(name) === true ? null : '功能只经它开出的扩展点使用扩展';
  }
  if (from.layer !== 'platform') return '这一层的组件互不依赖';
  return PLATFORM_EDGES.some(([id, service]) => id === user && service === name) ? null : '平台服务层的同层依赖没有登记';
}
