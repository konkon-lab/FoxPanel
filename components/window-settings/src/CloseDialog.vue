<!-- 关闭询问：点击关闭且关闭方式为「每次询问」时显示；选项为最小化到托盘 / 退出 / 取消；勾选「记住」时更新应用设置的「关闭窗口时」 -->
<script setup lang="ts">
import { ref } from 'vue';
import { NButton, NCheckbox } from 'naive-ui';
import { fox } from '@konkon-lab/foxpanel-window';
import type { CloseAction } from '@konkon-lab/foxpanel-sdk';
import { asking, keepChoice } from './ask.ts';
import { t } from './i18n.ts';
import DialogBox from '../../_shared/window/DialogBox.vue';

const remember = ref(false);

// 选择保存之后才回答宿主：选择「退出」时，保存失败的日志在程序退出之前写入
async function answer(action: CloseAction | null): Promise<void> {
  const kept = remember.value;
  asking.value = false;
  remember.value = false;
  if (action && kept) await keepChoice(action);
  fox.closeAnswer(action);
}
</script>

<template>
  <dialog-box :show="asking" :title="t('tray.closeTitle')" :auto-focus="false" @update:show="(v: boolean) => !v && answer(null)">
    <p>{{ t('tray.closeBody') }}</p>
    <template #actions>
      <div class="row">
        <n-checkbox v-model:checked="remember">{{ t('tray.closeRemember') }}</n-checkbox>
        <span class="fill" />
        <n-button quaternary @click="answer(null)">{{ t('tray.cancel') }}</n-button>
        <n-button @click="answer('quit')">{{ t('tray.quit') }}</n-button>
        <n-button type="primary" @click="answer('tray')">{{ t('tray.minimizeToTray') }}</n-button>
      </div>
    </template>
  </dialog-box>
</template>

<style scoped>
p {
  margin: 0 0 20px;
  color: var(--text-secondary);
}
/* 勾选框和三个按钮始终在同一行，宽度不足时勾选框的文字换行 */
.row {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
}
.fill {
  flex: 1;
}
</style>
