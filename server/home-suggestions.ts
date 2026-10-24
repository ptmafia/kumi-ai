/**
 * GET /home/suggestions（单一主助手计划 S1-3，设计 §4.1）：首页「试试」与输入框下的一行。用现有数据就地拼，不调模型。
 *   - 本体：调用者看得到的已发布本体（summary.v > 0），按发布时间新的在前；每个本体取基准问题评估集里的题；
 *   - 会话：调用者自己最近 7 天发起的真实会话（未归档、名字不是「新会话」），最近的一个；
 *   - 自动规则：调用者自己建的、生效中的、所在本体看得到的规则，最近改过的一条；
 *   - scope：Kumi 这次按哪些本体回答、能用多少系统集成 / 技能 / 工具——与运行时同一份 resolveKumiConfig（按调用者的权限）。
 * 拼法在 shared/home-suggestions.ts composeSuggestions（纯函数）。
 */
import { In, MoreThan } from "typeorm";
import { repo } from "./db/data-source.ts";
import { OntoRules, Sessions } from "./db/entities.ts";
import { resource, type Context } from "./store";
import { listAssets, visibleConversations } from "./assets/repo";
import { NEW_SESSION_NAMES } from "../shared/i18n/index.ts";
import { composeSuggestions, HOME_SUGGESTION_MAX, type HomeScope, type HomeSuggestions, type OntologyQuestions } from "../shared/home-suggestions.ts";
import type { AgentConfig } from "../shared/types.ts";
import { translate, type Locale } from "../shared/i18n/index.ts";
import { platformGroup, roleQuestions } from "../shared/onboarding.ts";

/** 公共本体的指标 → 接好了哪类平台（花费 = 广告，订单金额 = Shopify，网站访问 = Ptengine） */
const METRIC_PLATFORM = { spend: "meta", order_total: "shopify", site_visits: "ptengine" } as const;

/** 有角色时把这个角色常问的放到公共本体那组题的最前面（就地改 ontologies） */
async function roleFirst(ctx: Context, ontologies: OntologyQuestions[], locale: Locale): Promise<boolean> {
  const { roleOf } = await import("./onboarding/service.ts");
  const role = await roleOf(ctx);
  if (!role) return false;
  const { getOntology, ontologyData } = await import("./ontology/defs.ts");
  const core = await getOntology(ctx, "core", { need: "view" }).catch(() => null);
  const group = core ? ontologies.find((x) => x.ontologyId === core.id) : undefined;
  if (!core || !group) return false;
  const names = new Set((ontologyData(core).published?.metrics ?? []).map((m) => ("name" in m ? m.name : "")));
  const platforms = Object.entries(METRIC_PLATFORM).filter(([m]) => names.has(m)).map(([, p]) => p);
  if (!platforms.some((p) => platformGroup(p))) return false;
  const qs = roleQuestions(role, platforms).map((q) => translate(locale, q));
  group.questions = [...qs, ...group.questions.filter((q) => !qs.includes(q))];
  return true;
}

const RECENT_MS = 7 * 24 * 3600_000;
/** 最多读几个本体的基准问题（40+ 个本体时不逐个读） */
const ONTOLOGY_READS = HOME_SUGGESTION_MAX + 2;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export async function homeSuggestions(ctx: Context, o: { now?: number; locale?: Locale } = {}): Promise<HomeSuggestions> {
  const now = o.now ?? Date.now();
  const me: Context = { ...ctx, trusted: false, system: false };
  const published = (await listAssets(me, { kinds: ["ontology"], withData: false }))
    .map((a) => ({ id: a.id, name: a.name, v: num((a.summary as { v?: unknown } | undefined)?.v), publishedAt: num((a.summary as { publishedAt?: unknown } | undefined)?.publishedAt) }))
    .filter((a) => a.v > 0)
    .sort((a, b) => b.publishedAt - a.publishedAt || a.name.localeCompare(b.name));

  const ontologies: OntologyQuestions[] = [];
  if (published.length) {
    const { storedBenchmarkCases } = await import("./ontology/benchmark.ts");
    for (const a of published.slice(0, ONTOLOGY_READS)) {
      const cases = await storedBenchmarkCases(me, a.id).then((x) => x.cases, () => []);
      // 要先同意存储才能答的题放后面
      const sorted = [...cases].sort((x, y) => Number(!!(x as { needsStored?: boolean }).needsStored) - Number(!!(y as { needsStored?: boolean }).needsStored));
      ontologies.push({ ontologyId: a.id, ontologyName: a.name, questions: sorted.map((c) => c.input) });
    }
  }

  // 角色（个人记忆里的 role，对话式上手里选的）：公共本体的题前面先放这个角色常问的（只挑接好的平台能答的）
  if (ontologies.length) await roleFirst(me, ontologies, o.locale ?? "zh").catch(() => false);
  return {
    suggestions: composeSuggestions({ ontologies, hasPublishedOntology: published.length > 0, session: await recentSession(me, now), rule: await myRule(me, new Set(published.map((a) => a.id))) }),
    scope: await kumiScope(ctx, published),
    hasPublishedOntology: published.length > 0,
  };
}

/** 自己最近 7 天发起的真实会话（看得到、未归档、改过名的）里最近的一个 */
async function recentSession(ctx: Context, now: number): Promise<{ sessionId: string; name: string } | null> {
  if (!ctx.userId) return null;
  const rows = await repo(Sessions).find({
    where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, kind: "conversation", archived: false, updatedAt: MoreThan(now - RECENT_MS) },
    select: { id: true, name: true, updatedAt: true },
    order: { updatedAt: "DESC", id: "ASC" },
    take: 10,
  });
  const named = rows.filter((r) => r.name?.trim() && !NEW_SESSION_NAMES.includes(r.name));
  const ok = await visibleConversations(ctx, named.map((r) => r.id));
  const hit = named.find((r) => ok.has(r.id));
  return hit ? { sessionId: hit.id, name: hit.name } : null;
}

/** 自己建的、生效中的自动规则（所在本体看得到）里最近改过的一条 */
async function myRule(ctx: Context, ontologyIds: Set<string>): Promise<{ ruleId: string; title: string; ontologyId: string } | null> {
  if (!ctx.userId || !ontologyIds.size) return null;
  const rows = await repo(OntoRules).find({
    where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, status: "active", ontologyId: In([...ontologyIds]) },
    select: { id: true, title: true, ontologyId: true, updatedAt: true },
    order: { updatedAt: "DESC", id: "ASC" },
    take: 1,
  });
  const r = rows[0];
  return r && r.title?.trim() ? { ruleId: r.id, title: r.title, ontologyId: r.ontologyId } : null;
}

/** Kumi 这次按哪些本体回答、能用多少系统集成 / 技能 / 工具（MCP 算进工具）；还没有 Kumi 时全是 0 */
async function kumiScope(ctx: Context, published: { id: string; name: string }[]): Promise<HomeScope> {
  const empty: HomeScope = { ontologies: [], integrations: 0, skills: 0, tools: 0 };
  try {
    const { kumiAgentId, resolveKumiConfig } = await import("./engine/kumi.ts");
    const row = await resource({ ...ctx, trusted: true }, await kumiAgentId(ctx), "agent");
    const cfg: AgentConfig = await resolveKumiConfig(ctx, row);
    const ids = new Set(cfg.ontology?.ids ?? []);
    return {
      // 与「试试」同一个顺序（最近发布的在前）
      ontologies: published.filter((a) => ids.has(a.id)).map((a) => ({ id: a.id, name: a.name })),
      integrations: cfg.integrationIds?.length ?? 0,
      skills: cfg.skillIds?.length ?? 0,
      tools: (cfg.toolIds?.length ?? 0) + (cfg.mcpIds?.length ?? 0),
    };
  } catch (e) {
    console.warn("[home] 读取 Kumi 的范围失败：" + (e instanceof Error ? e.message : String(e)));
    return empty;
  }
}

