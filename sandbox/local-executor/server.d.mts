import type { Server } from "node:http";
/** 本地开发用执行服务（命令经 sandbox-runtime 隔离，只监听 127.0.0.1）。建服务不 listen；tests 与 SandboxExecutionEnv 的测试用它。 */
export function createLocalExecutor(o: {
  rootDir: string;
  authToken?: string;
  idleMs?: number;
  maxOutputBytes?: number;
  legacyProtocol?: boolean;
  /** 缺省 "sandbox-runtime"（LOCAL_EXECUTOR_UNSAFE=1 时缺省 "none"） */
  isolation?: "sandbox-runtime" | "none";
}): Server;
