// 截图翻译的结果面板：本次截图的进度，识别出的各段原文和译文；清空，和面板附着在左手还是留在空间里的切换。
// 状态是主进程部分经 ctx.state 发布的(收窄失败或为 null 时保留上一份)；清空经总线交给它，附着在哪经远程服务 panels 交给显示方。

import { watchEffect } from 'vue';
import type { PageContext, Text } from '@konkon-lab/foxpanel-sdk';
import { keptState } from '../../_shared/window/remote-state.ts';
import { OP, type Op } from './channels.ts';
import { readState, type Item, type Shared } from './state.ts';

const T = {
  title: { 'zh-Hans': '截图翻译', 'zh-Hant': '截圖翻譯', ja: 'スクリーンショット翻訳', en: 'Screenshot translation', ko: '스크린샷 번역' },
  hide: { 'zh-Hans': '收起', 'zh-Hant': '收起', ja: '閉じる', en: 'Hide', ko: '닫기' },
  clear: { 'zh-Hans': '清空', 'zh-Hant': '清空', ja: 'クリア', en: 'Clear', ko: '지우기' },
  toHand: { 'zh-Hans': '附着到左手', 'zh-Hant': '附著到左手', ja: '左手に付ける', en: 'Attach to left hand', ko: '왼손에 붙이기' },
  toWorld: { 'zh-Hans': '留在空间中', 'zh-Hant': '留在空間中', ja: '空間に置く', en: 'Keep in space', ko: '공간에 두기' },
  waiting: { 'zh-Hans': '正在等待组件响应', 'zh-Hant': '正在等待元件回應', ja: '本体の応答を待っています', en: 'Waiting for the component', ko: '컴포넌트의 응답을 기다리는 중' },
  offline: { 'zh-Hans': '未连接 SteamVR', 'zh-Hant': '未連接 SteamVR', ja: 'SteamVR に未接続', en: 'SteamVR not connected', ko: 'SteamVR 연결 안 됨' },
  idle: { 'zh-Hans': '双手按住握把取景，按扳机截图', 'zh-Hant': '雙手按住握把取景，按扳機截圖', ja: '両手のグリップを握って範囲を囲み、トリガーで取り込みます', en: 'Hold both grips to frame, pull the trigger to capture', ko: '양손 그립을 쥐어 범위를 정하고 트리거로 캡처합니다' },
  grabbing: { 'zh-Hans': '正在截图', 'zh-Hant': '正在截圖', ja: '取り込み中', en: 'Capturing', ko: '캡처 중' },
  reading: { 'zh-Hans': '正在识别文字', 'zh-Hant': '正在辨識文字', ja: '文字を認識中', en: 'Recognizing text', ko: '글자 인식 중' },
  translating: { 'zh-Hans': '正在翻译', 'zh-Hant': '正在翻譯', ja: '翻訳中', en: 'Translating', ko: '번역 중' },
  done: { 'zh-Hans': '翻译完成', 'zh-Hant': '翻譯完成', ja: '翻訳が完了しました', en: 'Translation finished', ko: '번역 완료' },
  original: { 'zh-Hans': '当前显示原文', 'zh-Hant': '目前顯示原文', ja: '原文を表示中', en: 'Showing the original text', ko: '원문 표시 중' },
  empty: { 'zh-Hans': '未识别到文字', 'zh-Hant': '未辨識到文字', ja: '文字が見つかりませんでした', en: 'No text was found', ko: '글자를 찾지 못했습니다' },
  view: { 'zh-Hans': '截图范围不在视野内', 'zh-Hant': '截圖範圍不在視野內', ja: '取り込む範囲が視界の外にあります', en: 'The frame is outside the view', ko: '캡처 범위가 시야 밖에 있습니다' },
  image: { 'zh-Hans': '未取得画面，请稍后重试', 'zh-Hant': '未取得畫面，請稍後重試', ja: '映像を取得できませんでした。しばらくしてからやり直してください', en: 'The image could not be captured. Try again in a moment', ko: '화면을 가져오지 못했습니다. 잠시 후 다시 시도하세요' },
  ocr: { 'zh-Hans': '文字识别失败。请确认模型已下载；已开启「显卡加速」时可关闭后重试。原因见运行日志', 'zh-Hant': '文字辨識失敗。請確認模型已下載；已開啟「顯示卡加速」時可關閉後重試。原因見執行日誌', ja: '文字を認識できませんでした。モデルがダウンロード済みか確認してください。「GPU を使用」がオンの場合は、オフにしてやり直してください。原因は実行ログに記録されています', en: 'Text recognition failed. Check that the model is downloaded, or turn off GPU acceleration and try again. See Logs for the reason', ko: '글자를 인식하지 못했습니다. 모델을 내려받았는지 확인하세요. 「GPU 가속」을 켰다면 끄고 다시 시도하세요. 원인은 실행 로그에 있습니다' },
  show: { 'zh-Hans': '无法显示结果，请重新截图', 'zh-Hant': '無法顯示結果，請重新截圖', ja: '結果を表示できませんでした。もう一度取り込んでください', en: 'The result could not be shown. Capture again', ko: '결과를 표시하지 못했습니다. 다시 캡처하세요' },
  skipped: { 'zh-Hans': '无需翻译', 'zh-Hant': '無需翻譯', ja: '翻訳不要', en: 'No translation needed', ko: '번역 불필요' },
  long: { 'zh-Hans': '文字过长，未翻译', 'zh-Hant': '文字過長，未翻譯', ja: '長すぎるため翻訳していません', en: 'Too long, not translated', ko: '너무 길어 번역하지 않았습니다' },
  unselected: { 'zh-Hans': '未选用翻译服务，请在「截图翻译」的设置中选择', 'zh-Hant': '未選用翻譯服務，請在「截圖翻譯」的設定中選擇', ja: '翻訳サービスが選択されていません。「スクリーンショット翻訳」の設定で選択してください', en: 'No translation provider is chosen. Choose one in the Screenshot translation settings', ko: '번역 서비스가 선택되지 않았습니다. 「스크린샷 번역」 설정에서 선택하세요' },
  stopped: { 'zh-Hans': '所选的翻译服务未运行，请在主窗口的「组件」页确认其已启用', 'zh-Hant': '所選的翻譯服務未執行，請在主視窗的「元件」頁確認其已啟用', ja: '選択した翻訳サービスが動作していません。メインウィンドウの「コンポーネント」ページで有効になっているか確認してください', en: 'The chosen translation provider is not running. Check that it is turned on in the Components page of the main window', ko: '선택한 번역 서비스가 실행 중이 아닙니다. 메인 창의 「컴포넌트」 페이지에서 켜져 있는지 확인하세요' },
  error: { 'zh-Hans': '翻译失败：{detail}', 'zh-Hant': '翻譯失敗：{detail}', ja: '翻訳に失敗しました：{detail}', en: 'Translation failed: {detail}', ko: '번역하지 못했습니다: {detail}' },
} satisfies Record<string, Text>;

const CSS = `
.st { position:absolute; inset:0; display:flex; flex-direction:column; gap:10px; padding:14px; box-sizing:border-box; }
.st-head { display:flex; align-items:center; gap:10px; }
.st-title { flex:1; font-size:22px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.st-status { font-size:15px; color:var(--sub); min-height:20px; }
.st-acts { display:flex; gap:var(--gap); }
.st-acts .key { flex:1; height:44px; font-size:15px; display:flex; align-items:center; justify-content:center; }
.st-list { flex:1; min-height:0; overflow-y:auto; display:flex; flex-direction:column; gap:8px; }
.st-item { padding:8px 10px; border-radius:8px; background:var(--accent-soft); }
.st-original { font-size:13px; color:var(--sub); white-space:pre-wrap; overflow-wrap:anywhere; }
.st-result { margin-top:4px; font-size:17px; white-space:pre-wrap; overflow-wrap:anywhere; }
.st-note { margin-top:4px; font-size:14px; color:var(--sub); overflow-wrap:anywhere; }
.st [disabled] { opacity:0.4; }
`;

// 状态行文字：本次截图的进度或失败原因
function statusOf(s: Shared | null): Text | string {
  if (!s) return T.waiting;
  const { phase, fault, items } = s.shot;
  if (phase === 'failed') return T[fault ?? 'image'];
  if (!s.connected) return T.offline;
  if (phase === 'idle') return T.idle;
  if (phase === 'settling' || phase === 'grabbing') return T.grabbing;
  if (phase === 'reading') return T.reading;
  if (phase === 'done') return items.length ? T.done : T.empty;
  return T.translating;
}

export default {
  name: 'yanuo.screen-translate',
  inject: ['i18n'],
  apply(ctx: PageContext): void {
    const kept = keptState(readState, ctx.state);
    ctx.effect(() => kept.stop);
    const state = kept.local;
    const send = (op: Op): void => ctx.bus.send(OP, op);
    const panels = ctx.relay.use('panels');

    ctx.effect(() => ctx.slot.mount(el => {
      const style = document.createElement('style');
      style.textContent = CSS;
      const root = document.createElement('div');
      root.className = 'st card';
      const button = (className: string, click: () => void): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = className;
        b.addEventListener('click', click);
        return b;
      };
      const div = (className: string, text = ''): HTMLDivElement => {
        const d = document.createElement('div');
        d.className = className;
        d.textContent = text;
        return d;
      };

      const head = div('st-head');
      const title = div('st-title');
      const hide = button('icon-btn', () => ctx.panel.hide());
      hide.textContent = '×';
      hide.style.fontSize = '24px';
      head.append(title, hide);

      const status = div('st-status');
      // 本面板当前的附着位置；无显示方时为 null
      const anchor = (): string | null => panels.state?.panels.find(p => p.id === ctx.panel.id)?.anchor ?? null;
      const acts = div('st-acts');
      const move = button('key', () => {
        const at = anchor();
        if (at !== null) panels.tell('set', ctx.panel.id, { anchor: at === 'left' ? 'world' : 'left' });
      });
      const clear = button('key', () => send({ op: 'clear' }));
      acts.append(move, clear);
      const list = div('st-list');
      root.append(head, status, acts, list);
      el.append(style, root);

      // 文案按界面语言，内容按主进程部分发来的状态
      return watchEffect(() => {
        const s = state.value;
        const text = (t: Text): string => ctx.i18n.text(t);
        title.textContent = text(T.title);
        hide.ariaLabel = text(T.hide);
        clear.textContent = text(T.clear);
        clear.disabled = !s || s.shot.phase === 'idle';
        const at = anchor();
        move.textContent = text(at === 'left' ? T.toWorld : T.toHand);
        move.disabled = at === null;
        const line = statusOf(s);
        const items = s?.shot.items ?? [];
        const counted = s?.shot.phase === 'translating' ? ` ${items.filter(i => i.status !== 'pending').length} / ${items.length}` : '';
        const shown = s?.shot.original ? ` · ${text(T.original)}` : '';
        status.textContent = `${text(line)}${counted}${shown}`;
        const note = (item: Item): string => {
          if (item.status === 'skipped') return text(T.skipped);
          if (item.status === 'pending') return '…';
          if (item.fault === 'long' || item.fault === 'unselected' || item.fault === 'stopped') return text(T[item.fault]);
          // detail 为翻译服务返回的错误信息，原样填入
          return text(T.error).replace('{detail}', () => item.detail ?? '');
        };
        list.replaceChildren(...items.map(item => {
          const row = div('st-item');
          row.append(div('st-original', item.original), item.status === 'done' ? div('st-result', item.translated ?? '') : div('st-note', note(item)));
          return row;
        }));
      });
    }));
  },
};
