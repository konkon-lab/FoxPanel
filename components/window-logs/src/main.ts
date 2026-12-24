// 日志组件的主进程部分：把运行日志按设置写进文件(记录等级、数据文件夹里的目录、保存天数、单个文件大小 KB)。
// 组件进程重启时宿主会补发内存里的行：记下写到哪一行(时间 + 行号)，不在它之后的行跳过。
// 宿主每次推送一批行(建立连接时为补发的全部行)，整批接收完毕后落盘一次：日志在前，标记在后。
// 无法写入时标记保持不变，记一行错误日志；未写入的行在下一批到达时和组件停用时重试，重新加载后由宿主补发。

import path from 'node:path';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { choiceSetting, numberSetting, textSetting } from '../../_shared/settings.ts';
import { errorText } from '../../_shared/util.ts';
import { LogFiles } from './files.ts';
import { isAfter, readMark, writeMark } from './mark.ts';
import { LEVELS } from './rank.ts';

const KB = 1024;                    // 字节
const MARK_FILE = 'written.json';   // 日志目录里记「写到哪」的文件

export default {
  name: 'yanuo.window-logs',
  apply(ctx: MainContext) {
    const c = ctx.config;
    const dir = path.resolve(ctx.dataDir, textSetting(c, 'root'));
    const files = new LogFiles({
      level: choiceSetting(c, 'level', LEVELS), dir,
      maxAge: numberSetting(c, 'maxAge'), maxSize: numberSetting(c, 'maxSize') * KB,
    });
    const markFile = path.join(dir, MARK_FILE);
    let mark = readMark(markFile);        // 已接收的最后一行；写入成功后存成标记
    const failures = new Set<string>();   // 上次写入成功以来记过日志的失败原因：错误日志本身也会触发写入，同一原因仅记一次

    // 本批次落盘：在本轮同步接收各行之后执行
    let scheduled: NodeJS.Immediate | undefined;
    const flush = (): void => {
      scheduled = undefined;
      try {
        files.flush();
        if (mark) writeMark(markFile, mark);
        failures.clear();
      } catch (e) {
        const reason = errorText(e);
        if (failures.has(reason)) return;
        failures.add(reason);
        ctx.log(`cannot write log files: ${reason}`, 'error');
      }
    };

    ctx.effect(() => {
      const off = ctx.logs.on(line => {
        if (!isAfter(line, mark)) return;
        files.write(line);
        mark = { time: line.time, id: line.id };
        scheduled ??= setImmediate(flush);
      });
      // 没有要写的行时也执行一次：建立目录、清理过期文件
      scheduled ??= setImmediate(flush);
      // 组件停用时写入全部未落盘的行，包括之前无法写入的
      return () => {
        off();
        clearImmediate(scheduled);
        flush();
      };
    });
  },
};
