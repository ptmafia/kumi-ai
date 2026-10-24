// 已失效（不编译、不能再运行）：它测的起草接口 POST /agents/draft 与 server/engine/agent-draft.ts 已删除（chore/post-docs-cleanup）。
// 只作为 report.md 里那次对照的原始脚本留档。
// 起草接口在「慢模型 + 网关并发上限 + 偶发 503」下的成功率与耗时（fix/agent-draft-timeout 的对照，补真实网关不可用时测不到的那部分）。
// 假模型（tests/helpers/scripted-model.ts）按 WP12 真实记录的形状出错与变慢，时间不缩放（基线的 120 秒超时写死在代码里）：
//   - 每次请求 P_QUEUE 的概率在网关排队 QUEUE_MS 后回 429 gateway_concurrency_limit（WP12：约 30 秒后回这个错）；
//   - P_503 的概率立刻回 503 Service temporarily unavailable；
//   - 其余按请求的工具回：整份草稿 FULL_MS 后交稿（第一稿 P_REJECT1、之后 P_REJECT2 的概率带一句「所有数字都必须…」被规则退回），
//     只改指令的改稿 REVISE_MS 后交稿。
// 用法（cwd = 被测的 worktree，同一份脚本分别在基线与修后跑）：
//   [SIM_FULL_MS=30000 SIM_REVISE_MS=8000] TSX_DISABLE_CACHE=1 node --import tsx docs/product-review/stability-agent-draft/sim.ts <输出 jsonl> [次数=30] [并发=10] [种子=1]
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const [out, nArg, concArg, seedArg] = process.argv.slice(2);
const N = Number(nArg) || 30;
const CONC = Number(concArg) || 10;
const P_QUEUE = 0.3, QUEUE_MS = 30_000, P_503 = 0.1, FULL_MS = Number(process.env.SIM_FULL_MS) || 30_000, REVISE_MS = Number(process.env.SIM_REVISE_MS) || 8_000, P_REJECT1 = 0.5, P_REJECT2 = 0.3;
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.AGENT_DRAFT_PER_MINUTE = "100000";
process.env.AGENT_DRAFT_PER_DAY = "100000";
const cwd = process.cwd();
const { setupTestDb, teardownTestDb } = await import(join(cwd, "tests/helpers/db.ts"));
const { startApp, startScriptedModel } = await import(join(cwd, "tests/helpers/scripted-model.ts"));
await setupTestDb("agent-draft-sim");
const model = await startScriptedModel();
const app = await startApp();
const D = await import(join(cwd, "server/engine/agent-draft.ts"));
const REVISE = (D as { REVISE_TOOL?: string }).REVISE_TOOL ?? "revise_agent_instructions";

// 可复现的伪随机（mulberry32）
let s = Number(seedArg) || 1;
const rand = () => {
  s |= 0; s = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const GOOD = "你负责帮市场团队策划营销活动。\n先问清活动目标、目标人群、预算和时间；信息不全时用表单一次问完。\n方案要包含：活动主题、时间线、渠道组合、预算拆分、预期指标。\n需要时调用指标计算器；拿到结果后直接给出结论。\n数据和假设分开写；拿不到的数据直说，不编。";
const ABSOLUTE = GOOD.replace("需要时调用指标计算器；拿到结果后直接给出结论。", "所有数字都必须用指标计算器核算。");
const draft = (instructions: string) => ({ name: "活动策划助手", description: "根据目标和预算产出活动方案", instructions, emoji: "📣", color: "violet", capabilities: [{ handle: "T1", reason: "算预算" }], starters: ["帮我策划双 11 大促"], interactiveCards: true, suggestions: [], evalCases: [{ input: "策划双 11", expected: "时间线、预算" }] });
const call = (name: string, args: unknown) => ({ calls: [{ id: "call_" + Math.random().toString(36).slice(2, 8), name, args }] });
const fullSeen = new Map<string, number>();
model.setScript("sim-gw", (i: any) => {
  const r = rand();
  if (r < P_QUEUE) return { httpError: 429, delayMs: QUEUE_MS, httpErrorBody: { error: { code: "gateway_concurrency_limit", message: "Concurrency limit exceeded for user, please retry later", type: "rate_limit_error" } }, text: "" };
  if (r < P_QUEUE + P_503) return { httpError: 503, httpErrorBody: { error: { message: "Service temporarily unavailable", type: "api_error" }, type: "error" }, text: "" };
  if (i.tools.includes(REVISE)) return { ...call(REVISE, { instructions: GOOD }), delayMs: REVISE_MS };
  const key = /<request>([\s\S]*?)<\/request>/.exec(i.lastUser)?.[1] ?? "";
  const n = fullSeen.get(key) ?? 0;
  fullSeen.set(key, n + 1);
  const reject = rand() < (n === 0 ? P_REJECT1 : P_REJECT2);
  return { ...call(D.DRAFT_TOOL, draft(reject ? ABSOLUTE : GOOD)), delayMs: FULL_MS };
});
const created = async (kind: string, name: string, data: unknown, secret?: string) => (await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) })).body;
await created("tool", "指标计算器", { description: "算转化率、变化率", type: "builtin", builtin: "calculator", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
await created("provider", "慢网关", { protocol: "openai", baseUrl: model.base, model: "sim-gw", contextWindow: 64000, maxRetries: 2 }, "sk-test");

let next = 0;
await Promise.all(
  Array.from({ length: CONC }, async () => {
    while (next < N) {
      const k = next++;
      const t0 = Date.now();
      const r = await app.request("/agents/draft", "POST", { description: `帮我策划营销活动（第 ${k} 次）：问清目标和预算，给出时间线、渠道组合和预算拆分。` });
      const ms = Date.now() - t0;
      const rec = { k, status: r.status, code: r.body?.code ?? null, ok: r.status === 200 && !!r.body?.draft, ms, prompt: r.body?.draft?.prompt === GOOD ? "good" : r.body?.draft ? "lenient" : null };
      appendFileSync(out, JSON.stringify(rec) + "\n");
      console.error(JSON.stringify(rec));
    }
  }),
);
await app.close();
await model.close();
await teardownTestDb();
process.exit(0);
