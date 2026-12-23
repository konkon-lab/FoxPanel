// 核对 Windows 输入法组件用到的 TSF 虚表序号(components/windows-ime/src/tsf-slots.ts，由 scripts/gen-tsf.ts 生成)；
// 已安装 Windows SDK 时，生成的文件与其头文件比对。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as SLOTS from '../components/windows-ime/src/tsf-slots.ts';
import { INTERFACES, newestSdk, render } from '../scripts/gen-tsf.ts';

const source = (file: string): string => fs.readFileSync(new URL(`../components/windows-ime/src/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('调用的方法在各接口里的序号', () => {
  const {
    IUnknown, IEnumTfInputProcessorProfiles, ITfCandidateListUIElement, ITfCompartment, ITfCompartmentMgr, ITfContext, ITfDocumentMgr,
    ITfInputProcessorProfileMgr, ITfInputProcessorProfiles, ITfRange, ITfRangeACP, ITfSource, ITfThreadMgrEx, ITfUIElementMgr,
  } = SLOTS;
  const used: [slot: number, expected: number][] = [
    [IUnknown.QueryInterface, 0], [IUnknown.Release, 2],
    [ITfInputProcessorProfileMgr.ActivateProfile, 3], [ITfInputProcessorProfileMgr.EnumProfiles, 6], [ITfInputProcessorProfileMgr.GetActiveProfile, 10],
    [IEnumTfInputProcessorProfiles.Next, 4], [ITfInputProcessorProfiles.GetLanguageProfileDescription, 12],
    [ITfThreadMgrEx.Deactivate, 4], [ITfThreadMgrEx.CreateDocumentMgr, 5], [ITfThreadMgrEx.SetFocus, 8], [ITfThreadMgrEx.AssociateFocus, 9], [ITfThreadMgrEx.ActivateEx, 14],
    [ITfDocumentMgr.CreateContext, 3], [ITfDocumentMgr.Push, 4], [ITfDocumentMgr.Pop, 5],
    [ITfContext.GetSelection, 5],
    [ITfRange.GetText, 3], [ITfRange.ShiftStart, 8], [ITfRange.CompareStart, 18], [ITfRange.CompareEnd, 19], [ITfRange.Clone, 23], [ITfRangeACP.GetExtent, 25],
    [ITfCompartmentMgr.GetCompartment, 3], [ITfCompartmentMgr.ClearCompartment, 4], [ITfCompartment.SetValue, 3], [ITfCompartment.GetValue, 4],
    [ITfSource.AdviseSink, 3], [ITfSource.UnadviseSink, 4], [ITfUIElementMgr.GetUIElement, 6],
    [ITfCandidateListUIElement.GetCount, 9], [ITfCandidateListUIElement.GetString, 11], [ITfCandidateListUIElement.GetPageIndex, 12],
    [ITfCandidateListUIElement.GetCurrentPage, 14],
  ];
  assert.deepEqual(used.map(([slot]) => slot), used.map(([, expected]) => expected));
});

test('各接口的序号从 0 起连续，前三个方法是 IUnknown 的', () => {
  assert.deepEqual(Object.keys(SLOTS).sort(), INTERFACES.map(([name]) => name).sort());
  for (const [name, slots] of Object.entries(SLOTS)) {
    assert.deepEqual(Object.values(slots), Object.keys(slots).map((_, i) => i), name);
    assert.deepEqual(Object.keys(slots).slice(0, 3), Object.keys(SLOTS.IUnknown), name);
  }
});

test('源码按方法名取序号，不写数字', () => {
  for (const file of ['com.ts', 'tsf.ts']) {
    assert.deepEqual(source(file).match(/\b(?:method|pointer)\((?:[^,()]|\([^()]*\))+,\s*\d+/g), null, file);
  }
});

const sdk = newestSdk();
test('生成的文件和 Windows SDK 头文件一致', { skip: sdk === null ? '没有安装 Windows SDK' : false }, () => {
  assert.equal(source('tsf-slots.ts'), render(file => fs.readFileSync(path.join(sdk ?? '', file), 'utf8')));
});
