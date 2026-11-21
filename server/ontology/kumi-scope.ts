// 主助手 Kumi 的本体范围：目录 + 按需描述（单一主助手设计 §3.2；计划 S1-2）。
//
// Kumi 的有效配置把发起人看得到的全部已发布本体放进 ontology.ids（server/engine/kumi.ts），compileTools 照旧装出一个合并的运行时
// （tc.ontology：动作、导入、规则、复核都用它）。只有公共本体 + 至多一个场景时和普通 Agent 一样，系统提示词放完整摘要；
// 场景多于一个时进入「目录模式」（tc.ontologyCatalog）：
//   - 系统提示词只放 <ontology_catalog>（server/ontology/summary.ts ontologyCatalog），按「最近用过 → 触发词命中 → 名称」排序；
//   - describe_ontology(ontology | query) 按需装单套运行时（公共本体总带上），给那一套的摘要（ontologySummary，3,000 tokens 上限）；
//   - query_objects / compute_metric / resolve_entity 在那一套上算：给了 ontology 用它；没给时用这次运行里唯一在用的场景，
//     多于一个时报「请指明用哪个本体」，一个都没有时名字在公共本体里就用公共本体，否则请模型先描述；
//   - 本体动作工具按需激活：编译照旧，但只有用到那一套时才 setActiveTools 加进来（与 load_mcp_tools 同一机制），首轮工具数不随本体数增长；
//   - before_run 钩子按触发词插一行隐藏提示（createOntologyIntentHint）：一个场景命中时提示它；多个命中时提示先 ask_user 让用户选。
// 每次用到一套本体，记进 tc.ontologyInUse 并记出处（server/engine/sources.ts）。
import { inflateRows } from "../blobs/payload.ts";
import { type AgentMessage, type ChordContext, type HookHandler } from "../engine/agent-types.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Events, Runs, Sessions } from "../db/entities.ts";
import { fail, type Context } from "../store";
import { loadRuntime, type OntologyRuntime } from "./runtime.ts";
import { catalogEntries, catalogScore, ontologySummary, rankCatalog, relevantScenarios, SUMMARY_TOKEN_BUDGET, type CatalogEntry } from "./summary.ts";
import { actionToolName } from "./action-tools.ts";
import { activateDeferred, type DeferredGroup } from "../engine/deferred-tools.ts";
import { noteSources } from "../engine/sources.ts";
import { runOf } from "../engine/run-context.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { parseSources } from "../../shared/sources.ts";
import type { AgentConfig } from "../../shared/types.ts";
import type { ToolContext } from "../engine/tools.ts";

export type RankedEntry = CatalogEntry & { score: number };
export type KumiOntologyCatalog = {
  /** 排好序的目录（公共本体在最前） */
  entries: RankedEntry[];
  /** 这次用户的话可能相关的场景（触发词命中最多的一档） */
  relevant: RankedEntry[];
  /** 已装好的单套运行时：目录条目 id → 运行时（场景的运行时带公共本体） */
  scopes: Map<string, OntologyRuntime>;
  /** 意图判断（server/ontology/ontology-pick.ts）：发起了才有；applied = relevant 已按它的结论改过 */
  pick?: import("./ontology-pick.ts").OntologyPickState;
};

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

/** 这次运行是不是目录模式：Kumi、并且看得到的场景多于一个 */
export function catalogMode(cfg: Pick<AgentConfig, "system">, rt: OntologyRuntime | null | undefined): boolean {
  return cfg.system === "kumi" && !!rt && rt.scenarios.length > 1;
}

/** 发起人最近用过的本体（本会话优先，再看最近 5 个自己的会话；越近越前），从 sources_used 事件里取 */
export async function recentOntologyIds(ctx: Context, sessionId: string): Promise<string[]> {
  const others = ctx.userId
    ? await repo(Sessions).find({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId }, select: { id: true }, order: { updatedAt: "DESC" }, take: 6 })
    : [];
  const sessionIds = [...new Set([sessionId, ...others.map((s) => s.id)])].filter(Boolean);
  if (!sessionIds.length) return [];
  const runs = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, sessionId: In(sessionIds), lane: IsNull() }, select: { id: true, sessionId: true, createdAt: true }, order: { createdAt: "DESC" }, take: 30 });
  if (!runs.length) return [];
  // 本会话的运行排在前面
  const order = [...runs].sort((a, b) => Number(b.sessionId === sessionId) - Number(a.sessionId === sessionId) || b.createdAt - a.createdAt).map((r) => r.id);
  const events = await inflateRows(ctx.workspaceId, await repo(Events).find({ where: { workspaceId: ctx.workspaceId, runId: In(order), type: "sources_used" }, select: { id: true, runId: true, data: true } }), "data");
  const lastOf = new Map<string, string>();
  for (const e of [...events].sort((a, b) => a.id - b.id)) lastOf.set(e.runId, e.data);
  const out: string[] = [];
  for (const runId of order) {
    const raw = lastOf.get(runId);
    if (!raw) continue;
    let items;
    try {
      items = parseSources(JSON.parse(raw));
    } catch {
      continue;
    }
    for (const s of items) if (s.kind === "ontology" && !out.includes(s.id)) out.push(s.id);
  }
  return out;
}

/**
 * compileTools 里调用：目录模式时备好 tc.ontologyCatalog，并把本体动作改为按需激活。
 * 本会话上一次只用过一个场景、这次的话又没指向别的场景时，预先把它算作「在用」（接着问不用再描述一次）。
 */
export async function prepareKumiCatalog(tc: ToolContext, cfg: Pick<AgentConfig, "system">): Promise<void> {
  const rt = tc.ontology;
  if (!catalogMode(cfg, rt)) return;
  let recent: string[] = [];
  try {
    recent = await recentOntologyIds(tc.ctx, tc.sessionId);
  } catch (e) {
    console.warn("[ontology] 读最近用过的本体失败，目录按名称排：" + (e instanceof Error ? e.message : String(e)));
  }
  // 关键词只按目录里写的叫法打分（不再按英日词表换成中文叫法：别的语言、别的说法由意图判断按整句话选，审计 #151）
  const entries = rankCatalog(catalogEntries(rt), { userText: tc.userText, recent });
  const relevant = relevantScenarios(entries);
  tc.ontologyCatalog = { entries, relevant, scopes: new Map() };
  tc.ontologyInUse ??= new Set();
  // 接着问：本会话最近一次用的场景
  const last = recent.find((id) => entries.some((e) => e.id === id && e.layer === "scenario"));
  if (last && (!relevant.length || relevant.some((e) => e.id === last)) && (await sessionUsed(tc, last).catch(() => false))) tc.ontologyInUse.add(last);
  // 多个场景时选哪个：目录算好后由 compileTools 发起提交时的判断（server/engine/decide/submit.ts → server/ontology/ontology-pick.ts）
  deferOntologyActions(tc);
}

/** 这个本体是不是本会话上一次运行用过的 */
async function sessionUsed(tc: ToolContext, ontologyId: string): Promise<boolean> {
  const runs = await repo(Runs).find({ where: { workspaceId: tc.ctx.workspaceId, sessionId: tc.sessionId, lane: IsNull() }, select: { id: true, createdAt: true }, order: { createdAt: "DESC" }, take: 3 });
  const prev = runs.filter((r) => r.id !== tc.runId)[0];
  if (!prev) return false;
  const ev = await inflateRows(tc.ctx.workspaceId, await repo(Events).find({ where: { workspaceId: tc.ctx.workspaceId, runId: prev.id, type: "sources_used" }, select: { id: true, data: true }, order: { id: "DESC" }, take: 1 }), "data");
  if (!ev.length) return false;
  try {
    const used = parseSources(JSON.parse(ev[0].data)).filter((s) => s.kind === "ontology" && s.layer === "scenario");
    return used.length === 1 && used[0].id === ontologyId;
  } catch {
    return false;
  }
}

/** 本体动作改为按需激活：按本体分组记进 tc.deferred（family "ontology"），首轮不激活 */
export function deferOntologyActions(tc: ToolContext): void {
  const rt = tc.ontology;
  if (!rt || !rt.actions.size) return;
  const groups = new Map<string, DeferredGroup>();
  const titleOf = (id: string) => (id === rt.core?.id ? rt.core.title : rt.scenarios.find((s) => s.id === id)?.title) ?? id;
  for (const [name, a] of rt.actions) {
    const g = groups.get(a.ontologyId) ?? { family: "ontology" as const, key: a.ontologyId, name: titleOf(a.ontologyId), description: "", tools: [] };
    g.tools.push({ name: actionToolName(name), title: a.title, description: a.description ?? "" });
    groups.set(a.ontologyId, g);
  }
  tc.deferred = [...(tc.deferred ?? []).filter((g) => g.family !== "ontology"), ...groups.values()];
}

/** 首页「今天」点进来的那一条（server/engine/today-answer.ts）：那套本体（和公共本体）的动作在这次运行里要能用 */
export const activateOntologyActions = (tc: ToolContext, context: ChordContext, ids: string[]): Promise<void> => activateActions(tc, context, ids);

/** 用到一套本体时激活它（和公共本体）的动作工具；没有 lane（测试里手搓的工具上下文）时什么都不做 */
async function activateActions(tc: ToolContext, context: ChordContext, ids: string[]): Promise<void> {
  const names = (tc.deferred ?? []).filter((g) => g.family === "ontology" && ids.includes(g.key)).flatMap((g) => g.tools.map((t) => t.name)).filter((n) => tc.labels.has(n));
  if (!names.length) return;
  await activateDeferred(tc, context, names).catch((e) => console.warn("[ontology] 激活本体动作失败：" + (e instanceof Error ? e.message : String(e))));
}

/**
 * 目录里找一套：只认 id 与标识（slug，不分大小写；公共本体的标识是 core）。名称不认——名称可以是任何语言、会改名，
 * 认不出时报错里列出可用的标识，模型照着改（语言无关设计 #144）。
 */
export function findEntry(entries: CatalogEntry[], want: string): CatalogEntry | undefined {
  const w = want.trim();
  if (!w) return undefined;
  return entries.find((e) => e.id === w) ?? entries.find((e) => e.slug.toLowerCase() === w.toLowerCase());
}

/** describe_ontology 的 query 参数说明（模型可见；#143：目录检索按目录里的写法对，让模型用英文或标识查） */
// i18n-ignore：给模型看的参数说明
export const CATALOG_QUERY_DESCRIPTION = "按关键词找本体（名称、标识、说明、触发词、类型与指标的叫法），目录里没列出的用它找；只返回匹配的本体，不带细节。关键词用英文、本体的标识，或目录里出现过的原文写法（用户用别的语言说时先换成这些写法）";

/** describe_ontology(query)：按关键词找本体（名称、标识、说明、触发词、类型与指标的叫法），最多 10 个 */
export function searchCatalog(entries: CatalogEntry[], query: string): CatalogEntry[] {
  const q = normalizeText(query);
  if (!q) return [];
  const words = query.split(/[\s,，、]+/).filter(Boolean);
  return entries
    .map((e) => {
      let s = catalogScore(e, query);
      const hay = normalizeText([e.title, e.slug, e.description, ...e.terms.map(([w]) => w)].join(" "));
      for (const w of words) if (normalizeText(w) && hay.includes(normalizeText(w))) s += 1;
      return { e, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 10)
    .map((x) => x.e);
}

/** 目录条目给模型看的形状 */
export const entryView = (e: CatalogEntry) => ({ ontology: e.slug, title: e.title, layer: e.layer, v: e.v, types: e.types, ...(e.description ? { summary: e.description } : {}), ...(e.triggers.length ? { triggers: e.triggers } : {}) });

/** 装一套本体的运行时（场景带上公共本体；按运行者本人的查看权限；一次运行内缓存） */
export async function scopeRuntime(tc: ToolContext, cfg: Pick<AgentConfig, "ontology">, e: CatalogEntry): Promise<OntologyRuntime> {
  const cat = tc.ontologyCatalog!;
  const hit = cat.scopes.get(e.id);
  if (hit) return hit;
  const core = cat.entries.find((x) => x.layer === "core");
  const ids = e.layer === "core" || !core ? [e.id] : [core.id, e.id];
  const rt = await loadRuntime(asUser(tc.ctx), { ids, actions: cfg.ontology?.actions ?? [] });
  if (!rt.types.size) fail(403, "你已经看不到本体「{name}」了", { name: e.title });
  cat.scopes.set(e.id, rt);
  return rt;
}

/** describe_ontology 只写了 ontology：那一套的摘要（ontologySummary，SUMMARY_TOKEN_BUDGET 上限；框架文字给模型看，用中文） */
export function ontologySummaryForScope(rt: OntologyRuntime, e: CatalogEntry) {
  return {
    ontology: entryView(e),
    ...(e.layer === "scenario" && rt.core ? { core: { title: rt.core.title, v: rt.core.v, note: "公共本体总在范围内：这套场景用到的公共类型与指标也能直接用" } } : {}),
    summary: ontologySummary(rt, "zh", { budget: SUMMARY_TOKEN_BUDGET }),
    note: "接着用 query_objects / compute_metric / resolve_entity 取数（这次对话用过不止一套本体时写 ontology）；某一项的细节用 describe_ontology 带 type / metric",
  };
}

/** 名字是不是在这个运行时里（类型或指标的全名、短名、标题、同义词） */
function hasName(rt: OntologyRuntime, name: string): boolean {
  const n = normalizeText(name);
  if (rt.types.has(name) || rt.metrics.has(name)) return true;
  for (const t of rt.types.values()) if ([t.name.split(".").pop(), t.title, ...(t.synonyms ?? [])].some((x) => x && normalizeText(x) === n)) return true;
  for (const m of rt.metrics.values()) if ([m.name.split(".").pop(), m.def.title, ...(m.def.synonyms ?? [])].some((x) => x && normalizeText(x) === n)) return true;
  return false;
}

/**
 * 这次调用用哪一套本体（目录模式）：
 *   给了 ontology → 它；
 *   否则这次运行里在用的场景只有一个 → 它；多于一个 → 报「请指明用哪个本体」；
 *   一个都没有 → 名字写的是「标识.名字」时按标识；名字在公共本体里 → 公共本体；否则请先描述。
 */
export async function pickScope(tc: ToolContext, cfg: Pick<AgentConfig, "ontology">, want: string | undefined, name: string | undefined): Promise<{ rt: OntologyRuntime; entry: CatalogEntry }> {
  const cat = tc.ontologyCatalog!;
  const list = () => cat.entries.map((e) => `${e.title}（${e.slug}）`).slice(0, 12).join("、");
  if (want?.trim()) {
    const e = findEntry(cat.entries, want);
    if (!e) fail(400, "没有本体「{name}」。ontology 参数写目录里的标识，可以用的有：{list}；目录里没有的用 describe_ontology 带 query 找", { name: want.slice(0, 80), list: list() }, { code: "unknown_ontology" });
    return { rt: await scopeRuntime(tc, cfg, e!), entry: e! };
  }
  const inUse = [...(tc.ontologyInUse ?? [])].map((id) => cat.entries.find((e) => e.id === id)).filter((e): e is RankedEntry => !!e && e.layer === "scenario");
  if (inUse.length > 1)
    fail(400, "这次对话用过不止一套本体（{list}）：请在 ontology 参数里指明用哪个本体", { list: inUse.map((e) => `${e.title}（${e.slug}）`).join("、") }, { code: "ontology_ambiguous" });
  if (inUse.length === 1) return { rt: await scopeRuntime(tc, cfg, inUse[0]), entry: inUse[0] };
  if (name?.includes(".")) {
    const e = cat.entries.find((x) => x.layer === "scenario" && x.slug === name.split(".")[0]);
    if (e) return { rt: await scopeRuntime(tc, cfg, e), entry: e };
  }
  const core = cat.entries.find((e) => e.layer === "core");
  if (core && name) {
    const rt = await scopeRuntime(tc, cfg, core);
    if (hasName(rt, name)) return { rt, entry: core };
  }
  fail(400, "请指明用哪个本体：先用 describe_ontology 带 ontology（目录里的标识）看那一套的摘要，再在 ontology 参数里写明。可以用的有：{list}", { list: list() }, { code: "ontology_required" });
}

/** 用到了一套本体：记进 tc.ontologyInUse、激活它（和公共本体）的动作 */
export async function useScope(tc: ToolContext, context: ChordContext | undefined, entry: CatalogEntry): Promise<void> {
  tc.ontologyInUse ??= new Set();
  tc.ontologyInUse.add(entry.id);
  const core = tc.ontologyCatalog?.entries.find((e) => e.layer === "core");
  if (context) await activateActions(tc, context, [entry.id, ...(core ? [core.id] : [])]);
}

/** 记一条本体出处：ontologyId 是实际用到的那一套（指标 / 类型所在的单元），名称与版本取运行时里的 */
export function noteOntologyUse(tc: ToolContext, rt: OntologyRuntime, ontologyId: string | undefined, detail: string[] = []): void {
  const u = !ontologyId ? undefined : ontologyId === rt.core?.id ? rt.core : rt.scenarios.find((x) => x.id === ontologyId);
  if (!u) return;
  (tc.ontologyInUse ??= new Set()).add(u.id);
  noteSources(tc, [{ kind: "ontology", id: u.id, name: u.title, version: u.v, layer: u.layer, ...(detail.length ? { detail } : {}) }]);
}

// ---------------------------------------------------------------- 按意图的隐藏提示

export const ONTOLOGY_HINT_MESSAGE_TYPE = "kumi.ontology_hint";
export const ONTOLOGY_HINT_START = "<ontology_hint>";
export const ONTOLOGY_HINT_END = "</ontology_hint>";

/** 提示正文（没有可能相关的场景时 null）。模型仍自己决定，提示只是参考 */
export function ontologyHintText(relevant: CatalogEntry[], o: { picked?: boolean } = {}): string | null {
  if (!relevant.length) return null;
  const names = relevant.slice(0, 4).map((e) => `场景·${e.title}（${e.slug}）`);
  // i18n-ignore：给模型看的提示
  const body =
    relevant.length === 1 && o.picked
      ? // 意图判断按整句话选出了这一个（server/ontology/ontology-pick.ts）：比触发词命中更确定
        `（系统附上的提示，不是用户说的话。）按整句话判断，这一条说的是：${names[0]}。先 describe_ontology 带 ontology="${relevant[0].slug}" 看摘要再取数，不用再看别的场景；用户另有所指时照用户说的。`
      : relevant.length === 1
      ? `（系统附上的提示，不是用户说的话。）这一条可能相关：${names[0]}。仅供参考：要用它就先 describe_ontology 带 ontology="${relevant[0].slug}" 看摘要再取数。`
      : `（系统附上的提示，不是用户说的话。）这一条可能和多个场景本体有关：${names.join("、")}。用户没说用哪个时，先用 ask_user 让用户选（单选，每个选项写场景名和一句说明），不要自己猜。`;
  return `${ONTOLOGY_HINT_START}\n${body}\n${ONTOLOGY_HINT_END}`;
}

/** before_run：目录模式下，用户的话命中场景的触发词时插一行隐藏提示（排在参考聊天记录之后、界面状态之前） */
export function createOntologyIntentHint(): HookHandler<"before_run"> {
  return (event) => {
    try {
      const rec = runOf((event as { runId?: string }).runId ?? "");
      if (!rec || rec.parentRunId) return undefined;
      const text = ontologyHintText(rec.tc.ontologyCatalog?.relevant ?? []);
      if (!text) return undefined;
      return { messages: [{ role: "custom", customType: ONTOLOGY_HINT_MESSAGE_TYPE, content: text, display: false, timestamp: Date.now() } as AgentMessage] };
    } catch (e) {
      console.warn("[ontology] 本体意图提示失败，本轮不带：" + (e instanceof Error ? e.message : String(e)));
      return undefined;
    }
  };
}
