// 由 scripts/gen-d3d.ts 从 Windows SDK 头文件生成，请勿手动修改。

export const ID3D11Device1_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'CreateBuffer',
  'CreateTexture1D', 'CreateTexture2D', 'CreateTexture3D', 'CreateShaderResourceView',
  'CreateUnorderedAccessView', 'CreateRenderTargetView', 'CreateDepthStencilView', 'CreateInputLayout',
  'CreateVertexShader', 'CreateGeometryShader', 'CreateGeometryShaderWithStreamOutput', 'CreatePixelShader',
  'CreateHullShader', 'CreateDomainShader', 'CreateComputeShader', 'CreateClassLinkage',
  'CreateBlendState', 'CreateDepthStencilState', 'CreateRasterizerState', 'CreateSamplerState',
  'CreateQuery', 'CreatePredicate', 'CreateCounter', 'CreateDeferredContext',
  'OpenSharedResource', 'CheckFormatSupport', 'CheckMultisampleQualityLevels', 'CheckCounterInfo',
  'CheckCounter', 'CheckFeatureSupport', 'GetPrivateData', 'SetPrivateData',
  'SetPrivateDataInterface', 'GetFeatureLevel', 'GetCreationFlags', 'GetDeviceRemovedReason',
  'GetImmediateContext', 'SetExceptionMode', 'GetExceptionMode', 'GetImmediateContext1',
  'CreateDeferredContext1', 'CreateBlendState1', 'CreateRasterizerState1', 'CreateDeviceContextState',
  'OpenSharedResource1', 'OpenSharedResourceByName',
] as const;

export const ID3D11DeviceContext_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'GetDevice',
  'GetPrivateData', 'SetPrivateData', 'SetPrivateDataInterface', 'VSSetConstantBuffers',
  'PSSetShaderResources', 'PSSetShader', 'PSSetSamplers', 'VSSetShader',
  'DrawIndexed', 'Draw', 'Map', 'Unmap',
  'PSSetConstantBuffers', 'IASetInputLayout', 'IASetVertexBuffers', 'IASetIndexBuffer',
  'DrawIndexedInstanced', 'DrawInstanced', 'GSSetConstantBuffers', 'GSSetShader',
  'IASetPrimitiveTopology', 'VSSetShaderResources', 'VSSetSamplers', 'Begin',
  'End', 'GetData', 'SetPredication', 'GSSetShaderResources',
  'GSSetSamplers', 'OMSetRenderTargets', 'OMSetRenderTargetsAndUnorderedAccessViews', 'OMSetBlendState',
  'OMSetDepthStencilState', 'SOSetTargets', 'DrawAuto', 'DrawIndexedInstancedIndirect',
  'DrawInstancedIndirect', 'Dispatch', 'DispatchIndirect', 'RSSetState',
  'RSSetViewports', 'RSSetScissorRects', 'CopySubresourceRegion', 'CopyResource',
  'UpdateSubresource', 'CopyStructureCount', 'ClearRenderTargetView', 'ClearUnorderedAccessViewUint',
  'ClearUnorderedAccessViewFloat', 'ClearDepthStencilView', 'GenerateMips', 'SetResourceMinLOD',
  'GetResourceMinLOD', 'ResolveSubresource', 'ExecuteCommandList', 'HSSetShaderResources',
  'HSSetShader', 'HSSetSamplers', 'HSSetConstantBuffers', 'DSSetShaderResources',
  'DSSetShader', 'DSSetSamplers', 'DSSetConstantBuffers', 'CSSetShaderResources',
  'CSSetUnorderedAccessViews', 'CSSetShader', 'CSSetSamplers', 'CSSetConstantBuffers',
  'VSGetConstantBuffers', 'PSGetShaderResources', 'PSGetShader', 'PSGetSamplers',
  'VSGetShader', 'PSGetConstantBuffers', 'IAGetInputLayout', 'IAGetVertexBuffers',
  'IAGetIndexBuffer', 'GSGetConstantBuffers', 'GSGetShader', 'IAGetPrimitiveTopology',
  'VSGetShaderResources', 'VSGetSamplers', 'GetPredication', 'GSGetShaderResources',
  'GSGetSamplers', 'OMGetRenderTargets', 'OMGetRenderTargetsAndUnorderedAccessViews', 'OMGetBlendState',
  'OMGetDepthStencilState', 'SOGetTargets', 'RSGetState', 'RSGetViewports',
  'RSGetScissorRects', 'HSGetShaderResources', 'HSGetShader', 'HSGetSamplers',
  'HSGetConstantBuffers', 'DSGetShaderResources', 'DSGetShader', 'DSGetSamplers',
  'DSGetConstantBuffers', 'CSGetShaderResources', 'CSGetUnorderedAccessViews', 'CSGetShader',
  'CSGetSamplers', 'CSGetConstantBuffers', 'ClearState', 'Flush',
  'GetType', 'GetContextFlags', 'FinishCommandList',
] as const;

export const IDXGIFactory4_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'SetPrivateData',
  'SetPrivateDataInterface', 'GetPrivateData', 'GetParent', 'EnumAdapters',
  'MakeWindowAssociation', 'GetWindowAssociation', 'CreateSwapChain', 'CreateSoftwareAdapter',
  'EnumAdapters1', 'IsCurrent', 'IsWindowedStereoEnabled', 'CreateSwapChainForHwnd',
  'CreateSwapChainForCoreWindow', 'GetSharedResourceAdapterLuid', 'RegisterStereoStatusWindow', 'RegisterStereoStatusEvent',
  'UnregisterStereoStatus', 'RegisterOcclusionStatusWindow', 'RegisterOcclusionStatusEvent', 'UnregisterOcclusionStatus',
  'CreateSwapChainForComposition', 'GetCreationFlags', 'EnumAdapterByLuid', 'EnumWarpAdapter',
] as const;

export const IDXGIFactory6_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'SetPrivateData',
  'SetPrivateDataInterface', 'GetPrivateData', 'GetParent', 'EnumAdapters',
  'MakeWindowAssociation', 'GetWindowAssociation', 'CreateSwapChain', 'CreateSoftwareAdapter',
  'EnumAdapters1', 'IsCurrent', 'IsWindowedStereoEnabled', 'CreateSwapChainForHwnd',
  'CreateSwapChainForCoreWindow', 'GetSharedResourceAdapterLuid', 'RegisterStereoStatusWindow', 'RegisterStereoStatusEvent',
  'UnregisterStereoStatus', 'RegisterOcclusionStatusWindow', 'RegisterOcclusionStatusEvent', 'UnregisterOcclusionStatus',
  'CreateSwapChainForComposition', 'GetCreationFlags', 'EnumAdapterByLuid', 'EnumWarpAdapter',
  'CheckFeatureSupport', 'EnumAdapterByGpuPreference',
] as const;

export const IDXGIAdapter1_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'SetPrivateData',
  'SetPrivateDataInterface', 'GetPrivateData', 'GetParent', 'EnumOutputs',
  'GetDesc', 'CheckInterfaceSupport', 'GetDesc1',
] as const;

export const ID3D11ShaderResourceView_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'GetDevice',
  'GetPrivateData', 'SetPrivateData', 'SetPrivateDataInterface', 'GetResource',
  'GetDesc',
] as const;

export const ID3D11Texture2D_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'GetDevice',
  'GetPrivateData', 'SetPrivateData', 'SetPrivateDataInterface', 'GetType',
  'SetEvictionPriority', 'GetEvictionPriority', 'GetDesc',
] as const;
