// 仓库里组件的清单和按清单默认值补全的设置：宿主交给组件的 ctx.config 即为这一份叠上保存过的值。
import assert from 'node:assert/strict';
import path from 'node:path';
import { readManifest } from '../src/main/components/package.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import { defaultConfig } from '../src/shared/schema.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

// 组件文件夹的清单；folder 为完整路径，或相对仓库根目录，如 components/osc
export function manifestOf(folder: string): Manifest {
  const r = readManifest(path.resolve(ROOT, folder));
  if (!r.ok) assert.fail(`${folder}：${r.errors.join('；')}`);
  return r.manifest;
}

// 组件的设置：清单的默认值，叠上 over
export const configOf = (folder: string, over: Readonly<Record<string, unknown>> = {}): Record<string, unknown> =>
  ({ ...defaultConfig(manifestOf(folder).settings), ...over });

// 清单里一项下拉的全部可选值
export function optionsOf(folder: string, key: string): string[] {
  const def = manifestOf(folder).settings.find(d => d.key === key);
  assert.ok(def?.type === 'select', `${folder} 的 ${key} 不是下拉`);
  return def.options.map(o => o.value);
}
