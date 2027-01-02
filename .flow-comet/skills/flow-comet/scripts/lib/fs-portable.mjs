// fs-portable.mjs — 便携文件系统原语（生产与测试共用）
//
// 便携递归复制：**复制目录一律走这里**。不使用 fs.cpSync——实测在 Windows 且**源路径含非 ASCII
// 字符**时 cpSync 会让进程静默崩溃（同一进程内 ASCII 源正常、中文源直接退出，逐目录逐文件复制
// 两种源都正常），使调用方在路径含中文的项目内无声中断：没有失败报告、没有总结行，最容易被误读
// 成通过。逐目录逐文件复制无此问题，且复制完整性与内容可断言。
//
// 独立成生产原语（而非留在测试工具包）：建树复制等生产路径需要它，生产模块不得 import 测试包；
// test-helpers 保留兼容 re-export 供测试面继续使用。
import fs from 'fs';
import path from 'path';

export function copyTreePortable(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyTreePortable(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
  }
}
