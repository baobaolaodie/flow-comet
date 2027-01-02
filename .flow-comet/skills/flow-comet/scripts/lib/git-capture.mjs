// 进程输出捕获（共享唯一实现）：dsh 的 Windows ACL 受限令牌沙箱下，受限子进程内 libuv 命名管道
// stdio 在 spawn 阶段报 EPERM（pipe 不可用）；继承 / 文件型 stdio 不受限。
// 普通环境保持原 pipe 形态与错误语义；仅当 pipe 调用因 EPERM 失败时，改用临时文件 fd 捕获
// stdout/stderr 重试，使 git 与安装器调用在受限沙箱内照常工作（外部环境行为不变）。
// FLOW_COMET_GIT_FORCE_EPERM=1 是 git 捕获的测试钩子（与 VERIFY 的 FORCE_EPERM 同形）；
// FLOW_COMET_PIPE_FORCE_EPERM=1 是非 git 进程捕获的同形钩子——让首次 pipe 调用模拟 EPERM，以便
// 确定性断言降级路径；默认都关闭，生产触发条件是真实 spawn 层的 EPERM。
// 依赖方向：本模块只依赖 Node 内置模块——安装器静态导入它，不得再经 state-io 连带加载引擎模块图。
// 默认 cwd 只从显式 options.cwd、FLOW_COMET_RUN_ROOT、process.cwd() 三处推导（取值语义与
// run-root.mjs 一致：env 在场时 path.resolve，否则调起进程 cwd）。
import { execFileSync, spawnSync } from 'child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';

// 默认运行根：显式 cwd 优先，其次 FLOW_COMET_RUN_ROOT（相对值按调起进程 cwd 解析），最后 process.cwd()。
function captureCwd(explicitCwd) {
  if (explicitCwd !== undefined && explicitCwd !== null) return explicitCwd;
  return process.env.FLOW_COMET_RUN_ROOT
    ? path.resolve(process.env.FLOW_COMET_RUN_ROOT)
    : process.cwd();
}

// 既有调用面不传 encoding（返回 utf8 字符串）；二进制调用方显式传 'buffer' / null（返回 Buffer，
// 与 execFileSync 语义一致）。
function isBinaryEncoding(encoding) {
  return encoding === 'buffer' || encoding === null;
}

function forcedEperm(message) {
  const error = new Error(message);
  error.code = 'EPERM';
  return error;
}

// 文件型 stdio 回退（共享唯一实现）：stdout/stderr 落临时文件 fd，读完即清理；返回 spawnSync 形态
// 的结果（status/signal/stdout/stderr/error）。非零退出不包装成 error，由调用方按各自既有错误语义处理。
function captureWithFileStdio(command, args, options = {}) {
  const encoding = options.encoding === undefined ? 'utf8' : options.encoding;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'flow-comet-capture-'));
  let outFd = null;
  let errFd = null;
  try {
    const outFile = path.join(tmp, 'stdout');
    const errFile = path.join(tmp, 'stderr');
    outFd = openSync(outFile, 'w');
    errFd = openSync(errFile, 'w');
    const spawnOptions = { cwd: options.cwd, stdio: ['ignore', outFd, errFd] };
    if (options.timeout !== undefined) spawnOptions.timeout = options.timeout;
    if (options.maxBuffer !== undefined) spawnOptions.maxBuffer = options.maxBuffer;
    if (options.env !== undefined) spawnOptions.env = options.env;
    const result = spawnSync(command, args, spawnOptions);
    closeSync(outFd); outFd = null;
    closeSync(errFd); errFd = null;
    const readCaptured = (file) => (isBinaryEncoding(encoding) ? readFileSync(file) : readFileSync(file, encoding));
    return {
      status: result.status,
      signal: result.signal,
      stdout: readCaptured(outFile),
      stderr: readCaptured(errFile),
      error: result.error ?? null,
    };
  } finally {
    if (outFd !== null) { try { closeSync(outFd); } catch {} }
    if (errFd !== null) { try { closeSync(errFd); } catch {} }
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

// 非 git 子进程（如安装器）的 pipe 捕获：普通环境原样返回 spawnSync 结果；仅 spawn 层 EPERM
// （结果的 error.code 或强制执行）改用文件型 stdio 重试，不改变非零退出/输出语义。
export function runProcessCapture(command, args, options = {}) {
  const cwd = captureCwd(options.cwd);
  const encoding = options.encoding === undefined ? 'utf8' : options.encoding;
  const pipeOptions = { cwd, encoding, stdio: ['ignore', 'pipe', 'pipe'] };
  if (options.timeout !== undefined) pipeOptions.timeout = options.timeout;
  if (options.maxBuffer !== undefined) pipeOptions.maxBuffer = options.maxBuffer;
  if (options.env !== undefined) pipeOptions.env = options.env;
  let result;
  try {
    if (process.env.FLOW_COMET_PIPE_FORCE_EPERM === '1') {
      throw forcedEperm('spawnSync ' + command + ' EPERM（FLOW_COMET_PIPE_FORCE_EPERM=1 模拟受限沙箱拒绝）');
    }
    result = spawnSync(command, args, pipeOptions);
  } catch (error) {
    if (!error || error.code !== 'EPERM') throw error;
    return captureWithFileStdio(command, args, { ...options, cwd, encoding });
  }
  if (!result.error || result.error.code !== 'EPERM') return result;
  return captureWithFileStdio(command, args, { ...options, cwd, encoding });
}

export function runGitCapture(args, options = {}) {
  const cwd = captureCwd(options.cwd);
  const encoding = options.encoding === undefined ? 'utf8' : options.encoding;
  const pipeOptions = { cwd, stdio: 'pipe', encoding };
  if (options.timeout !== undefined) pipeOptions.timeout = options.timeout;
  if (options.maxBuffer !== undefined) pipeOptions.maxBuffer = options.maxBuffer;
  try {
    if (process.env.FLOW_COMET_GIT_FORCE_EPERM === '1') {
      throw forcedEperm('spawnSync git EPERM（FLOW_COMET_GIT_FORCE_EPERM=1 模拟受限沙箱拒绝）');
    }
    const output = execFileSync('git', args, pipeOptions);
    return isBinaryEncoding(encoding) ? output : String(output);
  } catch (error) {
    if (!error || error.code !== 'EPERM') throw error;
  }
  const result = captureWithFileStdio('git', args, { cwd, encoding, timeout: options.timeout, maxBuffer: options.maxBuffer });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderrText = isBinaryEncoding(encoding) ? Buffer.from(result.stderr).toString('utf8') : String(result.stderr);
    const failure = new Error('Command failed: git ' + args.join(' ') + '\n' + stderrText);
    failure.status = result.status;
    failure.signal = result.signal;
    failure.stdout = result.stdout;
    failure.stderr = result.stderr;
    throw failure;
  }
  return result.stdout;
}
