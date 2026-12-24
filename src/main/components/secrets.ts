// 组件的 secret 设置：用系统凭据(safeStorage，Windows 上是 DPAPI)加密成 base64，存 userData/secrets.json，
// 键为「组件id/设置key」。主窗口仅获得中间部分被遮蔽的预览(前 4 位和后 2 位，只在内存里)，明文只在主进程解密后交给主进程组件。

import { readDataFile, replaceFile } from '../../shared/data-file.ts';
import { stringMap } from '../../shared/util.ts';
import type { Log } from '../logs.ts';

export interface Cipher {
  encrypt(text: string): Promise<string>;   // → base64
  decrypt(stored: string): Promise<string>;
}

// 遮蔽中间部分：保留前 4 位和后 2 位，过短时全部遮蔽
export function maskSecret(v: string): string {
  return v.length > 6 ? `${v.slice(0, 4)}••••••${v.slice(-2)}` : '••••••';
}

// secrets.json 里的键
const keyOf = (id: string, key: string): string => `${id}/${key}`;

// 加密好、待保存的值：加密后的 base64 和预览
export interface Sealed {
  stored: string;
  hint: string;
}

export class SecretStore {
  private readonly file: string;
  private readonly cipher: Cipher;
  private data: Record<string, string>;                 // keyOf → 加密后的 base64
  private readonly hints = new Map<string, string>();   // 预览，只在内存

  constructor(file: string, cipher: Cipher, log: Log) {
    this.file = file;
    this.cipher = cipher;
    this.data = stringMap(readDataFile(file, log).data);
  }

  // 启动时解密一遍，算出各 secret 的预览；解密期间保存了新值或已清除的不写
  async warm(): Promise<void> {
    for (const [k, stored] of Object.entries(this.data)) {
      const v = await this.decrypt(stored);
      if (v && this.data[k] === stored) this.hints.set(k, maskSecret(v));
    }
  }

  // 预览；未设置或尚未解密时为空字符串
  hint(id: string, key: string): string {
    return this.hints.get(keyOf(id, key)) ?? '';
  }

  has(id: string, key: string): boolean {
    return keyOf(id, key) in this.data;
  }

  // 加密一个值，交给 set 保存；空字符串为 null
  async seal(value: string): Promise<Sealed | null> {
    return value ? { stored: await this.cipher.encrypt(value), hint: maskSecret(value) } : null;
  }

  // 保存加密好的值；null = 清除
  set(id: string, key: string, sealed: Sealed | null): void {
    const k = keyOf(id, key);
    const next = { ...this.data };
    if (sealed) next[k] = sealed.stored;
    else delete next[k];
    this.commit(next);
    if (sealed) this.hints.set(k, sealed.hint);
  }

  // 解密一个 secret；未设置或无法解密时返回空字符串
  get(id: string, key: string): Promise<string> {
    return this.decrypt(this.data[keyOf(id, key)] ?? '');
  }

  // 解密 secrets.json 里的一个值；空字符串或解密失败(换了系统用户、文件复制到别的电脑)返回空字符串
  private async decrypt(stored: string): Promise<string> {
    if (!stored) return '';
    try {
      return await this.cipher.decrypt(stored);
    } catch {
      return '';
    }
  }

  // 卸载组件时删掉它的全部 secret
  removeAll(id: string): void {
    const all = Object.entries(this.data);
    const kept = all.filter(([k]) => !k.startsWith(keyOf(id, '')));
    if (kept.length !== all.length) this.commit(Object.fromEntries(kept));
  }

  // 替换为新的一份：文件写好后才生效；写入失败时抛出异常，已有的密钥和预览不变
  private commit(next: Record<string, string>): void {
    replaceFile(this.file, JSON.stringify(next, null, 2));
    this.data = next;
    for (const k of this.hints.keys()) if (!(k in next)) this.hints.delete(k);
  }
}
