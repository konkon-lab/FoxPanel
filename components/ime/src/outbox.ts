// 键盘的输出：把输入框的文字发给各发送目标(发送)；自动送出和 PIN 仅发送给接收实时内容(live)的发送目标；
// 发送前交给生效的翻译；打字时让能显示的发送目标显示「正在输入」。

import type { KeyboardSettings, MainContext, OutputPayload } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';

// 最后一次输入后清除「正在输入」的延迟(毫秒)
const TYPING_OFF_MS = 6000;
// 自动送出：文字停止变化多久后送出(毫秒)
const AUTO_SEND_MS = 1500;
// PIN：每隔多久重发一次输入框的文字(毫秒)
const PIN_REFRESH_MS = 2000;

export interface OutboxDeps {
  settings(): KeyboardSettings;
  text(): string;                                 // 输入框当前的文字
  output(p: OutputPayload, live: boolean): void;  // 发送给各发送目标，不等待结果；live = 仅发送给接收实时内容的目标
  hasLive(): boolean;                             // 存在接收实时内容的发送目标
  hasTyping(): boolean;                           // 有能显示「正在输入」的发送目标
  typing(on: boolean): void;
  translate(text: string): Promise<string>;       // 交给生效的翻译，没有时原样返回；失败时抛出异常
  log: MainContext['log'];
}

export class Outbox {
  private readonly deps: OutboxDeps;
  private typing = false;                     // 「正在输入」正在显示
  private typingTimer: NodeJS.Timeout | undefined;
  private autoTimer: NodeJS.Timeout | undefined;
  private pinTimer: NodeJS.Timeout | undefined;
  private sending = Promise.resolve();       // 上一次手动发送完成后才交付下一句
  private untranslated: string | null = null; // 实时内容中翻译失败的文字：重发时使用原文；输入框的文字变化或手动发送后为 null
  private lastAutoSent: string | null = null; // 上次自动送出的文字：内容相同时不重复送出；输入框清空后为 null
  private readonly publishing = new Map<string, { auto: boolean }>();   // 等待翻译的实时内容：文字 → 其中是否含自动送出

  constructor(deps: OutboxDeps) {
    this.deps = deps;
    this.updatePin();
  }

  stop(): void {
    clearTimeout(this.typingTimer);
    clearTimeout(this.autoTimer);
    clearInterval(this.pinTimer);
  }

  // 可以显示「正在输入」：开了提示且有发送目标能显示
  private get canShowTyping(): boolean {
    return this.deps.settings().showTyping && this.deps.hasTyping();
  }

  // 显示或取消「正在输入」；显示后一段时间无输入时取消
  private showTyping(on: boolean): void {
    clearTimeout(this.typingTimer);
    this.typing = on;
    this.deps.typing(on);
    if (on) this.typingTimer = setTimeout(() => this.showTyping(false), TYPING_OFF_MS);
  }

  // 有输入：显示「正在输入」，每次输入均重新通知
  typed(): void {
    if (this.canShowTyping) this.showTyping(true);
  }

  // 输入框做了编辑(或自动送出的开关变了)：自动送出重新计时，文字停止变化后送出一次；与上次自动送出的内容相同时不送出
  textChanged(): void {
    clearTimeout(this.autoTimer);
    this.autoTimer = undefined;
    if (this.deps.text() !== this.untranslated) this.untranslated = null;
    if (!this.deps.text()) {
      this.lastAutoSent = null;
      return;
    }
    if (!this.autoSends) return;
    this.autoTimer = setTimeout(() => {
      const text = this.deps.text();
      if (this.autoSends && text !== this.lastAutoSent) void this.publish(text, true);
    }, AUTO_SEND_MS);
  }

  // 设置已修改，patch = 修改的各项：正在显示的「正在输入」已不允许显示时取消
  settingsChanged(patch: Partial<KeyboardSettings>): void {
    if (this.typing && !this.canShowTyping) this.showTyping(false);
    if (patch.autoSend !== undefined) this.textChanged();
    if (patch.pinMessage !== undefined) this.updatePin();
  }

  // 手动发送：各句并行翻译，按发送顺序交给各目标。失败时使用原文，空文字用于清空显示
  send(raw: string): void {
    this.untranslated = null;
    const text = raw.trim();
    this.sending = Promise.all([this.sending, this.translated(text)]).then(([, spoken]) => {
      this.deps.output({ text, spoken: spoken ?? text, notify: true }, false);
    }).catch((e: unknown) => this.deps.log(`send failed: ${errorText(e)}`, 'warn'));
  }

  // 已启用自动送出且存在接收实时内容的发送目标
  private get autoSends(): boolean {
    return this.deps.settings().autoSend && this.deps.hasLive();
  }

  // 译文；空文字不翻译。失败时记录警告并返回 null
  private async translated(text: string): Promise<string | null> {
    if (!text) return text;
    try {
      return await this.deps.translate(text);
    } catch (e) {
      this.deps.log(`translate failed: ${errorText(e)}`, 'warn');
      return null;
    }
  }

  // 实时内容：auto = 自动送出(带提示音)，否则是 PIN；翻译返回时若输入框内容已变化则不发送。
  // 同一段文字正在等待翻译时并入等待中的那一次，翻译和发送均只有一次，其中含自动送出时带提示音。
  // 翻译失败时使用原文，之后重发同一段文字时直接使用原文
  private async publish(raw: string, auto: boolean): Promise<void> {
    const waiting = this.publishing.get(raw);
    if (waiting) {
      waiting.auto ||= auto;
      return;
    }
    const mine = { auto };
    this.publishing.set(raw, mine);
    const text = raw.trim();
    const spoken = raw === this.untranslated ? null : await this.translated(text);
    this.publishing.delete(raw);
    if (this.deps.text() !== raw) return;
    if (spoken === null) this.untranslated = raw;
    if (mine.auto) this.lastAutoSent = raw;
    this.deps.output({ text, spoken: spoken ?? text, notify: mine.auto }, true);
  }

  // PIN：启用时立即显示一次，之后定时重发；输入框为空或无接收实时内容的发送目标时不发送
  private updatePin(): void {
    clearInterval(this.pinTimer);
    this.pinTimer = undefined;
    if (!this.deps.settings().pinMessage) return;
    const refresh = (): void => {
      const text = this.deps.text();
      if (text.trim() && this.deps.hasLive()) void this.publish(text, false);
    };
    refresh();
    this.pinTimer = setInterval(refresh, PIN_REFRESH_MS);
  }
}
