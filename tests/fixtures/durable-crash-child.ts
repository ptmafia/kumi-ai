// tests/durable-kill9.test.ts 的子进程：一个只跑引擎的「服务进程」（不起 HTTP，入口与 server/index.ts 用同一套函数）。
//   start   ：连上测试库，发起一次运行（runWithHarness），然后一直跑着，等父进程 kill -9；
//   restart ：连上同一个库，做 server/index.ts 启动时的接管（settleInterruptedRunsAtStartup），等这次运行落定后正常退出。
// 与父进程通信：stdout 每行一个 JSON。配置从环境变量 CRASH_CHILD（JSON）读。
export {};
const mode = process.argv[2];
const cfg = JSON.parse(process.env.CRASH_CHILD ?? "{}") as { workspaceId: string; userId: string; agentId: string; sessionId: string; text?: string; runId?: string };
const say = (o: Record<string, unknown>) => process.stdout.write(JSON.stringify(o) + "\n");

const { initDb, closeDb } = await import("../../server/db/data-source.ts");
await initDb({ dropSchema: false });
const { _setApprovalPollMsForTests } = await import("../../server/engine/approval.ts");
_setApprovalPollMsForTests(50);
const ctx = { workspaceId: cfg.workspaceId, userId: cfg.userId, role: "owner" as const };

if (mode === "start") {
  const { runWithHarness } = await import("../../server/engine/wiring.ts");
  const { runId } = await runWithHarness(ctx, cfg.agentId, cfg.sessionId, cfg.text ?? "帮我记一单");
  say({ started: runId });
  // 一直跑着，直到被 kill -9
  setInterval(() => undefined, 60_000);
} else if (mode === "restart") {
  const { settleInterruptedRunsAtStartup } = await import("../../server/engine/recovery.ts");
  const r = await settleInterruptedRunsAtStartup();
  // 本实例号名下心跳还新鲜的运行要观察一个心跳周期才接管（稳定性审查 I4；server/index.ts 同样在后台等它）
  const o = await r.observed;
  say({ resumed: r.resumed + o.resumed });
  const { whenRunSettles } = await import("../../server/engine/wiring.ts");
  await whenRunSettles(cfg.runId!);
  const { allEventsFlushed } = await import("../../server/runtime.ts");
  await allEventsFlushed();
  const { closeKumiHost } = await import("../../server/engine/durable/kumi-run.ts");
  await closeKumiHost();
  await allEventsFlushed();
  await closeDb();
  say({ settled: cfg.runId });
  process.exit(0);
} else {
  say({ error: "未知模式 " + mode });
  process.exit(2);
}
