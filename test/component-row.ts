// 组件列表里的一行(ComponentRow)：主窗口各页的测试用，字段齐全，more 覆盖其中几项。

import type { ComponentRow } from '../src/shared/public/components.ts';

// 在用的服务组件；没写 sections 时全部设置项归在一节里
export const componentRow = (id: string, more: Partial<ComponentRow> = {}): ComponentRow => ({
  id, form: 'service', name: id, version: '1.0.0', author: 'x', license: 'MIT', folder: id, active: true, on: true, code: false, dev: false,
  settings: [], sections: [{ keys: (more.settings ?? []).map(d => d.key) }], config: {}, secrets: {}, secretHints: {}, contributes: {},
  provides: [], slots: [], requires: [], mismatches: [], picks: [], ...more,
});

// 提供的一个服务：serving 是否由这一行提供着，rivals 在用的别的提供者有几个
export const offer = (name: string, serving = true, rivals = 0): ComponentRow['provides'][number] => ({ name, serving, rivals });
