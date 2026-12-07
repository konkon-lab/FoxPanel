// TSF 输入上下文：在一个屏幕外的窗口里激活一种输入法，按键直接交给 TSF 的按键管理器，
// 输入串和上屏文字从输入法写进文档的结果里读，候选从输入法交出的候选列表里读(输入法不画自己的候选窗)。

import koffi from 'koffi';
import type { CandidateItem } from '@konkon-lab/foxpanel-sdk';
import { apartment, check, ComCallbacks, guid, instance, method, query, release, type Pointer } from './com.ts';
import type { SystemProfile } from './methods.ts';
import { InputWindow, keyData } from './input-window.ts';

const THREAD = guid('529a9e6b-6587-4f23-ab9e-9c7d683e3c50');
const THREAD_EX = guid('3e90ade3-7594-4cb0-bb58-69628f5f458c');
const KEYSTROKES = guid('aa80e7f0-2021-11d2-93e0-0060b067b86e');
const PROFILES = guid('33c53a50-f456-4884-b049-85fd643ecfed');
const PROFILE_MANAGER = guid('71c6e74c-0f28-11d8-a82a-00065b84435c');
const KEYBOARD_TIP = guid('34745c63-b2f0-4784-8b67-5e12c8701a31');
const SOURCE = guid('4ea48a35-60ae-446f-8fd6-e6a8d82459f7');
const UI_MANAGER = guid('ea1ea135-19df-11d7-a6d2-00065b84435c');
const UI_SINK = guid('ea1ea136-19df-11d7-a6d2-00065b84435c');
const CANDIDATES = guid('ea1ea138-19df-11d7-a6d2-00065b84435c');
const COMPARTMENT_MANAGER = guid('7dcf57ac-18ad-438b-824d-979bffb74b7c');
const TRANSITORY = guid('8be347f5-c7a0-11d7-b408-00065b84435c');
const TRANSITORY_SINK = guid('a615096f-1c57-4813-8a15-55ee6e5a839c');
const OWNER = guid('aa80e80c-2021-11d2-93e0-0060b067b86e');
const COMPOSITION_SINK = guid('5f20aa40-b57a-4f34-96ab-3576f377cc79');
const RANGE_ACP = guid('057a6296-029b-4154-b79a-0d461d4ea94c');
const FREE_BSTR = koffi.load('oleaut32.dll').func('void SysFreeString(void *value)');
const E_NOTIMPL = -2147467263;

// 输入法这一刻的状态：candidates 是它当前这一页的候选(index 是页内序号)，commit 是上次读之后上屏的文字
export interface InputSnapshot {
  composition: string;
  compositionCaret: number;
  candidates: CandidateItem[];
  commit: string;
}

// 这种输入法能用：用户在 Windows 里启用着它，并且它把候选交给程序(不自己画候选窗)
export function profileUsable(profile: SystemProfile): boolean {
  const uninit = apartment();
  let manager = 0n;
  try {
    manager = instance(PROFILES, PROFILE_MANAGER);
    const data = Buffer.alloc(88); // TF_INPUTPROCESSORPROFILE，Windows x64
    const code = method(manager, 5, ['uint32_t', 'uint16_t', 'void *', 'void *', 'void *', 'void *'],
      1, profile.language, guid(profile.service), guid(profile.profile), null, data);
    // dwCaps 的 TF_IPP_CAPS_UIELEMENTENABLED，dwFlags 的 TF_IPP_FLAG_ENABLED
    return code === 0 && (data.readUInt32LE(64) & 4) !== 0 && (data.readUInt32LE(80) & 2) !== 0;
  } finally {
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
  const cursor = pointer(range, 23, [], [], 'ITfRange::Clone');
  const size = 1024;
  const text = Buffer.alloc(size * 2);
  const sizeOut = Buffer.alloc(4);
  const chunks: string[] = [];
  try {
    for (let offset = 0; offset < 65536; offset += size) {
      check(method(cursor, 3, ['uint32_t', 'uint32_t', 'void *', 'uint32_t', 'void *'], cookie, 0, text, size, sizeOut), 'ITfRange::GetText');
      const count = sizeOut.readUInt32LE();
      chunks.push(text.toString('utf16le', 0, count * 2));
      if (count < size) return chunks.join('');
      check(method(cursor, 8, ['uint32_t', 'int32_t', 'void *', 'void *'], cookie, count, sizeOut, null), 'ITfRange::ShiftStart');
      if (sizeOut.readInt32LE() !== count) throw new Error('TSF 组字范围无法移动');
    }
    throw new Error('TSF 输入文字超出长度限制');
  } finally { release(cursor); }
}

function extent(range: Pointer): number | null {
  const acp = query(range, RANGE_ACP);
  if (!acp) return null;
  const start = Buffer.alloc(4);
  try { return method(acp, 25, ['void *', 'void *'], start, Buffer.alloc(4)) < 0 ? null : start.readInt32LE(); }
  finally { release(acp); }
}

function caret(context: Pointer, range: Pointer, cookie: number, length: number): number {
  const selection = Buffer.alloc(16);
  const fetched = Buffer.alloc(4);
  if (method(context, 5, ['uint32_t', 'uint32_t', 'uint32_t', 'void *', 'void *'], cookie, 0xffffffff, 1, selection, fetched) < 0 || !fetched.readUInt32LE()) return length;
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
  const count = method(list, 9, ['void *'], value) < 0 ? 0 : value.readUInt32LE();
  if (!count || method(list, 12, ['void *', 'uint32_t', 'void *'], null, 0, value) < 0) return [];
  const total = value.readUInt32LE();
  let start = 0;
  let end = count;
  if (total) {
    if (total > 4096) return [];
    const pages = Buffer.alloc(total * 4);
    if (method(list, 12, ['void *', 'uint32_t', 'void *'], pages, total, value) < 0 || value.readUInt32LE() !== total) return [];
    if (method(list, 14, ['void *'], value) < 0 || value.readUInt32LE() >= total) return [];
    const page = value.readUInt32LE();
    start = pages.readUInt32LE(page * 4);
    if (page + 1 < total) end = Math.min(count, pages.readUInt32LE((page + 1) * 4));
  }
  const result: CandidateItem[] = [];
  const out = Buffer.alloc(8);
  for (let i = start; i < Math.min(end, start + 200); i++) {
    out.fill(0);
    if (method(list, 11, ['uint32_t', 'void *'], i, out) < 0) continue;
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
  private readonly window: InputWindow;
  private readonly thread: Pointer;
  private readonly document: Pointer;
  private readonly keys: Pointer;
  private readonly language: number;   // 输入法档案：语言标识、文本服务的 CLSID、档案的 GUID
  private readonly service: Buffer;
  private readonly profile: Buffer;
  private readonly profiles: Pointer;
  private uiId: number | null = null;
  private active = false;
  private data: InputSnapshot = this.empty();

  constructor(profile: SystemProfile) {
    const uninit = apartment();
    this.shutdown.push(() => { this.owner.close(); this.ui.close(); this.result.close(); });
    this.shutdown.push(uninit);
    try {
      const window = this.window = new InputWindow();
      this.shutdown.push(() => window.close());
      const thread = this.thread = this.keep(instance(THREAD, THREAD_EX));
      this.installUi(thread);
      const client = Buffer.alloc(4);
      check(method(thread, 14, ['void *', 'uint32_t'], client, 4), 'ITfThreadMgrEx::ActivateEx');
      this.shutdown.push(() => { method(thread, 4, []); });
      const document = this.document = this.keep(pointer(thread, 5, [], [], 'ITfThreadMgr::CreateDocumentMgr'));
      this.installDocument(document, client.readUInt32LE());
      this.keys = this.require(thread, KEYSTROKES);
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
    check(method(source, 3, ['void *', 'void *', 'void *'], iid, sink, cookie), 'ITfSource::AdviseSink');
    return [source, cookie.readUInt32LE()];
  }

  private unadvise([source, cookie]: [Pointer, number]): void {
    method(source, 4, ['uint32_t'], cookie);
  }

  private installUi(thread: Pointer): void {
    const manager = this.require(thread, UI_MANAGER);
    const candidates = (id: number): boolean => {
      const out = Buffer.alloc(8);
      if (method(manager, 6, ['uint32_t', 'void *'], id, out) < 0) return false;
      const element = out.readBigUInt64LE();
      if (!element) return false;
      const list = query(element, CANDIDATES);
      try {
        if (!list) return false;
        this.data.candidates = candidatePage(list);
        return true;
      } finally { release(list); release(element); }
    };
    const sink = this.ui.interface(UI_SINK, [
      [['uint32_t', 'void *'], (_self, token, show) => {
        if (candidates(Number(token))) {
          this.uiId = Number(token);
          koffi.encode(show, 'int32_t', 0);
        }
        return 0;
      }],
      [['uint32_t'], (_self, token) => {
        if (this.uiId === Number(token)) candidates(Number(token));
        return 0;
      }],
      [['uint32_t'], (_self, token) => {
        if (this.uiId === Number(token)) {
          this.uiId = null;
          this.data.candidates = [];
        }
        return 0;
      }],
    ]);
    const entry = this.advise(this.require(thread, SOURCE), UI_SINK, sink);
    this.shutdown.push(() => this.unadvise(entry));
  }

  private installDocument(document: Pointer, client: number): void {
    const rect = Buffer.alloc(16);
    rect.writeInt32LE(1, 8);
    rect.writeInt32LE(1, 12);
    const owner = this.owner.interface(OWNER, [
      [['void *', 'uint32_t', 'void *'], () => E_NOTIMPL],
      [['int32_t', 'int32_t', 'void *', 'void *'], (_s, _start, _end, out, clipped) => {
        koffi.encode(out, 'uint8_t', rect, rect.length);
        koffi.encode(clipped, 'int32_t', 0);
        return 0;
      }],
      [['void *'], (_s, out) => { koffi.encode(out, 'uint8_t', rect, rect.length); return 0; }],
      [['void *'], (_s, out) => { koffi.encode(out, 'uint64_t', 0n); return 0; }],
      [['void *'], (_s, out) => { koffi.encode(out, 'uint64_t', this.window.handle); return 0; }],
      [['void *', 'void *'], () => E_NOTIMPL],
    ]);
    this.owner.interface(COMPOSITION_SINK, [
      [['void *', 'void *'], (_s, _view, accepted) => { koffi.encode(accepted, 'int32_t', 1); return 0; }],
      [['void *', 'void *'], () => 0],
      [['void *'], () => 0],
    ]);
    const out = Buffer.alloc(8);
    check(method(document, 3, ['uint32_t', 'uint32_t', 'void *', 'void *', 'void *'], client, 0, owner, out, Buffer.alloc(4)), 'ITfDocumentMgr::CreateContext');
    const context = this.keep(out.readBigUInt64LE());
    check(method(document, 4, ['void *'], context), 'ITfDocumentMgr::Push');
    this.shutdown.push(() => { method(document, 5, ['uint32_t'], 1); });
    const result = this.result.interface(TRANSITORY_SINK, [
      [['void *', 'uint32_t', 'void *', 'void *', 'void *'], (_s, ctx, cookie, committed, composition, consumed) => {
        koffi.encode(consumed, 'int32_t', 0);
        if (committed && composition) {
          const before = Buffer.alloc(4);
          const after = Buffer.alloc(4);
          const compare = ['uint32_t', 'void *', 'int32_t', 'void *'];
          check(method(committed, 19, compare, cookie, composition, 0, before), 'ITfRange::CompareEnd');
          check(method(committed, 18, compare, cookie, composition, 1, after), 'ITfRange::CompareStart');
          if (before.readInt32LE() > 0 && after.readInt32LE() < 0) return 0;
        }
        this.data.composition = rangeText(composition!, Number(cookie));
        this.data.compositionCaret = composition ? caret(ctx!, composition, Number(cookie), this.data.composition.length) : 0;
        this.data.commit += rangeText(committed!, Number(cookie));
        if (committed) koffi.encode(consumed, 'int32_t', 1);
        return 0;
      }],
    ]);
    const subscription = this.advise(this.require(document, SOURCE), TRANSITORY_SINK, result);
    this.shutdown.push(() => this.unadvise(subscription));
    const compartments = this.require(document, COMPARTMENT_MANAGER);
    const enabled = this.keep(pointer(compartments, 3, ['void *'], [TRANSITORY], 'ITfCompartmentMgr::GetCompartment'));
    const variant = Buffer.alloc(24);
    variant.writeUInt16LE(3); // VT_I4
    variant.writeInt32LE(1, 8); // TF_TRANSITORYEXTENSION_FLOATING
    check(method(enabled, 3, ['uint32_t', 'void *'], client, variant), 'ITfCompartment::SetValue');
    this.shutdown.push(() => { method(compartments, 4, ['uint32_t', 'void *'], client, TRANSITORY); });
  }

  private activateProfile(): void {
    const activate = method(this.profiles, 3, ['uint32_t', 'uint16_t', 'void *', 'void *', 'void *', 'uint32_t'],
      1, this.language, this.service, this.profile, null, 0x10000004); // FORPROCESS | DONTCARECURRENTINPUTLANGUAGE
    check(activate, '无法在组件进程中激活 Windows 输入法');
  }

  private get chosenProfile(): boolean {
    const data = Buffer.alloc(88);
    if (method(this.profiles, 10, ['void *', 'void *'], KEYBOARD_TIP, data) !== 0) return false;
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
    check(method(this.thread, 9, ['void *', 'void *', 'void *'], this.window.handle, this.document, previous), 'ITfThreadMgr::AssociateFocus');
    release(previous.readBigUInt64LE());
    check(method(this.thread, 8, ['void *'], this.document), 'ITfThreadMgr::SetFocus');
    if (!this.chosenProfile) throw new Error('Windows 未激活所选输入法');
    return true;
  }

  press(key: number): boolean {
    if (!this.focused) return false;
    let handled = false;
    for (const up of [false, true]) {
      const types = ['uintptr_t', 'intptr_t', 'void *'];
      const eaten = Buffer.alloc(4);
      const args = [key, keyData(key, up), eaten];
      check(method(this.keys, up ? 7 : 6, types, ...args), 'ITfKeystrokeMgr::TestKey');
      if (!eaten.readInt32LE()) continue;
      check(method(this.keys, up ? 9 : 8, types, ...args), 'ITfKeystrokeMgr::Key');
      if (!up) handled = eaten.readInt32LE() !== 0;
    }
    return handled;
  }

  read(): InputSnapshot {
    this.window.pump();
    this.owner.check();
    this.ui.check();
    this.result.check();
    const snapshot = { ...this.data };
    this.data.commit = '';
    return snapshot;
  }

  cancel(): void {
    if (this.focused && (this.data.composition || this.data.candidates.length)) this.press(0x1b);
    this.data = this.empty();
  }

  reset(): void {
    if (this.active) {
      try { this.cancel(); } catch { /* 继续关闭输入上下文 */ }
      this.active = false;
      const previous = Buffer.alloc(8);
      method(this.thread, 9, ['void *', 'void *', 'void *'], this.window.handle, null, previous);
      release(previous.readBigUInt64LE());
      method(this.thread, 8, ['void *'], null);
    }
    this.window.restore();
    this.data = this.empty();
  }

  close(): void {
    if (this.active) this.reset();
    while (this.shutdown.length) this.shutdown.pop()?.();
  }
}
