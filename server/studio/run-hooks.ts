// 运行结束的钩子：driveStudioRun 收尾后（运行已落库为终态）通知订阅者。订阅者出错只记日志，不影响运行本身。
// 用来解耦：评估模块（server/evals）订阅自动评估，wiring 不需要引用它。
export type RunCompleted = { workspaceId: string; userId: string; runId: string; sessionId: string; agentId: string; status: string; demo: boolean };
type Hook = (e: RunCompleted) => void | Promise<void>;
const hooks: Hook[] = [];

export function onRunFinished(fn: Hook): void {
  hooks.push(fn);
}

export function fireRunFinished(e: RunCompleted): void {
  for (const fn of hooks)
    void Promise.resolve()
      .then(() => fn(e))
      .catch((err) => console.warn("[run-hooks] 运行结束钩子出错：" + (err instanceof Error ? err.message : String(err))));
}
