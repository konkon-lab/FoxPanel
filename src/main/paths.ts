// 目录限制：把一段相对路径限制在给定的文件夹里。

import path from 'node:path';

// 目录内的文件 root/rel；是 root 本身或越出 root 时为 null
export function insideDir(root: string, rel: string): string | null {
  const file = path.resolve(root, rel);
  return file.startsWith(root + path.sep) ? file : null;
}
