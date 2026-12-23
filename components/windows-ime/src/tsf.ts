// TSF 输入上下文：在一个屏幕外的窗口里激活一种输入法，按键作为真实按键发送给持有前台的该窗口(keystroke.ts)，
// 输入串和上屏文字从输入法写进文档的结果里读，候选从输入法交出的候选列表里读(输入法不画自己的候选窗)。

import koffi from 'koffi';
import type { CandidateItem } from '@konkon-lab/foxpanel-sdk';
import { apartment, check, ComCallbacks, guid, guidText, instance, method, query, release, type Pointer } from './com.ts';
import { strike, type KeyEvent } from './keystroke.ts';
import type { SystemInput, SystemProfile } from './methods.ts';
import { InputWindow, modifierHeld } from './input-window.ts';
import {
  IEnumTfInputProcessorProfiles, ITfCandidateListUIElement, ITfCompartment, ITfCompartmentMgr, ITfContext, ITfContextOwner, ITfContextOwnerCompositionSink,
  ITfDocumentMgr, ITfInputProcessorProfileMgr, ITfInputProcessorProfiles, ITfKeyTraceEventSink, ITfRange, ITfRangeACP, ITfSource, ITfThreadMgrEx,
  ITfTransitoryExtensionSink, ITfUIElementMgr, ITfUIElementSink,
} from './tsf-slots.ts';

const THREAD = guid('529a9e6b-6587-4f23-ab9e-9c7d683e3c50');
const THREAD_EX = guid('3e90ade3-7594-4cb0-bb58-69628f5f458c');
const KEY_TRACE = guid('1cd4c13b-1c36-4191-a70a-7f3e611f367d');
const PROFILES = guid('33c53a50-f456-4884-b049-85fd643ecfed');
const PROFILE_MANAGER = guid('71c6e74c-0f28-11d8-a82a-00065b84435c');
const INPUT_PROFILES = guid('1f02b6c5-7842-4ee6-8a0b-9a24183a95ca');
const KEYBOARD_TIP = guid('34745c63-b2f0-4784-8b67-5e12c8701a31');
const SOURCE = guid('4ea48a35-60ae-446f-8fd6-e6a8d82459f7');
const UI_MANAGER = guid('ea1ea135-19df-11d7-a6d2-00065b84435c');
const UI_SINK = guid('ea1ea136-19df-11d7-a6d2-00065b84435c');
const CANDIDATES = guid('ea1ea138-19df-11d7-a6d2-00065b84435c');
const COMPARTMENT_MANAGER = guid('7dcf57ac-18ad-438b-824d-979bffb74b7c');
const CONVERSION_MODE = guid('ccf05dd8-4a87-11d7-a6e2-00065b84435c');
const TRANSITORY = guid('8be347f5-c7a0-11d7-b408-00065b84435c');
const TRANSITORY_SINK = guid('a615096f-1c57-4813-8a15-55ee6e5a839c');
const OWNER = guid('aa80e80c-2021-11d2-93e0-0060b067b86e');
const COMPOSITION_SINK = guid('5f20aa40-b57a-4f34-96ab-3576f377cc79');
const RANGE_ACP = guid('057a6296-029b-4154-b79a-0d461d4ea94c');
const FREE_BSTR = koffi.load('oleaut32.dll').func('void SysFreeString(void *value)');
const LOCALE_NAME = koffi.load('kernel32.dll').func('int LCIDToLocaleName(uint32_t locale, void *name, int size, uint32_t flags)');
const E_NOTIMPL = -2147467263;
const PROFILE_BYTES = 88;        // TF_INPUTPROCESSORPROFILE 的大小，Windows x64
const PROFILES_MAX = 512;        // 枚举输入法档案最多读多少个
const LOCALE_CHARS = 85;         // 区域名最多多少个 UTF-16 字符(LOCALE_NAME_MAX_LENGTH)
const READY_WAIT_MS = 150;       // 取得焦点后等待输入法关联此上下文的最长时间(毫秒)

// 输入法当前状态：candidates 为当前页的候选(index 为页内序号)，commit 为上次读取后上屏的文字
export interface InputSnapshot {
  composition: string;
  compositionCaret: number;
  candidates: CandidateItem[];
  commit: string;
}

// 语言标识所属的区域名(如 zh-CN)；系统不认识时是空串
function localeOf(language: number): string {
  const name = Buffer.alloc(LOCALE_CHARS * 2);
  const chars = LOCALE_NAME(language, name, LOCALE_CHARS, 0) as number;
  return chars > 0 ? name.toString('utf16le', 0, (chars - 1) * 2) : '';
}

// 系统中可用的输入法，按系统提供的顺序：用户在 Windows 中启用、且将候选交给程序(不自行绘制候选窗)的键盘输入法。
// 名称采用系统登记的名称；无法获取名称或区域名的予以排除
export function usableInputs(): SystemInput[] {
  const uninit = apartment();
  let manager = 0n;
  let names = 0n;
  let list = 0n;
  try {
    manager = instance(PROFILES, PROFILE_MANAGER);
    names = query(manager, INPUT_PROFILES);
    if (!names) throw new Error('TSF 缺少 COM 接口 ITfInputProcessorProfiles');
    const out = Buffer.alloc(8);
    check(method(manager, ITfInputProcessorProfileMgr.EnumProfiles, ['uint16_t', 'void *'], 0, out), 'ITfInputProcessorProfileMgr::EnumProfiles');
    list = out.readBigUInt64LE();
    const inputs: SystemInput[] = [];
    const item = Buffer.alloc(PROFILE_BYTES);
    const fetched = Buffer.alloc(4);
    for (let i = 0; i < PROFILES_MAX; i++) {
      if (method(list, IEnumTfInputProcessorProfiles.Next, ['uint32_t', 'void *', 'void *'], 1, item, fetched) !== 0 || fetched.readUInt32LE() !== 1) break;
      // dwProfileType 为 TF_PROFILETYPE_INPUTPROCESSOR，catid 是键盘类，dwCaps 有 TF_IPP_CAPS_UIELEMENTENABLED，dwFlags 有 TF_IPP_FLAG_ENABLED
      const usable = item.readUInt32LE(0) === 1 && item.subarray(40, 56).equals(KEYBOARD_TIP)
        && (item.readUInt32LE(64) & 4) !== 0 && (item.readUInt32LE(80) & 2) !== 0;
      if (!usable) continue;
      const language = item.readUInt16LE(4);
      const service = item.subarray(8, 24);
      const profile = item.subarray(24, 40);
      const text = Buffer.alloc(8);
      if (method(names, ITfInputProcessorProfiles.GetLanguageProfileDescription, ['void *', 'uint16_t', 'void *', 'void *'], service, language, profile, text) !== 0) continue;
      const bstr = text.readBigUInt64LE();
      if (!bstr) continue;
      let name = '';
      try { name = koffi.decode.string16(bstr).trim(); } finally { FREE_BSTR(bstr); }
      const locale = localeOf(language);
      if (name && locale) inputs.push({ profile: { language, service: guidText(service), profile: guidText(profile) }, name, locale });
    }
    return inputs;
  } finally {
    release(list);
    release(names);
    release(manager);
    uninit();
  }
}

// 获取 COM 方法的指针输出；其余输出由调用方传入。
function pointer(self: Pointer, slot: number, types: string[], values: unknown[], action: string): Pointer {
  const out = Buffer.alloc(8);
  check(method(self, slot, [...types, 'void *'], ...values, out), action);
  const value = out.readBigUInt64LE();
  if (!value) throw new Error(`${action} 返回了空指针`);
  return value;
}

function rangeText(range: Pointer, cookie: number): string {
  if (!range) return '';
  const cursor = pointer(range, ITfRange.Clone, [], [], 'ITfRange::Clone');
  const size = 1024;
  const text = Buffer.alloc(size * 2);
  const sizeOut = Buffer.alloc(4);
  const chunks: string[] = [];
  try {
    for (let offset = 0; offset < 65536; offset += size) {
      check(method(cursor, ITfRange.GetText, ['uint32_t', 'uint32_t', 'void *', 'uint32_t', 'void *'], cookie, 0, text, size, sizeOut), 'ITfRange::GetText');
      const count = sizeOut.readUInt32LE();
      chunks.push(text.toString('utf16le', 0, count * 2));
      if (count < size) return chunks.join('');
      check(method(cursor, ITfRange.ShiftStart, ['uint32_t', 'int32_t', 'void *', 'void *'], cookie, count, sizeOut, null), 'ITfRange::ShiftStart');
      if (sizeOut.readInt32LE() !== count) throw new Error('TSF 组字范围无法移动');
    }
    throw new Error('TSF 输入文字超出长度限制');
  } finally { release(cursor); }
}

function extent(range: Pointer): number | null {
  const acp = query(range, RANGE_ACP);
  if (!acp) return null;
  const start = Buffer.alloc(4);
  try { return method(acp, ITfRangeACP.GetExtent, ['void *', 'void *'], start, Buffer.alloc(4)) < 0 ? null : start.readInt32LE(); }
  finally { release(acp); }
}

function caret(context: Pointer, range: Pointer, cookie: number, length: number): number {
  const selection = Buffer.alloc(16);
  const fetched = Buffer.alloc(4);
  const got = method(context, ITfContext.GetSelection, ['uint32_t', 'uint32_t', 'uint32_t', 'void *', 'void *'], cookie, 0xffffffff, 1, selection, fetched);
  if (got < 0 || !fetched.readUInt32LE()) return length;
  const selected = selection.readBigUInt64LE();
  if (!selected) return length;
  try {
    const start = extent(range);
    const position = extent(selected);
    return start === null || position === null ? length : Math.max(0, Math.min(length, position - start));
  } finally { release(selected); }
}

// 只读输入法报告的当前页，保留页内序号。
function candidatePage(list: Pointer): CandidateItem[] {
  const value = Buffer.alloc(4);
  const count = method(list, ITfCandidateListUIElement.GetCount, ['void *'], value) < 0 ? 0 : value.readUInt32LE();
  if (!count || method(list, ITfCandidateListUIElement.GetPageIndex, ['void *', 'uint32_t', 'void *'], null, 0, value) < 0) return [];
  const total = value.readUInt32LE();
  let start = 0;
  let end = count;
  if (total) {
    if (total > 4096) return [];
    const pages = Buffer.alloc(total * 4);
    const read = method(list, ITfCandidateListUIElement.GetPageIndex, ['void *', 'uint32_t', 'void *'], pages, total, value);
    if (read < 0 || value.readUInt32LE() !== total) return [];
    if (method(list, ITfCandidateListUIElement.GetCurrentPage, ['void *'], value) < 0 || value.readUInt32LE() >= total) return [];
    const page = value.readUInt32LE();
    start = pages.readUInt32LE(page * 4);
    if (page + 1 < total) end = Math.min(count, pages.readUInt32LE((page + 1) * 4));
  }
  const result: CandidateItem[] = [];
  const out = Buffer.alloc(8);
  for (let i = start; i < Math.min(end, start + 200); i++) {
    out.fill(0);
    if (method(list, ITfCandidateListUIElement.GetString, ['uint32_t', 'void *'], i, out) < 0) continue;
    const string = out.readBigUInt64LE();
    if (!string) continue;
    try {
      const text = koffi.decode.string16(string).trim();
      if (text) result.push({ index: i - start, text });
    } finally { FREE_BSTR(string); }
  }
  return result;
}

export class TsfInput {
  private readonly shutdown: (() => void)[] = [];
  private readonly owner = new ComCallbacks();
  private readonly ui = new ComCallbacks();
  private readonly result = new ComCallbacks();
  private readonly trace = new ComCallbacks();
  private readonly window: InputWindow;
  private readonly thread: Pointer;
  private readonly document: Pointer;
  private readonly mode: Pointer;             // 线程的转换模式(compartment)
  private readonly events: KeyEvent[] = [];   // 已发出按键经过的各处，由 press 在等待时读取并清空
  private readonly language: number;   // 输入法档案：语言标识、文本服务的 CLSID、档案的 GUID
  private readonly service: Buffer;
  private readonly profile: Buffer;
  private readonly profiles: Pointer;
  private uiId: number | null = null;
  private active = false;
  private data: InputSnapshot = this.empty();

  constructor(profile: SystemProfile) {
    const uninit = apartment();
    this.shutdown.push(() => { this.owner.close(); this.ui.close(); this.result.close(); this.trace.close(); });
    this.shutdown.push(uninit);
    try {
      const window = this.window = new InputWindow();
      this.shutdown.push(() => window.close());
      const thread = this.thread = this.keep(instance(THREAD, THREAD_EX));
      this.installUi(thread);
      this.installTrace(thread);
      const client = Buffer.alloc(4);
      check(method(thread, ITfThreadMgrEx.ActivateEx, ['void *', 'uint32_t'], client, 4), 'ITfThreadMgrEx::ActivateEx');
      this.shutdown.push(() => { method(thread, ITfThreadMgrEx.Deactivate, []); });
      const document = this.document = this.keep(pointer(thread, ITfThreadMgrEx.CreateDocumentMgr, [], [], 'ITfThreadMgr::CreateDocumentMgr'));
      this.installDocument(document, client.readUInt32LE());
      const compartments = this.require(thread, COMPARTMENT_MANAGER);
      this.mode = this.keep(pointer(compartments, ITfCompartmentMgr.GetCompartment, ['void *'], [CONVERSION_MODE], 'ITfCompartmentMgr::GetCompartment'));
      this.language = profile.language;
      this.service = guid(profile.service);
      this.profile = guid(profile.profile);
      this.profiles = this.keep(instance(PROFILES, PROFILE_MANAGER));
      this.activateProfile();
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private empty(): InputSnapshot {
    return { composition: '', compositionCaret: 0, candidates: [], commit: '' };
  }

  private keep(ptr: Pointer): Pointer {
    this.shutdown.push(() => release(ptr));
    return ptr;
  }

  private require(self: Pointer, iid: Buffer): Pointer {
    const ptr = query(self, iid);
    if (!ptr) throw new Error(`TSF 缺少 COM 接口 ${iid.toString('hex')}`);
    return this.keep(ptr);
  }

  private advise(source: Pointer, iid: Buffer, sink: Pointer): [Pointer, number] {
    const cookie = Buffer.alloc(4);
    check(method(source, ITfSource.AdviseSink, ['void *', 'void *', 'void *'], iid, sink, cookie), 'ITfSource::AdviseSink');
    return [source, cookie.readUInt32LE()];
  }

  private unadvise([source, cookie]: [Pointer, number]): void {
    method(source, ITfSource.UnadviseSink, ['uint32_t'], cookie);
  }

  private installUi(thread: Pointer): void {
    const manager = this.require(thread, UI_MANAGER);
    const candidates = (id: number): boolean => {
      const out = Buffer.alloc(8);
      if (method(manager, ITfUIElementMgr.GetUIElement, ['uint32_t', 'void *'], id, out) < 0) return false;
      const element = out.readBigUInt64LE();
      if (!element) return false;
      const list = query(element, CANDIDATES);
      try {
        if (!list) return false;
        this.data.candidates = candidatePage(list);
        return true;
      } finally { release(list); release(element); }
    };
    const sink = this.ui.interface(UI_SINK, ITfUIElementSink, {
      BeginUIElement: [['uint32_t', 'void *'], (_self, token, show) => {
        if (candidates(Number(token))) {
          this.uiId = Number(token);
          koffi.encode(show, 'int32_t', 0);
        }
        return 0;
      }],
      UpdateUIElement: [['uint32_t'], (_self, token) => {
        if (this.uiId === Number(token)) candidates(Number(token));
        return 0;
      }],
      EndUIElement: [['uint32_t'], (_self, token) => {
        if (this.uiId === Number(token)) {
          this.uiId = null;
          this.data.candidates = [];
        }
        return 0;
      }],
    });
    const entry = this.advise(this.require(thread, SOURCE), UI_SINK, sink);
    this.shutdown.push(() => this.unadvise(entry));
  }

  // 按键跟踪：这个线程取出一个键时 TSF 在输入法处理之前报一次按下、一次抬起
  private installTrace(thread: Pointer): void {
    const seen = (up: boolean) => (_self: Pointer, key: Pointer): number => {
      this.events.push({ at: 'input', up, key: Number(key) });
      return 0;
    };
    const sink = this.trace.interface(KEY_TRACE, ITfKeyTraceEventSink, {
      OnKeyTraceDown: [['uintptr_t', 'intptr_t'], seen(false)],
      OnKeyTraceUp: [['uintptr_t', 'intptr_t'], seen(true)],
    });
    const entry = this.advise(this.require(thread, SOURCE), KEY_TRACE, sink);
    this.shutdown.push(() => this.unadvise(entry));
  }

  private installDocument(document: Pointer, client: number): void {
    const rect = Buffer.alloc(16);
    rect.writeInt32LE(1, 8);
    rect.writeInt32LE(1, 12);
    const owner = this.owner.interface(OWNER, ITfContextOwner, {
      GetACPFromPoint: [['void *', 'uint32_t', 'void *'], () => E_NOTIMPL],
      GetTextExt: [['int32_t', 'int32_t', 'void *', 'void *'], (_s, _start, _end, out, clipped) => {
        koffi.encode(out, 'uint8_t', rect, rect.length);
        koffi.encode(clipped, 'int32_t', 0);
        return 0;
      }],
      GetScreenExt: [['void *'], (_s, out) => { koffi.encode(out, 'uint8_t', rect, rect.length); return 0; }],
      GetStatus: [['void *'], (_s, out) => { koffi.encode(out, 'uint64_t', 0n); return 0; }],
      GetWnd: [['void *'], (_s, out) => { koffi.encode(out, 'uint64_t', this.window.handle); return 0; }],
      GetAttribute: [['void *', 'void *'], () => E_NOTIMPL],
    });
    this.owner.interface(COMPOSITION_SINK, ITfContextOwnerCompositionSink, {
      OnStartComposition: [['void *', 'void *'], (_s, _view, accepted) => { koffi.encode(accepted, 'int32_t', 1); return 0; }],
      OnUpdateComposition: [['void *', 'void *'], () => 0],
      OnEndComposition: [['void *'], () => 0],
    });
    const out = Buffer.alloc(8);
    const created = method(document, ITfDocumentMgr.CreateContext, ['uint32_t', 'uint32_t', 'void *', 'void *', 'void *'], client, 0, owner, out, Buffer.alloc(4));
    check(created, 'ITfDocumentMgr::CreateContext');
    const context = this.keep(out.readBigUInt64LE());
    check(method(document, ITfDocumentMgr.Push, ['void *'], context), 'ITfDocumentMgr::Push');
    this.shutdown.push(() => { method(document, ITfDocumentMgr.Pop, ['uint32_t'], 1); });
    const result = this.result.interface(TRANSITORY_SINK, ITfTransitoryExtensionSink, {
      OnTransitoryExtensionUpdated: [['void *', 'uint32_t', 'void *', 'void *', 'void *'], (_s, ctx, cookie, committed, composition, consumed) => {
        koffi.encode(consumed, 'int32_t', 0);
        if (committed && composition) {
          const before = Buffer.alloc(4);
          const after = Buffer.alloc(4);
          const compare = ['uint32_t', 'void *', 'int32_t', 'void *'];
          check(method(committed, ITfRange.CompareEnd, compare, cookie, composition, 0, before), 'ITfRange::CompareEnd');
          check(method(committed, ITfRange.CompareStart, compare, cookie, composition, 1, after), 'ITfRange::CompareStart');
          if (before.readInt32LE() > 0 && after.readInt32LE() < 0) return 0;
        }
        this.data.composition = rangeText(composition!, Number(cookie));
        this.data.compositionCaret = composition ? caret(ctx!, composition, Number(cookie), this.data.composition.length) : 0;
        this.data.commit += rangeText(committed!, Number(cookie));
        if (committed) koffi.encode(consumed, 'int32_t', 1);
        return 0;
      }],
    });
    const subscription = this.advise(this.require(document, SOURCE), TRANSITORY_SINK, result);
    this.shutdown.push(() => this.unadvise(subscription));
    const compartments = this.require(document, COMPARTMENT_MANAGER);
    const enabled = this.keep(pointer(compartments, ITfCompartmentMgr.GetCompartment, ['void *'], [TRANSITORY], 'ITfCompartmentMgr::GetCompartment'));
    const variant = Buffer.alloc(24);
    variant.writeUInt16LE(3); // VT_I4
    variant.writeInt32LE(1, 8); // TF_TRANSITORYEXTENSION_FLOATING
    check(method(enabled, ITfCompartment.SetValue, ['uint32_t', 'void *'], client, variant), 'ITfCompartment::SetValue');
    this.shutdown.push(() => { method(compartments, ITfCompartmentMgr.ClearCompartment, ['uint32_t', 'void *'], client, TRANSITORY); });
  }

  private activateProfile(): void {
    const activate = method(this.profiles, ITfInputProcessorProfileMgr.ActivateProfile, ['uint32_t', 'uint16_t', 'void *', 'void *', 'void *', 'uint32_t'],
      1, this.language, this.service, this.profile, null, 0x10000004); // FORPROCESS | DONTCARECURRENTINPUTLANGUAGE
    check(activate, '无法在组件进程中激活 Windows 输入法');
  }

  private get chosenProfile(): boolean {
    const data = Buffer.alloc(PROFILE_BYTES);
    if (method(this.profiles, ITfInputProcessorProfileMgr.GetActiveProfile, ['void *', 'void *'], KEYBOARD_TIP, data) !== 0) return false;
    return data.subarray(8, 24).equals(this.service) && data.subarray(24, 40).equals(this.profile);
  }

  get focused(): boolean { return this.active && this.window.focused; }

  start(): boolean {
    if (this.focused && this.chosenProfile) return true;
    if (!this.chosenProfile) this.activateProfile();
    this.reset();
    if (!this.window.acquire()) {
      this.window.restore();
      return false;
    }
    this.active = true;
    const previous = Buffer.alloc(8);
    check(method(this.thread, ITfThreadMgrEx.AssociateFocus, ['void *', 'void *', 'void *'], this.window.handle, this.document, previous), 'ITfThreadMgr::AssociateFocus');
    release(previous.readBigUInt64LE());
    check(method(this.thread, ITfThreadMgrEx.SetFocus, ['void *'], this.document), 'ITfThreadMgr::SetFocus');
    if (!this.chosenProfile) throw new Error('Windows 未激活所选输入法');
    this.settle();
    return true;
  }

  // 等待输入法关联此上下文：进程外实现的输入法需延迟一段时间才完成关联，关联时将转换模式写入线程，此前到达的按键不被处理。
  // 不写入该值的输入法等待 READY_WAIT_MS 后继续
  private settle(): void {
    const value = Buffer.alloc(24); // VARIANT
    for (const from = performance.now(); performance.now() - from < READY_WAIT_MS; this.window.wait(5)) {
      this.window.pump();
      if (method(this.mode, ITfCompartment.GetValue, ['void *'], value) === 0 && value.readUInt16LE() !== 0) return;
    }
  }

  // 按一个键(虚拟键码)：输入法处理了该键时返回 true。键为真实按键，返回时输入法已处理完毕；无法确定是否送达输入法时抛出
  press(key: number): boolean {
    this.events.length = 0;
    return strike({
      focused: () => this.focused,
      held: modifierHeld,
      send: (code, serial) => this.window.send(code, serial),
      wait: ms => {
        this.window.wait(ms);
        this.window.pump(message => this.events.push({ at: 'window', ...message }));
        return this.events.splice(0);
      },
      now: () => performance.now(),
    }, key);
  }

  read(): InputSnapshot {
    this.window.pump();
    this.owner.check();
    this.ui.check();
    this.result.check();
    this.trace.check();
    const snapshot = { ...this.data };
    this.data.commit = '';
    return snapshot;
  }

  // 清除输入法中的输入串：持有前台时发送 Esc
  cancel(): void {
    try {
      if (this.focused && (this.data.composition || this.data.candidates.length)) this.press(0x1b);
    } finally {
      this.data = this.empty();
    }
  }

  reset(): void {
    if (this.active) {
      try { this.cancel(); } catch { /* 继续关闭输入上下文 */ }
      this.active = false;
      const previous = Buffer.alloc(8);
      method(this.thread, ITfThreadMgrEx.AssociateFocus, ['void *', 'void *', 'void *'], this.window.handle, null, previous);
      release(previous.readBigUInt64LE());
      method(this.thread, ITfThreadMgrEx.SetFocus, ['void *'], null);
    }
    this.window.restore();
    this.data = this.empty();
  }

  close(): void {
    if (this.active) this.reset();
    while (this.shutdown.length) this.shutdown.pop()?.();
  }
}
