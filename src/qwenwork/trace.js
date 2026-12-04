import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function traceLogPath() {
  return (
    process.env.QWEN_CONNECT_TRACE_PATH ||
    path.join(os.tmpdir(), 'dsh-qwenwork-connect-trace.log')
  );
}

const MAX_BYTES = 2 * 1024 * 1024;

// 追加一行诊断日志；失败静默（诊断工具绝不能反过来弄挂对话）。
export function trace(event, data = {}) {
  const logPath = traceLogPath();
  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_BYTES) {
      fs.writeFileSync(logPath, '', 'utf8');
    }
    const line =
      JSON.stringify({ t: new Date().toISOString(), source: 'dsh-qwen-connect', pid: process.pid, event, ...data }) + '\n';
    fs.appendFileSync(logPath, line, 'utf8');
  } catch {
  }
}