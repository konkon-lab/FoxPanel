<!-- 分组页：标题行(停用分组、重命名、移除分组、新建子分组、新建分组、安装组件)；分组设置(名字、默认折叠)；
     成员列表(组件、组合包和分组交错，拖动排序；组件带开关，分组占一行、点名字打开它的分组页)。停用和保护名单按各级分组里的全部组件算。
     「加载失败」页面列出清单有误的文件夹 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NInput, NSwitch } from 'naive-ui';
import { Folder, FolderPlus, FolderTree, GripVertical, Pencil, Square, Trash2 } from '@lucide/vue';
import { fox, store } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import { BROKEN_KEY, canNest, dropOn, findGroup, newGroup, packName, packTitle, removeGroup, renameGroup, setDefaultFolded } from './comp-tree.ts';
import type { HeadAction } from './head-action.ts';
import { patch, run } from './ops.ts';
import { itemKey, type PackNode } from './pack-tree.ts';
import { openGroup, select } from './selection.ts';
import FoldCaret from './FoldCaret.vue';
import MemberRow from './MemberRow.vue';
import PaneView from './PaneView.vue';
import AskDialog from '../../_shared/window/AskDialog.vue';
import DetailRow from '../../_shared/window/DetailRow.vue';
import DetailSection from '../../_shared/window/DetailSection.vue';
import Notice from '../../_shared/window/Notice.vue';
import { packKey } from '../../_shared/window/packs.ts';
import { hasProtected } from '../../_shared/window/protect.ts';

const props = defineProps<{ groupKey: string }>();

// 「加载失败」页面不对应分组；分组刚被移除时 node 亦为空
const broken = computed(() => props.groupKey === BROKEN_KEY);
const node = computed(() => findGroup(props.groupKey));
const title = computed(() => t('cp.groupTitle', { name: broken.value ? t('cp.group.broken') : node.value?.title ?? '' }));

// 可在此停用的成员(含各级分组里的)：已启用且非单选类别
const running = computed(() => (node.value?.all ?? []).filter(r => r.on && r.single === undefined));
async function disableAll(): Promise<void> {
  for (const r of running.value) await patch({ kind: 'on', id: r.id, on: false });
}
// 新建分组并打开它的分组页：inside 为真时建在此分组里，否则建在顶层
async function addGroup(inside: boolean): Promise<void> {
  const key = await newGroup(inside ? props.groupKey : undefined);
  if (key) select(key);
}

// 分组里(含各级分组里)有保护名单里的组件时不能停用、不能删
const locked = computed(() => hasProtected(node.value?.all ?? []));
const renaming = ref(false);
const removing = ref(false);
const actions = computed<HeadAction[]>(() => [
  { title: t('cp.disableGroup'), icon: Square, disabled: locked.value || !running.value.length, run: () => void disableAll() },
  { title: t('cp.rename'), icon: Pencil, disabled: !node.value, run: () => { renaming.value = true; } },
  { title: t('cp.removeGroup'), icon: Trash2, disabled: !node.value || locked.value, run: () => { removing.value = true; } },
  { title: t('cp.newSubgroup'), icon: FolderTree, disabled: !node.value || !canNest(node.value), run: () => void addGroup(true) },
  { title: t('cp.newGroup'), icon: FolderPlus, run: () => void addGroup(false) },
]);
function remove(): void {
  if (!node.value) return;
  removeGroup(node.value.group.id);
  select(null);
}

// 直接在此分组里的分组数
const inner = computed(() => (node.value?.items ?? []).filter(it => it.kind === 'group').length);
// 移除确认框的正文：直接在此分组里的组件和分组移到哪里；分组是空的时只有问句
const removal = computed(() => {
  const g = node.value;
  if (!g) return '';
  const ask = t('cp.removeConfirm', { name: g.group.name });
  const n = g.rows.length;
  const m = inner.value;
  if (!n && !m) return ask;
  const parent = g.parent === null ? undefined : findGroup(g.parent);
  const to = parent ? t('cp.removeToGroup', { name: parent.title }) : t('cp.removeToTop');
  return ask + t(n && m ? 'cp.removeMovesBoth' : n ? 'cp.removeMovesRows' : 'cp.removeMovesGroups', { n, m, to });
});

// 名称输入框的文本：与分组名称同步，失去焦点或按回车时保存；清空或未修改时恢复分组名称
const name = ref('');
watch([() => props.groupKey, () => node.value?.group.name], ([, saved]) => { name.value = saved ?? ''; }, { immediate: true });
function saveName(): void {
  const g = node.value?.group;
  if (!g) return;
  const typed = name.value.trim();
  if (typed && typed !== g.name) renameGroup(g.id, typed);
  else name.value = g.name;
}

// 当前拖动项的 key(组件 id、组合包的领头组件或分组的 key)；放置到 target 这一项上时调整顺序(组合包和分组整体移动)
const dragging = ref<string | null>(null);
function drop(target: string): void {
  const key = dragging.value;
  dragging.value = null;
  if (key && key !== target) dropOn(key, target, props.groupKey);
}

// 列表里收起着的组合包(包的标识 → 是否收起，不保存)
const closed = ref<Record<string, boolean>>({});
// 组合包标题行的标签：有主组件时显示子组件数，否则显示全部组件数
const tagOf = (p: PackNode): string => t(p.main ? 'cp.pack.tagChildren' : 'cp.pack.tagMembers', { n: p.rows.length });

// 移除加载失败的文件夹；失败时错误显示在右栏上方
const removeBroken = (folder: string): void => void run(fox.compRemoveBroken(folder));
</script>

<template>
  <pane-view :title="title" :actions="actions">
    <template v-if="broken">
      <notice v-for="b in store.comps.broken" :key="b.folder" tone="error">
        <span class="grow"><b>{{ b.name }}</b> · {{ t('cp.brokenDesc') }}{{ b.errors.join('；') }}</span>
        <button type="button" class="link" @click="removeBroken(b.folder)">{{ b.dev ? t('comp.removeDev') : t('comp.uninstall') }}</button>
      </notice>
    </template>
    <template v-else-if="node">
      <detail-section :title="t('cp.groupSettings')" legend="GROUP" tight>
        <detail-row :title="t('cp.groupName')" :desc="t('cp.groupNameDesc')">
          <n-input
            v-model:value="name" class="name" :aria-label="t('cp.groupName')"
            @blur="saveName" @keydown.enter="saveName"
          />
        </detail-row>
        <detail-row :title="t('cp.groupFold')" :desc="t('cp.groupFoldDesc')">
          <n-switch :value="node.defaultFolded" :aria-label="t('cp.groupFold')" @update:value="(v: boolean) => setDefaultFolded(groupKey, v)" />
        </detail-row>
      </detail-section>

      <detail-section :title="t('cp.groupMembers')" :legend="node.rows.length + inner" tight>
        <template #body>
          <p class="meta">{{ t('cp.groupMembersDesc') }}</p>
          <div v-if="node.items.length" class="list">
            <template v-for="it in node.items" :key="itemKey(it)">
              <member-row
                v-if="it.kind === 'row'" :row="it.row" :class="{ drag: dragging === it.row.id }" draggable="true"
                @dragstart="dragging = it.row.id" @dragend="dragging = null" @dragover.prevent @drop.prevent="drop(it.row.id)"
              >
                <template #lead><grip-vertical class="grip" :size="16" :aria-label="t('cp.dragHint')" /></template>
              </member-row>
              <member-row
                v-else-if="it.kind === 'group'" :title="it.group.title" :tag="t('cp.groupTag', { n: it.group.all.length })"
                :class="{ drag: dragging === it.group.key }" draggable="true"
                @dragstart="dragging = it.group.key" @dragend="dragging = null" @dragover.prevent @drop.prevent="drop(it.group.key)"
                @open="openGroup(it.group.key)"
              >
                <template #lead>
                  <grip-vertical class="grip" :size="16" :aria-label="t('cp.dragHint')" />
                  <folder class="folder" :size="16" aria-hidden="true" />
                </template>
              </member-row>
              <div v-else class="pack" :class="{ drag: dragging === itemKey(it) }" @dragover.prevent @drop.prevent="drop(itemKey(it))">
                <member-row
                  :row="it.pack.main ?? undefined" :title="packName(it.pack.info)" :sub="it.pack.info.name" :tag="tagOf(it.pack)" draggable="true"
                  @dragstart="dragging = itemKey(it)" @dragend="dragging = null" @open="openGroup(packKey(it.pack.info.name))"
                >
                  <template #lead>
                    <grip-vertical class="grip" :size="16" :aria-label="t('cp.dragHint')" />
                    <fold-caret
                      class="fold" :open="!closed[it.pack.info.name]" :name="packTitle(it.pack)"
                      :aria-expanded="!closed[it.pack.info.name]" @click="closed[it.pack.info.name] = !closed[it.pack.info.name]"
                    />
                  </template>
                </member-row>
                <template v-if="!closed[it.pack.info.name]">
                  <member-row v-for="r in it.pack.rows" :key="r.id" :row="r" child draggable="false" />
                </template>
              </div>
            </template>
          </div>
          <p v-else class="meta empty">{{ t('cp.groupEmpty') }}</p>
        </template>
      </detail-section>
    </template>

    <template #dialogs>
      <ask-dialog v-if="node" v-model:show="renaming" :title="t('cp.rename')" :input="node.group.name" :ok="t('cp.apply')" @ok="(v: string) => renameGroup(node!.group.id, v)" />
      <ask-dialog v-if="node" v-model:show="removing" :title="t('cp.removeGroup')" :body="removal" :foot="t('cp.removeKeeps')" :ok="t('cp.removeGroup')" danger @ok="remove" />
    </template>
  </pane-view>
</template>

<style scoped>
.grow {
  flex: 1;
}
.name {
  width: 240px;
}
.list {
  margin-top: 12px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
}
.drag {
  opacity: 0.5;
}
.grip {
  margin-left: -8px;
  color: #a3a7ae;
  cursor: grab;
  flex: none;
}
.fold {
  margin: 0 -6px;
}
.folder {
  flex: none;
  color: var(--text-secondary);
}
.empty {
  margin-top: 12px;
}
</style>
