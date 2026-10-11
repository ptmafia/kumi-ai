/**
 * 从真实提问补基准题（P1 E5，设计 §12.5）。每天随改进建议处理跑（E1 注册：registerDailyStep("benchmark", supplementBenchmark)，
 * 公共本体「检查变化」末尾也调），结果给 E1 写成「从最近的对话补了 2 道基准题：『…』」的提醒条目（benchmark_added）。
 *
 * - 数据来源：onto_gaps 里 kind = asked 的行（E1 的 recordAsked 在 compute_metric 成功的顶层运行结束时写，只存问题哈希，
 *   detail 见 shared/ontology/gaps.ts 的 AskedDetail）；
 * - 门槛：最近 30 天（lastSeenAt）≥ 2 个人问过，或能编辑这个本体的人自己问过 ≥ 3 次；题库里已有同键的题不补；
 * - 每周最多补 3 道（按 applied 行的 processedAt 数最近 7 天）；题库满 30 道时只补新话题（话题 = 算过的指标，见 benchmarkTopic）；
 * - 原话只在决定补这道题时用 recordOfRun（系统身份）取一次，核对哈希一致才用；题记 origin = history，不带期望值；
 * - 补上的行标 applied（processedAt = 补题时间），之后不再补；用户删掉这道题也不会再自动补回来。
 */
import { In, MoreThanOrEqual } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OntoGaps } from "../db/entities.ts";
import { authorize, transaction, type Context } from "../store";
import { lockTree } from "../assets/paths";
import type { Locale } from "../../shared/i18n/index.ts";
import { BENCHMARK_MAX, benchmarkTopic, type BenchmarkCase } from "../../shared/ontology/answerability.ts";
import { GAP_WINDOW_DAYS, HISTORY_EDITOR_MIN_COUNT, HISTORY_MIN_USERS, HISTORY_PER_WEEK_MAX, gapKey, type AskedDetail } from "../../shared/ontology/gaps.ts";
import { getOntology, ontologyData } from "./defs.ts";
import { saveBenchmarkQuestions } from "./benchmark.ts";

const DAY = 86_400_000;

/** 取回一次运行里用户的原话与 compute_metric 算过的指标；读不到时 null */
export type RunInputReader = (ctx: Context, runId: string) => Promise<{ input: string; metrics: string[] } | null>;

export const readRunInput: RunInputReader = async (ctx, runId) => {
  const { recordOfRun } = await import("../evals/records.ts");
  try {
    const rec = await recordOfRun(ctx, runId);
    const metrics = (rec.toolsCalled ?? []).filter((t) => t.name === "compute_metric" && typeof t.input?.metric === "string").map((t) => String(t.input!.metric));
    return { input: rec.input, metrics: [...new Set(metrics)] };
  } catch {
    return null;
  }
};

const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return (s ? JSON.parse(s) : fallback) ?? fallback;
  } catch {
    return fallback;
  }
};

export type SupplementResult = { added: { id: string; input: string }[] };

/**
 * 从真实提问给一个本体补基准题。ctx 是任务的身份（定时任务里的系统身份即可，内部按系统身份读写）。
 * o.readInput 只给测试换（统计原话被读了几次）。
 */
export async function supplementBenchmark(ctx: Context, ontologyId: string, now = Date.now(), o: { locale?: Locale; readInput?: RunInputReader } = {}): Promise<SupplementResult> {
  const sys: Context = { ...ctx, role: "owner", system: true };
  const readInput = o.readInput ?? readRunInput;
  const ws = ctx.workspaceId;
  const gaps = repo(OntoGaps);

  const usedThisWeek = await gaps.count({ where: { workspaceId: ws, ontologyId, kind: "asked", status: "applied", processedAt: MoreThanOrEqual(now - 7 * DAY) } });
  let left = HISTORY_PER_WEEK_MAX - usedThisWeek;
  if (left <= 0) return { added: [] };

  const rows = (await gaps.find({ where: { workspaceId: ws, ontologyId, kind: "asked", status: "open", lastSeenAt: MoreThanOrEqual(now - GAP_WINDOW_DAYS * DAY) } }))
    .map((r) => ({ row: r, users: parseJson<string[]>(r.users, []).filter((u) => typeof u === "string"), detail: parseJson<Partial<AskedDetail>>(r.detail, {}) }))
    .sort((a, b) => b.users.length - a.users.length || b.row.count - a.row.count || b.row.lastSeenAt - a.row.lastSeenAt);
  if (!rows.length) return { added: [] };

  const ontology = await getOntology(sys, ontologyId);
  const setId = ontologyData(ontology).settings?.benchmarkSetId ?? null;
  const { getEvalSet } = await import("../evals/service.ts");
  const existing: BenchmarkCase[] = setId ? await getEvalSet(sys, setId).then((s) => (s.data.cases ?? []) as BenchmarkCase[], () => []) : [];
  const keys = new Set(existing.map((c) => gapKey("asked", c.input)));
  const topics = new Set(existing.map(benchmarkTopic));
  const full = existing.length >= BENCHMARK_MAX;

  // 能不能编辑这个本体（按那个人自己的权限；已经不在工作空间的人不算）
  const editors = new Map<string, boolean>();
  const canEdit = async (userId: string): Promise<boolean> => {
    if (!editors.has(userId))
      editors.set(
        userId,
        await authorize(userId, ws)
          .then((u) => getOntology(u, ontology.id, { need: "edit" }))
          .then(() => true, () => false),
      );
    return editors.get(userId)!;
  };

  const picked: { rowId: string; c: BenchmarkCase & { origin: "history" } }[] = [];
  for (const { row, users, detail } of rows) {
    if (left <= 0) break;
    if (keys.has(row.key)) continue;
    const enough = users.length >= HISTORY_MIN_USERS || (users.length === 1 && row.count >= HISTORY_EDITOR_MIN_COUNT && (await canEdit(users[0]!)));
    if (!enough) continue;
    // 题库满了只补新话题：话题先按 detail.metrics 判断，不为判断去读原话
    const known = Array.isArray(detail.metrics) ? detail.metrics.filter((m) => typeof m === "string") : null;
    if (full && (!known?.length || topics.has(benchmarkTopic({ id: "", input: "", ontologyRefs: { types: [], metrics: known } })))) continue;
    // 原话：从新到旧试，核对哈希一致才用
    let found: { input: string; metrics: string[] } | null = null;
    for (const runId of [...(detail.runIds ?? [])].reverse()) {
      if (typeof runId !== "string") continue;
      const r = await readInput(sys, runId);
      if (r?.input.trim() && gapKey("asked", r.input) === row.key) {
        found = r;
        break;
      }
    }
    if (!found) continue;
    const metrics = known?.length ? known : found.metrics;
    const c = { id: "", input: found.input.trim(), ontologyRefs: { types: [] as string[], metrics }, origin: "history" as const };
    const topic = benchmarkTopic(c);
    if (full && (!metrics.length || topics.has(topic))) continue;
    topics.add(topic);
    keys.add(row.key);
    picked.push({ rowId: row.id, c: { ...c, id: `c_h${row.id.replace(/[^a-zA-Z0-9]/g, "").slice(-12)}` } });
    left--;
  }
  if (!picked.length) return { added: [] };

  // 追加：在锁里重读题库再整份写（和评估集界面的按条改互不覆盖）
  const saved = await transaction(async () => {
    await lockTree(ws);
    const sid = ontologyData(await getOntology(sys, ontology.id)).settings?.benchmarkSetId ?? null;
    const current = sid ? await getEvalSet(sys, sid).then((s) => (s.data.cases ?? []) as BenchmarkCase[], () => []) : [];
    const r = await saveBenchmarkQuestions(sys, ontology.id, [...current, ...picked.map((p) => p.c)], o.locale ?? "zh");
    return (await getEvalSet(sys, r.setId)).data.cases as BenchmarkCase[];
  });
  const kept = new Set(saved.filter((c) => c.origin === "history").map((c) => c.id));
  const added = picked.filter((p) => kept.has(p.c.id));
  if (added.length) await gaps.update({ workspaceId: ws, id: In(added.map((p) => p.rowId)) }, { status: "applied", processedAt: now });
  return { added: added.map((p) => ({ id: p.c.id, input: p.c.input })) };
}
