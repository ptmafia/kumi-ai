// 数据目录进程锁：默认一个 DATA_DIR 只允许一个进程（sqlite 单连接、JSONL 会话的前提）；
// 多实例部署按 INSTANCE_ID 分文件（见 server/index.ts）。
//
// 锁里记 {pid, host, boot}，只有「同一台主机、同一次开机、该 pid 进程还活着、且不是自己」才算被占用。
// 只记 pid 会在容器里卡死：OOM / SIGKILL 后锁文件留在持久卷上，重启的进程往往还是 PID 1（甚至与上一代相同），
// kill(pid, 0) 探到的是自己，于是永远报「已有服务在用」、无限重启。
import { hostname, uptime } from "node:os";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";

/** 本机这次开机的时间（分钟），用来识别「上一次开机留下的锁」 */
const bootMinute = () => Math.round((Date.now() / 1000 - uptime()) / 60);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM：进程存在但不属于我们
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function heldByOther(raw: string): boolean {
  let pid: number;
  let host = hostname();
  let boot = bootMinute();
  try {
    const v = JSON.parse(raw);
    if (typeof v === "number") pid = v;
    else {
      pid = Number(v.pid);
      host = String(v.host ?? "");
      boot = Number(v.boot);
    }
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  if (host !== hostname()) return false;
  if (!Number.isFinite(boot) || Math.abs(boot - bootMinute()) > 1) return false;
  return alive(pid);
}

export function acquireProcessLock(file: string): { release: () => void } {
  let existing: string | undefined;
  try {
    existing = readFileSync(file, "utf8");
  } catch {
    /* 没有锁 */
  }
  if (existing !== undefined) {
    if (heldByOther(existing)) throw new Error("已有服务正在使用此数据目录，请先停止它");
    try {
      unlinkSync(file);
    } catch {
      /* 已被删 */
    }
  }
  const mine = JSON.stringify({ pid: process.pid, host: hostname(), boot: bootMinute(), startedAt: Date.now() });
  writeFileSync(file, mine, { flag: "wx", mode: 0o600 });
  return {
    release() {
      try {
        if (readFileSync(file, "utf8") === mine) unlinkSync(file);
      } catch {
        /* 已不在 */
      }
    },
  };
}
