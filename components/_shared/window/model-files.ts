// 「模型文件」一节(ModelFiles.vue)的数据、文案和字节数的写法。用它的组件要注册 messages。
import { defineMessages } from '@konkon-lab/foxpanel-window';
import { typedT } from './i18n.ts';

// 一组一起下载的模型文件
export interface ModelPack {
  id: string;
  title: string;
  desc: string;       // 什么时候用到
  total: number;      // 全部文件的字节数
  have: number;       // 已下载的字节数
  ready: boolean;     // 已全部下载
  removable: boolean; // 磁盘上存在仅属于本组的文件，提供「删除」
}

// 字节数 → 几 GB(和资源管理器一样按 1024 算)
export const gb = (bytes: number, digits = 2): string => `${(bytes / 1024 ** 3).toFixed(digits)} GB`;

export const messages = defineMessages({
  'mf.title': '模型文件',
  'mf.rest': '需下载 {size}',
  'mf.progress': '已下载 {percent}%，{have} / {total}',
  'mf.ready': '已下载',
  'mf.download': '下载',
  'mf.cancel': '取消',
  'mf.remove': '删除',
  'mf.removeTitle': '删除「{name}」',
  'mf.removeBody': '删除后需重新下载才能使用',
  'mf.diskFull': '磁盘空间不足：剩余 {free}，需要 {need}',
  'mf.failed': '下载失败，已下载的部分会保留。请检查网络后重试，详情见日志',
}, {
  'zh-Hant': {
    'mf.title': '模型檔案',
    'mf.rest': '需下載 {size}',
    'mf.progress': '已下載 {percent}%，{have} / {total}',
    'mf.ready': '已下載',
    'mf.download': '下載',
    'mf.cancel': '取消',
    'mf.remove': '刪除',
    'mf.removeTitle': '刪除「{name}」',
    'mf.removeBody': '刪除後需重新下載才能使用',
    'mf.diskFull': '磁碟空間不足：剩餘 {free}，需要 {need}',
    'mf.failed': '下載失敗，已下載的部分會保留。請檢查網路後重試，詳情見日誌',
  },
  ja: {
    'mf.title': 'モデルファイル',
    'mf.rest': '{size} のダウンロードが必要です',
    'mf.progress': '{percent}% 完了、{have} / {total}',
    'mf.ready': 'ダウンロード済み',
    'mf.download': 'ダウンロード',
    'mf.cancel': 'キャンセル',
    'mf.remove': '削除',
    'mf.removeTitle': '「{name}」を削除',
    'mf.removeBody': '削除後に再び使用するには、改めてダウンロードが必要です',
    'mf.diskFull': 'ディスクの空き容量が不足しています。残り {free}、必要 {need}',
    'mf.failed': 'ダウンロードに失敗しました。取得済みの部分は残ります。ネットワークを確認してやり直してください。詳細はログを参照してください',
  },
  en: {
    'mf.title': 'Model files',
    'mf.rest': '{size} to download',
    'mf.progress': '{percent}% downloaded, {have} of {total}',
    'mf.ready': 'Downloaded',
    'mf.download': 'Download',
    'mf.cancel': 'Cancel',
    'mf.remove': 'Delete',
    'mf.removeTitle': 'Delete “{name}”',
    'mf.removeBody': 'Using it again will need another download',
    'mf.diskFull': 'Not enough disk space: {free} free, {need} needed',
    'mf.failed': 'The download failed; what was downloaded is kept. Check the network and try again. Details are in the log',
  },
  ko: {
    'mf.title': '모델 파일',
    'mf.rest': '{size} 내려받아야 함',
    'mf.progress': '{percent}% 내려받음, {have} / {total}',
    'mf.ready': '내려받음',
    'mf.download': '내려받기',
    'mf.cancel': '취소',
    'mf.remove': '삭제',
    'mf.removeTitle': '「{name}」 삭제',
    'mf.removeBody': '삭제한 뒤 다시 사용하려면 새로 내려받아야 합니다',
    'mf.diskFull': '디스크 공간이 부족합니다. 남은 공간 {free}, 필요한 공간 {need}',
    'mf.failed': '내려받지 못했습니다. 받은 부분은 남아 있습니다. 네트워크를 확인하고 다시 시도하세요. 자세한 내용은 로그에 있습니다',
  },
});

export const t = typedT(messages);
