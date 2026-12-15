// 以 vendor/onnxruntime/onnxruntime_c_api.h 为准核对截图翻译组件里 ONNX Runtime 的声明：ort-api.ts 与生成脚本从头文件生成的内容是否一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ORT_API_METHODS, ORT_API_VERSION } from '../components/screen-translate/src/ort-api.ts';
import { apiBody, apiMethods, apiVersion, render } from '../scripts/gen-ort.ts';

const read = (file: string): string => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const header = read('../vendor/onnxruntime/onnxruntime_c_api.h');
const body = apiBody(header);

test('ort-api.ts 与生成脚本从头文件生成的内容一致；接口版本和函数顺序与头文件一致', () => {
  assert.equal(read('../components/screen-translate/src/ort-api.ts'), render(header));
  assert.equal(ORT_API_VERSION, apiVersion(header));
  assert.equal(ORT_API_VERSION, Number(/^#define ORT_API_VERSION (\d+)$/m.exec(header)?.[1]));
  assert.deepEqual([...ORT_API_METHODS], apiMethods(header));
  // 函数表里每个成员都是一个函数指针：成员的个数就是分号的个数
  assert.equal(ORT_API_METHODS.length, body.split(';').length - 1);
  assert.equal(new Set(ORT_API_METHODS).size, ORT_API_METHODS.length);
  assert.deepEqual(['CreateEnv', 'CreateSession', 'Run', 'ReleaseEnv'].map(name => ORT_API_METHODS.indexOf(name as never)), [3, 7, 9, 92]);
});

test('Windows 上接口的调用约定是 __stdcall，路径是宽字符', () => {
  assert.match(header, /#ifdef _WIN32[\s\S]{0,2000}?#define ORT_API_CALL __stdcall\n#define ORT_MUST_USE_RESULT\n#define ORTCHAR_T wchar_t\n#else/);
});
