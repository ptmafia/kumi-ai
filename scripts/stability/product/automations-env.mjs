// 自动化 / 通知稳定性审查的进程内环境：在自己的数据副本上 import 服务端模块（测试时钟、手动 tick），起一个进程内 HTTP（handleApi），
// 脚本化假模型代替真实模型（Kumi 助手改用假模型连接，只改副本）。用法：node --import tsx automations.mjs
import { createServer } from "node:http";
import { join } from "node:path";
import { W, WS, makeCopy, seed, roles, Client, log, sleep, testPw } from "./plib.mjs";

export const FAR = 4102444800000; // 2100-01-01
const imp = (p) => import(join(W, p));

export async function setupEnv(copyName) {
  const dir = makeCopy(copyName);
  Object.assign(process.env, {
    KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", DATA_DIR: join(dir, "data"), COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0",
    ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", MAX_CONCURRENT_RUNS: "50", MAX_RUNS_PER_WORKSPACE: "50", RATE_LIMIT_DISABLED: "1",
    INSTANCE_ID: "stab-automations",
  });
  delete process.env.DATABASE_URL;
  const ds = await imp("server/db/data-source.ts");
  await ds.initDb();
  await (await imp("server/key-check.ts")).verifyEncryptionKey().catch((e) => log("key-check", e.message));
  await imp("server/assets/hooks.ts");
  await imp("server/ontology/instance-hooks.ts");
  await imp("server/ontology/jobs.ts");
  const S = await imp("server/automations/service.ts");
  const sched = await imp("server/engine/scheduler.ts");
  const E = await imp("server/db/entities.ts");
  const store = await imp("server/store.ts");
  // 副本里原有的定时任务全推到 2100 年：推进时钟时不让它们跑（不碰真实模型、不打假平台）
  await ds.repo(E.ScheduledJobs).createQueryBuilder().update().set({ nextRunAt: FAR }).execute();
  const { handleApi } = await imp("server/api.ts");
  const http = createServer((req, res) => void handleApi(req, res));
  http.keepAliveTimeout = 65_000;
  await new Promise((r) => http.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${http.address().port}`;
  // 假模型
  const { startScriptedModel } = await imp("tests/helpers/scripted-model.ts");
  const model = await startScriptedModel();
  const state = { mode: "ok", prompts: [], reply: "结论：上周 ROAS 2.1，环比 +5%。\n\n依据：花费 1.2 万，收入 2.5 万。" };
  model.setScript("stab-m", (i) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "会话" };
    if (!i.toolResults.length) state.prompts.push(i.lastUser);
    if (state.mode === "fail") return { httpError: 400 };
    return { text: state.reply };
  });
  const R = await roles(base);
  const pr = await R.owner.api("/resources", "POST", { kind: "provider", name: "稳定性假模型", data: { protocol: "openai", baseUrl: model.base, model: "stab-m", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
  if (pr.status !== 201) throw new Error("建假模型连接失败 " + pr.status + JSON.stringify(pr.body));
  const kumi = await imp("server/engine/kumi.ts");
  const ownerCtx = await store.authorize(R.owner.userId, WS);
  await kumi.updateAssistantSettings({ ...ownerCtx, trusted: false }, { providerId: pr.body.id, model: "stab-m" });
  const tz = await (await imp("server/ontology/rule-mail.ts")).workspaceTz(WS);
  log("环境就绪", base, "tz", tz);
  return {
    dir, base, model, state, R, S, sched, E, store, ds, tz, http, imp,
    repo: ds.repo,
    async close() {
      try { const { stopInflightRuns } = await imp("tests/helpers/db.ts"); await stopInflightRuns(10_000); } catch {}
      await new Promise((r) => http.close(r));
      http.closeAllConnections?.();
      await model.close();
      await ds.closeDb?.().catch(() => undefined);
    },
  };
}

/** 邀请一个新成员（所有者发邀请、对方接受）：返回登录好的 Client（带 userId） */
let seq = 0;
export async function newMember(env, role = "member", label = "stab") {
  const email = `${label}-${Date.now()}-${++seq}@kumi-gate.test`;
  const inv = await env.R.owner.ok("/members", "POST", { email, role });
  const token = String(inv.inviteUrl).split("/#/invite/")[1];
  const c = new Client(env.base);
  const r = await c.api(`/invites/${token}/accept`, "POST", { name: `${label}${seq}`, password: testPw() });
  if (r.status !== 200) throw new Error("接受邀请失败 " + r.status + JSON.stringify(r.body));
  c.workspace = WS;
  const boot = await c.ok("/bootstrap");
  c.userId = boot.user?.id ?? boot.me?.id;
  c.email = email;
  c.role = role;
  return c;
}

/** 等这个自动化所有在跑的运行结束，并等运行结束钩子落定 */
export async function settle(env, automationId, timeoutMs = 60_000) {
  const { AutomationRuns, Runs } = env.E;
  const t0 = Date.now();
  for (;;) {
    const rows = await env.repo(AutomationRuns).find({ where: { automationId } });
    const ids = rows.map((r) => r.runId).filter(Boolean);
    const runs = ids.length ? await env.repo(Runs).find({ where: ids.map((id) => ({ id })) }) : [];
    if (runs.every((r) => !["running", "awaiting_approval", "queued"].includes(r.status))) break;
    if (Date.now() - t0 > timeoutMs) throw new Error("运行没有结束 " + JSON.stringify(runs.map((r) => [r.id, r.status])));
    await sleep(100);
  }
  await (await env.imp("server/engine/run-hooks.ts")).runHooksSettled();
  await env.S.reconcileRuns(WS, automationId);
}
