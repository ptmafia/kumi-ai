// 本体搭建首轮工具 ≤ 40 的真实模型小对照（基线 / 修后各跑 N 次）：本体搭建的典型旅程——一句话描述开始 → 盘点 / 套数据包 / 建类型与关系 →
// 缺 Shopify 时在同一对话里接入（加载 integration-creator、建集成，确认后用户说先不接）→ 检查 → 发布。自动回答提问卡（取推荐 / 第一项）、自动确认写操作。
// 记下：每次运行首轮工具数、调了哪些工具（含 load_skill / load_integration）、工具报错、是否发布、类型 / 关系 / 指标数、用户轮数、耗时。
// 用法（cwd = 被测 worktree）：set -a; . ~/.kumi-test-model.env; set +a; node --import tsx scripts/ontology-build-first-round-compare.mjs --tag base|after --repeats 2 --out <目录>
// 凭据只从环境变量读，不打印、不落盘；sqlite 临时库，跑完删。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const tag = arg("--tag", "run");
const repeats = Number(arg("--repeats", 2));
const out = arg("--out", "/tmp/onto-first-round-compare");
mkdirSync(out, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: URL_, KUMI_TEST_MODEL_API_KEY: KEY, KUMI_TEST_MODEL_PROTOCOL: PROTO } = process.env;
if (!URL_ || !KEY) throw new Error("没有真实模型的环境变量");
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
// 「先搭后答」的老路径（空公共本体上从零搭）：不让先答后建替用户生成默认本体
process.env.KUMI_ANSWER_FIRST = "off";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("../tests/helpers/db.ts");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const { startFakePlatforms } = await import("../tests/helpers/fake-ad-platforms.ts");
const { addFakeIntegrations } = await import("../tests/helpers/ontology-live.ts");
await setupTestDb(`onto-fr-${tag}`);
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const fake = await startFakePlatforms();
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Actions, Events, Runs } = await import("../server/db/entities.ts");
const ws = app.workspace;
const owner = { workspaceId: ws, userId: (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId, role: "owner" };
await addFakeIntegrations(owner, fake, ["meta", "google_ads"]);
const p = await app.request("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: PROTO || "anthropic", baseUrl: URL_, model: arg("--model", "claude-sonnet-5-5"), contextWindow: 200000, maxRetries: 1 }, secret: KEY });
if (p.status !== 201) throw new Error("建模型连接失败 " + p.status);
const { getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { readSessionDetail } = await import("../server/engine/session-read.ts");

// --connect：旅程从「先把 Shopify 接上」开始（只走到建集成的确认卡为止，看接入工具拿不拿得到）
const CONNECT = argv.includes("--connect");
const FIRST = CONNECT
  ? "帮我搭一个分析广告投放效果的本体，订单在 Shopify 上：先在这个对话里把 Shopify 接上（店铺 kumi-demo.myshopify.com）"
  : "帮我搭一个分析广告投放效果的本体：Meta 和 Google Ads 的广告活动每天花了多少、点击多少、带来多少订单和 ROAS；订单在 Shopify 上";
const NEXT = CONNECT ? ["按推荐来，继续接 Shopify", "继续"] : ["按推荐来，继续下一步", "Shopify 先不接了，用 Meta 和 Google Ads 的数据继续", "继续", "检查都过了就发布吧", "发布吧"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 提问卡：每一题取默认值 / 推荐 / 第一个选项 */
function answerOf(args) {
  const props = args?.form?.properties ?? {};
  const values = {};
  for (const [k, f] of Object.entries(props)) {
    if (f.default !== undefined) values[k] = f.default;
    else if (Array.isArray(f.enum) && f.enum.length) values[k] = f.enum[0];
    else if (Array.isArray(f.oneOf) && f.oneOf.length) values[k] = f.oneOf[0].const;
    else if (f.type === "array") {
      const opts = f.items?.enum ?? (f.items?.oneOf ?? []).map((x) => x.const);
      values[k] = opts.length ? (f.default ?? opts.slice(0, Math.max(1, f.minItems ?? 1))) : [];
    } else if (f.type === "boolean") values[k] = true;
    else if (f.type === "number" || f.type === "integer") values[k] = f.minimum ?? 1;
    else values[k] = "按推荐来";
  }
  return values;
}

async function journey(i) {
  const started = Date.now();
  // --in-build：会话一开始就在本体搭建里（「+ → 新建本体」进来的），看搭建里接数据的那一步
  const sid = (await app.request("/sessions", "POST", argv.includes("--in-build") ? { build: { kind: "ontology" } } : {})).body.id;
  let turns = 0;
  let input = FIRST;
  let published = false;
  const notes = [];
  let savedIntegration = false;
  const answerFails = new Set();
  for (let t = 0; t < (CONNECT ? 3 : 9) && !published && !savedIntegration; t++) {
    turns++;
    const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
    if (r.status !== 201) {
      notes.push(`发消息失败 ${r.status}`);
      break;
    }
    const runId = r.body.runId;
    const WAIT = Number(arg("--wait", 900));
    for (let n = 0; n < WAIT; n++) {
      const run = (await app.request(`/runs/${runId}`)).body;
      if (n === WAIT - 1) {
        // 停住了：把这次运行的状态、动作、最后的事件、会话最后几条落盘，查根因
        const acts = await repo(Actions).find({ where: { workspaceId: ws, runId } });
        const evs = await repo(Events).find({ where: { workspaceId: ws, runId }, order: { id: "DESC" }, take: 40 });
        const row = await repo(Runs).findOneBy({ id: runId });
        const det = await readSessionDetail(owner, sid).catch(() => ({ messages: [] }));
        const dump = { run: row, actions: acts.map((a) => ({ id: a.id, name: a.name, kind: a.kind, status: a.status, args: String(a.args).slice(0, 600) })), events: evs.map((e) => ({ type: e.type, at: e.createdAt, data: String(e.data).slice(0, 400) })), tail: det.messages.slice(-8).map((m) => ({ role: m.role, content: String(m.content).slice(0, 400), tool: m.data?.toolName })) };
        writeFileSync(join(out, `${tag}-stuck-${i}-${t}.json`), JSON.stringify(dump, null, 2));
        notes.push(`运行停在 ${run.status}（诊断已存 ${tag}-stuck-${i}-${t}.json）`);
      }
      if (run.status === "awaiting_approval") {
        const pend = await repo(Actions).find({ where: { workspaceId: ws, runId } });
        for (const a of pend) {
          if (a.status === "awaiting_input" && a.kind === "question") {
            const res = await app.request(`/actions/${a.id}/answer`, "POST", { values: answerOf(JSON.parse(a.args)) });
            if (res.status !== 200) {
              const sk = await app.request(`/actions/${a.id}/answer`, "POST", { skipped: true });
              if (!answerFails.has(a.id)) notes.push(`提问卡答不上：${res.status} ${String(res.text).slice(0, 200)}；跳过 ${sk.status} ${String(sk.text).slice(0, 120)}`);
              answerFails.add(a.id);
            }
          } else if (a.status === "awaiting_approval") {
            if (a.name === "save_integration") savedIntegration = true;
            const dr = await app.request(`/actions/${a.id}/decision`, "POST", { approved: true });
            if (dr.status !== 200 && !answerFails.has(a.id)) {
              notes.push(`确认失败：${a.name} ${dr.status} ${String(dr.text).slice(0, 200)}`);
              answerFails.add(a.id);
            }
          }
        }
      } else if (run.status !== "running") {
        if (run.status !== "completed") notes.push(`运行 ${run.status}：${String(run.error ?? "").slice(0, 120)}`);
        break;
      }
      await sleep(1000);
    }
    const d = ontologyData(await getOntology(owner, "core"));
    published = (d.v ?? 0) > 0 && (d.published?.types ?? []).length > 0;
    input = NEXT[Math.min(t, NEXT.length - 1)];
  }
  const detail = await readSessionDetail(owner, sid);
  const calls = [];
  const errors = [];
  for (const m of detail.messages) {
    const blocks = Array.isArray(m.data?.content) ? m.data.content : [];
    if (m.role === "assistant") for (const b of blocks) if (b?.type === "toolCall") calls.push(b.name);
    if (m.role === "toolResult" && m.data?.isError) errors.push(`${m.data?.toolName ?? "?"}: ${String(m.content ?? "").slice(0, 160)}`);
  }
  const d = ontologyData(await getOntology(owner, "core"));
  const def = d.published ?? d.draft;
  return {
    i,
    published,
    savedIntegration,
    turns,
    seconds: Math.round((Date.now() - started) / 1000),
    types: def?.types?.length ?? 0,
    links: def?.links?.length ?? 0,
    metrics: def?.metrics?.length ?? 0,
    calls: calls.length,
    tools: [...new Set(calls)],
    loads: calls.filter((c) => c === "load_skill" || c === "load_integration").length,
    errors,
    notes,
  };
}

const results = [];
try {
  for (let i = 1; i <= repeats; i++) {
    const r = await journey(i);
    results.push(r);
    console.log(`[${tag} #${i}] 建集成=${r.savedIntegration} 发布=${r.published} 轮=${r.turns} 秒=${r.seconds} 类型=${r.types} 关系=${r.links} 指标=${r.metrics} 调用=${r.calls} 加载=${r.loads} 报错=${r.errors.length} ${r.notes.join("；")}`);
  }
} finally {
  writeFileSync(join(out, `${tag}.json`), JSON.stringify(results, null, 2));
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await teardownTestDb();
}
