// 自动规则的对话入口（本体 P1 设计 §4.2；计划 N7）：说一句话 + 一张能试跑的确认卡。不加表单、不加页面。
// - create_rule / update_rule（要确认，确认卡 ontology_rule：一句话、试跑、现在符合的、可改的数字 / 收件人 / 请 Agent 分析、费用与来源）；
//   这两个工具一律要人确认（tc.forced：Solo 与免确认名单都不放行——规则会一直在后台跑）。
// - pause_rule（要确认，卡上只有一句话）、list_rules（只读）。
// - 谁有：绑定了本体的 Agent（运行者看得到绑定的本体）与本体搭建（Kumi）；评估运行（基准问题评估 / 评估会话）一律没有或拒绝。
// - 权限沿用 rules.ts：查看者只能建只提醒自己的；通知别人 / 请 Agent 分析 / 动作要编辑权限；自动执行还要动作标了 automatable。
// - 确认时把卡上列出的「现在已经符合的」记成基线：不补发通知（Q12）。
import { type KumiTool, type ChordContext } from "../engine/agent-types.ts";
import { agentCfgOf } from "../engine/agent-cfg.ts";
import { Type, type Static } from "typebox";
import { ApiError, fail, resource, type Context } from "../store";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import type { AgentConfig } from "../../shared/types.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import { ruleByState, ruleConditionText, ruleCrossing, ruleSentence, type RuleDraft, type RulePreviewData, type RuleThen, type RuleWhen } from "../../shared/ontology/rules.ts";
import { heard } from "./fetch-declared.ts";
import type { TextMsg } from "../../shared/ontology/readable.ts";
import { repo } from "../db/data-source.ts";
import { Sessions, Users } from "../db/entities.ts";
import { runOf } from "../engine/run-context";
import { schedulerNow } from "../engine/scheduler.ts";
import { CallRefused } from "../engine/approval";
import { automationRefusedInBuild } from "../../shared/automation-intent.ts";
import { sessionUserTexts } from "../engine/user-quote.ts";
import { boundAgents, getOntology, ontologyData, resolveOntologyId } from "./defs.ts";
import { emptyDef, type OntologyDef } from "../../shared/ontology/types.ts";
import { unitOf, type OntologyRuntime } from "./runtime.ts";
import { canNotifyOthers, checkRuleDraft, computeHits, createRule, getRule, ruleExecChanges, rulesOf, setRuleStatus, updateRule, type RuleRecord } from "./rules.ts";
import { previewBaseline, rulePreview } from "./rule-preview.ts";
import type { OntologyToolKit } from "./tools.ts";
import type { ToolContext } from "../engine/tools.ts";

export const RULE_TOOL_LABELS = {
  create_rule: "建自动规则",
  update_rule: "改自动规则",
  pause_rule: "暂停自动规则",
  list_rules: "查看自动规则",
} as const;
export const RULE_TOOLS = Object.keys(RULE_TOOL_LABELS) as (keyof typeof RULE_TOOL_LABELS)[];


const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const userName = async (id: string) => {
  const u = await repo(Users).findOne({ where: { id }, select: { id: true, name: true, email: true } });
  return u?.name || u?.email || "";
};
const localeOf = (t: ToolContext): Locale => runOf(t.runId)?.locale ?? "zh";
const isBuilder = (cfg: AgentConfig) => cfg.ontologyCreator === true;
const zh = (e: unknown) => (e instanceof ApiError ? translate("zh", e.message, e.params) : e instanceof Error ? e.message : String(e));
/** 给模型的改法：挂错了类型时写出能挂的类型名（文案本身只有显示名） */
function fixHint(e: unknown): string {
  if (!(e instanceof ApiError) || e.code !== "rule_type_mismatch") return "";
  const types = (e.details?.types ?? []) as { name: string; title: string }[];
  // i18n-ignore：给模型看的工具错误
  return types.length
    ? `能逐个看的类型：${types.map((x) => `${x.title}（type 写 "${x.name}"）`).join("、")}。用户说「按 X 逐个看」，type 就写 X 对应的类型；都不是用户要的，就如实告诉用户这个指标没法按他说的逐个看。`
    : "这个指标不能按单个对象逐个看：改成整体指标的条件（when.metric 不写 of），或如实告诉用户。";
}
/** 自动规则会一直在后台跑：建、改都必须由人确认（Solo、免确认名单都不放行） */
const ALWAYS_CONFIRM = "自动规则会在后台一直运行，建和改都要人确认";
const DEFAULT_ASK = "看看原因，给出建议";

async function isEvalSession(tc: ToolContext): Promise<boolean> {
  const row = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  return row?.kind === "eval";
}

// ---------------------------------------------------------------- 参数

const whenSchema = Type.Unsafe<RuleWhen>({
  type: "object",
  description:
    "触发条件，四种写一种：" +
    "① 进入 / 离开一个已有分群 { segment: \"分群名\", on: \"enter\" | \"leave\" }；" +
    "② 临时条件（本体里没有现成分群时）{ type: \"对象类型名\", where: \"分群同样的表达式，例如 daysInRow('platform_roas', '<', 1.5) >= 3\" }（type 就是「按什么逐个看」：用户说按门店看就写门店的类型，用到的指标要能按它拆）；库存：用户点名某件商品，或说「主推商品」（先用 resolve_entity 定位到那件商品、拿到链接名）时，规则只盯这件商品——type: \"product\"，where: \"handle == '<链接名>' && stock() <= 0\"（商品的 stock() = 这件商品现在的可售库存；低于 10 写 stock() <= 10），确认卡会写出盯的是哪件、链接名和现在的库存；" +
    "用户说的是「每个在投活动推的商品缺货」时才按活动写：type: \"campaign\"，where: \"status == 'active' && stock() <= 0\"（活动的 stock() = 这个活动主推商品的可售库存，按落地页或「活动主推商品」对照表对上；对不上商品的活动不算），不要拿它代替点名的那件商品；" +
    "③ 一个数越过阈值 { metric: { name: \"指标名\", period: \"today\" | \"yesterday\" | \"last_7_days\" | \"last_N_days\"（例如 last_3_days = 最近 3 天合计，不是连续 3 天）| \"this_month\" …, op: \">\" | \">=\" | \"<\" | \"<=\", value: 数字, of?: \"按哪个类型逐个看（不写 = 整体）\", segment?: \"只看这个分群\" } }；" +
    "④ 本体出现新的待处理（Agent 答不上的叫法、缺的指标）{ gap: { min: 1 } }。" +
    "②③ 默认按状态提醒：每次检查都提醒当时符合条件的（「ROAS 低于 1.5 就告诉我」：现在已经低于的下一次检查就会提醒，同一个对象一天最多一次）。" +
    "只有用户明确要只在刚越过阈值的那一下提醒（「刚跌破 1.5 时提醒我」）才写 crossing: true（③ 写在 metric 里，② 写在 when 里），并把用户说这件事的原话写进 crossingQuote。",
  properties: {
    segment: { type: "string" },
    on: { type: "string", enum: ["enter", "leave"] },
    type: { type: "string" },
    where: { type: "string" },
    metric: { type: "object" },
    gap: { type: "object" },
    crossing: { type: "boolean" },
  },
});
const thenSchema = Type.Unsafe<RuleThen[]>({
  type: "array",
  maxItems: 5,
  description:
    "满足条件时做什么（不写 = 只通知：能编辑本体的人默认通知负责人，其余只提醒自己）：" +
    "{ notify: [\"owner\" | \"creator\" | \"ontology_owner\" | 成员 id] }（owner = 每个对象的负责人，没有负责人时发给创建者；creator = 提醒自己）；" +
    "{ agent?: \"Agent id（不写 = 你自己）\", ask: \"让 Agent 做什么\" }（请 Agent 分析，每天最多 3 次，按 Agent 的模型计费）；" +
    "{ action: \"动作名\", mode: \"prepare\" }（准备好动作等人确认）。只有用户明确要求、动作标了可自动执行时才写 mode: \"auto\"。" +
    "自动执行建好后先试运行：命中时照样准备好等人确认、记下本来会自动执行的；用户在「自动规则」里点「开始自动执行」后才直接执行（你不能替用户结束试运行）。建好时用一句话告诉用户这一点。",
  items: { type: "object" },
});
const ruleFields = {
  title: Type.Optional(Type.String({ maxLength: 80, description: "规则的短名。用户给了名字 / 标题（「这条规则叫「X」」）就原样写进来并带 titleFromUser: true；用户没给时可以不写（按条件生成），或写一个短名（「ROAS 连续走低」）" })),
  titleFromUser: Type.Optional(Type.Boolean({ description: "title 是用户亲口给的名字时写 true：照原样用，不会按条件改写；是你自己起的名字时不写" })),
  check: Type.Optional(Type.String({ description: "检查时间：daily@HH:mm（本体时区，默认 daily@09:00）；只有「今天」的整体指标可以 hourly" })),
  limits: Type.Optional(Type.Object({ agentRunsPerDay: Type.Optional(Type.Integer({ minimum: 0, maximum: 3 })), actionsPerRun: Type.Optional(Type.Integer({ minimum: 0, maximum: 5 })), actionsPerDay: Type.Optional(Type.Integer({ minimum: 0, maximum: 10 })) })),
};
const createParams = Type.Object({
  ontology: Type.Optional(Type.String({ description: "规则挂在哪个本体：本体 id、core 或场景标识。不写 = 能用的第一个（搭建本体时默认公共本体）" })),
  when: whenSchema,
  then: Type.Optional(thenSchema),
  ...ruleFields,
  userQuote: Type.Optional(Type.String({ maxLength: 400, description: "The user's own words asking for this, copied exactly from their message in their language (not translated or paraphrased, at least 2 characters). Required while a build is in progress (start_build): without it, or if the words are not in the user's messages, no card is shown." })),
  crossingQuote: Type.Optional(Type.String({ maxLength: 200, description: "Only with crossing: true — the user's own words asking to be alerted only at the moment the threshold is crossed, copied exactly from their message." })),
  basisQuote: Type.Optional(Type.String({ maxLength: 200, description: "When the user named which basis of the metric to watch (e.g. platform-reported), their own words naming it, copied exactly. Omit when they didn't: the team's agreed basis is used." })),
});
const updateParams = Type.Object({
  id: Type.String({ description: "规则 id（list_rules 查）" }),
  when: Type.Optional(whenSchema),
  crossingQuote: Type.Optional(Type.String({ maxLength: 200, description: "Only when the new condition has crossing: true — the user's own words asking to be alerted only when the threshold is crossed." })),
  then: Type.Optional(thenSchema),
  ...ruleFields,
});
const pauseParams = Type.Object({ id: Type.String({ description: "规则 id（list_rules 查）" }), resume: Type.Optional(Type.Boolean({ description: "true = 恢复运行" })) });
/** 写规则句子用的目录：这个本体的单元定义（场景时带上公共本体）；运行时里没有它、也没有公共本体时用 fallback（再没有就空定义），不抛空指针 */
export function ruleCatalog(rt: OntologyRuntime, id: string, fallback?: OntologyDef | null): { def: OntologyDef; core: OntologyDef | null } {
  const u = unitOf(rt, id);
  return { def: u?.def ?? rt.core?.def ?? fallback ?? emptyDef(), core: u?.layer === "scenario" ? (rt.core?.def ?? null) : null };
}

const listParams = Type.Object({ ontology: Type.Optional(Type.String({ description: "本体 id、core 或场景标识；不写 = 绑定的全部" })) });

type CreateArgs = Static<typeof createParams>;
type UpdateArgs = Static<typeof updateParams>;

// ---------------------------------------------------------------- 目标与默认值

/** 规则挂的本体：绑定的 Agent 只能是它绑定的；搭建模式任意看得到的（默认公共本体） */
async function targetOf(t: ToolContext, cfg: AgentConfig, raw: string | undefined): Promise<string> {
  const ids = cfg.ontology?.ids ?? [];
  if (isBuilder(cfg)) return resolveOntologyId(asUser(t.ctx), raw || "core");
  if (!ids.length) throw new CallRefused("这个 Agent 没有绑定本体，不能建自动规则。");
  const id = raw ? await resolveOntologyId(asUser(t.ctx), raw).catch(() => raw) : ids[0];
  if (!ids.includes(id)) throw new CallRefused(`只能给这个 Agent 绑定的本体建规则（${ids.join("、")}）。`);
  return id;
}

/**
 * 「交给 AI 分析」默认找谁：自己（绑定了这个本体的专用 Agent 时），否则绑定了它的第一个 Agent，再否则 Kumi——
 * 不依赖绑定也能跑通（单一主助手 S1-4；批 3 改成自动生成规则 Agent，设计 §5.2）。Kumi 自己建规则时不默认请自己以外的绑定。
 */
export async function defaultAgent(t: Pick<ToolContext, "ctx" | "agentId">, cfg: AgentConfig, ontologyId: string): Promise<{ id: string; name: string } | undefined> {
  if (cfg.system !== "kumi" && (cfg.ontology?.ids ?? []).includes(ontologyId)) {
    const me = await resource(t.ctx, t.agentId, "agent").catch(() => null);
    if (me) return { id: me.id, name: me.name };
  }
  const list = await boundAgents(asUser(t.ctx), [ontologyId]).catch(() => []);
  if (list[0]) return { id: list[0].id, name: list[0].name };
  const { kumiAgentId, KUMI_NAME } = await import("../engine/kumi.ts");
  const id = await kumiAgentId(t.ctx).catch(() => null);
  return id ? { id, name: KUMI_NAME } : undefined;
}

/** 模型写的响应 → 规范的 then：「me」→ creator；agent 不写 = 默认 Agent；ask 不写给默认要求；没写响应 → 通知（编辑者默认负责人） */
function normalizeThen(raw: RuleThen[] | undefined, o: { canOthers: boolean; hasOwner: boolean; agent?: { id: string } }): RuleThen[] {
  const out: RuleThen[] = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    if (!x || typeof x !== "object") continue;
    if ("notify" in x && Array.isArray(x.notify)) out.push({ notify: [...new Set(x.notify.map((n) => (n === "me" || n === "self" ? "creator" : String(n))))] });
    else if ("agent" in x || "ask" in x) {
      const a = x as { agent?: string; ask?: string };
      const id = a.agent && a.agent !== "self" ? a.agent : o.agent?.id;
      if (id) out.push({ agent: id, ask: String(a.ask ?? "").trim().slice(0, 500) || DEFAULT_ASK });
    } else if ("action" in x) out.push(x);
  }
  if (!out.some((x) => "notify" in x)) out.unshift({ notify: [o.canOthers && o.hasOwner ? "owner" : "creator"] });
  return out;
}

const agentNameOf = (t: ToolContext) => {
  const cache = new Map<string, string>();
  return async (ids: string[]) => {
    for (const id of ids) if (!cache.has(id)) cache.set(id, (await resource(t.ctx, id, "agent").catch(() => null))?.name ?? "");
    return (id: string) => cache.get(id) || undefined;
  };
};

/** 建 / 改规则的准备：检查（失败交给模型，不发卡）→ 规范化的草稿 → 确认卡要的东西 */
async function prepare(t: ToolContext, args: { ontology?: string; when: RuleWhen; then?: RuleThen[]; title?: string; titleFromUser?: boolean; check?: string; limits?: RuleDraft["limits"]; crossingQuote?: string; basisQuote?: string }, o: { existing?: RuleRecord } = {}) {
  // 改条件时没写 crossing：沿用原规则的（不悄悄把只在刚越过时提醒的规则改成按状态提醒）
  if (o.existing && ruleCrossing(o.existing.when) && args.when && !ruleCrossing(args.when)) {
    const w = args.when as Record<string, unknown>;
    if ("metric" in args.when && (w.metric as { crossing?: unknown }).crossing === undefined) args = { ...args, when: { metric: { ...args.when.metric, crossing: true } } };
    else if ("where" in args.when && w.crossing === undefined) args = { ...args, when: { ...args.when, crossing: true } };
  }
  // 只在刚越过时提醒（crossing）要用户亲口说过（原话核对），不然按状态提醒（本体实测 2026-10-27 卡点 6；不按关键词猜）
  if (args.when && ruleCrossing(args.when) && !(o.existing && ruleCrossing(o.existing.when))) {
    const bad = await heard(t, "crossingQuote", args.crossingQuote);
    if (bad)
      throw new CallRefused(
        "crossing: true 只在用户明确要「只在刚越过阈值时提醒」时才写，并把用户说这件事的原话写进 crossingQuote（" +
          bad.hint +
          "）。用户没这样说就去掉 crossing：默认按状态提醒，每次检查都提醒当时符合条件的。",
      );
  }
  const cfg = (await agentCfgOf(t));
  const ontologyId = o.existing ? o.existing.ontologyId : await targetOf(t, cfg, args.ontology);
  const user = asUser(t.ctx);
  const agent = await defaultAgent(t, cfg, ontologyId);
  // 先粗查一次（拿到运行时与权限），用来决定默认收件人
  let probe;
  try {
    probe = await checkRuleDraft(user, ontologyId, { when: args.when, check: args.check as RuleDraft["check"], then: [{ notify: ["creator"] }] });
  } catch (e) {
    throw new CallRefused(`这条规则建不了：${zh(e)}。${fixHint(e)}按原因改了再调；改不了就如实告诉用户。`);
  }
  // 团队定了口径（纠正后发布的「ROAS（Shopify 实收）」）：用户没点名口径（模型没带对得上原话的 basisQuote）时按团队口径建
  // （本体实测 2026-10-27 P0-2：规则也要按团队的新口径算）；团队口径拆不了 / 筛不了这条规则要的维度时照模型写的建
  if ("metric" in probe.when && !o.existing) {
    const named = typeof args.basisQuote === "string" && args.basisQuote.trim() && !(await heard(t, "basisQuote", args.basisQuote));
    const team = named ? null : await teamMetricFor(probe.rt, probe.when.metric);
    if (team) args = { ...args, when: { metric: { ...(args.when as Extract<RuleWhen, { metric: unknown }>).metric, name: team } } };
  }
  const canOthers = canNotifyOthers(probe.level);
  const ruleType = "segment" in probe.when ? (probe.rt.segments?.get(probe.when.segment)?.on ?? null) : "where" in probe.when ? probe.when.type : "metric" in probe.when ? (probe.when.metric.of ?? null) : null;
  const hasOwner = !!ruleType && !!(probe.rt.types.get(ruleType) ?? [...probe.rt.types.values()].find((x) => x.name.endsWith(`.${ruleType}`)))?.owner;
  const then = args.then ? normalizeThen(args.then, { canOthers, hasOwner, agent }) : (o.existing?.then ?? normalizeThen(undefined, { canOthers, hasOwner, agent }));
  const draft: RuleDraft & { title: string } = { title: (args.title ?? o.existing?.title ?? "").trim(), when: args.when, check: (args.check ?? o.existing?.check) as RuleDraft["check"], then, ...(args.limits || o.existing ? { limits: { ...(o.existing?.limits ?? {}), ...(args.limits ?? {}) } } : {}) };
  let checked;
  try {
    checked = await checkRuleDraft(user, ontologyId, draft);
  } catch (e) {
    throw new CallRefused(`这条规则建不了：${zh(e)}。按原因改了再调（例如成员只能建只提醒自己的规则：notify 写 creator）；改不了就如实告诉用户。`);
  }
  const normalized: RuleDraft & { title: string } = { ...draft, when: checked.when, check: checked.check, then: checked.then };
  const u = unitOf(checked.rt, ontologyId);
  // 去掉「每天 09:00 检查：」整段（不在时间的冒号处截断成「00 检查：…」，走查 2026-10-15 P2-6）
  const generated = u ? ruleConditionText(ruleSentence({ when: checked.when, then: [] }, { def: u.def, core: u.layer === "scenario" ? (checked.rt.core?.def ?? null) : null }, "zh")).replace(/[。.]$/, "").slice(0, 80) : "";
  // 标题跟着条件：没写、或模型自己起的标题里的数字条件里没有（「连续 3 天」改成「最近 7 天」标题没跟着改，真实模型走查 11 严重 3）就用条件生成；
  // 用户亲口给的标题（titleFromUser）照用，不按条件改写（「[走查] ROAS 预警 3」里的 3 不是条件）
  const fromUser = !!args.titleFromUser && !!args.title?.trim();
  if (!normalized.title || (!fromUser && generated && staleTitle(normalized.title, generated))) normalized.title = generated || normalized.title;
  const names = await agentNameOf(t)([...then.filter((x): x is { agent: string; ask: string } => "agent" in x).map((x) => x.agent)]);
  return { ontologyId, ontologyName: (await getOntology(user, ontologyId).catch(() => null))?.name ?? "", draft: normalized, checked, agent, agentName: (id: string) => names(id) ?? (agent?.id === id ? agent.name : undefined) };
}

/**
 * 规则里的指标换成团队定的口径：指标在口径族里、族里团队定了另一个口径（basis.ts teamBasis）、团队口径能按规则要逐个看的类型拆、
 * 能按规则里的筛选维度筛时，返回团队口径；否则 null（照模型写的建）。用户点名了口径由调用方按模型声明的 basisQuote 判断
 */
async function teamMetricFor(rt: OntologyRuntime, m: Extract<RuleWhen, { metric: unknown }>["metric"]): Promise<string | null> {
  const { familyOf, teamBasis } = await import("./basis.ts");
  const f = rt.metrics.has(m.name) ? familyOf(rt, m.name) : null;
  const team = f ? teamBasis(rt, f) : null;
  if (!f || !team || team === m.name) return null;
  const dims = rt.metrics.get(team)?.def.dimensions ?? [];
  if ([...(m.of ? [m.of] : []), ...Object.keys(m.filters ?? {})].some((d) => !dims.includes(d)) || m.segment) return null;
  return team;
}

/** 标题里的数字条件里没有：标题是旧条件的 */
export function staleTitle(title: string, condition: string): boolean {
  const nums = (x: string) => (x.replace(/[,，](?=\d{3})/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const have = new Set(nums(condition));
  return nums(title).some((n) => !have.has(n));
}

/** 同一个对话里上一张建规则卡的句子（键 = 会话 + 本体；卡上写「上一版」，30 分钟内有效） */
const lastCards = new Map<string, { at: number; sentence: TextMsg; when: string }>();
const LAST_CARD_TTL_MS = 30 * 60_000;
function previousCard(sessionId: string, ontologyId: string, when: RuleWhen): TextMsg | undefined {
  const hit = lastCards.get(`${sessionId}|${ontologyId}`);
  if (!hit || Date.now() - hit.at > LAST_CARD_TTL_MS || hit.when === JSON.stringify(when)) return undefined;
  return hit.sentence;
}
function rememberCard(sessionId: string, ontologyId: string, when: RuleWhen, sentence: TextMsg): void {
  if (lastCards.size > 500) lastCards.delete(lastCards.keys().next().value!);
  lastCards.set(`${sessionId}|${ontologyId}`, { at: Date.now(), sentence, when: JSON.stringify(when) });
}

/** 试跑报改得了的错：不出卡，交给模型先改好 */
const refuseFixable = (e: ApiError, readable: string): never => {
  throw new CallRefused(`这条规则试跑没通过：${readable}。${fixHint(e)}先按原因改好再调 create_rule，不要让用户确认一张跑不通的规则；改不了就如实告诉用户。`);
};

// ---------------------------------------------------------------- 工具

/**
 * 编译自动规则工具：绑定了本体（看得到、已发布）的 Agent 与本体搭建（Kumi）；评估运行没有。
 */
export async function compileOntologyRuleTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval) return [];
  if (tc.ctx.apiKeyId) return [];
  const cfg = (await agentCfgOf(tc).catch(() => undefined));
  if (!cfg) return [];
  if (!isBuilder(cfg) && !(tc.ontology && (cfg.ontology?.ids ?? []).length)) return [];
  for (const [k, v] of Object.entries(RULE_TOOL_LABELS)) tc.labels.set(k, v);
  for (const n of ["create_rule", "update_rule", "pause_rule"]) {
    tc.approvalPolicy.set(n, () => true);
    kit.markIdempotent(tc, n, false);
  }
  tc.approvalPolicy.set("list_rules", () => false);
  kit.markIdempotent(tc, "list_rules", true);
  kit.markReadOnly(tc, "list_rules", "local");
  (tc.forced ??= new Map()).set("create_rule", async () => ALWAYS_CONFIRM);
  tc.forced.set("update_rule", async () => ALWAYS_CONFIRM);

  const previews = (tc.previews ??= new Map());
  previews.set("create_rule", async (raw: unknown, context?: ChordContext): Promise<PreviewView> => {
    const a = (raw ?? {}) as CreateArgs;
    // 搭建里：用户的原话（userQuote）核对不过就不出卡，让模型回到搭建（演示主线缺陷 1；WP12 #17 不再按关键词认）
    if (tc.build?.active) {
      const refused = automationRefusedInBuild(a.userQuote, await sessionUserTexts(tc), tc.build.kind);
      if (refused) throw new CallRefused(refused.message);
    }
    const p = await prepare(tc, a);
    const previous = previousCard(tc.sessionId, p.ontologyId, p.draft.when);
    const view = await rulePreview(tc.ctx, { op: "create", ontologyId: p.ontologyId, ontologyName: p.ontologyName, draft: p.draft, createdBy: tc.ctx.userId, level: p.checked.level, tz: p.checked.tz, rt: p.checked.rt, locale: localeOf(tc), agentName: p.agentName, ...(p.agent ? { agentOption: p.agent } : {}), sessionId: tc.sessionId, signal: context?.abortSignal, ...(previous ? { previous } : {}), onFixable: refuseFixable });
    rememberCard(tc.sessionId, p.ontologyId, p.draft.when, (view.data as unknown as RulePreviewData).sentence);
    return view;
  });
  previews.set("update_rule", async (raw: unknown, context?: ChordContext): Promise<PreviewView> => {
    const a = (raw ?? {}) as UpdateArgs;
    const rule = await getRule(asUser(tc.ctx), a.id).catch((e) => {
      throw new CallRefused(`找不到这条规则：${zh(e)}。先用 list_rules 查 id。`);
    });
    const p = await prepare(tc, { ...a, when: a.when ?? rule.when }, { existing: rule });
    // 改别人的规则、改了要做的事：确认后以你的身份运行（与 updateRule 同一口径）；试跑也按你算
    const switches = tc.ctx.userId !== rule.createdBy && ruleExecChanges(rule, { when: p.draft.when, then: p.draft.then, limits: a.limits }).length > 0;
    const runAs = tc.ctx.userId !== rule.createdBy ? { fromName: await userName(rule.createdBy), switches } : null;
    return rulePreview(tc.ctx, { op: "update", ruleId: rule.id, ontologyId: p.ontologyId, ontologyName: p.ontologyName, draft: p.draft, before: rule, createdBy: switches ? tc.ctx.userId : rule.createdBy, ...(runAs ? { runAs } : {}), level: p.checked.level, tz: p.checked.tz, rt: p.checked.rt, locale: localeOf(tc), agentName: p.agentName, ...(p.agent ? { agentOption: p.agent } : {}), sessionId: tc.sessionId, signal: context?.abortSignal, onFixable: refuseFixable });
  });
  previews.set("pause_rule", async (raw: unknown): Promise<PreviewView> => {
    const a = (raw ?? {}) as Static<typeof pauseParams>;
    const rule = await getRule(asUser(tc.ctx), a.id).catch((e) => {
      throw new CallRefused(`找不到这条规则：${zh(e)}。先用 list_rules 查 id。`);
    });
    const p = await prepare(tc, { when: rule.when }, { existing: rule });
    return rulePreview(tc.ctx, { op: a.resume ? "resume" : "pause", ruleId: rule.id, ontologyId: p.ontologyId, ontologyName: p.ontologyName, draft: p.draft, createdBy: rule.createdBy, level: p.checked.level, tz: p.checked.tz, rt: p.checked.rt, locale: localeOf(tc), agentName: p.agentName, sessionId: tc.sessionId, sentenceOnly: true });
  });

  const refuseEval = async (t: ToolContext) => {
    if (await isEvalSession(t)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
  };
  const done = (r: RuleRecord, extra: Record<string, unknown>) => kit.textResult({ id: r.id, title: r.title, status: r.status, ontologyId: r.ontologyId, ...extra });

  return [
    {
      name: "create_rule",
      label: RULE_TOOL_LABELS.create_rule,
      description:
        "建一条自动规则（用户说「…时提醒我 / 负责人」「盯着…」「每天看看…」时用它，不要只回答）。要用户确认：确认卡写成一句话，" +
        "用最近 30 天的数据试跑（「过去 30 天会提醒 2 次」），列出现在已经符合的，阈值、检查时间、收件人、要不要请 Agent 分析都能在卡上改。" +
        "先看本体里有没有现成的分群（describe_ontology），有就用 when.segment；没有就把条件写进 when.where（同分群的表达式），不要先去定义分群。" +
        "试跑报错不会出卡：按原因改好再调。用户纠正条件时照用户说的改，不要换成别的条件。" +
        "用户给了规则的名字 / 标题时，原样写进 title 并带 titleFromUser: true（照用，不会按条件改写）。" +
        "默认每天 9:00 检查、只通知；只有用户要求时才加请 Agent 分析或动作。建好后告诉用户：规则在本体概览「管理 → 自动规则」里，通知里也能直接静默或停掉。",
      parameters: createParams,
      executionMode: "sequential",
      async execute(_id: string, p: CreateArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        await refuseEval(t);
        const prep = await prepare(t, p);
        let baseline = previewBaseline(t.sessionId, prep.ontologyId, prep.draft.when);
        if (!baseline && !("gap" in prep.draft.when)) {
          // 改过卡上的数字（条件变了）：按改后的条件重算一次现在符合的
          const hits = await computeHits(asUser(t.ctx), prep.checked.rt, { when: prep.draft.when, ontologyId: prep.ontologyId, createdBy: t.ctx.userId, lastCheckAt: null }, prep.checked.tz, schedulerNow(), context.abortSignal).catch(() => null);
          baseline = hits ? [...hits.oids] : undefined;
        }
        const r = await createRule(asUser(t.ctx), prep.ontologyId, prep.draft, { mode: "tool", ...(baseline ? { baseline } : {}) });
        return done(r, {
          sentence: ruleSentence(r, { def: unitOf(prep.checked.rt, r.ontologyId)?.def ?? prep.checked.rt.core!.def, core: prep.checked.rt.core?.def ?? null }, localeOf(t), { agent: prep.agentName }),
          next:
            "用户已在确认卡上确认，规则已建好、已生效并开始运行（不要再说「等你确认后生效」「核对一下就能生效」）。告诉用户：" +
            (ruleByState(r.when, r.then)
              ? "每次检查都会提醒当时符合条件的（同一个对象一天最多提醒一次），现在已经符合的下一次检查就会提醒；"
              : "只在刚越过阈值时提醒，现在已经符合的不会补发通知；") +
            "规则在本体概览「管理 → 自动规则」里，可以停、静默、改数字；通知里也能直接「静默 7 天」「不再提醒我」。",
        });
      },
    } as unknown as KumiTool<ToolContext>,
    {
      name: "update_rule",
      label: RULE_TOOL_LABELS.update_rule,
      description: "改一条自动规则（条件、检查时间、响应、标题）。要用户确认，确认卡写改之前和改之后的句子并重新试跑。只改要改的字段（用户给了新标题时写 title 并带 titleFromUser: true）；改了条件后，已经符合的对象重新记基线、不补发通知。",
      parameters: updateParams,
      executionMode: "sequential",
      async execute(_id: string, p: UpdateArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        await refuseEval(t);
        const rule = await getRule(asUser(t.ctx), p.id);
        const prep = await prepare(t, { ...p, when: p.when ?? rule.when }, { existing: rule });
        const r = await updateRule(asUser(t.ctx), rule.id, { title: p.title, when: prep.draft.when, check: prep.draft.check, then: prep.draft.then, ...(p.limits ? { limits: p.limits } : {}) });
        // 改了别人的规则要做的事：运行身份换成了用户，如实告诉用户
        if (r.createdBy !== rule.createdBy && r.createdBy === t.ctx.userId)
          return done(r, { runsAs: "you", next: "用户已在确认卡上确认，规则已改好并已生效（不要再说「确认后生效」「核对一下就能生效」）。之后它以用户的身份、按用户的权限检查和提醒，原创建者已收到通知。用一句话告诉用户改了什么，并说明这一点。" });
        return done(r, { next: "用户已在确认卡上确认，规则已改好并已生效（不要再说「确认后生效」「核对一下就能生效」）。用一句话告诉用户改了什么。" });
      },
    } as unknown as KumiTool<ToolContext>,
    {
      name: "pause_rule",
      label: RULE_TOOL_LABELS.pause_rule,
      description: "暂停一条自动规则（resume: true 恢复）。要用户确认。用户说「别再提醒了」「停掉那条规则」时用；只想自己不收提醒时，告诉用户在通知里点「不再提醒我」。",
      parameters: pauseParams,
      executionMode: "sequential",
      async execute(_id: string, p: Static<typeof pauseParams>, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        await refuseEval(t);
        const r = await setRuleStatus(asUser(t.ctx), p.id, p.resume ? "active" : "paused");
        return done(r, { next: p.resume ? "用户已在确认卡上确认，已恢复运行、已生效（不要再说「确认后生效」）。" : "用户已在确认卡上确认，已暂停并已生效：到点不再检查（不要再说「确认后生效」）。要恢复可以在本体概览「管理 → 自动规则」里打开开关。" });
      },
    } as unknown as KumiTool<ToolContext>,
    {
      name: "list_rules",
      label: RULE_TOOL_LABELS.list_rules,
      description: "列出本体下你能管的自动规则与提醒你的规则（id、标题、一句话、状态）。改 / 停规则前先用它找 id。",
      parameters: listParams,
      executionMode: "sequential",
      async execute(_id: string, p: Static<typeof listParams>, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        const now = (await agentCfgOf(t));
        const ids = p.ontology ? [await targetOf(t, now, p.ontology)] : isBuilder(now) ? [await resolveOntologyId(asUser(t.ctx), "core")] : (now.ontology?.ids ?? []);
        const out: Record<string, unknown>[] = [];
        for (const id of ids) {
          let level: string;
          let rt;
          try {
            const c = await checkRuleDraft(asUser(t.ctx), id, { when: { gap: { min: 1 } }, then: [{ notify: ["creator"] }] });
            level = c.level;
            rt = c.rt;
          } catch {
            continue;
          }
          // 运行时里找不到这个单元、又没装公共本体（稳定性 S7：rt.core 为 null 时空指针）：按本体自己的定义写句子
          const fallback = !unitOf(rt, id) && !rt.core ? await getOntology(asUser(t.ctx), id, { need: "view" }).then((a) => ontologyData(a).published ?? ontologyData(a).draft ?? null, () => null) : null;
          const cat = ruleCatalog(rt, id, fallback);
          for (const r of await rulesOf(t.ctx.workspaceId, id)) {
            const mine = r.createdBy === t.ctx.userId;
            const forMe = r.followers.includes(t.ctx.userId);
            if (!mine && !forMe && !canNotifyOthers(level as never)) continue;
            out.push({ id: r.id, ontologyId: id, title: r.title, status: r.status, mine, sentence: ruleSentence(r, cat, localeOf(t)) });
          }
        }
        return kit.textResult({ rules: out, ...(out.length ? {} : { note: "还没有自动规则。" }) });
      },
    } as unknown as KumiTool<ToolContext>,
  ];
}
