// tests/durable-subagent-kill9.test.ts 的子进程（后台子 Agent 场景）：一个只跑引擎的「服务进程」，入口与 server/index.ts 用同一套函数。
//   start   ：连上测试库，发起一次运行（runWithHarness），然后一直跑着，等父进程 kill -9；
//   restart ：连上同一个库，做启动接管（settleInterruptedRunsAtStartup），等这个会话里的后台任务都做完（宿主里没有活着的任务），正常退出。
// 与父进程通信：stdout 每行一个 JSON。配置从环境变量 CRASH_CHILD（JSON）读。
export {};
const mode = process.argv[2];
const cfg = JSON.parse(process.env.CRASH_CHILD ?? "{}") as { workspaceId: string; userId: string; agentId: string; sessionId: string; text?: string };
const say = (o: Record<string, unknown>) => process.stdout.write(JSON.stringify(o) + "\n");

const { initDb, closeDb } = await import("../../server/db/data-source.ts");
await initDb({ dropSchema: false });
const ctx = { workspaceId: cfg.workspaceId, userId: cfg.userId, role: "owner" as const };

if (mode === "start") {
  const { runWithHarness } = await import("../../server/engine/wiring.ts");
  const { runId } = await runWithHarness(ctx, cfg.agentId, cfg.sessionId, cfg.text ?? "开始");
  say({ started: runId });
  setInterval(() => undefined, 60_000);
} else if (mode === "restart") {
  const { settleInterruptedRunsAtStartup } = await import("../../server/engine/recovery.ts");
  const r = await settleInterruptedRunsAtStartup();
  // 本实例号名下心跳还新鲜的运行要观察一个心跳周期才接管（稳定性审查 I4；server/index.ts 同样在后台等它）
  const o = await r.observed;
  say({ resumed: r.resumed + o.resumed });
  const { kumiHost, closeKumiHost } = await import("../../server/engine/durable/kumi-run.ts");
  const deadline = Date.now() + 60_000;
  for (;;) {
    const s = kumiHost().get(cfg.sessionId);
    if (s && !(await s.busy())) break;
    if (Date.now() > deadline) throw new Error("后台任务没有做完");
    await new Promise((res) => setTimeout(res, 100));
  }
  const { allEventsFlushed } = await import("../../server/runtime.ts");
  await allEventsFlushed();
  await closeKumiHost();
  await allEventsFlushed();
  await closeDb();
  say({ settled: cfg.sessionId });
  process.exit(0);
} else {
  say({ error: "未知模式 " + mode });
  process.exit(2);
}
