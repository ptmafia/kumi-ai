/**
 * 变更集写入工具（计划 M2-5，设计 §3.3）：
 * - save_ontology（本体搭建（Kumi））：把变更集写进草稿（定义变更与 kind: "setting" 的设置）。要确认、不幂等；
 *   确认卡是「本体变更清单」（ontology_changes）：按组列出增 / 改 / 删，每条前后对比、依据、预览数字，标「必须评审」「会自动应用」「需要所有者同意」；
 *   可以逐条取消勾选（参数 skip）、改名称和业务说明（修改后执行）。缺业务说明的直接拒绝，原因与改法交给模型。
 *   结果是同一张清单卡片（工具结果的 details），卡片上能「发起评审」（或模型调 start_review，stepId 用这一步）。
 * - create_scenario（本体搭建（Kumi））：新建场景，要确认；负责人 = 运行者。
 * - show_ontology_changes（本体搭建（Kumi））：把草稿里待处理的变更（必须评审没通过、要所有者同意、检查变化放进来的）整理成清单卡片，免确认。
 * - propose_ontology_changes（绑定了本体的普通 Agent）：与 save_ontology 同一种变更集与确认卡；运行者是编辑者以上才编译；评估运行里拒绝。
 * 全部按运行者本人的权限（去掉 trusted）。
 */
import { type KumiTool, type ChordContext } from "../engine/agent-types.ts";
import { agentCfgOf } from "../engine/agent-cfg.ts";
import { markChangesCardShown } from "../engine/cards/show-card.ts";
import { Type, type Static } from "typebox";
import { repo } from "../db/data-source.ts";
import { Actions, Sessions } from "../db/entities.ts";
import { ApiError, authorize, fail, resource, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { NO_OWNER, ownerLeft, ownerRuleSentence, ownerSentences, P, segmentKnobsPhrase, segmentPhrase, segmentUsesWindow, toMsg, type PhraseArg, type TextMsg } from "../../shared/ontology/readable.ts";
import { memberNames, previewOwnerChange } from "./owners.ts";
import { loadRuntime, type OntologyRuntime } from "./runtime.ts";
import { segmentMembers, segmentUsage } from "./segments.ts";
import { CHANGE_KINDS, SEGMENT_DEFAULT_WINDOW, type OntologySettings } from "../../shared/ontology/types.ts";
import { applySettingChanges } from "../../shared/ontology/diff.ts";
import { changeCounts, groupItems, pendingOverview, type ChangeItem, type OntologyChangesData, type OwnerPreview, type SegmentPreview } from "../../shared/ontology/changes.ts";
import { noteText } from "../../shared/ontology/build/profile.ts";
import type { AgentConfig } from "../../shared/types.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import { runOf } from "../engine/run-context";
import { CallRefused } from "../engine/approval";
import { checkScenarioInput, createScenario, getOntology, ontologyData } from "./defs.ts";
import { consentCoverage } from "./consents.ts";
import { heldCoreNote, planChangeSet, saveChangeSet, UnchangedChangeSet, type ChangeSetArgs, type ChangeSetPlan, type HeldCore } from "./change-set.ts";
import { approveConfirmedChanges, canPublishOntology, changeKey, changesCard } from "./change-review.ts";
import { markUnverifiedPreviews, sessionScenario } from "./build/session-build.ts";
import { sessionToolResults } from "../engine/cards/sources.ts";
import { collectNumbers } from "../../shared/ontology/build/number-provenance.ts";
import { foreignPreviews, resultMetricName } from "../../shared/ontology/build/preview-owner.ts";
import { ontologyLinks } from "./build/links.ts";
import { soleReviewerText } from "./review-guard.ts";
import { writeBuildMeta } from "./builder-tools.ts";
import { adoptScenario, pendingScenario, pendingScenarioNote, readSessionBuild } from "../engine/build-modes.ts";
import { buildStateOf, mergeSessionBuild } from "../../shared/ontology/build/progress.ts";
import type { OntologyDef } from "../../shared/ontology/types.ts";
import type { OntologyToolKit } from "./tools.ts";
import type { ToolContext } from "../engine/tools.ts";
import { isDefaultCoreName } from "../../shared/ontology/core-titles.ts";
import { prepareJsonArgs } from "../../shared/tool-args.ts";
import { liftInlineMeasures, splitExtensionBatches, splitUsesLists, tidyChangeArg } from "../../shared/ontology/structure-check.ts";

export const ONTOLOGY_CHANGE_LABELS = {
  save_ontology: "保存本体变更",
  create_scenario: "新建场景本体",
  show_ontology_changes: "整理本体变更清单",
  propose_ontology_changes: "提议本体变更",
} as const;

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
type Obj = Record<string, unknown>;
const localeOf = (t: ToolContext): Locale => runOf(t.runId)?.locale ?? "zh";
const isBuilder = (cfg: AgentConfig) => cfg.ontologyCreator === true;

async function isEvalSession(tc: ToolContext): Promise<boolean> {
  const row = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  return row?.kind === "eval";
}

/** 分群怎么写（两个写入工具的说明里都带） */
const SEGMENT_HINT =
  "用户定义一组对象（「把高潜活动定义为最近 7 天 ROAS 大于 3、花费超过 1 万的广告活动」）时加一条分群：{ op: \"add\", kind: \"segment\", name, value: { name, title, synonyms?, on: 类型名, description, where, window? } }。" +
  "where 用本体表达式，可以写属性、一跳关系（exists(link.关系)）、metric('指标名'[, '期间'])、daysInRow('指标名', '<', 1.5)（连续几天）、me()；用到的指标要能按 on 这个类型分组。window 是 metric() 不写期间时用的期间（默认 last_7_days）。" +
  "新增分群确认后直接生效（确认卡写现在命中哪些对象，阈值可以在卡上改）；改、删已有分群要评审。";

/** 负责人怎么写（两个写入工具的说明里都带） */
const OWNER_HINT =
  "用户说「日本市场的活动都归 Yuki 管」这类话时，给类型加一条负责人规则：{ op: \"update\", kind: \"owner\", type: 类型名, name: 类型名, value: 完整的负责人（原来的 property / from / rules 照抄，rules 末尾追加 { match: { property, prefix? | regex? | where? }, user: 成员名字或邮箱 }) }；类型还没有负责人时 op 用 add。" +
  "user 写成员的名字、邮箱或 id；「归我管」写 \"me\"（换成提的这个人）。" +
  "用户说「门店的负责人就是店长」而店长是文字列（姓名或邮箱，不是成员属性）时，不要只记成改进建议：给类型写 byName（{ op: \"add\" | \"update\", kind: \"owner\", type, name, value: { byName: \"店长那一列\" } }），值能对上工作空间成员姓名或邮箱的就归给他；确认卡会写每位成员负责几个、哪些店长对不上，对不上的告诉用户（问他们是谁、要不要先邀请进工作空间，或用规则 / 手动指定）。" +
  "负责人按顺序取：单个对象手动指定 → property（成员属性）→ byName（文字列按姓名或邮箱对应成员）→ from（\"link.<关系>.owner\"，跟着唯一的另一端）→ rules（第一个命中的）。第一次配负责人、只在末尾追加规则确认后直接生效；改、删要评审。确认卡会列出会归给谁（每位成员几个、没有负责人的几个）、哪些因为已有负责人不变。";

// ── 参数 ──

const changeParam = Type.Object(
  {
    // apply_platform_pack / propose_type_from_data 给的条目带 id 与 group：原样传进来就行，服务端按 kind / type / name / op 重算（group 不能由调用方指定，免得绕过评审）
    id: Type.Optional(Type.String({ maxLength: 80, description: "不用填；照搬上一步给的条目时带着也行（服务端会重算）" })),
    group: Type.Optional(Type.String({ maxLength: 40, description: "不用填；照搬时带着也行（服务端按 kind 重算，不用这里的值）" })),
    op: Type.Union([Type.Literal("add"), Type.Literal("update"), Type.Literal("remove")]),
    kind: Type.Union(CHANGE_KINDS.map((k) => Type.Literal(k)), { description: "type / property / link / constraint / guidance / measure / metric / action / groupingRule / identityRule / source / synonym / description / setting / extension / uses / segment（分群）/ owner（类型的负责人）" }),
    type: Type.Optional(Type.String({ description: "property / source / extension：所属的对象类型名" })),
    name: Type.String({ description: "条目名。synonym / description：归属（def、type/<类型>、property/<类型>/<属性>、metric/<指标>）；setting：设置键（时区 timezone、币种 currency、来源参数写 values.<键>）" }),
    value: Type.Optional(Type.Unknown({ description: "新值（add / update）：完整的类型、属性、关系、指标……定义，带业务说明 description" })),
    before: Type.Optional(Type.Unknown()),
    reason: Type.Optional(Type.String({ maxLength: 500, description: "为什么这么改（一句业务话）" })),
    evidence: Type.Optional(
      Type.Object({
        profile: Type.Optional(Type.String({ description: "依据的画像（sample_source 的 profileSaved）" })),
        coverage: Type.Optional(Type.Number({ description: "关联覆盖率 0–1（score_links）" })),
        reportColumn: Type.Optional(Type.String({ description: "对上的周报列名" })),
        preview: Type.Optional(Type.Unknown({ description: "预览数字（preview_metric 算出的数，带单位写成字符串更好，例如「¥1,102,000」）" })),
        samples: Type.Optional(Type.Array(Type.Unknown(), { maxItems: 20, description: "样例值（已打码）" })),
      }),
    ),
  },
  // 稳定性 S2：value 里的字段平铺到外层时不在参数校验这一层退回（以前报「changes.2.basis: schema is false」，模型改完再撞结构校验）；
  // 服务端挪进 value（tidyChangeArg），和其他问题一次列全
  { additionalProperties: true },
);
/** save_ontology / propose_ontology_changes 的参数整理：参数写成 JSON 字符串的解析回来；每条变更的种类 / 操作别名换成标准写法、平铺字段挪进 value */
export function prepareChangeSetArgs(raw: unknown): unknown {
  const v = prepareJsonArgs(changeSetParams, raw);
  if (!v || typeof v !== "object" || Array.isArray(v) || !Array.isArray((v as { changes?: unknown }).changes)) return v;
  // 指标里直接写的度量定义提出来成同一批的度量（确认卡与执行看到的就是提出来之后的样子）
  return { ...(v as object), changes: splitUsesLists(splitExtensionBatches(liftInlineMeasures(((v as { changes: unknown[] }).changes).map((c, i) => tidyChangeArg(c, i).value)))) };
}
export const changeSetParams = Type.Object({
  target: Type.Optional(Type.String({ description: "本体 id（ontology_…）；不传 = 公共本体。场景里改到公共本体的条目不随场景保存，要改公共本体就不传 target 单独提交（单独确认）" })),
  changes: Type.Array(changeParam, { minItems: 1, maxItems: 300 }),
  summary: Type.Optional(Type.String({ maxLength: 300, description: "这批改了什么，一句业务话（卡片副标题）" })),
  skip: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { maxItems: 300, description: "不用填：用户在确认卡上取消勾选的条目（changes 的序号）" })),
  noAutoDimensions: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { maxItems: 300, description: "不用填：用户在确认卡上取消了自动加上的「按单个对象拆」维度的指标（changes 的序号）" })),
});
type ChangeSetParams = Static<typeof changeSetParams>;
const scenarioParams = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 80, description: "场景名，例如「大促复盘」" }),
  slug: Type.String({ maxLength: 24, description: "场景标识：小写字母开头，只含小写字母、数字和下划线，2–24 个字，例如 promo" }),
  description: Type.String({ minLength: 1, maxLength: 2000, description: "这个场景用来回答什么问题（一两句业务话）" }),
  uses: Type.Optional(Type.Array(Type.String(), { maxItems: 200, description: "引用的公共本体类型（已发布的）" })),
  kind: Type.Optional(Type.Literal("promo", { description: "promo: a sale / promotion scenario (Singles' Day, Black Friday, 블랙프라이데이 세일…); omit otherwise" })),
});
const showParams = Type.Object({ id: Type.Optional(Type.String({ description: "本体 id；不传 = 公共本体" })) });

// ── 新建场景本体、场景还没建 ──

/** 场景还没建时不能写进公共本体的种类：口径、分群、规则、AI 指令、动作、负责人（来自集成的类型、数据源、设置照旧可以写公共本体） */
const SCENARIO_ONLY_KINDS = new Set(["metric", "measure", "segment", "groupingRule", "guidance", "constraint", "action", "owner"]);

/**
 * 这个对话在新建场景本体、场景还没建（会话目标 layer scenario、没有 id），save_ontology 却要往公共本体写指标、口径这类场景自己的东西：
 * 在出确认卡之前退回，先 create_scenario（走查 10/14 P0-3 遗留：只靠提示和技能约束时模型仍会把口径写进公共本体）。不是这种情况返回 null。
 */
export async function pendingScenarioCoreRefusal(tc: ToolContext, args: { target?: string; changes?: unknown[] }, context?: ChordContext): Promise<string | null> {
  if (!tc.sessionId) return null;
  const pending = pendingScenario(await readSessionBuild(tc.ctx.workspaceId, tc.sessionId));
  if (!pending || !Array.isArray(args.changes)) return null;
  const target = String(args.target ?? "").trim();
  if (target && target !== "core") {
    const t = await getOntology(asUser(tc.ctx), target, { need: "view" }).catch(() => null);
    if (!t || ontologyData(t).layer !== "core") return null;
  }
  // 平台数据包（apply_platform_pack）给的标准口径本来就放公共本体：这个对话里套过的包里的条目照常
  const packed = new Set<string>();
  for (const r of await sessionToolResults(tc, ["apply_platform_pack"], context).catch(() => []))
    for (const c of ((r.value as { changes?: { kind?: string; name?: string }[] } | null)?.changes ?? [])) packed.add(`${c.kind}\u0000${c.name}`);
  const key = (c: unknown) => `${String((c as { kind?: unknown })?.kind ?? "")}\u0000${String((c as { name?: unknown })?.name ?? "")}`;
  const hit = args.changes.filter((c) => SCENARIO_ONLY_KINDS.has(String((c as { kind?: unknown })?.kind ?? "")) && !packed.has(key(c)));
  if (!hit.length) return null;
  const kinds = [...new Set(hit.map((c) => String((c as { kind: string }).kind)))].join("、");
  // i18n-ignore：给模型看的工具错误
  return `没写进草稿，也没给用户出确认卡：这批里有 ${hit.length} 条（${kinds}）是场景自己的东西，现在会写进公共本体。${pendingScenarioNote(pending.name)}建好场景后，用 save_ontology（target 写场景 id）再提交这几条。用户明确说要改公共本体（全团队共用的口径）时，先调 start_build（kind: "ontology", layer: "core"）切到公共本体再提交。`;
}

// ── 确认卡 ──

/** 确认卡（save_ontology / propose_ontology_changes）：本体变更清单；不能保存时直接拒绝，原因交给模型 */
export async function changesPreview(tc: ToolContext, raw: unknown, via: "assistant" | "agent" = "assistant"): Promise<PreviewView> {
  const pendingRefusal = via === "assistant" ? await pendingScenarioCoreRefusal(tc, (raw ?? {}) as ChangeSetArgs) : null;
  if (pendingRefusal) throw new CallRefused(pendingRefusal);
  const args = await withCheckedPreviews(tc, (raw ?? {}) as ChangeSetArgs);
  const plan = await planChangeSet(asUser(tc.ctx), args, { locale: localeOf(tc), sessionId: tc.sessionId });
  if (!plan.ok) throw new CallRefused(via === "agent" ? agentRefusal(plan.refusal, { canBuild: await kumiCanBuild(tc) }) : plan.refusal);
  const items = [...plan.data.groups, ...(plan.data.split?.groups ?? [])].flatMap((g) => g.items);
  const segments = await segmentPreviews(tc, plan);
  const owners = await ownerPreviews(tc, plan);
  // 新增分群的阈值、期间可以在卡上改（修改后执行）
  const segEdit = segments.filter((x) => x.op === "add" && x.arg !== undefined).flatMap((x) => [`/changes/${x.arg}/value/where`, `/changes/${x.arg}/value/window`]);
  const editable = ["/skip", "/noAutoDimensions", ...new Set([...items.flatMap((i) => [i.edit?.title, i.edit?.description].filter((x): x is string => !!x)), ...segEdit])];
  // 搭建模式：运行者能发布这个本体（拆进公共本体的部分要能发布公共本体）时，确认就是评审（§3.3「同一张卡，不叠加」）
  const confirmApproves = via === "assistant" && items.some((i) => i.mustReview && i.classification !== "owner") && (await canPublishOntology(asUser(tc.ctx), plan.target.a.id)) && (!plan.core || (await canPublishOntology(asUser(tc.ctx), plan.core.a.id)));
  return { component: "ontology_changes", data: { ...plan.data, skipped: args.skip ?? [], ...(segments.length ? { segments } : {}), ...(owners.length ? { owners } : {}), ...(confirmApproves ? { confirmApproves: true } : {}) } as unknown as Record<string, unknown>, impact: [], editable, schema: changeSetParams as unknown as Record<string, unknown>, fields: {}, warnings: [] };
}

/** 这次 save_ontology 提交的内容是不是和草稿现在一样（没有要保存的）：是的话不用确认卡 */
async function unchangedChangeSet(tc: ToolContext, raw: unknown): Promise<boolean> {
  const prepared = prepareChangeSetArgs(raw) as ChangeSetArgs;
  if (!prepared || !Array.isArray(prepared.changes) || !prepared.changes.length) return false;
  if (await pendingScenarioCoreRefusal(tc, prepared)) return false;
  const { previewNotes: _n, ...args } = await withCheckedPreviews(tc, prepared);
  const plan = await planChangeSet(asUser(tc.ctx), args, { locale: localeOf(tc), sessionId: tc.sessionId, quiet: true });
  return !plan.ok && !!plan.unchanged;
}

/** 同一批提交里的设置（还没保存）：预览按它们算，模板带着广告账户时不再报「本体设置里还没填」（走查 walk-final3） */
function pendingSettings(plan: Extract<ChangeSetPlan, { ok: true }>): Record<string, Partial<OntologySettings>> | undefined {
  const cs = plan.target.settings ?? [];
  const core = plan.coreSettings;
  if (!cs.length && !core) return undefined;
  return {
    ...(cs.length ? { [plan.target.a.id]: applySettingChanges(ontologyData(plan.target.a).settings, cs) } : {}),
    ...(core ? { [core.a.id]: applySettingChanges(ontologyData(core.a).settings, core.settings) } : {}),
  };
}

/**
 * 确认卡上的分群（P1 N1）：新增的按草稿算「现在命中谁」（总数 + 前 5 个，查看的人是运行者）；改 / 删的写有几条自动规则、几个应用在用它。
 * 算不了（指标暂不可算、来源没连接、超时）时写原因，不拦确认。
 */
async function segmentPreviews(tc: ToolContext, plan: Extract<ChangeSetPlan, { ok: true }>): Promise<SegmentPreview[]> {
  const items = plan.data.groups.flatMap((g) => g.items).filter((i) => i.kind === "segment");
  if (!items.length) return [];
  const user = asUser(tc.ctx);
  const id = plan.target.a.id;
  let rt: OntologyRuntime | null = null;
  try {
    rt = await loadRuntime(user, { ids: [id] }, { draft: true, drafts: { [id]: plan.target.after }, settings: pendingSettings(plan) });
  } catch {
    rt = null;
  }
  const out: SegmentPreview[] = [];
  for (const i of items) {
    const def = (i.op === "remove" ? plan.target.before : plan.target.after).segments?.find((x) => x.name === i.name);
    if (!def) continue;
    const core = plan.data.layer === "scenario" ? (rt?.core?.def ?? null) : null;
    const base: SegmentPreview = { ...(i.arg !== undefined ? { arg: i.arg } : {}), name: def.name, title: def.title, op: i.op, on: def.on, sentence: toMsg(segmentPhrase(def, { def: i.op === "remove" ? plan.target.before : plan.target.after, core })) };
    const cat = { def: plan.target.after, core };
    const knobs = i.op === "add" ? segmentKnobsPhrase(def, cat).map((k) => ({ ...k, label: toMsg(k.label) })) : [];
    const edit = i.op === "add" ? { where: def.where, ...(knobs.length ? { knobs } : {}), ...(segmentUsesWindow(def.where) ? { window: def.window && def.window !== "cumulative" ? def.window : SEGMENT_DEFAULT_WINDOW } : {}) } : {};
    if (i.op !== "add") {
      const usage = await segmentUsage(tc.ctx, id, def.name);
      out.push({ ...base, ...(usage.rules || usage.apps ? { usage } : {}) });
      continue;
    }
    try {
      if (!rt) throw new ApiError(400, msg("本体还没装好，稍后再试"));
      const r = await segmentMembers(user, rt, def.name, { userId: tc.ctx.userId, signal: AbortSignal.timeout(20_000) });
      out.push({ ...base, ...edit, count: r.count, truncated: r.truncated, sample: r.sample.map((x) => x.title) });
    } catch (e) {
      const text = errorMsg(e, msg("算得太久了，确认后可以在类型的「分群」里再看"));
      if (text === null) throw e;
      out.push({ ...base, ...edit, error: text });
    }
  }
  return out;
}

/**
 * 确认卡上的负责人（P1 N2）：改完以后负责人怎么定（句子）、新规则会归给谁（「名称以 JP_ 开头的 12 个广告活动 → 负责人 Yuki」）、
 * 改完以后每位成员负责几个、没有负责人的几个、按姓名对应成员时对不上的值，哪些对象的负责人会变（按草稿算，查看的人是运行者）。
 * 场景里改公共类型的负责人会拆成公共本体变更：那一半按公共本体的草稿算（真实模型走查 11 严重 8：拆进公共本体的负责人卡上没有预览）。
 * 取不到对象时写原因，不拦确认。
 */
async function ownerPreviews(tc: ToolContext, plan: Extract<ChangeSetPlan, { ok: true }>): Promise<OwnerPreview[]> {
  const own = plan.data.groups.flatMap((g) => g.items).filter((i) => i.kind === "owner");
  const coreItems = (plan.data.split?.groups ?? []).flatMap((g) => g.items).filter((i) => i.kind === "owner");
  const out: OwnerPreview[] = [];
  if (own.length) out.push(...(await ownerPreviewsOf(tc, own, plan.target, plan.data.layer === "scenario", pendingSettings(plan))));
  if (coreItems.length && plan.core) out.push(...(await ownerPreviewsOf(tc, coreItems, plan.core, false)));
  return out;
}

async function ownerPreviewsOf(tc: ToolContext, items: ChangeItem[], side: { a: { id: string }; before: OntologyDef; after: OntologyDef }, withCore: boolean, settingsOf?: Record<string, Partial<OntologySettings>>): Promise<OwnerPreview[]> {
  const user = asUser(tc.ctx);
  const id = side.a.id;
  let rt: OntologyRuntime | null = null;
  try {
    rt = await loadRuntime(user, { ids: [id] }, { draft: true, drafts: { [id]: side.after }, settings: settingsOf });
  } catch {
    rt = null;
  }
  const core = withCore ? (rt?.core?.def ?? null) : null;
  const out: OwnerPreview[] = [];
  for (const i of items) {
    const after = side.after.types.find((t) => t.name === i.name);
    const before = side.before.types.find((t) => t.name === i.name);
    const ty = after ?? before;
    if (!ty) continue;
    const ruleUsers = [...(after?.owner?.rules ?? []), ...(before?.owner?.rules ?? [])].map((r) => r.user);
    const names = await memberNames(user, ruleUsers);
    const nameOf = (u: string | null): PhraseArg => (u ? (names.get(u)?.left ? ownerLeft(names.get(u)!.name ?? u) : (names.get(u)?.name ?? u)) : NO_OWNER);
    const lines = ownerSentences(after ?? ty, { def: side.after, core }, (u) => nameOf(u)).map(toMsg);
    const base: OwnerPreview = { ...(i.arg !== undefined ? { arg: i.arg } : {}), type: ty.name, typeTitle: ty.title || ty.name, op: i.op, lines, rules: [], kept: 0, changed: 0, changedSample: [] };
    try {
      if (!rt) throw new ApiError(400, msg("本体还没装好，稍后再试"));
      const full = rt.types.has(ty.name) ? ty.name : [...rt.types.keys()].find((k) => k.endsWith(`.${ty.name}`)) ?? ty.name;
      const p = await previewOwnerChange(user, rt, full, before?.owner, after?.owner, { signal: AbortSignal.timeout(20_000) });
      const changedNames = await memberNames(user, [...p.changed.flatMap((c) => [c.before, c.after]), ...p.assign.map((x) => x.userId)]);
      const plain = (u: string): string => changedNames.get(u)?.name ?? names.get(u)?.name ?? u;
      const nm = (u: string | null): PhraseArg => (u ? plain(u) : NO_OWNER);
      base.rules = p.rules.map((r) => {
        const rule = after!.owner!.rules![r.index];
        const prop = ty.properties.find((x) => x.name === rule.match.property)?.title || rule.match.property;
        return { sentence: toMsg(ownerRuleSentence(rule, { type: ty.title || ty.name, prop, user: nameOf(rule.user), count: r.count })), count: r.count, sample: r.sample };
      });
      base.kept = p.kept;
      base.changed = p.changedCount;
      base.changedSample = p.changed.slice(0, 5).map((c) => toMsg(P(msg("{title}：{before} → {after}"), { title: c.title, before: nm(c.before), after: nm(c.after) })));
      if (after?.owner) {
        base.assign = p.assign.slice(0, 10).map((x) => ({ name: plain(x.userId), count: x.count }));
        base.none = p.none;
        base.noneSample = p.noneSample;
        if (p.unmatched) base.unmatched = p.unmatched.slice(0, 10);
      }
      if (p.truncated) base.truncated = true;
    } catch (e) {
      const text = errorMsg(e, msg("算得太久了，确认后在「对象」页签里按「只看我负责的」再看"));
      if (text === null) throw e;
      base.error = text;
    }
    out.push(base);
  }
  return out;
}

/** 算不了的原因（结构，界面按界面语言翻）：接口错误用它的源文案与参数；超时用 timeout；其余返回 null（照常抛） */
function errorMsg(e: unknown, timeout: string): TextMsg | null {
  if (e instanceof ApiError) {
    const params = Object.fromEntries(Object.entries(e.params ?? {}).filter((x): x is [string, string | number] => x[1] !== null && x[1] !== undefined));
    return Object.keys(params).length ? { message: e.source, params } : { message: e.source };
  }
  return e instanceof Error && e.name === "TimeoutError" ? { message: timeout } : null;
}

/**
 * 绑定本体的普通 Agent 看到的退回：它没有 save_ontology / get_ontology，改法里的工具名换成它有的；
 * 再写清改不动时该去哪（真实模型走查 10：Agent 按「用 save_ontology 重新提交」的改法连退 17 次）。
 * canBuild：这是 Kumi、运行者能搭建本体——自己调 start_build 进搭建来改，不让用户去做什么（本体实测 2026-10-27：
 * 以前写「请他让 Kumi 进入本体搭建」，模型对所有者说「你需要进入本体搭建模式」又不说怎么进）。都不跟用户提「搭建模式」。
 */
export function agentRefusal(text: string, o: { canBuild?: boolean } = {}): string {
  // i18n-ignore：给模型看的工具错误
  return (
    text.replace(/save_ontology/g, "propose_ontology_changes").replace(/get_ontology/g, "describe_ontology") +
    (o.canBuild
      ? "\n（你现在不在本体搭建里：这里只能提议改动。同一个问题改了两次还退回，就别再试：自己调 start_build（kind: \"ontology\"，改公共本体写 layer: \"core\"）进入搭建，在搭建里用 save_ontology 改、publish_ontology 请用户确认发布——不要让用户去做什么，也不要跟用户提「搭建模式」，直接说「我来改」。本体里已经有的指标直接用 compute_metric 算，不用新建。）"
      : "\n（你现在不在本体搭建里：只能提议改动，生效要由能发布的人发布。同一个问题改了两次还退回，就别再试：用一两句业务话告诉用户卡在哪，请能改团队口径的同事来改；不要跟用户提「搭建模式」。本体里已经有的指标直接用 compute_metric 算，不用新建。）")
  );
}

/** 这是 Kumi、发起人能搭建本体（有 start_build）：退回时让它自己进搭建 */
async function kumiCanBuild(t: ToolContext): Promise<boolean> {
  const { isKumiConfig } = await import("../../shared/assistant.ts");
  const { buildKindsFor } = await import("../engine/build-modes.ts");
  if (!t.effectiveCfg || !isKumiConfig(t.effectiveCfg) || !buildKindsFor(t.ctx.role).includes("ontology")) return false;
  // 改公共本体口径要能发布它（编辑者不一定能发布公共本体：进了搭建也发布不了）
  const core = await getOntology(asUser(t.ctx), "core").catch(() => null);
  return !!core && (await canPublishOntology(asUser(t.ctx), core.id).catch(() => false));
}

/** 依据里的预览数字（evidence.preview）要能对上本会话的试算结果，对不上的标「未核对」（真实模型走查 9 严重 3） */
async function withCheckedPreviews<T extends { changes?: unknown[]; target?: string }>(tc: ToolContext, raw: T, context?: ChordContext): Promise<T & { previewNotes?: string[] }> {
  let args = raw;
  // 没写 target、这个对话建了场景、而且改的是场景里的东西（类型名带场景前缀）：写进场景，不写进公共本体（走查 9）
  if (!args.target && Array.isArray(args.changes)) {
    const sc = await sessionScenario(tc.ctx, tc.sessionId);
    if (sc) {
      const prefix = `${sc.slug}.`;
      const d = ontologyData(await getOntology(asUser(tc.ctx), sc.id, { need: "view" })).draft;
      const own = new Set([...d.types, ...d.measures, ...d.links, ...d.constraints, ...(d.metrics.filter((m) => "name" in m) as { name: string }[])].map((x) => x.name));
      const named = (c: unknown): string[] => {
        if (!c || typeof c !== "object") return [];
        const v = ((c as Obj).value ?? {}) as Obj;
        return [(c as Obj).name, (c as Obj).type, v.on, v.measure, v.numerator, v.denominator, v.from, v.to].filter((x): x is string => typeof x === "string");
      };
      if (args.changes.some((c) => named(c).some((n) => n.startsWith(prefix) || own.has(n)))) args = { ...args, target: sc.id };
    }
  }
  if (!Array.isArray(args.changes)) return args;
  const own = await dropForeignPreviews(tc, args.changes, context);
  const r = await markUnverifiedPreviews(tc, own.changes, { context, locale: localeOf(tc) });
  const notes = [...own.notes, ...r.notes];
  return { ...args, changes: r.changes, ...(notes.length ? { previewNotes: notes } : {}) };
}

/**
 * 指标的预览数字其实是这批里另一个指标的试算结果（走查 12：「获得积分合计」贴的是兑换率的预览）：从确认卡上去掉这条预览，告诉模型。
 */
async function dropForeignPreviews(tc: ToolContext, changes: unknown[], context?: ChordContext): Promise<{ changes: unknown[]; notes: string[] }> {
  const hasPreview = changes.some((c) => !!c && typeof c === "object" && (c as Obj).kind === "metric" && !!(c as Obj).evidence && typeof ((c as Obj).evidence as Obj).preview === "string");
  if (!hasPreview) return { changes, notes: [] };
  const byMetric = new Map<string, number[]>();
  for (const r of await sessionToolResults(tc, ["preview_metric", "compute_metric"], context).catch(() => [])) {
    const name = resultMetricName(r.value);
    if (!name) continue;
    const key = name.slice(name.lastIndexOf(".") + 1);
    byMetric.set(key, collectNumbers(r.value, byMetric.get(key) ?? []));
  }
  const bad = foreignPreviews(changes, byMetric);
  if (!bad.length) return { changes, notes: [] };
  const at = new Set(bad.map((b) => b.index));
  const out = changes.map((c, i) => {
    if (!at.has(i)) return c;
    const { preview: _p, ...evidence } = (c as Obj).evidence as Obj;
    return { ...(c as Obj), evidence };
  });
  // i18n-ignore：给模型看的话
  const notes = bad.map((b) => `「${b.name}」的预览数字是「${b.from}」的试算结果，不是它自己的，已从确认卡上去掉：用 preview_metric 算「${b.name}」自己的数再写进它的 evidence.preview，不要把一条预览抄给几个指标`);
  return { changes: out, notes };
}

/** 结果里给模型看的话 */
function resultForModel(d: OntologyChangesData, extra: { autoApplied: { v: number; count: number } | null; autoApplyError?: string; lintErrors: string[]; sole?: string | null; heldCore?: HeldCore; renamed?: string; notes?: string[] }) {
  const all = [...d.groups, ...(d.split?.groups ?? [])].flatMap((g) => g.items);
  const line = (i: ChangeItem) => `${i.owner ? `${i.owner} · ` : ""}${i.title}`;
  // 拆进公共本体的条目在公共本体的「待处理」里处理（下面单独写），这里只说本体自己的
  const ownItems = d.groups.flatMap((g) => g.items);
  const must = ownItems.filter((i) => i.mustReview && i.review?.verdict !== "approve");
  // 能发布的人在确认卡上点了允许：这批必须评审的已经记为评审通过（§3.3「同一张卡，不叠加」）
  const approved = all.filter((i) => i.mustReview && i.review?.verdict === "approve");
  const owner = all.filter((i) => i.classification === "owner");
  const next: string[] = [];
  if (extra.autoApplied) next.push(`只新增的 ${extra.autoApplied.count} 条已自动应用（v${extra.autoApplied.v}），Agent 马上能用。`);
  // 这批自己的条目全都自动应用了：已经生效，不用待处理也不用发布（走查 11 严重 4：先说「已自动生效（第 3 版）」又叫用户去待处理通过再发布）
  const allApplied = !!extra.autoApplied && ownItems.length > 0 && ownItems.every((i) => i.autoApply);
  if (allApplied) next.push(`这批已经全部生效（v${extra.autoApplied!.v}）：不用去「待处理」，也不用发布，不要叫用户去点通过或发布。`);
  if (approved.length) next.push(`用户能发布这个本体，确认这张卡就是评审：${approved.length} 条必须评审的（${approved.map(line).join("、")}）已经记为评审通过，不用再去「待处理」里通过，也不要发起评审。`);
  if (extra.sole && !allApplied && must.length) next.push(`${must.length} 条必须评审通过（${must.map(line).join("、")}）。${extra.sole}`);
  else if (must.length) next.push(`${must.length} 条必须评审（${must.map(line).join("、")}）：先问用户要不要请同事评审；要的话请用户在这张卡片上点「发起评审」，或你调 start_review（stepId 用这一步的 [step:…] id，评审人不知道就留空让用户选）。评审结论会写回草稿和这个会话。`);
  if (owner.length) next.push(`${owner.length} 条要工作空间所有者同意保存个人信息（${owner.map(line).join("、")}）：所有者在本体页「待处理」里同意；不是所有者时那里可以「请所有者同意」。`);
  if (d.split) {
    const n = d.split.groups.reduce((k, g) => k + g.items.length, 0);
    const core = ontologyLinks({ id: d.split.coreId, layer: "core" });
    // 公共本体的名字是默认名时不拼成「公共本体「公共本体」」（走查 11 G6）
    const coreLabel = isDefaultCoreName(d.split.coreName) ? "公共本体" : `公共本体「${d.split.coreName}」`;
    const coreApproved = d.split.groups.every((g) => g.items.every((i) => !i.mustReview || i.review?.verdict === "approve"));
    // 用户能发布公共本体、拆进去的都记为评审通过：不用去待处理，发布公共本体就生效
    if (coreApproved)
      next.push(`场景里改公共本体的 ${n} 条已拆成公共本体变更，写进了${coreLabel}的草稿并记为评审通过：要发布${coreLabel}才生效——调 publish_ontology（id 写 ${d.split.coreId}）请用户确认发布。`);
    // 走查 10：拆进公共本体的改动，助手却叫用户去场景的「待处理」，那里是空的
    else next.push(
      `场景里改公共本体的 ${n} 条已拆成公共本体变更，写进了${coreLabel}的草稿：要在${coreLabel}的「待处理」里处理和发布（不在场景的待处理里），把这个链接原样给用户：[去公共本体的待处理](${core.pending})。` +
        "能发布公共本体的是工作空间所有者和公共本体的管理者；用户不能发布时，请他转给他们。",
    );
  }
  // 场景保存时改到公共本体的条目没随场景保存（稳定性 S3）
  if (extra.heldCore) next.push(heldCoreNote(extra.heldCore));
  // 中文名换成了英文名：之后引用写新名字
  if (extra.renamed) next.push(extra.renamed + "。");
  // 服务端按结构改对的写法（补进 uses、标题换成名字、去掉对不上的维度……）：之后引用照着写（fix/build-from-pack）
  if (extra.notes?.length) next.push(`已自动处理（之后照这个写）：${extra.notes.join("；")}。`);
  const dims = all.filter((i) => i.autoDimensions?.some((d) => !d.off));
  if (dims.length) next.push(`这些指标自动加上了按单个对象拆的维度（${dims.map((i) => `${i.title}：${i.autoDimensions!.filter((d) => !d.off).map((d) => d.title).join("、")}`).join("；")}），用户能按单个对象问（「哪个达人最贵」）。`);
  if (extra.lintErrors.length) next.push(`草稿还有结构问题（发布前要改）：${extra.lintErrors.slice(0, 10).join("；")}`);
  next.push(`用一两句业务话告诉用户改了什么。这张清单卡片就是给用户看的，不要再用 show_card 把这些变更做成「采纳 / 忽略」清单。${allApplied ? "" : "发布要用户确认：检查都过了以后调 publish_ontology，用户在发布确认卡上点「发布」（用户说「发布吧」时也这样做）。"}`);
  return {
    saved: true,
    ontology: { id: d.ontologyId, name: d.ontologyName, layer: d.layer },
    counts: d.counts,
    items: all.map((i) => ({ id: i.id, op: i.op, kind: i.kind, title: line(i), classification: i.classification, ...(i.mustReview ? { mustReview: true } : {}) })),
    ...(extra.autoApplied ? { autoApplied: extra.autoApplied } : {}),
    ...(extra.autoApplyError ? { autoApplyError: `只新增的条目没能自动应用，留在草稿里：${extra.autoApplyError}` } : {}),
    ...(d.split ? { split: { coreId: d.split.coreId, items: d.split.groups.reduce((n, g) => n + g.items.length, 0) } } : {}),
    ...(extra.lintErrors.length ? { lintErrors: extra.lintErrors.slice(0, 20) } : {}),
    next: next.join("\n"),
  };
}

/**
 * 这次调用是谁在确认卡上点的允许（actions 行的 decidedBy）：自动运行、免确认名单放行的不算人确认（返回 null）。
 * 点的人不是运行者时按他自己的权限算。
 */
async function confirmer(t: ToolContext, toolCallId: string | undefined): Promise<Context | null> {
  if (!toolCallId) return null;
  const rows = await repo(Actions).find({ where: { workspaceId: t.ctx.workspaceId, toolCallId }, select: { id: true, runId: true, status: true, decidedBy: true, createdAt: true }, order: { createdAt: "DESC" }, take: 5 });
  const row = rows.find((r) => r.runId === t.runId) ?? rows[0];
  const by = row?.status === "approved" || row?.status === "running" || row?.status === "completed" ? row.decidedBy : null;
  if (!by || by === "auto" || by === "solo") return null;
  if (by === t.ctx.userId) return asUser(t.ctx);
  return authorize(by, t.ctx.workspaceId).then((c) => ({ ...c, trusted: false }), () => null);
}

/** 记为评审通过的条目：卡片上写「评审通过」，计数跟着变 */
function withApproved(groups: OntologyChangesData["groups"], keys: Set<string>, by: string): OntologyChangesData["groups"] {
  if (!keys.size) return groups;
  const at = Date.now();
  return groups.map((g) => ({ ...g, items: g.items.map((i) => (keys.has(changeKey(i)) && i.mustReview ? { ...i, review: { verdict: "approve" as const, by, at } } : i)) }));
}

/** 执行：写进草稿，结果卡是同一张清单 */
async function execChangeSet(t: ToolContext, p: ChangeSetParams, via: "assistant" | "agent", context?: ChordContext, toolCallId?: string) {
  const locale = localeOf(t);
  const pendingRefusal = via === "assistant" ? await pendingScenarioCoreRefusal(t, p as ChangeSetArgs, context) : null;
  // i18n-ignore：给模型看的工具错误
  if (pendingRefusal) throw new Error(pendingRefusal);
  const checked = await withCheckedPreviews(t, p, context);
  const { previewNotes, ...args } = checked;
  let saved: Awaited<ReturnType<typeof saveChangeSet>>;
  try {
    saved = await saveChangeSet(asUser(t.ctx), args as ChangeSetArgs, { by: t.ctx.userId, via, sessionId: t.sessionId }, { locale });
  } catch (e) {
    // 和草稿现在一样、没有要保存的：照常返回（不是错误，也不出卡片），模型接着往下做（fix/build-from-pack）
    if (e instanceof UnchangedChangeSet) return { content: [{ type: "text" as const, text: JSON.stringify({ saved: false, unchanged: true, next: e.message }) }] };
    // i18n-ignore：给模型看的工具错误
    throw via === "agent" && e instanceof Error && !(e instanceof ApiError) ? new Error(agentRefusal(e.message, { canBuild: await kumiCanBuild(t) })) : e;
  }
  // 搭建模式里能发布的人点了允许：这批必须评审的条目直接记为评审通过（确认卡就是评审，§3.3「同一张卡，不叠加」）
  let r = saved;
  const who = via === "assistant" ? await confirmer(t, toolCallId) : null;
  if (who) {
    const keysOf = (gs: OntologyChangesData["groups"]) => new Set(gs.flatMap((g) => g.items).filter((i) => i.mustReview).map(changeKey));
    // 评审记录写明在哪个会话的确认卡上确认的（发布后草稿里的结论清掉，记录还在）
    const from = { sessionId: t.sessionId };
    const own = await approveConfirmedChanges(who, saved.data.ontologyId, keysOf(saved.data.groups), from).catch(() => new Set<string>());
    const core = saved.data.split ? await approveConfirmedChanges(who, saved.data.split.coreId, keysOf(saved.data.split.groups), from).catch(() => new Set<string>()) : new Set<string>();
    if (own.size || core.size) {
      const groups = withApproved(saved.data.groups, own, who.userId);
      const split = saved.data.split ? { ...saved.data.split, groups: withApproved(saved.data.split.groups, core, who.userId) } : undefined;
      const all = [...groups, ...(split?.groups ?? [])].flatMap((g) => g.items);
      r = { ...saved, data: { ...saved.data, groups, ...(split ? { split } : {}), counts: changeCounts(all) } };
    }
  }
  const open = (i: ChangeItem) => i.mustReview && i.review?.verdict !== "approve";
  // 能发布的只有用户自己：不给「发起评审」，请用户在「待处理」里直接通过（走查 9 严重 5）
  const sole = await soleReviewerText(t.ctx, r.data.ontologyId, r.data.ontologyName, r.data.layer, r.data.groups.flatMap((g) => g.items)).catch(() => null);
  const reviewable = !sole && [...r.data.groups, ...(r.data.split?.groups ?? [])].some((g) => g.items.some(open));
  const card = changesCard(r.data, locale, { reviewable });
  markChangesCardShown(t.runId);
  const out = resultForModel(r.data, { ...r, sole });
  if (previewNotes?.length) out.next = `${previewNotes.join("\n")}\n${out.next}`;
  return { content: [{ type: "text" as const, text: JSON.stringify(out) }], details: card };
}

// ── 编译 ──

/** 搭建模式的写入工具（save_ontology / create_scenario / show_ontology_changes）：compileOntologyBuilderTools 里接上 */
export function compileOntologyChangeTools(tc: ToolContext, kit: OntologyToolKit): KumiTool<ToolContext>[] {
  for (const [k, v] of Object.entries(ONTOLOGY_CHANGE_LABELS)) if (k !== "propose_ontology_changes") tc.labels.set(k, v);
  // 提交的内容和草稿现在一样（没有要保存的）：不出确认卡，直接执行（执行时返回「不用再保存」，不是错误；fix/build-from-pack）
  tc.approvalPolicy.set("save_ontology", async (args?: unknown) => !(await unchangedChangeSet(tc, args).catch(() => false)));
  tc.approvalPolicy.set("create_scenario", () => true);
  tc.approvalPolicy.set("show_ontology_changes", () => false);
  kit.markIdempotent(tc, "save_ontology", false);
  kit.markIdempotent(tc, "create_scenario", false);
  kit.markIdempotent(tc, "show_ontology_changes", true);
  kit.markReadOnly(tc, "show_ontology_changes", "local");
  (tc.previews ??= new Map()).set("save_ontology", (args: unknown) => changesPreview(tc, args));
  // 新建场景：标识冲突、不合法、和公共本体的类型同名……在出确认卡之前就退回，让助手先改好（走查 11 一般 2）；没问题时用默认的确认卡
  tc.previews.set("create_scenario", async (args: unknown) => {
    const p = (args ?? {}) as { name?: string; slug?: string; uses?: string[] };
    try {
      await checkScenarioInput(asUser(tc.ctx), { name: String(p.name ?? ""), slug: String(p.slug ?? ""), uses: Array.isArray(p.uses) ? p.uses : [] });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      // i18n-ignore：给模型看的工具错误
      throw new CallRefused(`场景还没建、也没给用户出确认卡：${translate("zh", e.message, e.params)}。按这句改好（标识换一个没用过的，例如加上业务词或 _2），再调 create_scenario；不用再问用户。`);
    }
    return undefined;
  });
  const still = async (t: ToolContext, context: ChordContext) => {
    await kit.check(t, context);
    const now = (await agentCfgOf(t));
    if (!isBuilder(now)) fail(403, "这个对话已经不在本体搭建里：要接着改本体，先重新进入本体搭建");
  };
  return [
    {
      name: "save_ontology",
      label: ONTOLOGY_CHANGE_LABELS.save_ontology,
      description:
        "把变更集写进本体草稿（要用户确认，确认卡是「本体变更清单」：按组列增 / 改 / 删、前后对比、依据与预览数字，标必须评审 / 会自动应用 / 需要所有者同意；用户可以逐条取消、改名称和说明）。" +
        "changes 用 apply_platform_pack 给的，或按 ChangeOp 自己写（type / property / link / metric / constraint …，value 是完整定义）；本体设置写 kind: \"setting\"（name 是 timezone、currency 或 values.<键>，value 是值）。" +
        "每个类型、属性、关系、指标、验证规则都必须有一句营销人员看得懂的业务说明（value.description），缺了会被拒绝。依据写进 evidence（画像、覆盖率、周报列、预览数字）。" +
        "分组规则（kind: groupingRule）的 value 要写 title：营销人员看得懂的名字（例如「双 11 的广告活动」），确认卡和待处理显示它。" +
        "target 是场景时，改到公共本体已有条目的不随场景保存（结果里给出照抄的写法）：只有用户明确要改公共本体时才不传 target 单独提交，会单独出一张「改公共本体（会影响所有场景）」的确认卡。这个工具不发布：检查都过了以后用 publish_ontology 请用户确认发布。" +
        SEGMENT_HINT +
        OWNER_HINT,
      parameters: changeSetParams,
      prepareArguments: prepareChangeSetArgs,
      executionMode: "sequential",
      async execute(id: string, p: ChangeSetParams, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await still(t, context);
        return execChangeSet(t, p, "assistant", context, id);
      },
    } as unknown as KumiTool<ToolContext>,
    {
      name: "create_scenario",
      label: ONTOLOGY_CHANGE_LABELS.create_scenario,
      description:
        "新建一个场景（要用户确认）：引用公共本体已发布的类型，之后用 save_ontology（target = 返回的 id）往里加场景自己的对象、指标。负责人是当前用户。description 写这个场景用来回答什么问题。" +
        "公共本体里已经有别的业务时，新业务第 1 步就先建场景（名字先用选择题请用户确认）：团队维护的类型、指标、基准问题、构建进度都放进场景，不写进公共本体。",
      parameters: scenarioParams,
      executionMode: "sequential",
      async execute(_id: string, p: Static<typeof scenarioParams>, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await still(t, context);
        const a = await createScenario(asUser(t.ctx), { name: p.name, slug: p.slug, description: p.description, uses: p.uses, ...(p.kind === "promo" ? { kind: "promo" as const } : {}) }, localeOf(t));
        // 记下是哪个会话建的：这个会话的进度、基准问题、从文件长出的类型默认写进它（走查 9 阻断 2）
        await writeBuildMeta(t.ctx, a.id, (d) => ({ build: { ...((d.build as Record<string, unknown>) ?? {}), createdInSession: t.sessionId } as OntologyDef["build"] }));
        // 会话目标换成这个场景（页头、之后不带 id 的工具都按它）；场景建好之前记在会话上的进度并进场景草稿（走查 10/14 P0-3）
        const adopted = await adoptScenario(t.ctx, t.sessionId, { id: a.id, name: a.name }, t.runId || undefined).catch((e) => {
          console.warn("[ontology] 会话目标换成新场景失败：" + (e instanceof Error ? e.message : String(e)));
          return null;
        });
        const carried = buildStateOf(adopted?.progress);
        if (carried)
          await writeBuildMeta(t.ctx, a.id, (d) => ({
            build: mergeSessionBuild(d.build as Record<string, unknown> | undefined, { step: carried.step, decisions: carried.decisions, ...(carried.path ? { path: carried.path } : {}) }, { at: Date.now(), sessionId: t.sessionId }).build as OntologyDef["build"],
          }));
        return kit.textResult({
          id: a.id,
          name: a.name,
          slug: p.slug,
          uses: p.uses ?? [],
          links: ontologyLinks({ id: a.id, layer: "scenario" }),
          next:
            "场景建好了（草稿）。这个会话之后的东西都放进它：update_build_progress、save_benchmark_questions、propose_type_from_data 不传 ontology 时默认写进这个场景；save_ontology 的 target 写这个 id。" +
            "从文件长出的类型名会自动带上场景前缀。要用公共本体已发布的类型就写进 uses（save_ontology 的 kind: \"uses\"）。",
        });
      },
    } as unknown as KumiTool<ToolContext>,
    {
      name: "show_ontology_changes",
      label: ONTOLOGY_CHANGE_LABELS.show_ontology_changes,
      description:
        "把本体草稿里待处理的变更（必须评审还没通过的、要所有者同意的、被退回的、检查变化放进草稿的）整理成「本体变更清单」卡片给用户看，另外列出检查变化里要人看的发现（来源报错、字段消失……）。" +
        "用户从「检查变化 · 让助手处理」过来时先调它；要评审时请用户在卡片上点「发起评审」或调 start_review（stepId 用这一步）。被退回的按批注改好后用 save_ontology 重新提交。",
      parameters: showParams,
      executionMode: "sequential",
      async execute(_id: string, p: Static<typeof showParams>, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await still(t, context);
        const locale = localeOf(t);
        const user = asUser(t.ctx);
        const a = await getOntology(user, p.id || "core", { need: "view" });
        const d = ontologyData(a);
        const cov = await consentCoverage(t.ctx.workspaceId);
        const ov = pendingOverview({ published: d.published, draft: d.draft, layer: d.layer, piiConsented: (ty, pr) => cov.covers(a.id, ty, pr) });
        const data: OntologyChangesData = { ontologyId: a.id, ontologyName: a.name, layer: d.layer, target: d.layer === "core" ? "core" : d.slug, groups: groupItems(ov.items), counts: changeCounts(ov.items) };
        const findings = ov.drift.map((x) => noteText(x.text, "zh"));
        const sole = await soleReviewerText(t.ctx, a.id, a.name, d.layer, ov.items).catch(() => null);
        const reviewable = !sole && ov.items.some((i) => i.mustReview && i.review?.verdict !== "approve");
        const out = {
          ontology: { id: a.id, name: a.name },
          counts: data.counts,
          items: ov.items.map((i) => ({ id: i.id, title: `${i.owner ? `${i.owner} · ` : ""}${i.title}`, op: i.op, classification: i.classification, ...(i.mustReview ? { mustReview: true } : {}), ...(i.review ? { review: i.review } : {}) })),
          findings,
          next: !ov.items.length && !findings.length
            ? "没有待处理的变更。"
            : [
                ov.items.length ? (reviewable ? "清单卡片已经给用户看了（不要再用 show_card 做一张「采纳 / 忽略」清单）：必须评审的先问用户要不要请同事评审，要的话请用户点「发起评审」，或你调 start_review（stepId 用这一步）。" : "清单卡片已经给用户看了，不要再用 show_card 重复列一遍。") : "",
                ov.items.some((i) => i.mustReview && i.review?.verdict !== "approve") && sole ? sole : "",
                ov.items.some((i) => i.review?.verdict === "reject") ? "被退回的条目按批注（review.comment）改好，用 save_ontology 重新提交。" : "",
                findings.length ? "findings 是检查变化里要人看的发现：来源报错 / 接口改了的，按 list_sources 的 handoff 交给集成构建修；字段消失的，改对应关系后用 save_ontology 提交。" : "",
              ]
                .filter(Boolean)
                .join("\n"),
        };
        if (ov.items.length) markChangesCardShown(t.runId);
        return { content: [{ type: "text" as const, text: JSON.stringify(out) }], details: changesCard(data, locale, { reviewable }) };
      },
    } as unknown as KumiTool<ToolContext>,
  ];
}

/**
 * 普通 Agent 的 propose_ontology_changes：绑定了本体、运行者是编辑者以上、不是搭建模式（它有 save_ontology）、不是评估运行。
 * 用户纠正口径时（「ROAS 不是这么算的」）起草变更 → 确认卡 → 写进草稿 → 评审 → 人发布。
 */
export async function compileOntologyProposeTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval || !tc.ontology) return [];
  if (tc.ctx.role !== "owner" && tc.ctx.role !== "editor") return [];
  const cfg = (await agentCfgOf(tc));
  if (isBuilder(cfg) || !cfg.ontology?.ids?.length) return [];
  const name = "propose_ontology_changes";
  const canBuild = await kumiCanBuild(tc);
  tc.labels.set(name, ONTOLOGY_CHANGE_LABELS.propose_ontology_changes);
  tc.approvalPolicy.set(name, () => true);
  kit.markIdempotent(tc, name, false);
  (tc.previews ??= new Map()).set(name, async (args: unknown) => {
    const a = (args ?? {}) as ChangeSetArgs;
    const now = (await agentCfgOf(tc));
    const target = await targetOf(tc, now, a.target);
    if (typeof target !== "string") throw new CallRefused(target.refusal);
    return changesPreview(tc, { ...a, target }, "agent");
  });
  return [
    {
      name,
      label: ONTOLOGY_CHANGE_LABELS.propose_ontology_changes,
      description:
        (canBuild
          ? "用户要把纠正存成团队口径、以后全队都按它算时（「把这个口径加进团队本体」「存成团队口径」），你能自己改：先调 start_build（kind: \"ontology\"，改公共本体写 layer: \"core\"），在搭建里用 save_ontology 改（确认卡就是评审）、publish_ontology 请用户在卡上确认发布，不要让用户去别的页面操作，也不要跟用户提「搭建模式」。"
          : "") +
        "口径要以后都按它算：本体里已经有算法对的指标就不新建，把用户说的叫法原样（「ROAS」）加进那个指标的 synonyms（同一族别的口径不要带这个叫法），发布后问答、首页、自动规则都按它算；不要把已有指标的分子换成没有数据的新字段。" +
        "用户纠正口径或定义时（「ROAS 不是这么算的」「这个渠道应该叫……」）用它起草本体变更，不要写进记忆。要用户确认（确认卡是本体变更清单），确认后写进本体草稿；" +
        SEGMENT_HINT +
        OWNER_HINT +
        "口径、身份、划分、动作类的条目必须评审通过、由能发布的人发布后才生效，告诉用户这一点。target 是绑定的本体 id（不传 = 绑定的第一个）。" +
        "每个类型、属性、关系、指标、验证规则都要有一句业务说明（value.description）。",
      parameters: changeSetParams,
      prepareArguments: prepareChangeSetArgs,
      executionMode: "sequential",
      async execute(_id: string, p: ChangeSetParams, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        if (await isEvalSession(t)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
        const now = (await agentCfgOf(t));
        const target = await targetOf(t, now, p.target);
        // i18n-ignore：给模型看的工具错误
        if (typeof target !== "string") throw new Error(agentRefusal(target.refusal, { canBuild: await kumiCanBuild(t) }));
        return execChangeSet(t, { ...p, target }, "agent", context);
      },
    } as unknown as KumiTool<ToolContext>,
  ];
}

/** propose 的目标：必须是这个 Agent 绑定的本体（不传 = 绑定的第一个），运行者能编辑 */
async function targetOf(t: ToolContext, cfg: AgentConfig, raw: string | undefined): Promise<string | { refusal: string }> {
  const ids = cfg.ontology?.ids ?? [];
  if (!ids.length) return { refusal: "这个 Agent 已经不再绑定本体。" };
  let id = raw || ids[0];
  if (id === "core") {
    try {
      id = (await getOntology(asUser(t.ctx), "core")).id;
    } catch {
      return { refusal: "找不到公共本体。" };
    }
  }
  if (!ids.includes(id)) return { refusal: `只能改这个 Agent 绑定的本体（${ids.join("、")}）。` };
  try {
    await getOntology(asUser(t.ctx), id, { need: "edit" });
  } catch (e) {
    if (e instanceof ApiError) return { refusal: `你不能编辑这个本体：${translate("zh", e.message, e.params)}。请有编辑权限的人来改。` };
    throw e;
  }
  return id;
}

