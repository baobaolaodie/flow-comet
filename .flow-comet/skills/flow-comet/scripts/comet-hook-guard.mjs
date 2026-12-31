#!/usr/bin/env node
  import { promises as fs, existsSync as fsExistsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  inspectWorkflowPathSegments,
  inspectWorkflowProtectedPath,
  parseProtocolWriteWhitelist,
  readProtocolFile,
  readWorkflowProtectedFile,
  resolveProtocol,
  validateProtocolSchema,
  workflowFileObjectIdentity,
  workflowPathInside,
  workflowSameFileObject,
} from './protocol-utils.mjs';
// 根解析 / claim / 交接锁 / 共享文件集：判据单源在 lib/change-root.mjs 与 lib/change-claim.mjs，
// 本文件只消费结论（不复制判据——两份推导必然在「证据承载谁」「claim.root 算不算根外」上分叉）。
import {
  CHANGE_ROOT_CODES,
  defaultProbe,
  findRootFromPath,
  normalizeToolWorkdir,
  resolveChangeRoot,
  resolveRootProtocol,
  rootMarkerAt,
} from './lib/change-root.mjs';
import {
  CLAIM_MARKER_USAGE,
  beginHandover,
  claimFilePath,
  endHandover,
  formatClaimMarker,
  formatHandoverMarker,
  isSharedProjectPath,
  normalizeSessionId,
  parseClaimMarker,
  parseHandoverMarker,
  readClaim,
  readHandoverLock,
  readSeedList,
  touchHandoverLock,
  writeClaim,
} from './lib/change-claim.mjs';
// 生命周期判据（路径判等 / 守卫活跃-未知状态分类 / 平台大小写）单源在 lib/lifecycle-kernel.mjs：
// 本文件只消费内核结论，不保留本地 samePath / 状态谓词副本。
import {
  classifyGuardWorkflowState,
  isCaseInsensitivePlatform,
  samePath,
} from './lib/lifecycle-kernel.mjs';
// 运行时路径常量（单一来源：state-schema.mjs）——本脚本每次工具调用都会执行，故此处只 import
// 同包内的本地 ESM 模块（与已存在的 protocol-utils.mjs import 同型，实测无可感知开销）；
// 禁止在本文件重新硬编码命名空间/文件名。
import {
  RUNTIME_DIR,
  RUNTIME_STATE_PATH,
} from './state-schema.mjs';

const event = process.argv[2] ?? 'before_tool';
// 平台识别（1.4.0 多平台）：--platform codex argv 参数（prepare-env 注入 hook 命令时带平台标记）。
// 缺省 claude-code = 既有行为（stdout 自由文本 + exit 2 block）。
// Codex 分支：stdout 严格 JSON schema（拦截输出 {"decision":"block"}，放行输出 {}），exit 0。
function platformFromArgs(argv) {
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--platform') {
      if (typeof argv[index + 1] === 'string' && argv[index + 1] !== '') return argv[index + 1];
    }
    if (typeof argv[index] === 'string' && argv[index].startsWith('--platform=')) {
      const value = argv[index].slice('--platform='.length);
      if (value !== '') return value;
    }
  }
  return null;
}
const platform = platformFromArgs(process.argv.slice(2)) ?? 'claude-code';
const isCodex = platform === 'codex';

// 放行输出：Codex 分支只输出 {}（Codex 对 hook stdout 严格 schema 校验,额外字段整体无效）;
// Claude Code 分支输出既有文本（workflow-hook-guard-ok + EVENT + 可选标注）。
function hookOk(extra) {
  if (isCodex) {
    console.log('{}');
    return;
  }
  console.log('workflow-hook-guard-ok');
  console.log('EVENT: ' + event + (extra ? ' ' + extra : ''));
}

// 拦截输出：Codex 分支输出 {"decision":"block",reason} + exit 0（实测确认的 Codex deny 通道——
// exit 2 / permissionDecision:"deny" 均不被 enforce,decision:"block"+exit 0 生效）;
// Claude Code 分支既有文本 + exit 2。
function hookBlock(mainLine, detailLine) {
  if (isCodex) {
    console.log(JSON.stringify({ decision: 'block', reason: mainLine + (detailLine ? ' ' + detailLine : '') }));
    process.exit(0);
  }
  console.error(mainLine);
  if (detailLine) console.error(detailLine);
  process.exit(2);
}

// Codex 平台写路径适配：PreToolUse 只拦截 shell(Bash)工具,Codex 在 Windows 经 PowerShell 写文件——
// tool_input 为 command 字符串(无 file_path)。按常见写入模式解析命令中的目标路径:
//  ① PowerShell cmdlet 的 -Path/-LiteralPath 参数
//  ② .NET File API 的第一个参数(路径)
//  ③ shell 重定向 > / >>
// 命中任一模式即提取路径(供白名单判定);未命中 = 无写入语义,放行。
// 边界:检测为命令级——换写法(如其他 File API)可绕过,属平台限制;覆盖主流模式后越权写入
// 对执行者的阻力与可见性已足够(每次绕过都留下试错痕迹)。
// 目的地型命令的位置形态扫描：下面这些开关各吃一个取值，其取值 token 不是位置参数
// （不排除就会把 `-Filter *.md` 的 `*.md` 取成写入目标——修完取错方向又添新的误拦）
const DEST_VALUE_FLAGS = new Set([
  'destination', 'dest', 'path', 'literalpath', 'filepath', 'filter', 'include', 'exclude',
]);

// 命令级目标的词法归一（单一实现：写目标提取与目录目标展开共用）：去首尾空白与包裹引号。
function stripTargetQuotes(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed === '' ? '' : trimmed.replace(/^["']|["']$/g, '');
}

// PowerShell 字面量赋值与受限静态求值（Codex 在 Windows 经 PowerShell 写文件，模型常先赋变量再引用：
// "$probe = '…'" 后 "New-Item -Path $probe"）。只做静态可证明的受限求值（不实现完整解释器）：
//   · 语句级（换行或未引用的分号）单引号字面量（不插值）与无 $ / 反引号的双引号字面量；
//   · 纯字面量 + 拼接（每段都是上述字面量）；
//   · 全字面量 Join-Path（位置两参或 -Path/-ChildPath 命名参数，参数均为单个字面量或安全裸路径
//     标量；裸逗号、@(...) 数组子表达式等数组形态一律拒绝——无法静态证明单目标即 fail-closed）。
// 静态求值支持外层括号包裹的纯字面量拼接与全字面量 Join-Path（整段被括号包裹时剥一层再按同一受限语法求值）；
// 其余非静态右侧表达式（变量、子表达式、其他括号表达式、+= 等复合赋值）一律记为未解析（poison），
// 不放宽成猜测；同一变量多次赋不同静态值时收集全部候选值（PowerShell 按语句顺序取值，守卫只在
// 命令级提取写目标、不按语句位置求值，只取最终值会让「先前写越权路径、随后重赋白名单路径」的整条
// 命令被放行；保留全部候选并逐个检查写目标是 fail-closed）。注释 / heredoc 正文 / 多行字符串里的
// 同名行不是赋值（用命令结构扫描的 masked / ignoredText 视图排除）。
function readPowerShellLiteralAt(text, start) {
  const quote = text[start];
  if (quote !== "'" && quote !== '"') return null;
  const end = text.indexOf(quote, start + 1);
  if (end === -1) return null;
  const value = text.slice(start + 1, end);
  // 双引号在 PowerShell 里会插值 $ 变量/子表达式并解释反引号转义：值已不是字面量，不能当已知路径
  // 展开（fail-closed：变量保持未解析，由写目标检查按原样拦）。单引号与无插值的双引号仍按字面量。
  if (quote === '"' && (value.includes('$') || value.includes(String.fromCharCode(96)))) return null;
  return { value, end: end + 1 };
}

function tokenizePowerShellText(text) {
  const tokens = [];
  let index = 0;
  while (index < text.length) {
    while (index < text.length && /\s/.test(text[index])) index += 1;
    if (index >= text.length) break;
    const quote = text[index];
    if (quote === "'" || quote === '"') {
      const literal = readPowerShellLiteralAt(text, index);
      if (literal === null) return null;
      tokens.push({ kind: 'literal', value: literal.value });
      index = literal.end;
      continue;
    }
    // 裸逗号是 PowerShell 的参数数组分隔符：Join-Path 参数呈数组形态即无法静态证明单目标，fail-closed。
    if (text[index] === ',') return null;
    let end = index;
    while (end < text.length && !/\s/.test(text[end])) end += 1;
    const raw = text.slice(index, end);
    tokens.push(raw.startsWith('-') ? { kind: 'flag', value: raw } : { kind: 'word', value: raw });
    index = end;
  }
  return tokens;
}

// 安全裸路径标量：拒绝空白、引号、$、反引号、括号、@、逗号（PowerShell 参数数组分隔符）、
// 语句分隔符、拼接算符与类型 / 脚本块括号——无法证明是单个路径标量的裸参数不得当 Join-Path 参数。
function isSafeBarePowerShellArgument(value) {
  if (typeof value !== 'string' || value === '') return false;
  return !/[\s$'"()@,;|&+{}\[\]<>]/.test(value) && !value.includes(String.fromCharCode(96));
}

function evaluatePowerShellJoinPath(rhs) {
  const keyword = /^Join-Path(?:\s|$)/i.exec(rhs);
  if (keyword === null) return null;
  const tokens = tokenizePowerShellText(rhs.slice(keyword[0].length));
  if (tokens === null || tokens.length === 0) return null;
  let pathValue = null;
  let childValue = null;
  const readArgument = (token) => {
    if (!token) return null;
    if (token.kind === 'literal') return token.value;
    if (token.kind === 'word' && isSafeBarePowerShellArgument(token.value)) return token.value;
    return null;
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === 'flag') {
      const flag = /^-(Path|ChildPath)(?::(.*))?$/i.exec(token.value);
      if (flag === null) return null;
      let argumentToken;
      if (flag[2] !== undefined && flag[2] !== '') {
        const inlineTokens = tokenizePowerShellText(flag[2]);
        if (inlineTokens === null || inlineTokens.length !== 1) return null;
        argumentToken = inlineTokens[0];
      } else {
        index += 1;
        if (index >= tokens.length) return null;
        argumentToken = tokens[index];
        if (argumentToken.kind === 'flag') return null;
      }
      const value = readArgument(argumentToken);
      if (value === null) return null;
      if (flag[1].toLowerCase() === 'path') {
        if (pathValue !== null) return null;
        pathValue = value;
      } else {
        if (childValue !== null) return null;
        childValue = value;
      }
      continue;
    }
    const value = readArgument(token);
    if (value === null) return null;
    if (pathValue === null) pathValue = value;
    else if (childValue === null) childValue = value;
    else return null;
  }
  if (pathValue === null || childValue === null) return null;
  // 子路径带根 / 盘符时 Join-Path 的宿主语义不可静态证明：按未解析处理（fail-closed）。
  if (/^[A-Za-z]:/.test(childValue) || /^[\\/]/.test(childValue)) return null;
  const left = pathValue.replace(/[\\/]+$/u, '');
  const right = childValue.replace(/^[\\/]+/u, '');
  // 根路径父参数（/ 或 \，以及盘符根）不是项目相对路径；空值同样无法静态证明单目标：
  // 与子路径带根同理按未解析处理（fail-closed）。
  if (left === '' || right === '' || /^[A-Za-z]:$/.test(left)) return null;
  return left + '/' + right;
}

function evaluatePowerShellStaticValue(rhs) {
  const trimmed = rhs.trim();
  if (trimmed === '') return null;
  // 外层括号：仅当整段被一对括号包裹时剥一层再按同一受限语法求值（不解析括号内任意表达式）。
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    return evaluatePowerShellStaticValue(trimmed.slice(1, -1));
  }
  if (/^Join-Path(?:\s|$)/i.test(trimmed)) return evaluatePowerShellJoinPath(trimmed);
  let index = 0;
  const pieces = [];
  for (;;) {
    while (index < trimmed.length && /\s/.test(trimmed[index])) index += 1;
    const literal = readPowerShellLiteralAt(trimmed, index);
    if (literal === null) return null;
    pieces.push(literal.value);
    index = literal.end;
    while (index < trimmed.length && /\s/.test(trimmed[index])) index += 1;
    if (index >= trimmed.length) break;
    if (trimmed[index] !== '+') return null;
    index += 1;
  }
  return pieces.join('');
}

function collectPowerShellAssignments(command, masked, ignoredText) {
  const assignments = new Map();
  const recordStatement = (statement) => {
    const line = statement.trim();
    // 任何对简单变量的赋值都先认领变量；不能解析成静态字面量的赋值一律记为未解析（poison），
    // 不能因为「没匹配字面量」就跳过——否则 "$p = $other" 之类会保留更早的字面量候选。
    const assignment = /^\$([A-Za-z_][A-Za-z0-9_]*)\s*([+\-*/%]?=)\s*([\s\S]*)$/.exec(line);
    if (!assignment) return;
    const name = assignment[1].toLowerCase();
    // 复合赋值（+= 等）依赖旧值，不是静态字面量赋值：先认领并 poison，不能当普通重赋值收集。
    if (assignment[2] !== '=') { assignments.set(name, null); return; }
    const rhs = assignment[3].trim();
    const value = evaluatePowerShellStaticValue(rhs);
    if (value === null || value === '') { assignments.set(name, null); return; }
    // 同一变量一旦出现不可静态解析的赋值，此前收集的候选全部作废（记为未解析、后续赋值也不再放开），
    // 不能回退到旧值。
    if (assignments.get(name) === null) return;
    const values = assignments.get(name);
    if (values === undefined) assignments.set(name, [value]);
    else if (!values.includes(value)) values.push(value);
  };
  let offset = 0;
  for (const rawLine of command.split('\n')) {
    const lineStart = offset;
    offset += rawLine.length + 1;
    const indent = rawLine.length - rawLine.trimStart().length;
    const at = lineStart + indent;
    if (at < ignoredText.length && (ignoredText[at] || masked[at])) continue;
    const lineEnd = lineStart + rawLine.length;
    let statementStart = lineStart;
    for (let index = lineStart; index < lineEnd; index++) {
      if (command[index] === ';' && !masked[index] && !ignoredText[index]) {
        recordStatement(command.slice(statementStart, index));
        statementStart = index + 1;
      }
    }
    recordStatement(command.slice(statementStart, lineEnd));
  }
  return assignments;
}

// 取写目标候选（单一实现）：返回 { value, unresolved } 数组。value 已按 stripTargetQuotes 归一
// （与既有写目标同形）；unresolved 表示该候选无法静态证明为单个已解析字面量路径，调用方必须
// fail-closed 拦截（即使其文本前缀落在白名单内）。
// 区分来源而不是在归一后按字符复查：单引号字面量、无插值双引号、受限静态求值成功的纯字面量
// 拼接 / 全字面量 Join-Path，以及由字面量赋值变量展开得到的值都是已解析字面量——值里含 $
// 或反引号只是普通文件名，不再按未解析语法误拦；未解析变量、双引号插值、$() / @( 与未求值
// 括号表达式保持 unresolved。
function expandPowerShellTargetCandidates(raw, assignments) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed === '') return [];
  // 括号内联表达式先经受限制静态求值（全字面量 Join-Path / 纯字面量拼接）；求值失败时按未解析拦截。
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    const evaluated = evaluatePowerShellStaticValue(trimmed);
    if (evaluated !== null && evaluated !== '') return [{ value: evaluated, unresolved: false }];
    return [{ value: stripTargetQuotes(raw), unresolved: true }];
  }
  // 引号开头：完整单个字面量才是已解析（单引号不插值、无 $/反引号的双引号是字面量）；
  // 双引号插值 / 反引号转义或引号内杂有额外内容一律未解析。
  if (trimmed.startsWith("'") || trimmed.startsWith('"')) {
    const literal = readPowerShellLiteralAt(trimmed, 0);
    if (literal !== null && literal.end === trimmed.length) {
      return [{ value: literal.value, unresolved: false }];
    }
    return [{ value: stripTargetQuotes(raw), unresolved: true }];
  }
  return expandPowerShellVariablesDetailed(raw, assignments)
    .map(({ value, unresolved }) => ({ value: stripTargetQuotes(value), unresolved }));
}

// 未加引号模板的残留语法判据：唯一调用点在 expandPowerShellVariablesDetailed——遮蔽已知变量占位后
// 才对模板调用。残留仍含 $（未解析变量引用、$env:X、$(...) / $((...))）、反引号或 token 开头的 ( / @(
// 即 fail-closed；已成功静态求值的字面量值（可含 $ / 反引号）由候选来源标为 resolved、不经本检查。
// 括号内联表达式先在 expandPowerShellTargetCandidates 经受限制静态求值（全字面量 Join-Path / 纯字面量
// 拼接），求值失败才按 unresolved 进入拦截出口。
function hasUnresolvedPowerShellTargetSyntax(target) {
  if (typeof target !== 'string') return false;
  return /[$]/.test(target) || target.includes(String.fromCharCode(96)) || /@\(/.test(target) || /^\s*[(@]/.test(target);
}

// 未加引号写目标的变量展开：只展开同一命令里赋过字面量值的变量；任何未赋值 / 被 poison 的
// 简单变量、带冒号的 $env:X 引用或非普通变量的 $ 都保持未解析（fail-closed）。返回
// { value, unresolved } 候选数组：unresolved 只看原始模板里变量占位之外的残留语法，替换进来的
// 字面量值内容（可能含 $ / 反引号）是数据，不算未解析。同一变量多候选值时返回全部结果。
function expandPowerShellVariablesDetailed(raw, assignments) {
  if (typeof raw !== 'string') return [{ value: '', unresolved: true }];
  const variableRe = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*)(?![:A-Za-z0-9_]))/g;
  let failed = false;
  const masked = raw.replace(variableRe, (_full, braceName, plainName) => {
    const values = assignments.get((braceName ?? plainName).toLowerCase());
    if (values === undefined || values === null) failed = true;
    return 'x';
  });
  if (failed) return [{ value: raw, unresolved: true }];
  const templateUnresolved = hasUnresolvedPowerShellTargetSyntax(masked);
  const results = [];
  const expand = (text, acc) => {
    variableRe.lastIndex = 0;
    const match = variableRe.exec(text);
    if (match === null) {
      const candidate = acc + text;
      if (!results.includes(candidate)) results.push(candidate);
      return;
    }
    const before = text.slice(0, match.index);
    const values = assignments.get((match[1] ?? match[2]).toLowerCase());
    const after = text.slice(match.index + match[0].length);
    for (const value of values) expand(after, acc + before + value);
  };
  expand(raw, '');
  return results.map((value) => ({ value, unresolved: templateUnresolved }));
}

// 注释起点（词首 `#`）：行首，或前一字符是空白 / `; | & (`——`foo#bar` 里的不是注释。
// `)` **不在**集合里：`echo $(date)# > f` 的 `#` 与命令替换同属一个词（bash 先认词、再看 `#`），
// 把它当注释会将其后的真重定向整段掩成字面量（fail-open）。代价是 `(…)#` 这种以 `)` 收尾的
// 子 shell 之后的注释里的 `>` 会被多拦一次（bash 在那里确实按注释处理），方向安全。
// 引号内、算术内、heredoc 正文内的 `#` 由扫描状态与掩码排除，不在此判定。
function isCommentStart(command, index, masked) {
  if (index === 0) return true;
  // 被转义的分隔符（`a\ #b`、`a\;#b`）不是词首：bash 里它是字面量，`#` 仍在同一个词内。
  if (masked[index - 1]) return false;
  const previous = command[index - 1];
  return previous === ' ' || previous === '\t' || previous === '\r' || previous === '\n'
    || previous === ';' || previous === '|' || previous === '&' || previous === '(';
}

// heredoc 正文定位（`<<` / `<<-`）：定界串可带单/双引号，`<<-` 的定界行允许前导制表符。
// 与下方 applyPatchHeredocs 的定界解析同形不同策：这里未闭合返回 null（不掩），那里未闭合按正文到末尾
// （偏拦截）。两处对引号定界串、`<<-` 制表符、行尾 CR 的处理必须同步；改一处时另一处一起看。
// 返回 { tokenEnd, bodyStart, bodyEnd }——正文是 [bodyStart, bodyEnd)，止于定界行前；
// 找不到定界行返回 null（不掩）：单行命令里的 `<<` 没有正文，不能凭它把后续文本吞掉。
// 操作符到定界串之间同一行上的其余文本不在返回值里：调用方从 tokenEnd 继续扫描，
// `cat > src/a <<EOF` 的 `src/a` 照常是写目标。
function heredocBodyAt(command, operatorStart) {
  const len = command.length;
  let index = operatorStart + 2;
  let stripLeadingTabs = false;
  if (command[index] === '-') {
    stripLeadingTabs = true;
    index += 1;
  }
  while (index < len && (command[index] === ' ' || command[index] === '\t')) index += 1;
  let delimiter = '';
  while (index < len) {
    const ch = command[index];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      index += 1;
      while (index < len && command[index] !== quote) {
        delimiter += command[index];
        index += 1;
      }
      if (index < len) index += 1; // 闭合引号
      continue;
    }
    if (ch === '\\' && index + 1 < len) {
      delimiter += command[index + 1];
      index += 2;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ';' || ch === '|' || ch === '&' || ch === '<' || ch === '>') break;
    delimiter += ch;
    index += 1;
  }
  if (delimiter === '') return null;
  const lineBreak = command.indexOf('\n', index);
  if (lineBreak === -1) return null;
  const bodyStart = lineBreak + 1;
  let cursor = bodyStart;
  while (cursor <= len) {
    let lineEnd = command.indexOf('\n', cursor);
    if (lineEnd === -1) lineEnd = len;
    let line = command.slice(cursor, lineEnd);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if ((stripLeadingTabs ? line.replace(/^\t+/, '') : line) === delimiter) {
      return { tokenEnd: index, bodyStart, bodyEnd: cursor };
    }
    if (lineEnd >= len) break;
    cursor = lineEnd + 1;
  }
  return null;
}

// 引号 / 注释 / heredoc 感知的命令结构扫描（目的地型命令的「命令位置」与「参数段边界」共用）：
//   masked[i]     = 该位置不是 shell 结构（引号与转义字符本身、注释整行、heredoc 正文）；
//   ignoredText[i]= 该位置是**注释或 heredoc 正文**——整段不是 shell 语法，重定向判定里恒为字面量；
//                   普通引号只进 masked（是否字面量由重定向规则按掩码段行界判）；
//   heredocBody[i]= ignoredText 的**子集**：只标 heredoc 正文（不含注释）。入口 marker 扫描用它做视图——
//                   heredoc 正文是数据（文档内容），注释却正是推荐的声明形态，两者必须能分开；
//   starts        = 候选命令位置（行首，以及未加引号的 `; & | ( ) { }` 或换行之后的首个非空白位置）。
// 引号状态分三种：普通单引号（反斜杠不转义）、普通双引号（反斜杠 / PowerShell 反引号转义下一字符）、ANSI-C 的 `$'...'`
// （反斜杠转义下一字符，只有未转义的 `'` 才闭合——`$'it\'s'` 的撇号属于参数，不闭合引号）。
// 算术（`((` / `$((`）跟踪深度：算术里的 `#` 与 `<<` 不是注释 / heredoc（`((a << 2))` 是位移）。
// 注释与 heredoc 正文里的引号与 `#` 不参与引号状态：注释里的撇号（`# don't`）或正文里的 `It's`
// 不再把掩码拉过后续命令（跨行掩码段因此只来自真正的跨行引号）。
// 逐字符扫描而非字符类正则：字符类不区分引号内外（引号内的括号/分号不是命令边界），
// 也不覆盖「引号内文本含命令名」的形态——详见下方目的地型模式的注释。
function scanCommandStructure(command) {
  const len = command.length;
  const masked = new Array(len).fill(false);
  const ignoredText = new Array(len).fill(false);
  const heredocBody = new Array(len).fill(false);
  let inSingle = false;
  let inDouble = false;
  let inAnsiC = false;
  let arithmeticDepth = 0;
  for (let i = 0; i < len; i++) {
    const ch = command[i];
    if (ignoredText[i]) continue; // 已标记的注释 / heredoc 正文整段跳过（不更新引号状态）
    if (inAnsiC) {
      masked[i] = true;
      if (ch === '\\' && i + 1 < len) {
        masked[i + 1] = true;
        i += 1;
      } else if (ch === "'") {
        inAnsiC = false;
      }
      continue;
    }
    if (inSingle) {
      masked[i] = true;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      masked[i] = true;
      // 双引号里两个转义面都要认：POSIX 的 `\` 与 PowerShell 的反引号；否则
      // `"C:\Windows\"` 会被当成“引号未闭合到行尾”，其后的真重定向被整段掩掉。
      if ((ch === '\\' || ch === '`') && i + 1 < len) {
        masked[i + 1] = true;
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < len) {
      masked[i] = true;
      masked[i + 1] = true;
      i += 1;
      continue;
    }
    // 词首 `#` 起注释：掩到行尾（换行本身保留为命令分隔符），不再开引号状态。
    if (arithmeticDepth === 0 && ch === '#' && isCommentStart(command, i, masked)) {
      let end = i;
      while (end < len && command[end] !== '\n') {
        masked[end] = true;
        ignoredText[end] = true;
        end += 1;
      }
      i = end - 1;
      continue;
    }
    // heredoc：`<<` / `<<-`，不是 `<<<`（here-string），也不是重复的 `<<` 的第二字符。
    if (arithmeticDepth === 0 && ch === '<' && command[i + 1] === '<' && command[i + 2] !== '<' && command[i - 1] !== '<') {
      const heredoc = heredocBodyAt(command, i);
      if (heredoc) {
        for (let k = heredoc.bodyStart; k < heredoc.bodyEnd; k++) {
          masked[k] = true;
          ignoredText[k] = true;
          heredocBody[k] = true;
        }
        i = heredoc.tokenEnd - 1;
        continue;
      }
    }
    // 算术扩展：`((` 与 `))` 只用于跟踪深度，不产生命令位置。
    if (ch === '(' && command[i + 1] === '(') {
      arithmeticDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')' && command[i + 1] === ')' && arithmeticDepth > 0) {
      arithmeticDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === '$' && command[i + 1] === "'") {
      masked[i] = true;
      masked[i + 1] = true;
      inAnsiC = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      masked[i] = true;
      if (ch === "'") inSingle = true;
      else inDouble = true;
    }
  }
  const starts = new Set();
  let pending = true;
  for (let i = 0; i < command.length; i++) {
    if (masked[i]) continue;
    const ch = command[i];
    if (ch === ' ' || ch === '\t') continue;
    if (ch === ';' || ch === '&' || ch === '|' || ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === '\n' || ch === '\r') {
      pending = true;
      continue;
    }
    if (pending) {
      starts.add(i);
      pending = false;
    }
  }
  return { masked, starts, ignoredText, heredocBody };
}

// 参数段结束位置（引号感知）：自 from 起第一个未在引号内的段边界（`;` / `|` / `&` 或换行/回车）。
// 换行与回车都算段边界——`\r`/`\n` 任一在场都把两行命令切开（CRLF 与 LF 同判）。
// 反斜杠续行由 masked 排除（被转义的换行不截断段），跨行的单条命令不会被误截成两段。
function unquotedSegmentEnd(command, masked, from) {
  for (let i = from; i < command.length; i++) {
    if (masked[i]) continue;
    const ch = command[i];
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n' || ch === '\r') return i;
  }
  return command.length;
}

// apply_patch heredoc 正文定位（Codex 承载补丁的真实调用形态：tool_name="Bash"、补丁正文写在 command
// 文本里、载荷没有 file_path）。识别按**行语义**而非 token 形状：命令名必须是 apply_patch，其前只允许
// 空白或「同段前置命令 + 分隔符」（`cd x && apply_patch …` 可认，引号内的同名文本因不满足前缀形态不认），
// 命令名与重定向之间不得出现分隔符或别的重定向（`[^;&|<>]*` 收口）。命令名不受引号掩码影响——真实
// 载荷里有把该命令包在宿主 here-string 里传入的形态，按行文本识别才能覆盖。
// 正文止于与定界串等值的整行（`<<-` 形态允许行首制表符），**不越过定界行**——否则后续命令行会被吞进
// 正文，下游命令的参数会被读成写入目标而误拦。
// 未闭合形态按「正文到命令末尾」处理：产出与否取决于正文里是否真有补丁摘要行，最坏是多产出一个目标
// （偏拦截方向），不会漏掉补丁真正要写的文件。
// 定界符被引号包裹（<<'X' / <<"X"）时正文不做 shell 展开；裸定界符（<<X）会做参数与命令替换，
// 调用方不能把其中的摘要行当字面路径信任。
function applyPatchHeredocs(command) {
  const bodies = [];
  const startRe = /^(?:[^;&|<>]*[;&|]+[ \t]*)?[ \t]*apply_patch\b[^;&|<>]*<<(-?)[ \t]*("[^"]*"|'[^']*'|[^\s;&|<>]+)/i;
  const lines = command.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const start = startRe.exec(lines[index].replace(/\r$/, ''));
    if (!start) continue;
    const delimiter = start[2].replace(/^["']|["']$/g, '');
    if (delimiter === '') continue;
    const stripLeadingTabs = start[1] === '-';
    let bodyEnd = lines.length;
    for (let cursor = index + 1; cursor < lines.length; cursor++) {
      const line = lines[cursor].replace(/\r$/, '');
      if ((stripLeadingTabs ? line.replace(/^\t+/, '') : line) === delimiter) {
        bodyEnd = cursor;
        break;
      }
    }
    const quotedDelimiter = /^["']/.test(start[2]);
    bodies.push({ body: lines.slice(index + 1, bodyEnd).join('\n'), quotedDelimiter });
    index = bodyEnd; // 正文不再参与起始扫描（同一段正文不会被解析两次）
  }
  return bodies;
}

// 目的地型命令（cp / mv / Copy-Item / Move-Item / Remove-Item）的**段解析**（单一实现）：命令位置
// 锚定、引号感知的段边界与「开关取值不是位置参数」三件事只在这里表达一次——写目标提取
//（codexWriteTargetsFromCommand）与目录目标的 KI 展开（effectiveFileTargetsFromCommand）共用同一份分词，
// 不各扫一遍命令。返回每项 { name, namedTarget, namedSources, targetDirectory, positionals }：
//   namedTarget     = -Destination / -Dest 的取值（目的地语义）；
//   namedSources    = Copy-Item 的 -Path / -LiteralPath 取值（**源**语义；这些开关在位置参数里会被
//                     当作「吃下一个 token」的开关跳过，故必须显式读出——否则 -Path 命名源的目录
//                     拷贝在 KI 展开里没有源可配）；
//   targetDirectory = -t / --target-directory 的取值（GNU 前置目的地）；
//   positionals     = 位置参数（按书写顺序；开关与其取值不参与）。
function destinationCommandEntries(command, masked, starts) {
  const entries = [];
  const destinationRe = /(?:Copy-Item|Move-Item|Remove-Item|cp|mv)/gi;
  let destMatch;
  while ((destMatch = destinationRe.exec(command)) !== null) {
    const nameEnd = destMatch.index + destMatch[0].length;
    if (!starts.has(destMatch.index)) continue; // 非命令位置(如 `grep -n cp <file>` 的参数)
    const afterName = command[nameEnd];
    if (afterName !== undefined && !/\s/.test(afterName)) continue; // 命令名后须接空白(`cpio` 不是 `cp`)
    const segment = command.slice(nameEnd, unquotedSegmentEnd(command, masked, nameEnd));
    const named = /-(?:Destination|Dest)(?::|\s)+(\((?:"[^"]*"|'[^']*'|[^()])*\)|"[^"]*"|'[^']*'|[^\s;|&]+)/i.exec(segment);
    const targetDir = /(?:^|[\s;&|])(?:--target-directory|-t)(?:\s*=\s*|\s+)("[^"]*"|'[^']*'|[^\s;|&]+)/i.exec(segment);
    // Copy-Item 的 -Path / -LiteralPath 是源（写入目标提取的路径型模式刻意排除 Copy-Item）：
    // 取值可能是逗号分隔的数组，引号内逗号不拆；未加引号的取值按逗号拆成多个源。
    let namedSources = [];
    if (destMatch[0].toLowerCase() === 'copy-item') {
      const pathParam = /-(?:Path|LiteralPath)(?::|\s)+("[^"]*"|'[^']*'|[^\s;|&]+)/i.exec(segment);
      if (pathParam !== null) {
        namedSources = /^["']/u.test(pathParam[1]) ? [pathParam[1]] : pathParam[1].split(',');
      }
    }
    const tokens = segment.match(/\((?:"[^"]*"|'[^']*'|[^()])*\)|"[^"]*"|'[^']*'|[^\s]+/g) || [];
    const positionals = [];
    let skipValue = false;
    for (const token of tokens) {
      if (skipValue) {
        skipValue = false; // 上一个开关的取值不是位置参数
        continue;
      }
      if (token.startsWith('-')) {
        // `-Destination:<dir>` 自带取值（冒号形态）：它不是「吃下一个 token」的开关——把紧随其后的
        // 源文件名当成开关取值跳过，会让目录目标展开拿不到源（Copy-Item -Destination:dir src 逃逸）。
        const inlineValue = /^[-/][^:]*:/u.test(token);
        const flag = token.replace(/^[-/]+/, '').replace(/:.*$/, '').toLowerCase();
        skipValue = !inlineValue && DEST_VALUE_FLAGS.has(flag);
        continue;
      }
      positionals.push(token);
    }
    entries.push({
      name: destMatch[0].toLowerCase(),
      namedTarget: named === null ? null : named[1],
      namedSources,
      targetDirectory: targetDir === null ? null : targetDir[1],
      positionals,
    });
  }
  return entries;
}

// 写目标候选提取：返回 { target, unresolved } 数组（去重；同目标的任一候选未解析即保持未解析，
// fail-closed）。codexWriteTargetsFromCommand 是其字符串视图，供只需目标文本的调用方使用。
function codexWriteTargetCandidatesFromCommand(command) {
  if (typeof command !== 'string' || command.trim() === '') return [];
  const targets = [];
  let assignments = new Map();
  const addCandidate = (target, unresolved) => {
    const existing = targets.find((candidate) => candidate.target === target);
    if (existing !== undefined) {
      if (unresolved) existing.unresolved = true;
      return;
    }
    targets.push({ target, unresolved: Boolean(unresolved) });
  };
  // 目标归一化(剥引号 / 过滤空值与空设备 / 去重)——下方各模式共用,防多处口径漂移
  const addTarget = (raw) => {
    // 先求值括号包裹的静态字面量表达式 / 展开同命令内的 PowerShell 字面量变量（多候选逐个检查，
    // fail-closed），再走既有归一（变量目标与字面量目标同流判）。
    for (const candidate of expandPowerShellTargetCandidates(raw, assignments)) {
      const t = candidate.value;
      if (!t) continue;
      // 空设备不是写入目标，但"是设备"取决于执行它的 shell：
      //   - `nul` 只在 Windows 是空设备（大小写不敏感）；POSIX shell 上 `>nul` 会真的
      //     创建一个名为 nul 的文件，必须照常按写入目标判定；
      //   - `/dev/null` 在两类 shell 上都不是落盘目标；
      //   - `/dev/stdout` / `/dev/stderr` **不过滤**：它们可能被 `exec 1<>file` 之类的
      //     重定向绑定到真实文件，放行等于给出一条绕过白名单的写路径。
      const lower = t.toLowerCase();
      const isDevice =
        lower === '/dev/null' || (lower === 'nul' && process.platform === 'win32');
      if (!isDevice) addCandidate(t, candidate.unresolved);
    }
  };
  // 字面路径目标（引用定界符的 apply_patch 摘要行）：不是 PowerShell 表达式，不做变量展开/未解析判定；
  // 仅做与其它目标相同的引号剥离、空设备过滤与去重。
  const addLiteralTarget = (raw) => {
    const t = stripTargetQuotes(raw);
    if (!t) return;
    const lower = t.toLowerCase();
    const isDevice =
      lower === '/dev/null' || (lower === 'nul' && process.platform === 'win32');
    if (!isDevice) addCandidate(t, false);
  };
  // 重定向符是否落在引号 / 注释 / heredoc 正文里，由**同一份**命令结构扫描回答：下方目的地型命令
  // 复用这次扫描的 masked/starts——只算一次，不复制扫描逻辑。掩码必须早于重定向规则：候选文本由该
  // 规则先生成，而 `printf "a > b"` 里的 `>` 是引号内的字面量，不是写目标；`echo "a > b" > src/a`
  // 仍拦，且点名的是真实的 `src/a`（旧实现把引号里的 `b` 报成写目标）。
  // 两类字面量的判据不同：注释 / heredoc 正文整段不是 shell 语法（ignoredText，其中的 `>` 恒为
  // 字面量）；真引号里的 `>` 只有其掩码段**整段同一行且段尾是可信闭合引号**时才算字面量——
  // 掩码段跨行的真引号、引号到行尾仍未闭合（含 PowerShell 尾反斜杠 / 目标开引号）都按写目标判定
  // （fail-closed）。
  // 跳过候选后从该 `>` 之后继续找：候选的目标捕获可能跨过一个真实的操作符
  // （`printf "a > " > "src/a"`），继续到整个 match 之后会把它一并吞掉。
  // 代码载荷——引号内的（`bash -c "… > f"`），或经 heredoc 喂给解释器的（`bash <<'EOS' … EOS`）——
  // 与程序自身发起的写入（`node -e` / `python -c` / awk 程序）属已登记边界，不在本次收紧范围。
  const { masked, starts, ignoredText } = scanCommandStructure(command);
  assignments = collectPowerShellAssignments(command, masked, ignoredText);
  // shell 重定向(含描述符变体:> / >> / 2> / 1>>)。判定对象是候选文本里的**第一个** `>`：前缀
  // 分隔符 `(?:^|[;\s|&])` 与描述符数字都不含 `>`，故 `m[0].indexOf('>')` 就是重定向符本身。
  const redirectRe = /(?:^|[;\s|&])(?:[0-9]*>>?)\s*("[^"]*"|'[^']*'|[^\s;|&]+)/gi;
  const patterns = [
    // PowerShell **路径型**写类 cmdlet 的 -Path/-LiteralPath/-FilePath(引号内空格整体捕获并剥引号;
    // 只匹配写类 cmdlet——读类(Get-Content 等)的 -Path 不提取;同一命令内 [^;|&]*? 防跨命令)。
    // 路径型的 -Path 就是写入目标;**Copy-Item/Move-Item 不在此列**——它们的 -Path 是**源**路径
    // (见下方目的地型模式):把源取成目标正是本函数曾经的取向错误——写入目标从不被检查,
    // 源路径反而被误拦(只读命令也拦)。
    /(?:Set-Content|Add-Content|New-Item|Out-File|Remove-Item|Set-Item|Export-Csv)[^;|&]*?-(?:Path|LiteralPath|FilePath)\s+(\((?:"[^"]*"|'[^']*'|[^()])*\)|"[^"]*"|'[^']*'|[^\s;|&]+)/gi,
    redirectRe,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(command)) !== null) {
      // 只对重定向规则过滤：落在注释 / heredoc 正文里的 `>` 不是操作符；落在真引号里的 `>` 只有
      // 整段同一行且段尾可信闭合的掩码段才认作字面量（跨行 / 未闭合 / 方言歧义仍按写目标判定，fail-closed）——
      // 其余候选照旧交给 addTarget（目标归一 / 空设备过滤 / 去重语义零改动）。
      // 两种跳过都从该 `>` 之后继续找：候选的目标捕获可能跨过一个真实操作符，继续到整个 match
      // 之后会把它一并吞掉（见上方注释）。
      if (re === redirectRe) {
        const gt = m.index + m[0].indexOf('>');
        if (ignoredText[gt]) {
          re.lastIndex = gt + 1;
          continue;
        }
        if (masked[gt]) {
          let runStart = gt;
          while (runStart > 0 && masked[runStart - 1]) runStart -= 1;
          let runEnd = gt;
          while (runEnd + 1 < command.length && masked[runEnd + 1]) runEnd += 1;
          let startLine = 0;
          for (let li = 0; li < runStart; li++) if (command[li] === '\n') startLine += 1;
          let endLine = startLine;
          for (let li = runStart; li <= runEnd; li++) if (command[li] === '\n') endLine += 1;
          // 只有**可信闭合**的单行掩码段才是字面量：段尾必须是未被 `\` / 反引号转义的闭合引号。
          // 引号未闭合到行尾时（如 PowerShell 的 `"C:\Windows\"`），段尾不是引号——按写目标判定。
          const closing = command[runEnd];
          // 掩码段里若出现 \" 或反引号+引号，闭合位置依赖方言（bash 的转义 vs PowerShell 的普通字符），
          // 不能用“段尾是引号”来信任：`Get-ChildItem "C:\Windows\" > "src/a"` 的段尾其实是目标的
          // 开引号。此类段一律按写目标判定（fail-closed；BASE 也拦，方向安全）。
          const runText = command.slice(runStart, runEnd + 1);
          const dialectAmbiguous = /\\"|`"/.test(runText);
          const trustedClosing = (closing === '"' || closing === "'")
            && command[runEnd - 1] !== '\\' && command[runEnd - 1] !== '`'
            && !dialectAmbiguous;
          if (trustedClosing && startLine === endLine) {
            re.lastIndex = gt + 1;
            continue;
          }
        }
      }
      if (re !== redirectRe) {
        // PowerShell 参数数组：路径型 cmdlet 的 -Path 以逗号分隔多个目标时，正则只会捕获
        // 前一项（如 (Join-Path '.specs' 'ok'),src/evil.md），或把多个裸目标捕成一个含逗号
        // token（如 .specs/a,..\outside）。两者都无法静态证明为单个目标，按未解析
        // fail-closed 拦截，避免只检查第一项/把数组当字面路径。
        const rawArg = m[1];
        const next = command.slice(m.index + m[0].length);
        const quotedArg = rawArg.startsWith('"') || rawArg.startsWith("'");
        const parenthesizedArg = rawArg.startsWith('(') && rawArg.endsWith(')');
        if (/^\s*,/.test(next) || (!quotedArg && !parenthesizedArg && rawArg.includes(','))) {
          addCandidate(stripTargetQuotes(rawArg), true);
          continue;
        }
      }
      addTarget(m[1]);
    }
  }
  // **目的地型**命令(与上方 .NET File API 的 Copy/Move 分支同向:写目标是第二参数):
  //   Copy-Item / Move-Item / Remove-Item  与位置型形态 cp / mv
  // 目标按命令语义分层取值:① `-Destination`/`-Dest`;② GNU 前置目的地
  // `-t <dir>` / `--target-directory[= ]<dir>`(目的地是开关取值,不是位置参数);
  // ③ 兜底取**最后一个位置参数**(`Copy-Item <src> <dst>` / `cp <src> <dst>`)。
  // 命令位置锚定(行首/未加引号的命令分隔符或换行之后才认命令名):命令名与短名同样出现在普通
  // 参数、路径片段与被检索文本里——不锚定会把 `grep -n cp <file>` 的 <file> 取成写入目标。
  // 锚定与分段都走引号感知扫描(不用字符类正则),因为字符类不区分引号内外、也不认得跨行:
  //   ① `[;&|(){}]` 会把 `printf '(cp CLAUDE.md)'` 引号内的括号当成命令边界,括号里的文本被读成
  //      写命令 → 合法命令被拦(误拦);② 段捕获 `[^;|&]*` 会跨行吞并——`cp <src> <dst>` 后跟另一
  //      行命令时,「最后一个位置参数」取到下一行的参数,真正被写的 <dst> 反而从不被检查(逃逸)。
  // 非命令位置的内嵌形态(如 powershell -Command "…")不提取,属命令级检测的既有边界。
  // 命令结构与引号/注释/heredoc 掩码取自**本函数开头那一次**扫描（同一口径只算一次，此处不重复扫描）。
  // 命令段解析（命令位置锚定 / 段边界 / 开关取值）在 destinationCommandEntries 单点实现——本处只按
  // 目的地语义取值，与目录目标的 KI 展开（effectiveFileTargetsFromCommand）共用同一份分词。
  for (const entry of destinationCommandEntries(command, masked, starts)) {
    if (entry.namedTarget !== null) {
      addTarget(entry.namedTarget);
      continue;
    }
    // GNU 前置目的地:只把 `-t` 当普通开关跳过取值并不够——那样仍会取到最后一个位置参数
    // (即源,通常在白名单内)而真正被写的目录不被检查(fail-open)。
    if (entry.targetDirectory !== null) {
      addTarget(entry.targetDirectory);
      continue;
    }
    // 位置形态:取最后一个位置参数——开关与开关取值不参与(Remove-Item 无 -Destination 语义,
    // 其 -Path 由上方路径型模式按既有语义提取,此处只兜底纯位置形态)。
    addTarget(entry.positionals.length > 0 ? entry.positionals[entry.positionals.length - 1] : '');
  }
  // .NET File API:写 API 的目标参数按语义区分——WriteAll*/AppendAll*/Delete 目标 = 第一参数;
  // Copy(source, destination) / Move(source, destination) 目标 = 第二参数(第一参数是源路径,守卫应检查写入目标)
  const apiRe = /\[System\.IO\.File\]::(WriteAllText|WriteAllBytes|AppendAllText|WriteAllLines|Copy|Move|Delete)\s*\(\s*(\((?:"[^"]*"|'[^']*'|[^(),])*\)|"[^"]*"|'[^']*'|[^,\s)]+)(?:\s*,\s*(\((?:"[^"]*"|'[^']*'|[^(),])*\)|"[^"]*"|'[^']*'|[^,\s)]+))?/gi;
  let m;
  while ((m = apiRe.exec(command)) !== null) {
    const isCopyMove = m[1] === 'Copy' || m[1] === 'Move';
    const rawTarget = (isCopyMove ? m[3] : m[2]) || '';
    for (const candidate of expandPowerShellTargetCandidates(rawTarget, assignments)) {
      const t = candidate.value;
      if (t && t !== 'NUL' && t !== '/dev/null') addCandidate(t, candidate.unresolved);
    }
  }
  // apply_patch heredoc 的补丁摘要行（见上方 applyPatchHeredocs）：`*** Update File: <p>` /
  // `*** Add File: <p>` / `*** Delete File: <p>` / `*** Move to: <p>` 各带一个写入目标，
  // 抽取后与其余形态**同流**——本函数的返回值既是白名单判定的输入，也是最小保护集判定的输入
  // （调用方共用），故此处不新增第二份判定；路径归一与同一性比较沿用既有 resolveWriteTarget 与
  // protocol-utils 的包含性判据。带引号定界符（<<'PATCH' / <<"PATCH"）抑制 shell 展开，摘要行按
  // 字面路径处理；裸定界符（<<PATCH）仍会做 shell 变量/命令替换，继续按 PowerShell 目标检查
  // （$ / 反引号 / $(...) 等未解析形态 fail-closed，避免摘出其中的逃逸目标）。
  const patchHeaderRe = /^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s*(.+?)\s*$/;
  for (const { body, quotedDelimiter } of applyPatchHeredocs(command)) {
    for (const rawLine of body.split('\n')) {
      const header = patchHeaderRe.exec(rawLine.replace(/\r$/, ''));
      if (!header) continue;
      if (quotedDelimiter) addLiteralTarget(header[1]);
      else addTarget(header[1]);
    }
  }
  return targets;
}

function codexWriteTargetsFromCommand(command) {
  return codexWriteTargetCandidatesFromCommand(command)
    .map((candidate) => candidate.target);
}

// 目录型目的地会展开出「<目录>/<源文件名>」这类**有效文件目标**的命令（KI 门专用）：移动与拷贝同
// 语义——源 / 目的取值都在 destinationCommandEntries 里单点表达，本集合只声明哪些命令词参与展开。
const DIRECTORY_DESTINATION_COMMANDS = new Set(['cp', 'copy-item', 'mv', 'move-item']);

// 目录型**拷贝 / 移动**的**有效文件目标**（KI 门专用）：cp / mv / Copy-Item / Move-Item 把文件放进
// 一个**已存在的目录**时，真正落笔的是 `<目录>/<源文件名>`——目录串里没有文件名，KI 文件名判据
//（以及「父目录是否本 change」）都看不见它，而 .specs/ 白名单会放行目录目标（如 review 相位
// `cp /tmp/KNOWN-ISSUES.md .specs/<change>/` 或 `mv /tmp/KNOWN-ISSUES.md .specs/<change>/`）。
// 移动与拷贝的源 / 目的语义相同（源 = 命名源 + 位置参数，目的 = -Destination / -t / 最后一个位置参数）：
// 只展开拷贝类会让「换个命令词」绕开 KI 门。
// 边界：目录不存在 / 不可读 / 非目录 ⇒ 不展开（操作本身会失败，不做猜测）。返回调用方拼写的路径串，
// 归一 / 根外 / 物理落点仍走 resolveWriteTarget（不新增第二份路径解析）；结果**只进 KI 门**——
// 白名单判定仍只用 codexWriteTargetsFromCommand 的返回值，非 KI 的拷贝 / 移动行为零变化。
async function effectiveFileTargetsFromCommand(command) {
  if (typeof command !== 'string' || command.trim() === '') return [];
  const { masked, starts, ignoredText } = scanCommandStructure(command);
  const assignments = collectPowerShellAssignments(command, masked, ignoredText);
  const targets = [];
  for (const entry of destinationCommandEntries(command, masked, starts)) {
    if (!DIRECTORY_DESTINATION_COMMANDS.has(entry.name)) continue;
    const destinationRaw = entry.namedTarget ?? entry.targetDirectory
      ?? (entry.positionals.length > 0 ? entry.positionals[entry.positionals.length - 1] : '');
    const destinationCandidates = expandPowerShellTargetCandidates(destinationRaw, assignments)
      .map((candidate) => candidate.value)
      .filter((token) => token !== '');
    if (destinationCandidates.length === 0) continue;
    const explicitDirectory = entry.namedTarget !== null || entry.targetDirectory !== null;
    // 源 = 命名源（Copy-Item -Path / -LiteralPath）+ 位置参数：显式目的地形态下所有位置参数都是源；
    // 位置形态下最后一个位置参数是目的地，其余才是源。
    const sourceTokens = explicitDirectory
      ? [...entry.namedSources, ...entry.positionals]
      : [...entry.namedSources, ...entry.positionals.slice(0, -1)];
    const sourceCandidates = sourceTokens
      .flatMap((token) => expandPowerShellTargetCandidates(token, assignments).map((candidate) => candidate.value))
      .filter((token) => token !== '');
    for (const destination of destinationCandidates) {
      const sources = sourceCandidates.filter((token) => token !== destination);
      if (sources.length === 0) continue;
      let isDirectory = false;
      try {
        isDirectory = (await fs.stat(path.resolve(runRoot, destination))).isDirectory();
      } catch {
        isDirectory = false; // 不存在 / 不可读 / 非目录 ⇒ 不展开（拷贝本身会失败）
      }
      if (!isDirectory) continue;
      for (const source of sources) {
        const base = path.basename(source.replace(/[\\/]+$/u, ''));
        if (base === '' || base === '.' || base === '..') continue;
        const effective = path.join(destination, base);
        if (!targets.includes(effective)) targets.push(effective);
      }
    }
  }
  return targets;
}

// writeWhitelist 路径支持 <change-id> 占位符(与 artifacts paths 同机制——协议复用自动适配
// 当前 change;无 activeChange 时字面匹配保底)
function replaceChangeId(prefix, activeChange) {
  return (typeof prefix === 'string' && prefix.includes('<change-id>') && activeChange)
    ? prefix.replaceAll('<change-id>', activeChange)
    : prefix;
}

// 白名单判定(共享):目标相对路径前缀匹配(含 <change-id> 占位符替换)——file_path 路径与
// Codex Bash 命令写入路径两条判定共用,避免两处逻辑漂移
function targetAllowed(targetRel, whitelist, activeChange) {
  return whitelist.some(prefix => {
    const p = replaceChangeId(prefix, activeChange);
    return p === '' || targetRel.startsWith(p);
  });
}

// worktree 隔离区判定(共享):CC 的隔离委托把子代理工作区放在 <项目根>/.claude/worktrees/<agent-id>/
// 下。子代理在该区内写源码是设计意图(见上方 phase 白名单注释「源码由 worktree 子代理写」);
// 但 runRoot 锚定到主仓后(v1.5.0-rc.2 引入的锚定链),区内路径被相对化为
// .claude/worktrees/<id>/...,不在协调者白名单内 —— 子代理被误判为协调者而遭拦截
// (回归:rc.2 之前 runRoot 取 cwd=worktree,区内无 state 故按设计放行)。
// 该区与主仓状态隔离(区内无 state 文件),故按隔离区语义放行;内容边界仍由 TASK write_files
// 与提交子集校验约束。判据用归一化后的相对路径(防 ../../ 穿越绕过)。
// 单一实现:file_path 判定与 Bash 命令写入判定共用同一函数——两条判定路径必须同语义,
// 否则同一路径会因所选工具而异(Write/Edit 放行、Bash 重定向被拦)。
// 隔离区根（项目根相对，POSIX 形态）——词法判定与物理判定共用同一常量：隔离区位置是安全边界
// 的一部分，变更只应改这一处（两处各写一份字面量必然漂移）。
const AGENT_WORKTREE_ROOT_REL = '.claude/worktrees';
function isInsideAgentWorktree(targetRel) {
  if (typeof targetRel !== 'string' || targetRel === '') return false;
  const normalized = path.posix.normalize(targetRel.replaceAll('\\', '/'));
  return normalized.startsWith(AGENT_WORKTREE_ROOT_REL + '/');
}

// worktree 隔离区的**物理**包含性判定（与上方词法判定的配对条件，放行的前置）：
// 词法前缀匹配只证明"路径字符串以隔离区前缀开头"，证明不了"写入真的落在隔离区内"——
// `.claude/worktrees/<id>/link/src/x.mjs` 中的 `link` 若是指向区外的符号链接/junction，
// 词法判定照样命中（该放行又在各自的白名单判定**之前**返回，没有任何后续校验能兜住）。
// 判据（fail-closed：不能证明落在区内即不放行）：
//   ① 自项目根逐分量 lstat——任一分量为符号链接/junction（Windows 两者在 lstat 下同为
//      symbolic link）即拒：其真实落点不受词法位置约束；
//   ② 每个已存在分量的真实路径须仍在项目根内（防项目根自身被链接分量替换的异常形态）；
//   ③ 首个不存在的分量之后按「最近已存在祖先的真实路径 + 余下分量」推导落点——目标文件/
//      目录尚不存在是常态（新建文件时目标必然不存在），不能因此拒判；
//      落点须位于 <真实项目根>/.claude/worktrees/ 之下（隔离区语义的物理版本）；
//   ④ 解析类故障（EACCES/ELOOP/悬挂链接/其它异常）一律拒。
// 性能：仅当词法前缀命中时才执行——普通协调者会话零开销；命中时每次至多 O(路径深度) 次
// lstat/realpath，且判定的路径形态固定（隔离区路径深度有限）。
async function agentWorktreeWriteStaysIsolated(targetRel) {
  let realRoot;
  try {
    realRoot = await fs.realpath(runRoot);
  } catch {
    return false;
  }
  const segments = targetRel
    .replaceAll('\\', '/')
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');
  let cursor = runRoot;
  let physicalCursor = realRoot;
  let existingSegments = 0;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    let stat;
    try {
      stat = await fs.lstat(cursor);
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ) {
        break; // 余下分量为待新建——落点由最近已存在祖先的真实路径推导（见 ③）
      }
      return false; // 其它故障 fail-closed
    }
    if (stat.isSymbolicLink()) return false;
    let real;
    try {
      real = await fs.realpath(cursor);
    } catch {
      return false;
    }
    if (!workflowPathInside(realRoot, real)) return false;
    physicalCursor = real;
    existingSegments += 1;
  }
  const destination = path.resolve(physicalCursor, ...segments.slice(existingSegments));
  return workflowPathInside(
    path.join(realRoot, ...AGENT_WORKTREE_ROOT_REL.split('/')),
    destination,
  );
}

// W4: state 文件禁手动工具写（directOverride 授权约束的写入路径物理控制）——
// 运行时状态文件（.flow-comet/flow-comet-state.json）是机器字段文件，只能由脚本通道（workflow-state 的
// execution-mode/record/init 等命令）管理；任何工具写（Write/Edit/Bash 命令级）→ BLOCK
// （fail-closed）。hook 拦工具不拦脚本——脚本通道天然不触发 PreToolUse，不受影响。
// 与 M1 归档白名单收窄同型：保护机器文件不被越权手改（含 direct 模式下白名单 [''] 曾
// 放行 state 写入的 fail-open 缺口——执行者自切 direct 越权写的物理入口）。
// 大小写变体闭合：win32/darwin 文件系统大小写不敏感，`.Flow-Comet/Flow-Comet-
// State.json` 与机器状态文件指向同一实体——目标路径先 toLowerCase() 再与机器状态相对路径
// 比较，变体同等 BLOCK（精确等值比较会被变体绕过 → fail-open）。其他平台
// （大小写敏感文件系统）变体是不同文件，保持精确等值比较（不误拦合法路径）。
// 取值唯一来源 = state-schema.mjs 的 RUNTIME_STATE_PATH（项目根相对的 POSIX 路径）。
// 本文件不再硬编码该路径——命名空间/文件名变更只改 state-schema.mjs 一处。
const STATE_FILE_REL = RUNTIME_STATE_PATH;
// 平台大小写判据单源在 lifecycle-kernel（与内核路径归一 / 协议包含性同口径）。
const CASE_INSENSITIVE_FS = isCaseInsensitivePlatform();
function blockedStateFileTarget(targetRel) {
  return CASE_INSENSITIVE_FS
    ? targetRel.toLowerCase() === STATE_FILE_REL
    : targetRel === STATE_FILE_REL;
}

function blockStateFileWrite(target) {
  hookBlock(
    `BLOCKED: state 文件 "${target}" 禁手动工具写（机器字段由脚本通道管理——execution-mode/record/init 等命令正常）`,
    '恢复: 用 workflow-state.mjs 的 execution-mode 等命令管理状态；禁止手改 state 机器字段'
  );
}

// ── 身份判据（ADR-014 决策 2：三平台同一、无平台分支）────────────────────────────
// 载荷 `agent_id` 在场（CC / Codex 原生子代理，真机载荷实测形态）或**桥接通道自证在场**且环境变量
// FLOW_COMET_AGENT_DEPTH 为正整数（dsh 桥接透传）⇒ 子代理语义。两输入面归并为**一个**判据
// （消费方只问「是不是子代理」），不得下沉为 `if (platform === ...)` 之类的平台分支。
// dsh 面按**实现位置修订**（规划期落定）：桥接只把委派深度透传进环境变量，身份判定与保护集判定的
// 整条都归本文件独占——桥接不再持有任何一份判定，两侧没有分叉的余地（归因以本节为准）。
// env 面的作用域收紧：CC / Codex 生成的 hook **直接**调用本文件、并不自证是 dsh——
// 只看深度变量时，该变量一旦被继承进这些 hook 的进程环境（父进程导出 / 包装脚本转发），守卫就会在
// phase / worktree / runRoot 检查**之前**走子代理路径返回，只剩最小保护集兜底。故桥接在注入深度的
// 同时注入**通道标记** FLOW_COMET_AGENT_DEPTH_SOURCE=dsh-bridge；env 面身份**要求两者同时在场**
// （标记缺失或值不符 ⇒ 恒按协调者语义，即便深度为正整数）——判据只读环境变量，**不从载荷形状
// 推断桥接**（载荷形状是宿主合同，不是通道证据）。
// 取值形态按实证收窄：载荷面只认**非空字符串**（空串 / 缺失 / 非字符串一律非身份）；env 面只认
// **纯十进制正整数字符串**（"0" = 协调者 ⇒ 非身份；空串 / 负数 / 小数 / 带杂质一律非身份）；
// 通道标记只认**精确等值**（大小写 / 空白变体一律不认）。
// 收窄方向是 fail-closed：不命中的形态退回既有路径判定——该回退态即 AC-2 (b) 写死的「维持现状」，
// 不得读成新判据的放宽。
function payloadAgentIdentity(input) {
  if (!input || typeof input !== 'object') return '';
  const raw = input.agent_id;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : '';
}

function agentDepthIdentity(value) {
  if (typeof value !== 'string') return 0;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  const depth = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(depth) && depth > 0 ? depth : 0;
}

// 桥接通道自证（取值与守卫侧判据同源的常量放在本文件——单一实现，桥接只按同一字面注入）：
// 标记在场才说明这次调用来自 dsh 桥接；标记不在场 ⇒ env 面身份恒为 0（继承来的深度变量不作数）。
const BRIDGE_DEPTH_CHANNEL_MARKER = 'dsh-bridge';
function bridgedAgentDepthIdentity() {
  if (process.env.FLOW_COMET_AGENT_DEPTH_SOURCE !== BRIDGE_DEPTH_CHANNEL_MARKER) return 0;
  return agentDepthIdentity(process.env.FLOW_COMET_AGENT_DEPTH);
}

function subagentIdentity(input) {
  return payloadAgentIdentity(input) !== '' || bridgedAgentDepthIdentity() > 0;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, '..');
// ── 调用级根上下文（本次工具调用的 change 根与协议）────────────────────────────────────
// 旧实现把运行根钉在模块加载时的 env/cwd 上。树里的 change 要求同一个守卫在**每次调用**里重新回答
// 「这次写到哪个根」：根 = 目标 change 的状态与工件所在目录，证据只有三类（文件目标的绝对路径 /
// dsh 的 args.workdir / 命令内绝对路径）+ claim（会话目标 change 及其当前允许写根）+ 会话根 state。
// 判定单源在 lib/change-root.mjs（本文件只消费结论），因此判定顺序固定为：stdin 单次读 → 身份
// （ADR-014 决策 2/3：身份先于路径判据）→ 载荷/目标 → 根 → 协议/state（DESIGN 的守卫重排）。
// 本进程 = 一次工具调用（宿主每次调用新起进程），故 runRoot / protocolPath 是**调用级**量：在 main
// 内解析后写入，供下方既有判据（写入目标解析 / 保护集 / 白名单 / KI 门 / 链接拒绝）共用；它们不跨
// 调用共享，也不再有「模块加载时固定」的形态。解析之前读到 null 即抛（fail-closed，不静默落到 cwd）。
let runRoot = null;
let protocolPath = null;

// 会话根 = 平台给会话的项目根（不是工具 cwd）。候选链与旧兜底链同序，只把「项目标记」换成
// change-root 的根标记（三平台同一条，不再只认 .claude）：
//   ① FLOW_COMET_SESSION_ROOT（桥接按会话 header 透传；claims 落在这里，与工具根不同）
//   ② FLOW_COMET_RUN_ROOT（测试/受限环境显式锚定）
//   ③ CLAUDE_PROJECT_DIR（Claude Code 在 hook env 注入会话根）
//   ④ 载荷 cwd（Codex / CC 的会话根；只作兜底——它不随工具 cwd 变化）
//   ⑤ 自 cwd 逐级向上锚定最近祖先 → ⑥ 兜底 cwd
// env/载荷候选要求「存在且带根标记」，陈旧/无效值不采纳（漂移会话不会按错误根判协议/状态）。
function resolveSessionRoot(hookInput) {
  const explicit = resolvePathCandidate(process.env.FLOW_COMET_SESSION_ROOT);
  if (explicit !== null && defaultProbe.isDirectory(explicit) && hasRuntimeNamespace(explicit)) {
    return { root: explicit, source: 'session-root-env' };
  }
  const candidates = [
    ['run-root-env', process.env.FLOW_COMET_RUN_ROOT],
    ['claude-project-dir', process.env.CLAUDE_PROJECT_DIR],
    ['payload-cwd', hookInput && typeof hookInput === 'object' ? hookInput.cwd : null],
  ];
  for (const [source, value] of candidates) {
    const resolved = resolvePathCandidate(value);
    if (resolved === null) continue;
    if (fsExistsSync(resolved) && rootMarkerAt(resolved) !== null) return { root: resolved, source };
  }
  let current = path.resolve(process.cwd());
  for (;;) {
    if (rootMarkerAt(current) !== null) return { root: current, source: 'ancestor-anchor' };
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return { root: path.resolve(process.cwd()), source: 'cwd' };
}

// 显式会话根只作**提示**：必须是带运行时命名空间（或平台安装面）的目录——否则一个陈旧 / 误继承的
// 环境变量会把 claim 的落点与「目标 change 的回退根」一起带偏（claim 读不到 = 跨根判据静默失效，
// 而回退根又直接决定按谁的节点白名单判）。与身份通道的环境变量作用域收紧同一条纪律：env 面只作
// 提示，取值形态与前提由守卫自己校验。
function hasRuntimeNamespace(root) {
  return rootMarkerAt(root) !== null || fsExistsSync(path.join(root, ...RUNTIME_DIR.split('/')));
}

// env / 载荷路径的归一（单一入口）：先按盘符根形态归一（win32 的 /d/... 写法），再绝对化。
// 非字符串 / 空串 → null（调用方跳过该候选，不按空值猜根）。
function resolvePathCandidate(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const normalized = normalizeToolWorkdir(value);
  if (typeof normalized !== 'string' || normalized === '') return null;
  return path.resolve(normalized);
}

// 会话 id（claim / 交接锁的键）：载荷 session_id（CC / Codex 的 hook 载荷）> env FLOW_COMET_SESSION_ID
// （桥接按会话 header 透传）。形态收窄由 change-claim 的 normalizeSessionId 单源判定（该值会进文件名，
// 放宽等于开放路径穿越）。取不到 → null = 本会话没有 claim（按会话根 state.activeChange 回退）。
function sessionIdFromHook(hookInput) {
  const payload = hookInput && typeof hookInput === 'object' && typeof hookInput.session_id === 'string'
    ? hookInput.session_id
    : '';
  const fromEnv = typeof process.env.FLOW_COMET_SESSION_ID === 'string' ? process.env.FLOW_COMET_SESSION_ID : '';
  return normalizeSessionId(payload) ?? normalizeSessionId(fromEnv) ?? null;
}

// 工具证据（change-root 的三类之一）：只放**绝对**路径。相对目标按什么根解释取决于判定根本身，
// 把它当证据等于用被判定对象证明自己（已接受的边界：相对路径按会话根 / claim 根解释）。
function isAbsoluteToolPath(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed !== ''
    && (path.isAbsolute(trimmed) || path.posix.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed));
}

function buildToolEvidence(hookInput) {
  const evidence = [];
  const toolInput = hookInput && typeof hookInput === 'object' && hookInput.tool_input && typeof hookInput.tool_input === 'object'
    ? hookInput.tool_input
    : null;
  // dsh 的 Bash 带 args.workdir（真 cwd）：它是「工具根」的直证，比会话根强。
  const workdir = toolInput && typeof toolInput.workdir === 'string' ? toolInput.workdir : null;
  if (isAbsoluteToolPath(workdir)) evidence.push({ kind: 'workdir', path: workdir.trim(), write: false });
  // 桥接契约（工具根 ≠ 会话根）：两个 env 同时在场时 FLOW_COMET_RUN_ROOT 是**工具根**，只作工具证据；
  // 只有它一个时它是会话根（既有语义），不再重复成证据。
  const sessionRootEnv = resolvePathCandidate(process.env.FLOW_COMET_SESSION_ROOT);
  const runRootEnv = resolvePathCandidate(process.env.FLOW_COMET_RUN_ROOT);
  if (sessionRootEnv !== null && runRootEnv !== null) {
    evidence.push({ kind: 'workdir', path: runRootEnv, write: false });
  }
  if (hookInput && typeof hookInput === 'object' && hookInput.tool_name === 'Bash') {
    for (const token of codexWriteTargetsFromCommand(toolInput ? toolInput.command : null)) {
      if (isAbsoluteToolPath(token)) evidence.push({ kind: 'command-path', path: token.trim(), write: true });
    }
    return evidence;
  }
  const filePath = toolFilePathFromHookInput(hookInput);
  if (isAbsoluteToolPath(filePath)) evidence.push({ kind: 'file-target', path: filePath.trim(), write: true });
  return evidence;
}

// 根解析（一次调用解析一次）：claim 由 change-claim 读、根由 change-root 判，本文件不复制判据。
// claim 在场但过期 / 损坏 / 读不出 → 失败（跨根判据失去依据，不能退回会话根猜）；没有 claim 是常态
// （按会话根 state.activeChange 定目标，与既有语义一致）。
async function resolveGuardRoot(hookInput) {
  const sessionRoot = resolveSessionRoot(hookInput);
  const sessionId = sessionIdFromHook(hookInput);
  let claim = null;
  if (sessionId !== null) {
    const read = await readClaim(sessionRoot.root, sessionId);
    if (read.state === 'valid') {
      claim = read.claim;
    } else if (read.state !== 'absent') {
      const messages = read.problems.map((item) => item.message);
      return {
        ok: false,
        sessionRoot: sessionRoot.root,
        sessionId,
        headline: 'BLOCKED: 会话 claim 不可用，跨根写入判据无从成立——' + messages.join('；'),
        detail: '恢复: 在入口重新声明目标 change（' + CLAIM_MARKER_USAGE + '）后重试；不要在过期/损坏的 claim 上继续写',
      };
    }
  }
  let resolution;
  try {
    resolution = resolveChangeRoot({
      sessionRoot: sessionRoot.root,
      claim,
      evidence: buildToolEvidence(hookInput),
      platform,
      osPlatform: process.platform,
    });
  } catch (error) {
    return {
      ok: false,
      sessionRoot: sessionRoot.root,
      sessionId,
      headline: 'BLOCKED: 守卫无法解析本次调用的 change 根（' + (error && error.message ? error.message : String(error)) + '）',
      detail: '恢复: 确认会话根、目标 change 的 claim 与根内 state/安装面完好后重试（恢复命令见技能册的根/cwd 提示）',
    };
  }
  if (!resolution.ok) {
    return {
      ok: false,
      sessionRoot: sessionRoot.root,
      sessionId,
      headline: 'BLOCKED: ' + resolution.message,
      detail: resolution.recovery + (resolution.detail ? '（' + resolution.detail + '）' : ''),
    };
  }
  const root = typeof resolution.root === 'string' && resolution.root !== '' ? resolution.root : sessionRoot.root;
  return { ok: true, sessionRoot: sessionRoot.root, sessionRootSource: sessionRoot.source, sessionId, claim, resolution, root };
}

// 根内协议：根 = 树时用树内副本（协议必须在判定根内）。优先级与引擎族同序（state-schema 的单源选择器）：
//   state.protocolPath（init 持久化绑定；存在即独占，不静默回退）
//   > FLOW_COMET_PROTOCOL（必须落在根内——别的根的协议判不了当前根）
//   > 根内安装面的 reference/workflow-protocol.json
// 根内没有可用协议即抛：协议不可得则门禁与白名单都无从判定，按别的根判就是判错对象（fail-closed）。
function resolveProtocolForRoot(root, state) {
  const bound = state && typeof state === 'object' && typeof state.protocolPath === 'string'
    ? (normalizeToolWorkdir(state.protocolPath) ?? '')
    : '';
  if (bound !== '') {
    const resolved = resolveRootProtocol({ root, protocolPath: bound, platform, osPlatform: process.platform });
    if (resolved.path === null || resolved.code === CHANGE_ROOT_CODES.PROTOCOL_OUTSIDE_ROOT) {
      throw new Error('state.protocolPath 指向的协议不在当前根内或不可解析（' + bound + '，根 ' + root
        + '）——绑定存在即独占，不回退环境变量/默认协议；修正 state.protocolPath 或移除绑定后重试');
    }
    return resolved.path;
  }
  const envProtocol = typeof process.env.FLOW_COMET_PROTOCOL === 'string' ? process.env.FLOW_COMET_PROTOCOL.trim() : '';
  const resolved = resolveRootProtocol({
    root,
    protocolPath: envProtocol === '' ? null : envProtocol,
    platform,
    osPlatform: process.platform,
  });
  if (resolved.path === null) {
    throw new Error('当前根内没有协议副本（根 ' + root + '）——协议必须在判定根内：把安装面装进该根后再重试，'
      + '或把 FLOW_COMET_PROTOCOL 指到根内副本；不要用别的根的协议判定当前根');
  }
  return resolved.path;
}

// 根内相位状态（本次判定用）：旧实现的早期读法同语义——不存在 / 读不出都不阻断，只让节点上下文为空。
// 文件存在但读不出时 present=true / readable=false：隔离区判据据此停下（见 agentWorktreeChangeState）。
async function rootStateRead(root) {
  const file = path.join(root, ...STATE_FILE_REL.split('/'));
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return { present: false, readable: true, state: null };
    return { present: true, readable: false, state: null, detail: error && error.code ? error.code : String(error) };
  }
  try {
    const state = JSON.parse(text.replace(/^\uFEFF/, ''));
    return { present: true, readable: true, state };
  } catch {
    return { present: true, readable: false, state: null, detail: '不是合法 JSON' };
  }
}

// 建立本次调用的根上下文：解析根 → 写入调用级 runRoot → 读根内相位状态 → 选根内协议（可能抛）。
async function establishGuardRoot(hookInput) {
  const resolved = await resolveGuardRoot(hookInput);
  if (!resolved.ok) return resolved;
  runRoot = resolved.root;
  const phaseRead = await rootStateRead(runRoot);
  protocolPath = resolveProtocolForRoot(runRoot, phaseRead.state);
  const context = { ...resolved, phaseRead };
  // 交接锁 / 种子清单：每条相关写入都要读一次，按调用缓存（一次工具调用只读一份事实）。
  context.handoverLockRead = lazyOnce(() => readHandoverLock(context.root));
  // 持有者的滑动 TTL：只有交接持有者写共享集时才续期（一次调用一次，lazy 缓存）。
  context.handoverLockTouch = lazyOnce(() => touchHandoverLock(context.root, { sessionId: resolved.sessionId }));
  context.seedListRead = lazyOnce(() => readSeedList(context.root));
  return context;
}

function lazyOnce(factory) {
  let cached = null;
  return () => {
    if (cached === null) cached = factory();
    return cached;
  };
}

// ── 入口 marker 的写出口（claim / 交接锁）──────────────────────────────────────────────────
// 为什么写在这里：claim 以平台 session id 为键，而会话 id 只有本守卫拿得到（引擎不读 claim，桥接只透传
// 会话 id）。设计把写者钉在「拿得到会话 id 的那一侧」，于是 writeClaim / beginHandover / endHandover 的
// 生产调用只可能落在本文件——换个地方写就得自己再解析一次会话 id，等于造出第二个归属来源。
// 为什么在既有判定链**之前**写：同一行里「先声明 claim、再写目标」的调用必须按刚写下的事实判——
// 否则声明的那一次自己仍按旧事实判，跨根判据要等下一次调用才生效。
// 扫描面刻意只有**命令承载字段**（Bash 类工具的 tool_input.command；dsh 桥接把各平台的命令工具都归一
// 成 Bash）：Write / Edit 的内容里出现 marker 只是文档引用，扫它等于让一份说明书给会话开写面。
// 身份通道（子代理）在此之前就已短路返回：子代理与父会话共用载荷里的 session id，让它改写 claim /
// 抢交接锁等于把父会话的归属交给被委派方——既有语义里子代理没有这条写面。
function commandTextFromHookInput(input) {
  if (!input || typeof input !== 'object' || input.tool_name !== 'Bash') return null;
  const toolInput = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : null;
  return toolInput !== null && typeof toolInput.command === 'string' ? toolInput.command : null;
}

// 每次写入一条事实行，让「marker 已落盘」在 hook 输出里看得见（文件落在会话根 / 交接目标根，输出是
// 唯一能当场确认写没写的地方）。Codex 的 stdout 是严格 schema（allow 只认 {}），故 Codex 走 stderr。
function noteEntryWrite(line) {
  if (isCodex) console.error(line);
  else console.log(line);
}

// marker 扫描视图：把 **heredoc 正文**掩成空白（换行原样保留），命令与注释保持可见。
// 为什么：`cat > doc <<EOF` 的正文是**数据**（文档内容），不是命令——文档里举例的 marker 被当成声明，
// 会给会话绑错 change（后续写全按错误的允许写根判），甚至凭空占一把交接锁妨碍别人收尾。视图复用
// 写目标提取的同一份命令结构扫描（`scanCommandStructure` 的 `heredocBody`），本文件不另写 shell 语法判定；
// 注释行**不**掩——入口声明的推荐形态就是命令里的注释行。
function markerScanText(command) {
  const { heredocBody } = scanCommandStructure(command);
  if (!heredocBody.includes(true)) return command;
  const characters = command.split('');
  for (let index = 0; index < characters.length; index += 1) {
    if (heredocBody[index] && characters[index] !== '\n' && characters[index] !== '\r') characters[index] = ' ';
  }
  return characters.join('');
}

async function applyEntryMarkers(hookInput) {
  // ① 载荷：只有命令承载字段可能带 marker（非命令工具在这里就返回，内容载荷永不参与扫描）
  const command = commandTextFromHookInput(hookInput);
  if (command === null) return;
  // ② 会话 id 与会话根：claim 的文件名、锁的持有者、claim 的落点都以它们为键
  const sessionId = sessionIdFromHook(hookInput);
  const sessionRoot = resolveSessionRoot(hookInput).root;
  // ③ marker 扫描（纯词法；词法与绝对根判据的单源在 lib/change-claim.mjs，本文件不写第二份 token 化）。
  //    扫描视图先掩掉 heredoc 正文：那是数据载荷（文档正文），不是命令。
  const scanText = markerScanText(command);
  const claimMarker = parseClaimMarker(scanText);
  const handoverMarker = parseHandoverMarker(scanText);
  // 没有 marker：零写入、零输出，下方判定链与既有行为逐字节一致
  if (!claimMarker.found && !handoverMarker.found) return;
  // ④ 写：先声明、后交接（交接的 change 取自刚声明 / 已有的 claim）
  if (claimMarker.found) await writeEntryClaim(claimMarker, sessionRoot, sessionId);
  if (handoverMarker.found) await writeEntryHandover(handoverMarker, sessionRoot, sessionId);
}

// 入口 claim marker → <会话根>/.flow-comet/claims/<session-id>.json。
// 三种写不出来的形态一律停，报文点出事实并给可照抄的一行：拿不到会话 id（claim 以它作文件名）、
// 根不是绝对路径（根的判据不靠猜）、本会话已绑定别的 change（一个会话只做一个 change）。
// 过期 claim 按续期覆盖——它的恢复动作本来就是「重新执行入口 marker」；相位不在这里传值，取 createClaim
// 的默认 tree（handover 只由 beginHandover 写），交接中不许被入口 marker 退回 tree。
async function writeEntryClaim(marker, sessionRoot, sessionId) {
  if (marker.problems.length > 0) {
    hookBlock(
      'BLOCKED: 入口 claim marker 不可用——' + marker.problems.map((item) => item.message).join('；'),
      '恢复: 入口 marker 的 --root 写绝对路径（阶段 1 = 树、阶段 2 = 主仓）；照抄: '
        + CLAIM_MARKER_USAGE.replace('<change>', String(marker.change)),
    );
  }
  const markerLine = formatClaimMarker({ change: marker.change, root: marker.root });
  if (sessionId === null) {
    hookBlock(
      'BLOCKED: 本会话拿不到平台会话 id，claim 写不出来（claim 以会话 id 作文件名）——声明的目标 change '
        + marker.change + ' / 根 ' + marker.root + ' 未落盘',
      '恢复: 换到会提供会话 id 的会话（Claude Code / Codex 的 hook 载荷 session_id，dsh 经桥接透传）后重新声明: '
        + markerLine + '；没有 claim 时跨根写没有依据，守卫按会话根 state 判',
    );
  }
  const read = await readClaim(sessionRoot, sessionId);
  if (read.state === 'invalid' || read.state === 'unreadable') {
    hookBlock(
      'BLOCKED: 会话 claim 不可用，无法确认目标 change——' + read.problems.map((item) => item.message).join('；'),
      '恢复: 修好或删掉 ' + read.file + ' 后重新声明: ' + markerLine,
    );
  }
  const existing = read.state === 'valid' ? read.claim : null;
  if (existing !== null && existing.change !== marker.change) {
    hookBlock(
      'BLOCKED: 本会话的 claim 已绑定 change ' + existing.change + '，与声明的 ' + marker.change + ' 不一致——一个会话只做一个 change',
      '恢复: 继续用 ' + existing.change + '（照抄: ' + formatClaimMarker({ change: existing.change, root: existing.root })
        + '），或换新会话声明 ' + marker.change,
    );
  }
  if (existing !== null && existing.phase === 'handover') {
    hookBlock(
      'BLOCKED: 本会话的 claim 已在交接相位（phase=handover，根 ' + existing.root + '）——入口 marker 不能把相位退回 tree',
      '恢复: 先结束交接（照抄: ' + formatHandoverMarker({ action: 'end', root: existing.root }) + '），再在入口重新声明',
    );
  }
  const claim = await writeClaim(sessionRoot, sessionId, {
    change: marker.change,
    root: marker.root,
    platform,
    createdAt: existing === null ? undefined : existing.createdAt,
  });
  noteEntryWrite('CLAIM: 已写会话 claim —— change=' + claim.change + '，root=' + claim.root + '，phase=' + claim.phase
    + '，文件 ' + claimFilePath(sessionRoot, sessionId));
}

// 交接 marker → beginHandover / endHandover（锁落交接目标根、claim 相位切换、抢锁失败报持有者与 TTL
// 恢复全部由 lib 判定，本文件不复制任何一条）。change 取自本会话已有 claim：交接的归属是「本会话声明的
// 那个 change」，命令行再写一次只会多出一个可能与 claim 不一致的来源。没有 claim → 停并要求先声明入口
// marker（交接的每一步都要按 claim 判归属，没有它连「谁在交接」都无从谈起）。
async function writeEntryHandover(marker, sessionRoot, sessionId) {
  if (marker.problems.length > 0) {
    hookBlock(
      'BLOCKED: 交接 marker 不可用——' + marker.problems.map((item) => item.message).join('；'),
      '恢复: 交接 marker 的 --root 写交接目标根（阶段 2 = 主仓）的绝对路径后重试',
    );
  }
  const markerLine = formatHandoverMarker({ action: marker.action, root: marker.root });
  if (sessionId === null) {
    hookBlock(
      'BLOCKED: 本会话拿不到平台会话 id，交接锁写不出来（锁的持有者就是会话 id）——交接 ' + marker.action
        + '（根 ' + marker.root + '）未落盘',
      '恢复: 换到会提供会话 id 的会话后重试；交接的归属与抢占都按会话 id 判',
    );
  }
  const read = await readClaim(sessionRoot, sessionId);
  if (read.state !== 'valid') {
    const reason = read.problems.length > 0 ? read.problems.map((item) => item.message).join('；') : '本会话没有 claim';
    hookBlock(
      'BLOCKED: 交接需要本会话的目标 change，但 claim 不可用——' + reason,
      '恢复: 先在入口声明目标 change（照抄: ' + CLAIM_MARKER_USAGE + '），再执行 ' + markerLine,
    );
  }
  const change = read.claim.change;
  let result;
  try {
    result = marker.action === 'begin'
      ? await beginHandover({ sessionRoot, sessionId, change, targetRoot: marker.root, platform })
      : await endHandover({ sessionRoot, sessionId, targetRoot: marker.root });
  } catch (error) {
    hookBlock(
      'BLOCKED: 交接 ' + marker.action + ' 失败（' + (error && error.message ? error.message : String(error)) + '）',
      '恢复: 修好上面的问题后重试: ' + markerLine,
    );
  }
  if (!result.ok) {
    hookBlock(
      'BLOCKED: 交接 ' + marker.action + ' 被拒——' + result.problems.map((item) => item.message).join('；'),
      '恢复: 按上面的停因处理（锁由会话持有，持有者 30 分钟无活动后才过期、才可接管）后重试: ' + markerLine,
    );
  }
  if (marker.action === 'begin') {
    noteEntryWrite('HANDOVER: 已开始交接 —— change=' + result.claim.change + '，root=' + result.claim.root
      + '，phase=handover，锁 ' + result.lockFile);
    return;
  }
  noteEntryWrite('HANDOVER: 已结束交接 —— 释放锁=' + (result.releasedLock ? '是' : '否（本来没有）')
    + '，清除 claim=' + (result.claimRemoved ? '是' : '否（本来没有）') + '，根 ' + marker.root);
}

// 身份通道的根上下文（ADR-014 顺序锚：身份在场时**不因根解析失败而拦截**）：能解析就用解析结果，
// 解析失败退回会话根 + 既有协议解析（与旧实现的模块加载根同语义）——保护集仍按同一判据生效
// （该根的 state / 该根生效的协议），只是不新增拦截。
async function establishGuardRootForIdentity(hookInput) {
  try {
    const context = await establishGuardRoot(hookInput);
    if (context.ok) return context;
  } catch {
    // 落到下方退回路径（子代理可写任意路径是既有语义）
  }
  const sessionRoot = resolveSessionRoot(hookInput);
  runRoot = sessionRoot.root;
  try {
    const phaseRead = await rootStateRead(runRoot);
    protocolPath = resolveProtocolForRoot(runRoot, phaseRead.state);
    return { ok: true, root: runRoot, phaseRead, degraded: true };
  } catch {
    // 根内没有协议副本时退回既有解析（env / packageRoot 默认）：保护集只做同一性比较，读不到文件不误拦。
    protocolPath = resolveProtocol(packageRoot, runRoot, []);
    return { ok: true, root: runRoot, phaseRead: { present: false, readable: true, state: null }, degraded: true };
  }
}

// ── 最小保护集（ADR-014 决策 4）：身份在场时仍受拦的两个目标 ─────────────────────
// 判定的整条实现只在本文件（dsh 桥接按**实现位置修订**只透传身份信号、不另存一份保护集判定），
// 故「桥接侧加保护集判定」的旧插入位置描述已被该修订取代——归因以本节为准。
// ① 机器状态文件（判据 = 上方 blockedStateFileTarget，取值来源 state-schema.mjs 的
//    RUNTIME_STATE_PATH）；② 本次运行**实际生效**的协议文件（取值来源 = 上方 protocol-utils
//    resolveProtocol 的解析结果——本文件不另造第二份协议路径口径）。
// 协议文件路径同一性直接消费 lifecycle-kernel 的 samePath（realpath 优先 + 词法回退，含
// 8.3 / 符号链接 / 平台大小写归一），本文件不保留私有 samePath 副本；物理文件对象同一性仍由
// 下方 isSameProtectedFileObject 的 protocol-utils 判据兜底。
function blockedProtocolFileTarget(absoluteTarget) {
  return samePath(protocolPath, absoluteTarget);
}

// 保护集的**物理**同一性判定（词法判定的别名闭合）：8.3 短路径 / 符号链接 / junction / 硬链接
// 是同一文件实体的不同拼写，词法比较看不见它们（身份放行下保护集是唯一防线，故须闭合）。
// 判据复用 protocol-utils.mjs 导出的文件身份比较判据（workflowFileObjectIdentity +
// workflowSameFileObject）——本文件不新增第二份文件身份判据。
// 目标不存在（新建文件是常态）或 stat 失败 ⇒ 无法证明同一 ⇒ 返回 false（退回词法判定）；
// 诚实边界：物理判定只证明「此刻存在且同一」，不证明「将来仍同一」（与 TOCTOU 同族的既有限制）。
async function isSameProtectedFileObject(targetAbsolute, protectedAbsolute) {
  try {
    const [targetStat, protectedStat] = await Promise.all([
      fs.stat(targetAbsolute, { bigint: true }),
      fs.stat(protectedAbsolute, { bigint: true }),
    ]);
    return workflowSameFileObject(
      workflowFileObjectIdentity(targetStat),
      workflowFileObjectIdentity(protectedStat),
    );
  } catch {
    return false;
  }
}

// 拦截报文沿用既有 hookBlock 风格（主行 BLOCKED + 详情行恢复指引）——新增判定不引入新输出形态。
function blockProtocolFileWrite(target) {
  hookBlock(
    `BLOCKED: 协议文件 "${target}" 禁工具写（身份放行不放行协议保护路径——协议变更走协议文件通道）`,
    '恢复: 协议文件由人工/安装器通道维护；不得由工具写覆盖运行中协议'
  );
}

// 写目标解析失败（链接逃逸 / 硬链接共享文件对象 / realpath 报错）的统一出口：
// 按成因选报文，避免把硬链接说成"符号链接"，也避免三处调用各写一份措辞。
function blockUnsafeWriteTarget(rawTarget, reason, label = '写入') {
  const shared = /硬链接/.test(reason);
  hookBlock(
    shared
      ? 'BLOCKED: ' + label + ' "' + rawTarget + '" 指向被多处共享的文件对象（' + reason + '）——拒绝'
      : 'BLOCKED: ' + label + ' "' + rawTarget + '" 经符号链接/junction 指向非法落点（' + reason + '）',
    shared
      ? '恢复: 该路径与白名单外的文件是同一实体，请改用独立文件；确需共享时移除多余链接后重试'
      : '恢复: 改用项目内的真实路径，或移除指向项目外的链接后再写入'
  );
}

// 未解析目标的统一拦截出口：写目标仍未解析（未解析变量/子表达式，或无法静态证明为单个路径标量的数组 /
// 裸逗号参数）时 fail-closed（即使词法前缀看似落在允许范围内），并给可照抄的改用字面量恢复指引；
// 报文保留既有「不在当前节点 ... 允许范围 / 允许范围:」形态以兼容既有断言与执行者习惯。
function blockUnresolvedPowerShellTarget(rawTarget, node, effectiveWhitelist) {
  const scope = effectiveWhitelist === null
    ? '请在协议 writeWhitelist 中为节点 "' + node + '" 声明允许的路径前缀'
    : '允许范围: ' + effectiveWhitelist.join(', ');
  hookBlock(
    'BLOCKED: 命令写入 "' + rawTarget + '" 不在当前节点 "' + node + '" 允许范围'
      + '（写目标仍含未解析变量/子表达式，或参数为无法静态证明的数组/裸逗号形态，按 fail-closed 拦截）',
    '恢复: 改用字面量路径——把写目标改为字面量路径（例: Set-Content -Path ".specs/<文件>"；'
      + '支持单引号/无插值双引号字面量赋值、纯字面量 + 拼接与全字面量 Join-Path；'
      + 'Join-Path 参数只接受单个字面量或安全裸路径标量，裸逗号与 @(...) 等数组形态一律拒绝）；' + scope,
  );
}

// ── known-issue 纪律：KI 相位门 ───────────────────────────────────────────────────────────
// 协调者写 KNOWN-ISSUES.md 的相位判据（**单一实现**：file_path 与 Bash 两条通道各调用一次——
// 同一路径不因所选工具而异）。位置在身份短路之后、相位白名单之前：KI 门是**白名单之前的独立
// 判据**，因为缺省白名单前缀表达不了下面两件事：
//   ① 非 archive 相位的白名单是 `.specs/` 前缀，`.specs/<change-id>/KNOWN-ISSUES.md` 在 open→verify
//      各相位都落在前缀内——而遗留清单只在 archive 相位编（否则它成了各相位的待办停车场）；
//   ② archive 白名单含 `.specs/archive/`，别的 change 的归档 KI 同样落在前缀内（改写别人的归档
//      遗留项本不该被放行）。
// 判据：
//   · 物理目标 basename = KNOWN-ISSUES.md（win32/darwin 归一为小写比较；其它平台按原样）；
//   · 空闲（无 state / 无 activeChange / status 为 completed）→ 放行；
//   · 非 archive 相位 → 拒（任何路径：docs、worktree 隔离区、项目根外同判）；
//   · archive 相位 → 只放行父目录 = activeChange，或严格形如 `<YYYY-MM-DD>-<activeChange>` 的
//     归档目录（不做后缀匹配——别的 change 的目录不能因为以 `-<activeChange>` 结尾就被认作本 change 的）。
// 物理目标取 resolveWriteTarget 的 physicalRel（链接遵循后的真实落点），不另写第二份路径解析；
// 大小写归一沿用 CASE_INSENSITIVE_FS 策略常量（与 state 文件判据同口径）——win32/darwin 上
// 大小写变体与 `<日期>-<change>` 目录名的大小写变体都是同一实体，逐字节比较会误拒本 change 的
// 归档 KI；其它平台是不同文件名，保持精确比较（不误拦合法路径）。
// 登记边界：子代理身份（载荷 agent_id / 桥接透传的深度）在更早的短路返回，不经本判据。
const KNOWN_ISSUES_FILE_NAME = 'KNOWN-ISSUES.md';

function foldCaseValue(value) {
  return CASE_INSENSITIVE_FS ? value.toLowerCase() : value;
}

function isKnownIssuesFileName(name) {
  return foldCaseValue(name) === foldCaseValue(KNOWN_ISSUES_FILE_NAME);
}

// 物理写入目标的绝对路径：项目根内用 physicalRel 重组；根外没有物理相对路径，退回 resolveWriteTarget
// 已解析的绝对路径（KI 判据对根外路径同样生效——「任何路径」含项目外）。
function physicalWriteTargetPath(resolvedTarget) {
  if (resolvedTarget === null) return null;
  if (resolvedTarget.targetRel === null) return resolvedTarget.absolute;
  return path.join(runRoot, ...resolvedTarget.targetRel.split('/'));
}

// archive 相位的父目录归属：目录名 = activeChange，或**严格**形如 `<YYYY-MM-DD>-<activeChange>`
// 的归档目录。后缀匹配（endswith('-'+change)）会把别的 change 的归档目录判成本 change 的——
// `2026-12-01-x-foo` 属于 `x-foo`，却以 `-foo` 结尾，于是协调者可以覆盖另一份冻结件。
// 归档目录名规则的单源判据是状态族的 isArchivedChangeDirName（日期前缀与日历自洽由 time-utils
// 单源表达；本文件不写第二份日期前缀正则——日期前缀形态另有引擎单源机检）。动态取用：只有
// archive 相位写 KI 才走到这里，普通工具调用不为一次判定加载整个状态族模块图。空闲放行由调用方先判。
async function knownIssuesParentBelongsToChange(parentName, activeChange) {
  const parent = foldCaseValue(parentName);
  const change = foldCaseValue(activeChange);
  if (parent === change) return true;
  const { isArchivedChangeDirName } = await import('./lib/state-io.mjs');
  return isArchivedChangeDirName(parent, change);
}

// 拦截报文沿用既有 hookBlock 形态（BLOCKED + 恢复指引）：点名当前节点 / activeChange / 目标父目录，
// 并给出允许形态（照抄即可推进）。
async function enforceKnownIssuesPhaseGate(resolvedTarget, phase) {
  const physicalTarget = physicalWriteTargetPath(resolvedTarget);
  if (physicalTarget === null) return;
  if (!isKnownIssuesFileName(path.basename(physicalTarget))) return;
  // 空闲（无 state / 无 activeChange / completed）：KI 纪律只在运行中的流程里成立
  if (phase.activeChange === null || phase.completed) return;
  if (phase.node !== 'archive') {
    const nodeLabel = phase.node === null ? '（未知）' : phase.node;
    const allowedText = phase.node === null
      ? '无法判定（state 缺 currentNode——先跑 workflow-state.mjs status 修复状态）'
      : phase.allowedPrefixes === null
        ? '未在协议 writeWhitelist 中声明（默认拒绝）'
        : phase.allowedPrefixes
          .map((prefix) => replaceChangeId(prefix, phase.activeChange))
          .join(', ');
    hookBlock(
      'BLOCKED: KNOWN-ISSUES.md "' + resolvedTarget.raw + '" 只能在 archive 相位写（当前节点 "' + nodeLabel + '"）',
      '恢复: 遗留清单是 archive 相位的产物（届时写 .specs/' + phase.activeChange + '/KNOWN-ISSUES.md）；节点 "' + nodeLabel + '" 的写入面: ' + allowedText,
    );
  }
  const parentName = path.basename(path.dirname(physicalTarget));
  if (await knownIssuesParentBelongsToChange(parentName, phase.activeChange)) return;
  hookBlock(
    'BLOCKED: KNOWN-ISSUES.md "' + resolvedTarget.raw + '" 的父目录 "' + parentName + '" 不是当前 change 的遗留清单（activeChange = ' + phase.activeChange + '）',
    '恢复: archive 相位只放行本 change 的 KI——父目录须为 "' + phase.activeChange + '" 本身，或严格形如 <YYYY-MM-DD>-' + phase.activeChange + ' 的归档目录（例: .specs/' + phase.activeChange + '/KNOWN-ISSUES.md、.specs/archive/<日期>-' + phase.activeChange + '/KNOWN-ISSUES.md）',
  );
}

// 身份在场时的最小保护集执行：候选写入目标逐个判定，命中即以既有报文风格拦截（hookBlock
// 不返回）；未命中 ⇒ 返回（调用方按子代理语义放行）。判定入口唯一——身份短路与保护集判定都在此收口。
// 两个目标各双判据：词法同一性（规范拼写）+ 物理同一性（别名形态）。
async function enforceMinimalProtectionSet(hookInput) {
  const stateFileAbsolute = path.join(runRoot, ...STATE_FILE_REL.split('/'));
  for (const candidate of protectedCandidateTargets(hookInput)) {
    const resolvedTarget = await resolveWriteTarget(candidate);
    if (resolvedTarget === null) continue;
    // 身份通道不在此处拒绝链接形态（空闲放行与执行者可写任意路径的既有语义）；
    // 链接指向受保护文件时由下方同一性判定拦住。

    if (
      blockedProtocolFileTarget(resolvedTarget.absolute) ||
      (await isSameProtectedFileObject(resolvedTarget.absolute, protocolPath))
    ) {
      blockProtocolFileWrite(resolvedTarget.raw);
    }
    // 两条判据并列而非嵌套：路径词法命中（targetRel）与物理同一性（可能经链接、也可能在项目根外——
    // 根外目标的 targetRel 恒为 null，嵌套会把"根外链接指向状态文件"整条放走）。
    if (
      (resolvedTarget.targetRel !== null && blockedStateFileTarget(resolvedTarget.targetRel)) ||
      (await isSameProtectedFileObject(resolvedTarget.absolute, stateFileAbsolute))
    ) {
      blockStateFileWrite(
        typeof resolvedTarget.lexicalRel === 'string' ? resolvedTarget.lexicalRel : resolvedTarget.raw,
      );
    }
  }
}

const WORKFLOW_PROJECT_FILE_MAX_BYTES = 2 * 1024 * 1024;

// Phase 写入白名单：currentNode → 允许写入的（相对 runRoot 的）路径前缀
// '.specs/' 前缀表示只允许 .specs 目录下的文件（subagent-execute 始终协调者，只写工件；源码由 worktree 子代理写）
// 其他路径前缀精确匹配
// 注：白名单已声明化（协议 writeWhitelist 优先，缺失/读取失败时回退下方缺省表）；
// execute 的名单由 state.executionMode 动态收窄（subagent=协调者 .specs/；direct=逃生口允许主代理直写源码），
// 收窄规则对缺省/声明表同样生效，见 resolvePhaseWriteWhitelist()

// 受保护路径三判据（workflowPathInside / inspectWorkflowProtectedPath /
// readWorkflowProtectedFile）与私有身份比较函数是 protocol-utils.mjs 的**单一来源**——
// 本文件不另持副本（两份逐字节相同的副本必然分叉，互指「同源」的注释不是同步机制），
// 一律 import（见文件头 import 列表）——改判据只需改 protocol-utils.mjs 一处。

function workflowRelativeSegments(value, label, allowWildcards = false) {
  if (typeof value !== 'string') throw new Error(label + ' must be a string');
  const trimmed = value.trim().replaceAll('\\', '/');
  if (
    trimmed.length === 0 ||
    path.posix.isAbsolute(trimmed) ||
    path.win32.isAbsolute(trimmed) ||
    trimmed.startsWith('~') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\')
  ) {
    throw new Error(label + ' must be relative to its declared path base');
  }
  const segments = trimmed.split('/');
  if (segments.some((segment) => segment === '..')) {
    const boundary = label === 'workflow-run statePath' ? 'the project root' : 'its declared path base';
    throw new Error(label + ' must stay inside ' + boundary);
  }
  if (segments.some((segment) => segment === '' || segment === '.')) {
    throw new Error(label + ' must not contain empty or dot path segments');
  }
  if (!allowWildcards && (trimmed.includes('*') || trimmed.includes('?'))) {
    throw new Error(label + ' cannot contain wildcards');
  }
  return segments;
}

function resolveWorkflowRelativePath(base, value, label, allowWildcards = false) {
  const segments = workflowRelativeSegments(value, label, allowWildcards);
  const target = path.resolve(base, ...segments);
  const relative = path.relative(path.resolve(base), target);
  if (
    path.isAbsolute(relative) ||
    relative === '..' ||
    relative.startsWith('..' + path.sep)
  ) {
    const boundary = label === 'workflow-run statePath' ? 'the project root' : 'its declared path base';
    throw new Error(label + ' must stay inside ' + boundary);
  }
  return { target, segments };
}


async function statePath(protocol) {
  // 协议未声明 state.statePath（最小 schema 协议）→ 回退默认运行时状态路径
  // （与 workflow-state.mjs 写 state 的路径同源——同为 state-schema.mjs 常量，防最小协议在
  //  hook 下全量崩溃，顺带消除"相位白名单读硬编码路径 vs 主流程读协议路径"的两段不一致）
  const preferred = String(protocol.state?.statePath ?? '') || RUNTIME_STATE_PATH;
  const target = resolveWorkflowRelativePath(
    runRoot,
    preferred,
    'workflow-run statePath',
  ).target;
  await inspectWorkflowProtectedPath(
    runRoot,
    target,
    'workflow-run statePath',
    'file',
  );
  return target;
}

async function readStateJson(file) {
  // 容忍 UTF-8 BOM（外部写入可能带 BOM）
  return JSON.parse(
    (
      await readWorkflowProtectedFile(
        runRoot,
        file,
        'workflow-run state',
        WORKFLOW_PROJECT_FILE_MAX_BYTES,
      )
    ).toString('utf8').replace(/^﻿/, ''),
  );
}

function route(protocol) {
  return (protocol.nodes ?? []).filter((node) => !node.disabled);
}

function completedSet(state) {
  return new Set(Array.isArray(state.completedNodes) ? state.completedNodes : []);
}

function nextNode(protocol, state) {
  const completed = completedSet(state);
  return route(protocol).find((node) => !completed.has(node.id)) ?? null;
}

// PreToolUse hook 输入从 stdin 传入（JSON：{ tool_name, tool_input: { file_path, ... } }）。
// **单次读**：载荷是本次判定的唯一输入面，读一次后缓存（main 与失败兜底共用）。旧实现的失败兜底
// 会再读一次 stdin——已读空的流让「有没有写入语义」判成 false，兜底因此静默放行；这里不存在第二次读。
// 解析失败 / 无输入时返回 null，phase 写入控制因此跳过（不阻断）。
let hookInputCache = null;
let hookInputRead = false;
async function readHookInput() {
  if (hookInputRead) return hookInputCache;
  hookInputRead = true;
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8').trim();
    hookInputCache = text ? JSON.parse(text.replace(/^﻿/, '')) : null;
  } catch {
    hookInputCache = null;
  }
  return hookInputCache;
}

// 本次调用是否有写入语义（决定「判定失败」是拦还是降级放行）：与既有「未命中写入模式 = 无写入语义」
// 同一提取面——Bash 取命令级写入目标，其余取 file_path。没有可判的对象时阻塞换不来安全性，只换来
// 会话不可用（连恢复命令都会被同一条兜底再拒一次）。
function hasWriteSemantics(input) {
  if (!input || typeof input !== 'object') return false;
  if (input.tool_name === 'Bash') {
    const toolInput = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : null;
    return codexWriteTargetsFromCommand(toolInput ? toolInput.command : null).length > 0;
  }
  return toolFilePathFromHookInput(input) !== null;
}

// 根外写入的共同拦截报文：目标落在**别的 change 根**上时，判定根不是它——只拦
// 解析出根的外来写（路径不落在任何根的形态由既有「项目根之外」关断处理，两者报文与恢复动作不同）。
// 报文正文与恢复指引取自 change-root 的判定结果（判据单源：本文件不拼第二份措辞）。
function blockForeignRootWrite(context) {
  const reason = context.resolution.blockReason;
  const foreign = context.resolution.writes.find((write) => write.code !== null && write.root !== null);
  hookBlock(
    'BLOCKED: ' + (reason === null ? '写入目标不在允许写根内' : reason.message),
    '目标根: ' + (foreign === undefined ? '未解析' : foreign.root)
      + '；允许写根: ' + String(context.resolution.allowedRoot)
      + (reason === null ? '' : '\n' + reason.recovery),
  );
}

// 隔离区里的 worktree **自带 state** 时的拦截：只有无 state（agent 隔离区 / 未初始化的树）
// 才走原隔离区放行；有 state 说明它是某个 change 的根，按 change 根判——不是放行面。
function blockWorktreeChangeRoot(worktree, target) {
  if (!worktree.readable) {
    hookBlock(
      'BLOCKED: 写入 "' + target + '" 所在 worktree "' + worktree.root + '" 的 state 读不出（'
        + String(worktree.detail) + '）——无法判定它是不是 change 根，停',
      '恢复: 先备份并修复该 worktree 的 .flow-comet/flow-comet-state.json，或删掉残留树后重试；隔离区放行只对无 state 的隔离区生效',
    );
  }
  hookBlock(
    'BLOCKED: 写入 "' + target + '" 位于 worktree "' + worktree.root + '"——该 worktree 有自己的 state（activeChange = '
      + String(worktree.activeChange === null ? '无' : worktree.activeChange) + '，status = ' + String(worktree.status === null ? '缺' : worktree.status)
      + '），按 change 根判，不是隔离区放行面',
    '恢复: 该目录是一棵 change 树——在它自己的根内用相对路径判定；或先在入口声明目标 change 的 claim（' + CLAIM_MARKER_USAGE + '）再重试',
  );
}

// 目标所在的最近根的 state 形态（隔离区 carve-out 用）：文件不存在 → 无 state（agent 隔离区）；
// 存在但读不出 → 不可判定（调用方停，不按隔离区放行）。
async function agentWorktreeChangeState(root, targetRel) {
  const absolute = path.resolve(root, targetRel);
  const found = findRootFromPath(path.dirname(absolute));
  if (found === null || samePath(found.root, root)) return { hasState: false };
  const read = await rootStateRead(found.root);
  if (!read.present) return { hasState: false, root: found.root };
  if (!read.readable) return { hasState: true, readable: false, root: found.root, detail: read.detail };
  const state = read.state;
  return {
    hasState: true,
    readable: true,
    root: found.root,
    activeChange: typeof state.activeChange === 'string' && state.activeChange.trim() !== '' ? state.activeChange.trim() : null,
    status: typeof state.status === 'string' ? state.status : null,
  };
}

// 交接模式：项目级**共享文件集**的写面由交接锁的持有者独占——锁落在交接目标根（阶段 2 = 主仓），
// 并行的另一个会话才看得到；判定只覆盖共享集，非共享写照旧走节点白名单（共享放行不扩任何节点白名单，
// 两套判据不交叉）。
// 判据只看**锁**（不看自己有没有 claim）：交接目标根上的锁是并行会话唯一共享的归属事实——没有 claim
// 的会话（主仓里正跑另一个 change 的 A）也必须看见它，否则 A 的共享写会直接改坏 B 的交接。claim 只
// 负责说明「我是谁、目标根在哪」；交接结束但锁残留时，判据仍按锁的形态给停因，而不是按 claim 猜。
// **归属只看会话 id**，不看 pid：写锁的是平台每次调用新起的临时 hook 进程，pid 判活会把持有者的下一次
// 调用判成死锁（自己写共享集被拦 / 别人以「可恢复」形态接管）。TTL 是活动窗口——持有者每次命中锁由
// touchHandoverLock 续期，过期态下持有者仍可继续并顺手把窗口续回来。
// 返回 null = 不适用（非共享文件 / 无锁）→ 调用方继续走既有判据；{ allow: true } = 持有者写共享集；
// 其余 = 拦截报文（别人在交接中 / 锁不可判定）。
async function handoverWriteVerdict(context, targetRel) {
  if (typeof targetRel !== 'string' || targetRel === '') return null;
  const seed = await context.seedListRead();
  const seedProblem = seed.problems.length > 0 ? seed.problems.map((item) => item.message).join('；') : null;
  let shared = false;
  try {
    shared = isSharedProjectPath(targetRel, { seedList: seed.list });
  } catch {
    shared = false; // 形态非法（绝对路径 / ..）由既有判据拦，不在这里当共享
  }
  if (!shared) return null;
  const lockRead = await context.handoverLockRead();
  if (lockRead.state === 'absent') return null; // 交接未开始 / 已结束：共享写回到节点白名单
  if (lockRead.state === 'invalid' || lockRead.state === 'unreadable') {
    return {
      headline: 'BLOCKED: 交接锁不可判定（' + lockRead.state + '）——共享文件 "' + targetRel + '" 的归属无从确认'
        + (lockRead.problems.length > 0 ? '（' + lockRead.problems.map((item) => item.message).join('；') + '）' : ''),
      detail: '恢复: 交接锁在 ' + context.root + '；确认没有交接在跑后手工删除该文件，再重新 handover begin',
    };
  }
  const holder = normalizeSessionId(lockRead.lock && lockRead.lock.sessionId);
  if (holder !== null && context.sessionId !== null && holder === context.sessionId) {
    // 持有者（valid 或 expired 都算）：共享集放行，并把 TTL 续到 now + 30 分钟。只有续期真正落盘
    // （touched.ok && touched.refreshed）才放行；锁被接管 / 消失 / 写失败都说明归属已不再可确认，
    // 续期失败必须停下（fail-closed），不能按持有者放行。
    const touched = await context.handoverLockTouch();
    if (!(touched.ok && touched.refreshed)) {
      const problems = Array.isArray(touched.problems) && touched.problems.length > 0
        ? touched.problems.map((item) => item.message).join('；')
        : '交接锁状态 ' + String(touched.state ?? 'unknown') + '（未完成续期）';
      return {
        headline: 'BLOCKED: 交接锁续期失败（' + problems + '）——共享文件 "' + targetRel + '" 不能按持有者放行',
        detail: '恢复: 在 ' + context.root + ' 重新 handover begin 取得锁（或确认当前持有者后 handover end 释放）再写共享文件；不要绕过交接锁写项目级共享文件'
          + (seedProblem === null ? '' : '；另：' + seedProblem),
      };
    }
    return { allow: true };
  }
  // 别人的锁：有效与过期都停（过期也只是「可接管」，不是没有锁——接管只能经 handover begin）。
  if (lockRead.state === 'expired') {
    return {
      headline: 'BLOCKED: 交接锁在场且已过期（expired，持有者会话 ' + String(holder) + '，change ' + String(lockRead.lock.change)
        + '，expiresAt ' + String(lockRead.lock.expiresAt) + '）——共享文件 "' + targetRel + '" 仍由交接方独占，不能当成没有锁',
      detail: '恢复: 等交接方 handover end，或由本会话 handover begin 接管这把过期锁后再写共享文件；不要并发写共享项目级文件'
        + (seedProblem === null ? '' : '；另：' + seedProblem),
    };
  }
  return {
    headline: 'BLOCKED: 交接进行中（持有者会话 ' + String(holder) + '，change ' + String(lockRead.lock.change)
      + '，state ' + lockRead.state + '，expiresAt ' + String(lockRead.lock.expiresAt) + '）——共享文件 "'
      + targetRel + '" 暂由交接方独占',
    detail: '恢复: 等交接方 handover end，或它 30 分钟无活动过期后由本会话 handover begin 接管；不要并发写共享项目级文件'
      + (seedProblem === null ? '' : '；另：' + seedProblem),
  };
}

// 盘符根拼写归一（单一实现——只由下方写入目标解析消费，不得在别处再写一份同义归一）。
// Windows 上 Git-Bash 类 shell 把 `D:\<剩余>` 写作 `/d/<剩余>`（盘符小写 + 正斜杠）。win32 的
// 目标解析把该拼写读成「**当前盘根**下的 \d\<剩余>」而非 `D:\<剩余>`：同一文件于是被判成根外，
// 词法相对化与物理同一性两道保护集判据同时失守（身份放行下保护集是唯一防线 ⇒ 静默放行）。
// 故必须在**解析之前**归一到盘符拼写——归一落在此处，全部消费方（白名单 / 保护集 / 根外关断）
// 自动同判，且同一文件的各等价拼写（大小写、正反斜杠）收敛到同一结果。
// 形态严格限定为**单字母盘符根**：盘符字母之后必须是路径分隔符或字符串结束。放宽这一条会把
// `/dev/<…>`、`/etc/<…>`、`/tmp/<…>` 一类普通 POSIX 绝对路径误读成 `<盘符>:\ev\<…>`。
// 非 win32 平台该拼写是货真价实的 POSIX 绝对路径，语义不同——不归一（保持既有判定）。
const DRIVE_ROOT_SPELLING_RE = /^\/([A-Za-z])(?=\/|$)/;
function normalizeDriveRootSpelling(rawTarget) {
  if (process.platform !== 'win32') return rawTarget;
  const match = DRIVE_ROOT_SPELLING_RE.exec(rawTarget);
  if (match === null) return rawTarget;
  const drive = match[1].toUpperCase() + ':';
  const rest = rawTarget.slice(2);
  return rest === '' ? drive + '/' : drive + rest;
}

// 写入目标解析（单一实现——白名单判定 / 保护集判定 / runRoot 外关断三条判定共用，禁止各处
// 再写一份相对化口径）。`rawTarget` 为 file_path 或命令级写入 token：绝对路径原样、相对路径
// 按 runRoot 解析；Windows 的盘符根拼写先经上方同义归一（否则同一文件的不同拼写会异判）。
// 返回结构：
//   insideRunRoot=true  → targetRel = 相对 runRoot 的 POSIX 路径（白名单前缀匹配 / 状态文件比较）
//   insideRunRoot=false → targetRel = null（项目根之外；由「runRoot 外写入关断」与 Bash 分支同判）
// 无写入语义（非字符串 / 空串）→ null（该目标不参与任何判定）。
// '..' 段必须按文件系统顺序解析，不能交给 path.resolve 词法折叠：折叠发生在段扫描之前，
// 链接段连同它后面的 '..' 一起被提前吃掉（.specs/j/../x 折成 .specs/x，扫描器看不到 j），
// 而内核按分量走一遍是 .specs/j → src、再 '..' 回项目根。两结果不一致就是"折叠掩盖了链接"。
// 只在目标含 '..' 段时才做这次复核——其余路径的折叠与逐段解析等价，不必多付一次遍历。
async function resolveThroughSegmentsPhysically(rawTarget) {
  const parts = rawTarget.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');
  let cursor;
  let start = 0;
  if (path.isAbsolute(rawTarget)) {
    cursor = path.parse(path.resolve(rawTarget)).root;
    if (/^[A-Za-z]:$/.test(parts[0] ?? '')) start = 1;
  } else {
    cursor = runRoot;
  }
  for (let index = start; index < parts.length; index += 1) {
    const segment = parts[index];
    if (segment === '..') {
      cursor = path.dirname(cursor);
      continue;
    }
    const candidate = path.join(cursor, segment);
    let stat = null;
    try {
      stat = await fs.lstat(candidate);
    } catch {
      stat = null; // 尚不存在（写资格允许新建）：按词法形态继续
    }
    if (stat && stat.isSymbolicLink()) {
      try {
        cursor = await fs.realpath(candidate);
      } catch {
        cursor = candidate;
      }
      continue;
    }
    cursor = candidate;
  }
  return cursor;
}

async function resolveWriteTarget(rawTarget) {
  if (typeof rawTarget !== 'string') return null;
  const trimmed = rawTarget.trim();
  if (trimmed === '') return null;
  const normalizedTarget = normalizeDriveRootSpelling(trimmed);
  const absolute = path.resolve(runRoot, normalizedTarget);
  // 含 '..' 段 → 逐段物理复核（见上方注释）。折叠结果与物理解析不一致 ⇒ 拒绝，理由点名该段。
  if (normalizedTarget.split(/[\\/]+/).some((segment) => segment === '..')) {
    const physical = await resolveThroughSegmentsPhysically(normalizedTarget);
    if (path.resolve(physical) !== path.resolve(absolute)) {
      return {
        raw: trimmed,
        absolute,
        insideRunRoot: true,
        targetRel: null,
        physicalRel: null,
        lexicalRel: null,
        exists: false,
        blocked: true,
        blockedReason:
          '路径含 ".." 段且该段位于符号链接之后——词法折叠与逐段解析落点不同（折叠 '
          + path.relative(runRoot, absolute).replaceAll('\\', '/')
          + '，实际 ' + path.relative(runRoot, physical).replaceAll('\\', '/')
          + '）；请改用不含 ".."' + ' 的目标路径',
      };
    }
  }
  const relative = path.relative(runRoot, absolute);
  const outside =
    path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep);
  const lexicalRel = outside ? null : relative === '' ? '.' : relative.replaceAll('\\', '/');
  if (outside) {
    return {
      raw: trimmed,
      absolute,
      insideRunRoot: false,
      targetRel: null,
      physicalRel: null,
      lexicalRel: null,
      exists: false,
      blocked: false,
    };
  }
  let inspection;
  try {
    inspection = await inspectWorkflowPathSegments(runRoot, absolute, 'write target', 'any', {
      followLinks: true,
      physicalRel: true,
    });
  } catch (error) {
    return {
      raw: trimmed,
      absolute,
      insideRunRoot: true,
      targetRel: null,
      physicalRel: null,
      lexicalRel,
      exists: false,
      blocked: true,
      blockedReason: error && error.message ? error.message : String(error),
    };
  }
  // 硬链接是路径判定的盲区：它是同一文件对象的第二个名字，realpath 解析出的仍是它自己，
  // 白名单前缀判不出来。目标存在且链接数 > 1 ⇒ 该路径与别处共享文件对象，写入会改到白名单之外
  // 的文件——按 fail-closed 拒绝（普通新建/单链接文件 nlink === 1，不受影响）。
  let hardLinkedFile = false;
  let nlink = 1;
  if (inspection.exists) {
    try {
      const targetStat = await fs.stat(absolute, { bigint: true });
      nlink = Number(targetStat.nlink);
      // 只对普通文件生效：POSIX 目录 nlink 恒 ≥2（"." 与 ".."），把目录算进来会在
      // Linux / macOS 上把「写目录目标」全判成硬链接（本机 NTFS 目录 nlink=1，看不出来）。
      hardLinkedFile = targetStat.isFile() && nlink > 1;
    } catch (error) {
      // stat 失败时无法确认链接数 ⇒ 按 fail-closed 拒绝：硬链判据的意义就是"看不出来也要拒"，
      // 在拿不到 nlink 的情况下放行，等于让瞬时文件系统错误把这条判据整个关掉。
      return {
        raw: trimmed,
        absolute,
        insideRunRoot: true,
        targetRel: null,
        physicalRel: null,
        lexicalRel,
        exists: false,
        blocked: true,
        blockedReason:
          '无法确认目标的链接数（stat 失败：' + (error && error.code ? error.code : String(error)) + '）',
      };
    }
  }
  return {
    raw: trimmed,
    absolute,
    insideRunRoot: true,
    targetRel: inspection.physicalRel,
    lexicalRel,
    blocked: hardLinkedFile,
    blockedReason: hardLinkedFile
      ? '目标与其它路径共享同一文件对象（硬链接，链接数 ' + nlink + '）'
      : undefined,
  };
}

// file_path 载荷面提取（单一实现：file_path 形态判定与保护集候选共用同一提取口径）。
function toolFilePathFromHookInput(input) {
  if (!input || typeof input !== 'object') return null;
  const toolInput =
    input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : null;
  return toolInput && typeof toolInput.file_path === 'string' ? toolInput.file_path : null;
}

// file_path 形态（Write / Edit / …）：载荷无 file_path ⇒ null（无写入语义，不判定）。
// 与命令级 token 共用 resolveWriteTarget——同一路径不因所选工具而异。
async function fileWriteTargetFromHookInput(input) {
  return resolveWriteTarget(toolFilePathFromHookInput(input));
}

// 保护集判定的候选目标（工具形态适配，单一实现）：Bash 取命令级写入 token（与下方 Bash 分支
// 同一提取器）；其余工具取 file_path。无写入语义 ⇒ 空数组（身份放行不对无写入语义的调用做判定）。
function protectedCandidateTargets(input) {
  if (input && typeof input === 'object' && input.tool_name === 'Bash') {
    const toolInput =
      input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : null;
    return codexWriteTargetsFromCommand(toolInput ? toolInput.command : null);
  }
  const filePath = toolFilePathFromHookInput(input);
  return filePath === null ? [] : [filePath];
}

// 声明化写入白名单：协议 writeWhitelist（节点 id → 路径前缀数组）优先；
// 未声明 writeWhitelist 时静默回退缺省表（fail-closed，不 throw、不阻断 hook 主体流程——
// 与 state 读取失败放行不同：白名单缺失会出洞，缺省表是最小安全兜底）。
// 协议由 main 在**解析后的根**上读一次并传入（根 = 树时读树内协议；本函数不再自己读第二份）。
// execute 收窄为通用规则：无论 execute 来自缺省还是协议，subagent 模式一律收窄为 ['.specs/']（协调者只写工件），
// direct 模式用声明/缺省值（缺省 direct 允许所有 = 主代理直写源码）
function resolvePhaseWriteWhitelist(executionMode, protocol) {
  try {
    validateProtocolSchema(protocol);
    const declared = parseProtocolWriteWhitelist(protocol);
    if (declared !== null) {
      // 协议声明模式：返回声明表 + declared=true（main 中对未列出节点 fail-closed 拒绝）
      return {
        whitelist: executionMode === 'subagent'
          ? { ...declared, execute: ['.specs/'] }
          : declared,
        declared: true,
      };
    }
  } catch {
    // 协议读取/解析失败 → 静默回退缺省表（不 throw）
  }
  const executeWhitelist = executionMode === 'direct' ? [''] : ['.specs/'];
  return {
    whitelist: {
      'open':             ['.specs/'],
      'design':           ['.specs/', '.specs/adr/'],
      'plan':             ['.specs/'],
      'execute':          executeWhitelist, // subagent: .specs/（协调者）；direct: 允许所有（主代理直写）
      'subagent-execute': ['.specs/'],      // 始终协调者（parallel 仍委托，防 execute 吞 parallel 回归）
      'review':           ['.specs/'],
      'verify':           ['.specs/'],
      // archive 白名单:归档阶段仅遗留清单(KNOWN-ISSUES.md)可写入 change 目录(先写后移),
      // 其余 change 工件不可改(收窄为精确文件——放宽到整个目录会让归档阶段可改任意
      // 工件且无校验,防线变宽);<change-id> 占位符由 targetAllowed 替换为当前 change;
      // KI 的相位归属另由 KI 相位门在白名单之前独立判定(只放行本 change 的 KI——别的 change 的
      // 归档 KI 即使落在 .specs/archive/ 前缀内也拒;白名单前缀表达不了父目录归属);
      'archive':          ['.specs/archive/', '.specs/<change-id>/KNOWN-ISSUES.md', '.specs/CHANGELOG.md', '.specs/LESSONS.md', 'STATE.md'],
    },
    declared: false,
  };
}

// 根上下文失败 → 收口到兜底处理（同一报文体例）：拦截报文取单一判据来源的措辞（change-root / claim
// 读取器），「有无写入语义」决定拦还是降级放行（见 main().catch）。
function rootContextFailure(context) {
  const headline = typeof context.headline === 'string' ? context.headline : 'BLOCKED: 守卫无法解析本次调用的 change 根';
  const detail = typeof context.detail === 'string'
    ? context.detail
    : '恢复: 确认目标 change 的 claim / 根内 state 与安装面完好后重试';
  const error = new Error(headline.replace(/^BLOCKED: /u, ''));
  error.hookHeadline = headline;
  error.hookDetail = detail;
  return error;
}

async function main() {
  // stdin 单次读（见 readHookInput）：载荷是本次判定的唯一输入面——身份、目标、会话 id 都从这里取一次。
  const hookInput = await readHookInput();

  // ── ①【ADR-014 决策 2·3】身份短路：身份判据**先于**路径判据求值 ──────────────────────
  // 身份在场（载荷 agent_id / 桥接通道标记在场且 env FLOW_COMET_AGENT_DEPTH>0）⇒ 直接进入子代理
  // 语义：**不再做路径审计**（不解析白名单、不判隔离区、不判 runRoot 内外），只判最小保护集——两个
  // 机器面目标（状态文件 / 本次运行生效的协议文件）命中即 BLOCK，未命中即放行。
  // env 面的短路**要求桥接通道标记同时在场**（见上方身份判据段）：直接调用本文件的 CC / Codex hook
  // 即使继承了深度变量也不进此分支——它们走协调者语义（白名单 / runRoot / worktree 检查照常执行）。
  // 实现位置修订（规划期落定）：dsh 侧的身份信号由桥接**透传**（环境变量），身份判定与保护集判定的
  // 整条都归本文件独占——桥接不再持有任何判定，故不存在第二份实现与其分叉；决策表里「桥接侧加保护集
  // 判定」的插入位置描述已被该修订取代，归因以本节与最小保护集段为准。
  // 顺序锚（AC-4 ②）：身份在场 + 目标在 runRoot 之外 ⇒ 放行；顺序若反转（先解析路径）必 BLOCK。
  // 放行覆盖「手工 worktree / 独立工作区」形态：路径判定在平台载荷 cwd ≠ 实际工作目录时不可用
  // （交互式真机探针实证），故身份通道不以路径为前置。
  // 身份通道也要知道「当前根」：最小保护集只保护**解析后的当前根**的 state / 协议（别的根的控制面
  // 不在保护集里——跨根写由 write_files 声明与提交子集后校验覆盖，不加第二层）。根解析失败时退回
  // 会话根（与旧实现的模块加载根同语义），不新增拦截。
  if (subagentIdentity(hookInput)) {
    await establishGuardRootForIdentity(hookInput);
    // 协议可读性沿用既有性质：判定面（协议 / state）不可得时**一律**拦，不因身份在场而放宽——
    // 否则「协议装坏了」这条失败路径会变成子代理可写任意路径（旧实现在身份判据之前就读协议，
    // 同一条失败路径同样落到兜底拦截；这里保持同一方向，不新增 fail-open 面）。
    validateProtocolSchema(await readProtocolFile(runRoot, protocolPath));
    await enforceMinimalProtectionSet(hookInput);
    hookOk('(subagent identity)');
    return;
  }

  // ── 入口 marker 的写出口（claim / 交接锁）→ 紧接着用刚写下的事实判这次调用 ──────────────────
  // 顺序锚：身份（ADR-014，子代理不写）→ 载荷 → 会话 id / 会话根 → marker 扫描 → 写 → 既有判定链。
  // 没有 marker 时这里零写入、零输出；有 marker 才落盘，落盘后下方根解析读到的是刚写的 claim / 锁。
  await applyEntryMarkers(hookInput);

  // ── ② 根解析（本次调用的 change 根）→ 根内协议 → 根内相位状态 ───────────────────────────
  // 失败即停（有无写入语义由兜底判据决定拦还是降级）：协议 / 状态 / claim 任一不可得，就没有可判的
  // 对象，按会话根猜就是判错根。
  const context = await establishGuardRoot(hookInput);
  if (!context.ok) throw rootContextFailure(context);

  const protocol = await readProtocolFile(runRoot, protocolPath);
  validateProtocolSchema(protocol);
  const nodes = route(protocol);
  if (nodes.length === 0) {
    throw new Error('workflow protocol has no enabled nodes');
  }
  // Phase 写入控制：按**解析后根**内运行时状态文件的 currentNode 检查写入目标是否在白名单内。
  // 状态文件读不出时不阻断（与既有读法同语义：state 可能不存在 / 损坏），继续执行后续安全检查。
  // 机器状态文件的绝对路径（读取与保护集共用本表达式——各处不得再拼一遍）。
  const stateFileAbsolute = path.join(runRoot, ...STATE_FILE_REL.split('/'));
  const phaseState = context.phaseRead.readable ? context.phaseRead.state : null;
  const currentNode = phaseState ? phaseState.currentNode : null;
  const executionMode = phaseState ? (phaseState.executionMode ?? 'subagent') : 'subagent';
  const activeChange = phaseState ? (phaseState.activeChange ?? null) : null;
  // 活跃/未知状态判定单源在 lifecycle-kernel（空 activeChange 优先 idle、缺 status 算 running、
  // completed 判完成、其它 status 判 unknown 由末端 fail-closed 拦截）。
  const phaseWorkflowState = classifyGuardWorkflowState(phaseState);

  // 白名单声明化：协议 writeWhitelist 优先（节点 id → 路径前缀数组），未声明时静默回退缺省表（fail-closed）
  // execute 收窄规则对缺省/声明表同样生效（subagent → ['.specs/'] 协调者；direct → 声明/缺省值）
  const { whitelist: PHASE_WRITE_WHITELIST, declared } = resolvePhaseWriteWhitelist(executionMode, protocol);

  // KI 相位门的相位上下文（单一构造点）：两条通道共用这一份；allowedPrefixes 只服务报文，
  // 判据不读它（判据见 enforceKnownIssuesPhaseGate）。
  const knownIssuesPhase = {
    node: typeof currentNode === 'string' && currentNode !== '' ? currentNode : null,
    activeChange:
      typeof activeChange === 'string' && activeChange.trim() !== '' ? activeChange.trim() : null,
    completed: phaseWorkflowState === 'completed',
    allowedPrefixes: PHASE_WRITE_WHITELIST[currentNode] ?? null,
  };

  // ── ①' 写入目标根 ≠ 允许写根（claim.root 与「别的 change 根」）──────────────────────────────
  // change-root 已按「写入目标根 vs 允许写根」逐个判过：目标落在**别的 change 根**上（含 claim.root
  // 不是它的情形）即根外。只拦解析出根的外来写——路径不落在任何根的形态由既有「项目根之外」关断
  // 处理（两者报文与恢复动作不同）。空闲（无目标 change）时 change-root 不给写入裁决。
  if (context.resolution.blocked
    && context.resolution.writes.some((write) => write.code !== null && write.root !== null)) {
    blockForeignRootWrite(context);
  }

  const fileTarget = await fileWriteTargetFromHookInput(hookInput);
  const target = fileTarget ? fileTarget.targetRel : null;

  // R5: Bash 工具写路径适配(CC 与 Codex 通用)——Bash 工具的 command 字符串(无 file_path),
  // 解析写入目标按当前节点白名单判定(与 file_path 判定同语义);未命中写入模式 = 无写入语义,放行。
  // CC 侧 settings.local.json 的 matcher 含 Bash(协调者禁令物理化——Bash 写源码同样被拦截)
  if (hookInput && typeof hookInput === 'object' && hookInput.tool_name === 'Bash') {
    const command = hookInput.tool_input && typeof hookInput.tool_input === 'object' ? hookInput.tool_input.command : null;
    const writeTargets = codexWriteTargetCandidatesFromCommand(command);
    // 空闲态（无 state / 无 activeChange / completed）按既有语义零拦截，只保留一条例外：
    // **状态文件**恒拦——否则删掉 state 文件就能重建 executionMode=direct 的状态造成持久降级。
    // 协议文件、链接/硬链拒绝、隔离区放行与白名单仍只在活跃流程生效（用户裁决 2026-11-09）。
    if (writeTargets.length > 0) {
      // 目录型拷贝 / 移动的有效文件目标（KI 门专用）：目录串里没有文件名，KI 判据此前看不见
      // `cp <src> <已存在目录>/` / `mv <src> <已存在目录>/` 真正落笔的文件；白名单仍只判下方
      // writeTargets（非 KI 的拷贝 / 移动行为不变）。
      for (const effectiveTarget of await effectiveFileTargetsFromCommand(command)) {
        await enforceKnownIssuesPhaseGate(await resolveWriteTarget(effectiveTarget), knownIssuesPhase);
      }
      for (const candidate of writeTargets) {
        const t = candidate.target;
        const resolvedTarget = await resolveWriteTarget(t);
        const targetRel = resolvedTarget ? resolvedTarget.targetRel : null;
        // 状态文件的两条判据并列（路径 + 物理身份）：硬链接是同一文件的第二个名字，路径前缀
        // 看不见它（与身份通道的保护集判定同一个判据，不另写一份）。
        if (
          (targetRel !== null && blockedStateFileTarget(targetRel)) ||
          (resolvedTarget && (await isSameProtectedFileObject(resolvedTarget.absolute, stateFileAbsolute)))
        ) {
          blockStateFileWrite(t);
        }
        // 空闲（无 state / 无 activeChange / completed）：只剩 state 文件一条拦截，其余与
        // 既有 (no active workflow) 同语义——放行（用户裁决：空闲态零拦截）。
        if (!currentNode) continue;
        // 写目标仍未解析（未解析变量/子表达式，或数组/裸逗号参数）：在隔离区/交接/白名单早退之前
        // 一律 fail-closed 拦截，即使词法前缀看似在白名单内（如 .specs/$p）；恢复指引要求改用可静态
        // 解析的字面量路径。是否未解析由候选展开按来源标记（字面量值里合法的 $ / 反引号不在此列）。
        if (candidate.unresolved) {
          const unresolvedWhitelist = PHASE_WRITE_WHITELIST[currentNode];
          const unresolvedEffective = unresolvedWhitelist || (declared ? null : ['.specs/']);
          blockUnresolvedPowerShellTarget(t, currentNode, unresolvedEffective);
        }
        // 协议文件只在流程运行中拦（空闲态放行）；两通道同判——同一个文件用 Bash 写
        //（printf > / Remove-Item）不得比 file_path 更宽（「同一路径不因所选工具而异」）。
        if (
          resolvedTarget &&
          (blockedProtocolFileTarget(resolvedTarget.absolute) ||
            (await isSameProtectedFileObject(resolvedTarget.absolute, protocolPath)))
        ) {
          blockProtocolFileWrite(t);
        }
        if (resolvedTarget && resolvedTarget.blocked) {
          blockUnsafeWriteTarget(t, resolvedTarget.blockedReason, '命令写入');
        }
        // KI 相位门（两通道同判之一）：在 resolveWriteTarget 与 state/protocol/链接检查之后、
        // 隔离区早退与相位白名单之前——两处早退都不得豁免它（否则同一 KI 换个工具/换个目录就能写）。
        await enforceKnownIssuesPhaseGate(resolvedTarget, knownIssuesPhase);
        // 交接模式：共享文件集的写面由交接锁持有者独占——持有者放行（这是交接模式这条判据的
        // 放行面，不是节点白名单的放宽），别的会话在交接中写共享文件即拦（AC-11 不丢更新）。
        const handover = await handoverWriteVerdict(context, targetRel);
        if (handover !== null) {
          if (handover.allow === true) continue;
          hookBlock(handover.headline, handover.detail);
        }
        // worktree 隔离区放行(与 file_path 判定共用同一判定——同路径同结论);
        // 放行前置 = 该 worktree 自己没有 state（有 state 说明它是某 change 的根，按 change 根判）
        // + 物理包含性(词法命中但真实落点在区外 → 拒,不放行)
        if (targetRel !== null && isInsideAgentWorktree(targetRel)) {
          const worktreeState = await agentWorktreeChangeState(context.root, targetRel);
          if (worktreeState.hasState) blockWorktreeChangeRoot(worktreeState, t);
          if (await agentWorktreeWriteStaysIsolated(targetRel)) continue;
          hookBlock(
            `BLOCKED: 命令写入 "${t}" 位于 worktree 隔离区但物理落点在区外（符号链接/junction 穿越）`,
            '恢复: 改用隔离区内的真实路径（隔离区放行仅限物理位于 <项目根>/.claude/worktrees/ 之下的写入）'
          );
        }
        const whitelist = PHASE_WRITE_WHITELIST[currentNode];
        // 声明模式未列出节点 → fail-closed(同 file_path 判定);缺省表无此节点 → 协调者默认 .specs/
        const effectiveWhitelist = whitelist || (declared ? null : ['.specs/']);
        const allowed = targetRel !== null && effectiveWhitelist !== null && targetAllowed(targetRel, effectiveWhitelist, activeChange);
        if (!allowed) {
          hookBlock(
            `BLOCKED: 命令写入 "${t}" 不在当前节点 "${currentNode}" 允许范围`,
            effectiveWhitelist === null
              ? `请在协议 writeWhitelist 中为节点 "${currentNode}" 声明允许的路径前缀`
              : `允许范围: ${effectiveWhitelist.join(', ')}`
          );
        }
      }
    }
  }

  // ── 最小保护集（先于隔离区放行）────────────────────────────────────────────
  // worktree 的早退只该豁免**白名单**（隔离区里写源码是设计意图），不该豁免保护集：
  // 实测「.claude/worktrees/ 下指向 state / 协议文件的硬链接」在协调者通道被放行，
  // 而同一硬链放在 .specs/ 下被拒——同一目标因所在目录而异。三处判定前置到早退之前。
  // 链接/硬链的拒绝只在活跃流程生效（空闲放行是既有语义）；state 文件**恒拦**——否则删掉
  // state 即可重建 permissive state（用户裁决 2026-11-09：空闲态零拦截，最多只拦 state）；
  // 协议文件只在活跃流程拦。
  if (currentNode && fileTarget && fileTarget.blocked) {
    blockUnsafeWriteTarget(fileTarget.raw, fileTarget.blockedReason);
  }
  if (fileTarget) {
    if (
      (target !== null && blockedStateFileTarget(target)) ||
      (await isSameProtectedFileObject(fileTarget.absolute, stateFileAbsolute))
    ) {
      blockStateFileWrite(
        typeof fileTarget.lexicalRel === 'string' ? fileTarget.lexicalRel : fileTarget.raw,
      );
    }
    if (
      currentNode &&
      (blockedProtocolFileTarget(fileTarget.absolute) ||
        (await isSameProtectedFileObject(fileTarget.absolute, protocolPath)))
    ) {
      blockProtocolFileWrite(fileTarget.raw);
    }
  }

  // ── KI 相位门（两通道同判之二）──────────────────────────────────────────────
  // 在 target 解析与 blocked/保护集检查之后、worktree 早退与相位白名单之前：与上方 Bash 分支
  // 调用同一判据（不写第二份），隔离区早退与白名单前缀因此都豁免不了它。
  await enforceKnownIssuesPhaseGate(fileTarget, knownIssuesPhase);

  // ── 交接模式（两通道同判）──────────────────────────────────────────────────
  // 与上方 Bash 分支同一判据（不写第二份）：持有者写共享集放行，别的会话在交接中写共享文件即拦。
  // 共享放行只跳过**节点白名单**这一条判据（交接模式是独立判据，不扩任何节点白名单）；保护集、
  // 链接拒绝、KI 门已在它之前判完。空闲（无 state / 无 activeChange / completed）不进入——与既有
  // 空闲语义逐条对齐（锁的残留由 handover 命令清理，守卫不替它裁决）。
  const fileHandover = currentNode === null ? null : await handoverWriteVerdict(context, target);
  if (fileHandover !== null && fileHandover.allow !== true) {
    hookBlock(fileHandover.headline, fileHandover.detail);
  }
  const sharedWriteAllowed = fileHandover !== null && fileHandover.allow === true;

  // ── worktree 隔离区放行（CC Agent isolation:"worktree"）────────────────────
  // 判定实现见 isInsideAgentWorktree + agentWorktreeWriteStaysIsolated（与上方 Bash 命令写入
  // 判定共用——同一路径不因工具而异）；放行前置是该 worktree **自己没有 state**（有 state
  // 说明它是某 change 的根，按 change 根判），且物理落点仍在区内；词法命中但物理落点在区外 → 拒。
  // 空闲态不进入：隔离区放行与它的穿越拒绝都只在活跃流程生效（空闲放行语义；与 Bash 分支逐条对齐）。
  if (!sharedWriteAllowed && currentNode && isInsideAgentWorktree(target)) {
    const worktreeState = await agentWorktreeChangeState(context.root, target);
    if (worktreeState.hasState) blockWorktreeChangeRoot(worktreeState, target);
    if (!(await agentWorktreeWriteStaysIsolated(target))) {
      hookBlock(
        `BLOCKED: 写入 "${target}" 位于 worktree 隔离区但物理落点在区外（符号链接/junction 穿越）`,
        '恢复: 改用隔离区内的真实路径（隔离区放行仅限物理位于 <项目根>/.claude/worktrees/ 之下的写入）'
      );
    }
    hookOk();
    return;
  }

  // ── ②【ADR-014 决策 6】runRoot 外写入的 fail-open 关断（两分支对称）──────────────────
  // file_path 解析为项目根之外时，与上方 Bash 分支**同判**：该分支对 targetRel === null 的目标
  // 同样落入 `allowed=false` → 拦截。否则 file_path 分支会静默落入后继流程（越界写无痕放过），
  // Bash 分支却拦截 —— 同一目标因工具而异。判定条件与 Bash 分支逐条对齐（有写入语义 + currentNode
  // 在场）；身份在场者已由上方 ① 短路放行，故「手工 worktree 绝对路径写入」不受本关断影响。
  if (fileTarget && !fileTarget.insideRunRoot && currentNode) {
    hookBlock(
      `BLOCKED: 写入 "${fileTarget.raw}" 不在当前节点 "${currentNode}" 允许范围（目标在项目根之外）`,
      '恢复: 改用项目根内的路径；子代理经身份通道放行（载荷 agent_id / 桥接透传的环境变量 FLOW_COMET_AGENT_DEPTH，且桥接通道标记 FLOW_COMET_AGENT_DEPTH_SOURCE 在场）'
    );
  }

  // 交接模式已放行的共享写跳过节点白名单（同上：独立判据，不放宽白名单本身）。
  if (!sharedWriteAllowed && currentNode && target) {
    const whitelist = PHASE_WRITE_WHITELIST[currentNode];
    if (whitelist) {
      const allowed = targetAllowed(target, whitelist, activeChange);
      if (!allowed) {
        hookBlock(`BLOCKED: phase "${currentNode}" 不允许写入 "${target}"`, `允许范围: ${whitelist.join(', ')}`);
      }
    } else if (declared) {
      // 协议声明了 writeWhitelist 但未列出当前节点 → fail-closed 拒绝
      // （漏声明节点不放行——防协议作者漏列导致防线出洞）
      hookBlock(`BLOCKED: phase "${currentNode}" 未在协议 writeWhitelist 中声明，默认拒绝写入 "${target}"`, `请在协议 writeWhitelist 中为节点 "${currentNode}" 声明允许的路径前缀`);
    } else {
      // ：未声明 writeWhitelist 时，非内置节点（缺省表无此 id）→ 协调者默认 ['.specs/']
      // ——与内置 execute/subagent-execute 协调者语义统一（写源码必须显式声明，防 fail-open 防线出洞）
      const coordDefault = ['.specs/'];
      const allowed = coordDefault.some(prefix => prefix === '' || target.startsWith(prefix));
      if (!allowed) {
        hookBlock(`BLOCKED: phase "${currentNode}" 不允许写入 "${target}"`, `允许范围: ${coordDefault.join(', ')}（未声明 writeWhitelist 的协调者默认）`);
      }
    }
  }
  let state;
  try {
    state = await readStateJson(await statePath(protocol));
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      // 无 state 文件（无活跃 workflow / 新克隆仓库）→ 放行，不阻断写入
      hookOk('(no active workflow)');
      return;
    }
    throw error;
  }
  //  判定语义（单源 = lifecycle-kernel.classifyGuardWorkflowState）——
  // ① idle：无 activeChange（无论 status；与"无 state 文件"同语义，覆盖旧 state 归档后）→ 放行
  // ② running（含旧 state 无 status 但有 activeChange，fail-closed 向后兼容）→ 白名单校验
  // ③ completed（归档后）→ 放行；unknown（未知 status / 非对象 state）→ 拦截（fail-closed）
  const workflowState = classifyGuardWorkflowState(state);
  if (workflowState === 'idle') {
    hookOk('(no active workflow)');
    return;
  }
  if (workflowState === 'completed') {
    hookOk('(workflow completed)');
    return;
  }
  if (workflowState === 'unknown') {
    throw new Error('workflow is not running; current status is '
      + String(state && typeof state === 'object' ? state.status : state));
  }
  const current = state.currentNode ?? nextNode(protocol, state)?.id ?? null;
  if (!current || !nodes.some((node) => node.id === current)) {
    throw new Error('workflow state has no valid current Node');
  }
  hookOk();
  if (isCodex) return;
  console.log('NODE: ' + current);
}

main().catch(async (error) => {
  const detail = error && error.message ? error.message : String(error);
  // 兜底必须是**阻塞**而不是普通错误：宿主只把 exit 2 当拒绝，其余非零退出码会被降级成
  // 非阻断错误（实测：协议文件缺失时 exit 1 → 之后所有写入都不再被拦 = 整条防线关闭）。
  // 与既有"解析失败 / 未知状态 fail-closed"同向：无法判定就不放行。拒绝通道复用 hookBlock
  // （Codex = {"decision":"block"} + exit 0；CC = 文本 + exit 2）——否则 Codex 上仍会静默放行。
  //
  // 但**无写入语义的调用必须放行**：守卫在 main 的第一步就要读协议，读不到时连 ls / git status
  // 都被拒——而报文给出的恢复命令（prepare-env / workflow-state）本身也是 Bash 调用，会被同一条
  // 兜底再拒一次，恢复路径被自己堵死。判据与既有「未命中写入模式 = 无写入语义，放行」同源：
  // 拿不到写入目标就没有可判的对象，阻塞换不来安全性，只换来会话不可用。
  // 写入语义用**已读**的载荷判（单次读：不再从已读空的 stdin 里取第二遍——那会把「有写入」误判成
  // 「无写入」而静默放行）。读失败（hookInputRead=false）时按有写入语义处理（保守）。
  const hasWrite = hookInputRead ? hasWriteSemantics(hookInputCache) : true;
  if (!hasWrite) {
    console.error('DEGRADED: 守卫无法完成判定（' + detail + '）——本次调用没有写入目标，放行；写入仍会被拦，直到协议/状态修好');
    hookOk('(guard degraded: no write target)');
    return;
  }
  // 根上下文失败自带点名报文（claim / 根 / 协议各说各的恢复动作）；其余失败用既有通用措辞。
  hookBlock(
    typeof error.hookHeadline === 'string' ? error.hookHeadline : 'BLOCKED: 守卫无法完成判定（' + detail + '）',
    typeof error.hookDetail === 'string'
      ? error.hookDetail
      : '恢复: 确认本次运行使用的协议文件（技能包 reference/workflow-protocol.json，或 FLOW_COMET_PROTOCOL 指定的文件）与 .flow-comet/flow-comet-state.json 完好；必要时重跑安装器（prepare-env）修复技能副本，或用 workflow-state.mjs 修复状态。若恢复命令本身也被拒，先在 agent 会话之外的终端执行',
  );
});
