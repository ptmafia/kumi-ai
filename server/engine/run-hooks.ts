// 运行结束的钩子：driveKumiRun 收尾后（运行已落库为终态）通知订阅者。订阅者出错只记日志，不影响运行本身。
// 用来解耦：评估模块（server/evals）订阅自动评估，wiring 不需要引用它。
export type RunCompleted = { workspaceId: string; userId: string; runId: string; sessionId: string; agentId: string; status: string; demo: boolean };
type Hook = (e: RunCompleted) => void | Promise<void>;
const hooks: Hook[] = [];

export function onRunFinished(fn: Hook): void {
  hooks.push(fn);
}

/** 已触发、还没跑完的钩子：停机 / 测试关库前等它们跑完，免得关库后再写库 */
const inflight = new Set<Promise<void>>();

export function fireRunFinished(e: RunCompleted): void {
  for (const fn of hooks) {
    const p: Promise<void> = Promise.resolve()
      .then(() => fn(e))
      .catch((err) => console.warn("[run-hooks] 运行结束钩子出错：" + (err instanceof Error ? err.message : String(err))))
      .finally(() => inflight.delete(p));
    inflight.add(p);
  }
}

/** 等所有已触发的运行结束钩子跑完（钩子里再触发的也等） */
export async function runHooksSettled(): Promise<void> {
  while (inflight.size) await Promise.all([...inflight]);
}
