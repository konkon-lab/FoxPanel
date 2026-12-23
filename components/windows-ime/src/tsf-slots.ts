// 由 scripts/gen-tsf.ts 从 Windows SDK 头文件生成，请勿手动修改。每个接口一个对象：方法名 → 在虚表里的序号。

export const IUnknown = {
  QueryInterface: 0, AddRef: 1, Release: 2,
} as const;

export const ITfInputProcessorProfileMgr = {
  QueryInterface: 0, AddRef: 1, Release: 2, ActivateProfile: 3,
  DeactivateProfile: 4, GetProfile: 5, EnumProfiles: 6, ReleaseInputProcessor: 7,
  RegisterProfile: 8, UnregisterProfile: 9, GetActiveProfile: 10,
} as const;

export const IEnumTfInputProcessorProfiles = {
  QueryInterface: 0, AddRef: 1, Release: 2, Clone: 3,
  Next: 4, Reset: 5, Skip: 6,
} as const;

export const ITfInputProcessorProfiles = {
  QueryInterface: 0, AddRef: 1, Release: 2, Register: 3,
  Unregister: 4, AddLanguageProfile: 5, RemoveLanguageProfile: 6, EnumInputProcessorInfo: 7,
  GetDefaultLanguageProfile: 8, SetDefaultLanguageProfile: 9, ActivateLanguageProfile: 10, GetActiveLanguageProfile: 11,
  GetLanguageProfileDescription: 12, GetCurrentLanguage: 13, ChangeCurrentLanguage: 14, GetLanguageList: 15,
  EnumLanguageProfiles: 16, EnableLanguageProfile: 17, IsEnabledLanguageProfile: 18, EnableLanguageProfileByDefault: 19,
  SubstituteKeyboardLayout: 20,
} as const;

export const ITfThreadMgrEx = {
  QueryInterface: 0, AddRef: 1, Release: 2, Activate: 3,
  Deactivate: 4, CreateDocumentMgr: 5, EnumDocumentMgrs: 6, GetFocus: 7,
  SetFocus: 8, AssociateFocus: 9, IsThreadFocus: 10, GetFunctionProvider: 11,
  EnumFunctionProviders: 12, GetGlobalCompartment: 13, ActivateEx: 14, GetActiveFlags: 15,
} as const;

export const ITfDocumentMgr = {
  QueryInterface: 0, AddRef: 1, Release: 2, CreateContext: 3,
  Push: 4, Pop: 5, GetTop: 6, GetBase: 7,
  EnumContexts: 8,
} as const;

export const ITfContext = {
  QueryInterface: 0, AddRef: 1, Release: 2, RequestEditSession: 3,
  InWriteSession: 4, GetSelection: 5, SetSelection: 6, GetStart: 7,
  GetEnd: 8, GetActiveView: 9, EnumViews: 10, GetStatus: 11,
  GetProperty: 12, GetAppProperty: 13, TrackProperties: 14, EnumProperties: 15,
  GetDocumentMgr: 16, CreateRangeBackup: 17,
} as const;

export const ITfRange = {
  QueryInterface: 0, AddRef: 1, Release: 2, GetText: 3,
  SetText: 4, GetFormattedText: 5, GetEmbedded: 6, InsertEmbedded: 7,
  ShiftStart: 8, ShiftEnd: 9, ShiftStartToRange: 10, ShiftEndToRange: 11,
  ShiftStartRegion: 12, ShiftEndRegion: 13, IsEmpty: 14, Collapse: 15,
  IsEqualStart: 16, IsEqualEnd: 17, CompareStart: 18, CompareEnd: 19,
  AdjustForInsert: 20, GetGravity: 21, SetGravity: 22, Clone: 23,
  GetContext: 24,
} as const;

export const ITfRangeACP = {
  QueryInterface: 0, AddRef: 1, Release: 2, GetText: 3,
  SetText: 4, GetFormattedText: 5, GetEmbedded: 6, InsertEmbedded: 7,
  ShiftStart: 8, ShiftEnd: 9, ShiftStartToRange: 10, ShiftEndToRange: 11,
  ShiftStartRegion: 12, ShiftEndRegion: 13, IsEmpty: 14, Collapse: 15,
  IsEqualStart: 16, IsEqualEnd: 17, CompareStart: 18, CompareEnd: 19,
  AdjustForInsert: 20, GetGravity: 21, SetGravity: 22, Clone: 23,
  GetContext: 24, GetExtent: 25, SetExtent: 26,
} as const;

export const ITfCompartmentMgr = {
  QueryInterface: 0, AddRef: 1, Release: 2, GetCompartment: 3,
  ClearCompartment: 4, EnumCompartments: 5,
} as const;

export const ITfCompartment = {
  QueryInterface: 0, AddRef: 1, Release: 2, SetValue: 3,
  GetValue: 4,
} as const;

export const ITfSource = {
  QueryInterface: 0, AddRef: 1, Release: 2, AdviseSink: 3,
  UnadviseSink: 4,
} as const;

export const ITfUIElementMgr = {
  QueryInterface: 0, AddRef: 1, Release: 2, BeginUIElement: 3,
  UpdateUIElement: 4, EndUIElement: 5, GetUIElement: 6, EnumUIElements: 7,
} as const;

export const ITfCandidateListUIElement = {
  QueryInterface: 0, AddRef: 1, Release: 2, GetDescription: 3,
  GetGUID: 4, Show: 5, IsShown: 6, GetUpdatedFlags: 7,
  GetDocumentMgr: 8, GetCount: 9, GetSelection: 10, GetString: 11,
  GetPageIndex: 12, SetPageIndex: 13, GetCurrentPage: 14,
} as const;

export const ITfUIElementSink = {
  QueryInterface: 0, AddRef: 1, Release: 2, BeginUIElement: 3,
  UpdateUIElement: 4, EndUIElement: 5,
} as const;

export const ITfKeyTraceEventSink = {
  QueryInterface: 0, AddRef: 1, Release: 2, OnKeyTraceDown: 3,
  OnKeyTraceUp: 4,
} as const;

export const ITfContextOwner = {
  QueryInterface: 0, AddRef: 1, Release: 2, GetACPFromPoint: 3,
  GetTextExt: 4, GetScreenExt: 5, GetStatus: 6, GetWnd: 7,
  GetAttribute: 8,
} as const;

export const ITfContextOwnerCompositionSink = {
  QueryInterface: 0, AddRef: 1, Release: 2, OnStartComposition: 3,
  OnUpdateComposition: 4, OnEndComposition: 5,
} as const;

export const ITfTransitoryExtensionSink = {
  QueryInterface: 0, AddRef: 1, Release: 2, OnTransitoryExtensionUpdated: 3,
} as const;
