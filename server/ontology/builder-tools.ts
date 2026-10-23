/**
 * 本体搭建（Kumi）的只读分析工具（计划 M2-4，设计 §3.3）：Agent 开了「本体构建」（ontologyCreator）才编译。
 * 全部免确认、幂等、markReadOnly（取样、试算、对账要调平台，记 remote），有步骤名；全部按运行者本人的权限（去掉 trusted），
 * 每次执行再查一遍开关。结果里写明下一步该做什么（next）。
 *
 * - get_ontology：草稿与已发布、计数、结构检查（含缺业务说明）、构建进度、画像、场景引用的公共类型；
 * - list_sources：四个平台的接入情况（M2-2 的平台识别与 checkStandardActions），缺什么写成「交给集成构建」的做法，加上本会话的表格附件；
 * - sample_source：取一页样本 + 画像（画像只有聚合统计，写进草稿 profiles；样本行打码，只在会话里）；
 * - apply_platform_pack：数据包片段 → 变更集（不写入）+ 接通前还缺什么 + 已知陷阱与要问的决定；
 * - read_weekly_report / propose_mapping：读周报（列画像、期间、按受限词表的建议）/ 校验「周报列 → 指标或分组」并核对数字；
 * - score_links：两边各取一页样本，算关联字段的覆盖率与修复写法；
 * - preview_metric：用草稿口径（或还没写进草稿的选项）实时试算；
 * - reconcile_totals：本体合计 vs 平台原生合计（花费 ±1%、订单 ±2%），结果记进草稿 build.reconcile，发布门槛读它；
 * - update_build_progress：写草稿 build（第几步、要人定的决定、按推荐暂定的项），页头显示进度。
 *
 * 集成不造轮子（2026-10-11 裁定）：这里不建集成、不存凭据、不试调。缺平台数据时结果里给出交接做法——
 * load_skill integration-creator，用 save_integration / test_integration 按标准读动作建或补，接通后回来从断点继续。
 * 草稿的 build / profiles 不进定义哈希（shared/ontology/version.ts），写它们不算改定义，不需要确认。
 */
import { type KumiTool, type ChordContext } from "../engine/agent-types.ts";
import { agentCfgOf } from "../engine/agent-cfg.ts";
import { Type, type Static } from "typebox";
import { ApiError, fail, resource, transaction, type Context } from "../store";
import { interpolate, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import type { AgentConfig } from "../../shared/types.ts";
import type { ChangeOp, MeasureDef, MetricDef, OntologyDef } from "../../shared/ontology/types.ts";
import { STANDARD_PLATFORMS, type StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { lintDef } from "../../shared/ontology/lint.ts";
import { mergeFragment } from "../../shared/ontology/merge.ts";
import { noteText, type BuildNote } from "../../shared/ontology/build/profile.ts";
import { scoreLinks } from "../../shared/ontology/build/links-score.ts";
import { buildProgressData, buildStateOf, buildSummary, mergeBuildState, mergeSessionBuild, pendingLine, pendingTitlesOf, progressLine, publishedLine, sessionBuildState, undescribed, LAST_BUILD_STEP, type BuildDecision, type BuildPath, type BuildProgressData } from "../../shared/ontology/build/progress.ts";
import { sessionScenario } from "./build/session-build.ts";
import { ontologyLinks, otherBusinessTypes } from "./build/links.ts";
import { noteBuildStep } from "./build/session-step.ts";
import { reconcileLine, storedReconcileOf, type StoredReconcile } from "../../shared/ontology/build/reconcile-record.ts";
import type { StepNext } from "../../shared/ontology/step-next.ts";
import { getAsset } from "../assets/repo";
import { readAssetFile } from "../engine/assets";
import { listUploads, readUpload } from "../engine/uploads";
import { tableFormatOf } from "../engine/tabular";
import { runOf } from "../engine/run-context";
import { getOntology, lockOntology, ontologyData, publishedOf, coreRow, writeOntology } from "./defs.ts";
import { pendingScenario, pendingScenarioNote, readSessionBuild, setBuildStep, setPendingProgress } from "../engine/build-modes.ts";
import { coreDisplayName } from "../../shared/ontology/core-titles.ts";
import { loadRuntime } from "./runtime.ts";
import type { Period } from "../../shared/ontology/time.ts";
import { PACKS, packOf } from "./packs/index.ts";
import { applyPackFor, PackIntegrationRefused, platformSources } from "./packs/sources.ts";
import { noteCurrencies, rowCurrencies } from "./grounding.ts";
import { sampleSource } from "./build/sample.ts";
import { customSources } from "./build/custom-sources.ts";
import { previewMetric, withOption } from "./build/preview-metric.ts";
import { metricFormula } from "../../shared/ontology/build/choice-check.ts";
import { CROSS_TYPE_REASON } from "./publish.ts";
import { reconcile, type ReconcileSpec } from "./build/reconcile.ts";
import { checkColumnMapping, readWeeklyReport, type PreviewValue } from "./build/weekly-report.ts";
import { compileOntologyCheckTools } from "./checks.ts";
import { compileOntologyChangeTools } from "./change-tools.ts";
import { compileOntologyScratchTools, pendingImportsOf, scratchImportsOf } from "./scratch-tools.ts";
import { completeChange, dimensionsFor, newStructureProblems, shapeProblems, structureRefusalText, type StructureProblem } from "../../shared/ontology/structure-check.ts";
import { lintExpr } from "../../shared/ontology/expr.ts";
import type { ExprCheck } from "../../shared/ontology/validate.ts";
import type { OntologyToolKit } from "./tools.ts";
import type { ToolContext } from "../engine/tools.ts";

export const ONTOLOGY_BUILDER_TOOLS = [
  "get_ontology",
  "list_sources",
  "sample_source",
  "apply_platform_pack",
  "read_weekly_report",
  "propose_mapping",
  "score_links",
  "preview_metric",
  "reconcile_totals",
  "update_build_progress",
] as const;
type BuilderTool = (typeof ONTOLOGY_BUILDER_TOOLS)[number];
/** 服务端步骤名（审批、事件用；会话里的步骤名由前端 conversation/labels.ts 生成） */
export const ONTOLOGY_BUILDER_LABELS: Record<BuilderTool, string> = {
  get_ontology: "查看本体草稿",
  list_sources: "盘点数据来源",
  sample_source: "取样与画像",
  apply_platform_pack: "套用平台数据包",
  read_weekly_report: "读周报",
  propose_mapping: "核对周报的列",
  score_links: "算关联覆盖率",
  preview_metric: "试算指标",
  reconcile_totals: "和平台对账",
  update_build_progress: "记录构建进度",
};
/** 只读的种类：local = 只读数据库；remote = 要调平台 */
const READ_KIND: Record<BuilderTool, "local" | "remote"> = {
  get_ontology: "local",
  list_sources: "local",
  sample_source: "remote",
  apply_platform_pack: "local",
  read_weekly_report: "local",
  propose_mapping: "remote",
  score_links: "remote",
  preview_metric: "remote",
  reconcile_totals: "remote",
  update_build_progress: "local",
};

/** 给模型的单个结果最多多少字节 */
const RESULT_BYTES = 64 * 1024;
/** 草稿里最多留多少份画像（按时间留最新的） */
const PROFILES_MAX = 40;

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (message: string, params?: Params) => interpolate(message, params);
const isBuilder = (cfg: AgentConfig) => cfg.ontologyCreator === true;
const localeOf = (t: ToolContext): Locale => runOf(t.runId)?.locale ?? "zh";
const notes = (xs: BuildNote[], locale: Locale) => xs.map((n) => noteText(n, locale));

/** 把对象里最长的数组从后面截短，直到放得下 */
function fit<T extends Record<string, unknown>>(out: T, key: keyof T & string, note: string): T {
  let text = JSON.stringify(out);
  if (Buffer.byteLength(text) <= RESULT_BYTES) return out;
  const list = [...((out[key] as unknown[]) ?? [])];
  while (list.length > 1 && Buffer.byteLength(text) > RESULT_BYTES) {
    list.splice(Math.max(1, Math.floor(list.length * 0.7)));
    text = JSON.stringify({ ...out, [key]: list });
  }
  return { ...out, [key]: list, truncated: zh(note) };
}

// ---------------------------------------------------------------- 交接给集成构建

const REFERENCE_FILE: Record<StandardPlatform, string> = { meta: "references/meta.md", google_ads: "references/google.md", shopify: "references/shopify.md", ga4: "references/ga4.md", ptengine: "references/ptengine.md" };

/**
 * 「下一步」写成给模型的做法：缺平台数据交给集成构建（同一个对话里 load_skill integration-creator），没连接请用户点链接，
 * 缺设置用 ask_user 问。不另造建集成的流程。
 */
export function handoffText(next: StepNext | undefined): string {
  if (!next) return "";
  switch (next.kind) {
    case "build_integration": {
      const p = next.platform as StandardPlatform | undefined;
      const ref = p && REFERENCE_FILE[p] ? REFERENCE_FILE[p] : "references/";
      return zh(
        "在这个对话里接：load_skill integration-creator，按 {ref} 的「本体标准读动作」建集成（slug 用 {slug}，动作 {actions} 照抄，不改名）→ save_integration（用户确认）→ 把连接链接给用户、等用户连接账号 → test_integration 逐个试调读动作 → 请用户在集成页面点发布。接通后回来调 list_sources 确认，再从当前步骤继续。",
        { ref, slug: next.integration, actions: (next.actions ?? []).join("、") || "—" },
      );
    }
    case "add_actions":
      return zh(
        "在这个对话里补：load_skill integration-creator，先 get_integration（id {id}）读出集成「{name}」，在原定义上补上标准读动作 {actions}（照 references 里「本体标准读动作」抄，原有动作保留，不要另建集成）→ save_integration（用户确认）→ test_integration 试调新动作。补好后回来调 list_sources 确认，再从当前步骤继续。",
        { id: next.integrationId, name: next.name ?? next.integration, actions: next.actions.join("、") },
      );
    case "build_mcp":
      // 走 MCP 的平台（Ptengine）：接平台官方的 MCP 服务，不建系统集成
      return zh(
        "在这个对话里接（只有工作空间所有者能接；不是所有者就如实说明、请所有者来接）：load_skill mcp-creator，按它的 references/{slug}.md 建 MCP 连接（官方地址照抄，授权方式 oauth）→ save_mcp（用户确认）→ 请用户在授权卡上点「去授权」登录一次 → list_mcp_tools → enable_mcp_tools（读工具全开）。接通后回来调 list_sources 确认，再从当前步骤继续。",
        { slug: next.integration },
      );
    case "fix_integration":
      if (next.integrationId.startsWith("mcp_"))
        return zh("MCP 连接「{integration}」上次连接测试没通过或工具清单里没有「{action}」：请所有者在 MCP 连接页对它点「连接测试」刷新工具；还是没有就说明这个账号没开通这项能力。", { integration: next.integration, action: next.action });
      return zh("集成「{integration}」还是草稿或动作调不通：load_skill integration-creator，get_integration（id {id}）看定义、test_integration 试调「{action}」，调通后请用户在集成页面点发布，再回来继续。", {
        integration: next.integration,
        id: next.integrationId,
        action: next.action,
      });
    case "connect":
      if (next.integrationId.startsWith("mcp_")) return zh("把这个 Markdown 链接原样写给用户，请所有者点它去 MCP 连接页授权（登录一次）：[去授权]({url})（不要放进反引号）。授权后再调 list_sources 确认。", { url: next.connectUrl });
      // 站内链接写成 Markdown 链接（会话里渲染成能点的链接；放进反引号就成了不能点的代码）
      return zh("把这个 Markdown 链接原样写给用户，请用户点它连接账号：[去连接账号]({url})（不要放进反引号；凭据只在集成页面填，不在对话里要）。连接后再调 list_sources 确认。", { url: next.connectUrl });
    case "settings":
      return zh("缺本体设置「{setting}」：用 ask_user 问用户（能从平台列出候选时先 sample_source 取出来做成选择题），再用 save_ontology 的设置变更写进本体设置。", { setting: next.setting });
    case "retry":
      return zh("平台这次没响应，稍后再试一次。");
    case "skill_env":
      // 技能脚本的环境变量（run_skill_script 自己写明了做法），本体工具不会给出这一种
      return "";
  }
}

/** 取样等调平台失败时：把原因和交接做法一起写进错误，模型照做 */
/** 上传附件的 id（与语言无关的结构） */
export const isUploadRef = (s: string): boolean => /^up_[a-f0-9]{20}$/.test(String(s ?? "").trim());
// i18n-ignore：给模型看的工具错误
export const UPLOAD_LINKS_HINT = "score_links 只算集成样本之间的覆盖率。上传的表格之间的关系用 propose_type_from_data 的 linkTo：长「多」那边（例如门店活动）时写 linkTo: [\"一那边的类型名\"]（或刚长出的那份文件的附件 id），结果里的 links[].coverage 就是覆盖率，并直接提出关系。不要用 bash 读文件手算";
/** score_links 取样失败：集成不存在（模型可能把上传的表格当成了集成，任何语言的「文件」）时附上「上传的表格用 linkTo」；别的错误返回 null */
export function linkSourceFailure(e: unknown): ApiError | null {
  if (!(e instanceof ApiError) || e.code !== "integration_missing") return null;
  return new ApiError(e.status, `${translate("zh", e.source, e.params)}\n${UPLOAD_LINKS_HINT}`, { code: e.code });
}

function explainFailure(e: unknown, o: { integration?: string; action?: string; platform?: StandardPlatform }): never {
  if (!(e instanceof ApiError)) throw e;
  const code = e.code;
  const message = translate("zh", e.message, e.params);
  let next: StepNext | undefined;
  if (code === "integration_missing" && o.platform) next = { kind: "build_integration", integration: STANDARD_PLATFORMS[o.platform].slug, platform: o.platform, actions: packOf(o.platform).requiredActions };
  else if (code === "integration_missing") next = undefined;
  const how = next ? handoffText(next) : code === "integration_not_connected" ? zh("请用户连接这个集成的账号（list_sources 里有连接链接），连接后再取样。") : code === "action_missing" ? zh("调 list_sources 看缺哪些标准读动作，按里面的 handoff 让集成构建补上。") : code === "missing_setting" ? zh("用 ask_user 问用户这个设置，再用 save_ontology 的设置变更写进本体设置。") : code === "integration_ambiguous" ? zh("不要猜：按 list_sources 的 customIntegrations 里对应的 id 再取样；分不清是哪一个时用 ask_user 请用户选。") : code === "integration_unpublished" ? zh("请用户到集成详情里点「发布」（只有能编辑这个集成的人能发布），发布好了再取样；不要改用别的集成顶替。") : "";
  throw new ApiError(e.status, how ? `${message}\n${how}` : message, { code });
}

// ---------------------------------------------------------------- 草稿与构建元数据

type Loaded = { id: string; name: string; layer: "core" | "scenario"; draft: OntologyDef; settings: Record<string, string>; timezone?: string; currency?: string; draftHash: string; publishedHash: string | null; v: number };

async function loadOntology(ctx: Context, ref: string | undefined, need: "view" | "edit" = "edit"): Promise<Loaded> {
  const a = await getOntology(asUser(ctx), ref || "core", { need });
  const d = ontologyData(a);
  return {
    id: a.id,
    name: a.name,
    layer: d.layer,
    draft: d.draft,
    settings: { ...(d.settings?.values ?? {}) },
    timezone: d.settings?.timezone,
    currency: d.settings?.currency,
    draftHash: d.draftHash,
    publishedHash: d.publishedHash,
    v: d.v,
  };
}

/** 只改草稿的构建元数据（build / profiles）：不进定义哈希，不算改定义，不需要确认；要编辑权限 */
/**
 * 新建场景本体、场景还没建（会话目标是场景、没有 id，这个会话也还没 create_scenario）：返回要建的场景名；否则 null。
 * 这时不带 id 的搭建工具读写的是公共本体：进度不写进公共本体，结果里提示先建场景（走查 10/14 P0-3）。
 */
export async function pendingScenarioOf(t: ToolContext): Promise<{ name: string } | null> {
  const p = pendingScenario(await readSessionBuild(t.ctx.workspaceId, t.sessionId).catch(() => null));
  if (!p) return null;
  return (await sessionScenario(t.ctx, t.sessionId)) ? null : p;
}

export async function writeBuildMeta(ctx: Context, ref: string, patch: (draft: OntologyDef) => Partial<Pick<OntologyDef, "build" | "profiles">>): Promise<OntologyDef> {
  const user = asUser(ctx);
  const id = (await getOntology(user, ref, { need: "edit" })).id;
  return transaction(async () => {
    await lockOntology(user, id);
    const a = await getAsset(user, id, { need: "edit", kinds: ["ontology"] });
    const data = ontologyData(a);
    const draft = { ...data.draft, ...patch(data.draft) };
    await writeOntology(user, a, { draft });
    return draft;
  });
}

// ---------------------------------------------------------------- 对账（工具与检查共用）

/** 数据包的对账项 → reconcile 的写法（Google 的 cost_micros 带 scale） */
function packSpecs(platforms?: StandardPlatform[]): ReconcileSpec[] {
  return PACKS.filter((p) => !platforms || platforms.includes(p.platform)).flatMap((p) =>
    (p.reconcile ?? []).map((r) => ({ measure: r.measure, action: r.action, input: r.input, total: r.scale ? { path: r.total, scale: r.scale } : r.total, tolerance: r.tolerance, platform: p.platform })),
  );
}

/**
 * 公共本体的草稿和平台对账（数据包里写的对账项），结果记进草稿 build.reconcile（发布门槛与检查卡读它）。
 * 调平台：不能在发布事务里调，所以发布时只读记下来的结果。
 */
export async function reconcileOntology(ctx: Context, o: { period?: Period; platforms?: StandardPlatform[]; signal?: AbortSignal } = {}): Promise<StoredReconcile & { notes: string[] }> {
  const user = asUser(ctx);
  const core = await loadOntology(user, "core", "edit");
  const rt = await loadRuntime(user, { ids: [core.id] }, { draft: true });
  const report = await reconcile(user, rt, packSpecs(o.platforms), { period: o.period, signal: o.signal });
  const record: StoredReconcile = {
    at: Date.now(),
    draftHash: core.draftHash,
    period: report.period,
    allWithin: report.allWithin,
    results: report.results.map((r) => ({
      measure: r.measure,
      title: r.title,
      platform: platformLabel(r.platform, r.platform),
      ...(r.comparison ? { ontology: r.comparison.ours ?? undefined, platformTotal: r.comparison.theirs ?? undefined, diffPct: r.comparison.diffPct, within: r.comparison.within, tolerance: r.comparison.tolerance, notes: r.comparison.notes.map((n) => zh(n.message, n.params as Params)) } : {}),
      ...(r.error ? { error: zh(r.error.message, r.error.params as Params) } : {}),
    })),
  };
  await writeBuildMeta(user, "core", (d) => ({ build: { ...((d.build as Record<string, unknown>) ?? {}), reconcile: record } }));
  return { ...record, notes: report.notes.map((n) => zh(n.message, n.params as Params)) };
}

// ---------------------------------------------------------------- 读文件（周报）

const fileParam = Type.String({ description: "周报 / 投放表文件：会话附件的 id（up_ 开头，用户在输入框里上传的；list_sources 的 attachments 里有），或资产库里表格文件的 id" });

async function readReportFile(t: ToolContext, id: string): Promise<{ name: string; mimeType: string; bytes: Uint8Array }> {
  let file: { name: string; mimeType: string; bytes: Uint8Array };
  if (/^up_[a-f0-9]{20}$/.test(id)) {
    const { meta, bytes } = await readUpload(t.ctx, t.sessionId, id);
    file = { name: meta.name, mimeType: meta.mimeType, bytes };
  } else {
    const a = await getAsset(asUser(t.ctx), id, { need: "view", withData: true });
    if (a.kind !== "file") fail(400, "「{name}」不是文件：周报要是 CSV 或 Excel 表格", { name: a.name });
    const { bytes, fileName, mimeType } = await readAssetFile(asUser(t.ctx), a.id);
    file = { name: fileName || a.name, mimeType, bytes };
  }
  if (!tableFormatOf(file)) fail(400, "「{name}」不是表格文件：周报要是 CSV 或 Excel（.xlsx）", { name: file.name });
  return file;
}

// ---------------------------------------------------------------- 参数

const ontologyParam = Type.Optional(Type.String({ description: "本体 id（ontology_…），也可以写本体名字或场景标识；不传 = 公共本体" }));
const sessionOntologyParam = Type.Optional(Type.String({ description: "本体 id（ontology_…），也可以写本体名字或场景标识；不传 = 这个对话建的场景，没有场景就是公共本体" }));
const platformParam = Type.Union(
  (Object.keys(STANDARD_PLATFORMS) as StandardPlatform[]).map((p) => Type.Literal(p)),
  { description: "平台：meta / google_ads / shopify / ga4" },
);
const rangeParam = Type.Object({ from: Type.String({ description: "YYYY-MM-DD" }), to: Type.String({ description: "YYYY-MM-DD" }) });
const periodParam = (d: string) =>
  Type.Union([Type.String({ description: `${d}：today、yesterday、last_7_days、last_30_days、last_month、this_month 等` }), rangeParam], { description: `${d}：预设名，或 { from, to }（YYYY-MM-DD）` });
const getParams = Type.Object({ id: ontologyParam });
const listParams = Type.Object({});
const sampleParams = Type.Object({
  integration: Type.String({ description: "集成的 id 或 slug（list_sources 里 platforms 的 integration 或 customIntegrations 的 id）；也认显示名，但同名的有多个时会报歧义，优先写 id" }),
  action: Type.String({ description: "读动作名（标准读动作，例如 get_insights、list_orders）" }),
  input: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "动作参数；可以用 {{setting.x}}、{{range.from}}、{{range.to}}。不传时按本体草稿里这个来源的参数" })),
  type: Type.Optional(Type.String({ description: "按这个对象类型的来源映射画像（属性名为列）；不传按原始字段画像" })),
  items: Type.Optional(Type.String({ description: "记录数组的位置（JSON Pointer）；不传自动找" })),
  range: Type.Optional(Type.Object({ from: Type.String(), to: Type.String() }, { description: "{{range.from}} / {{range.to}} 的日期（YYYY-MM-DD）；不传按最近 30 天" })),
  ontology: ontologyParam,
});
const packParams = Type.Object({
  platform: platformParam,
  integration: Type.Optional(Type.String({ description: "用哪个集成：id、标识（slug）或显示名都认（复制来的集成标识可能不是标准的 meta-ads，照 list_sources 给的写）；不传按 list_sources 选的那个。对不上时：这个平台只有一个集成就用它，有多个会列出候选让你选" })),
  settings: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "本体设置（例如 meta_account_id）；不传用已有的" })),
});
const reportParams = Type.Object({ file: fileParam, sheet: Type.Optional(Type.String({ description: "Excel 的工作表名（不传是第一个）" })), ontology: ontologyParam });
const mappingParams = Type.Object({
  file: fileParam,
  sheet: Type.Optional(Type.String()),
  columns: Type.Array(
    Type.Object({
      column: Type.String({ description: "周报的列名（原样）" }),
      candidate: Type.String({ description: "对到的指标名或分组方式（只能从 read_weekly_report 给的 vocabulary 里选）" }),
      reason: Type.Optional(Type.String({ maxLength: 300 })),
      confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: "你对这一列的真实把握（0–1）；不给、或给 0 / 0.5 / 1 这类缺省值时按没把握处理，要用户确认" })),
    }),
    { minItems: 1, maxItems: 60 },
  ),
  period: Type.Optional(periodParam("核对数字用的期间（不传按周报覆盖的日期）")),
  ontology: ontologyParam,
});
const sideParam = (what: string) =>
  Type.Object({
    integration: Type.String({ description: `${what}的集成（id 或 slug）` }),
    action: Type.String({ description: "读动作名" }),
    input: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    items: Type.Optional(Type.String()),
    path: Type.String({ description: "关联字段在一条记录里的位置（JSON Pointer，例如 /lastVisit/utmParameters/campaign、/id）" }),
    title: Type.Optional(Type.String({ description: "给人看的名字，例如「订单」「Meta 的广告活动」" })),
  });
const linksParams = Type.Object({
  a: sideParam("A 边（例如订单）"),
  b: sideParam("B 边（例如广告活动）"),
  field: Type.Optional(Type.String({ description: "关联字段给人看的名字，例如「广告活动编号」" })),
  platform: Type.Optional(platformParam),
  normalize: Type.Optional(
    Type.Object({
      lower: Type.Optional(Type.Boolean()),
      stripPrefix: Type.Optional(Type.Array(Type.String())),
      digitsOnly: Type.Optional(Type.Boolean()),
      urlParam: Type.Optional(Type.String({ description: "值是网址时取这个查询参数（utm_campaign / utm_id）" })),
    }),
  ),
  ontology: ontologyParam,
});
const previewParams = Type.Object({
  metric: Type.Union([Type.String({ description: "指标名" }), Type.Record(Type.String(), Type.Unknown(), { description: "还没写进草稿的指标定义（选择题的一个选项），同名覆盖" })]),
  measures: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), { maxItems: 10, description: "选项要用的度量（同名覆盖）" })),
  period: periodParam("期间"),
  groupBy: Type.Optional(Type.Array(Type.String(), { maxItems: 3 })),
  filters: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  ontology: sessionOntologyParam,
});
const reconcileParams = Type.Object({
  period: Type.Optional(periodParam("期间，默认最近 7 天（平台回补窗口外更稳）")),
  platforms: Type.Optional(Type.Array(platformParam, { maxItems: 4 })),
});
const progressParams = Type.Object({
  step: Type.Integer({ minimum: 0, maximum: LAST_BUILD_STEP, description: "现在在第几步。按模板：0 复用公共本体 · 1 定范围 · 2 盘点 · 3 取样 · 4 套模板 · 5 关系 · 6 口径 · 7 划分 · 8 基准问题 · 9 校验 · 10 评审；从零搭建（path: scratch）：1 定范围 · 2 数据从哪来 · 3 长出类型 · 4 找关系 · 5 定指标 · 6 基准问题 · 7 检查与发布" }),
  path: Type.Optional(Type.Union([Type.Literal("template"), Type.Literal("scratch")], { description: "哪条路：template 按模板（默认）/ scratch 从零搭建。第 1 步时一定写上；换路时进度清零，不沿用上一条路的决定" })),
  name: Type.Optional(Type.String({ maxLength: 60, description: "这次搭建的业务名（定了范围后写，例如「DTC 投放」「双 11 复盘」）：页头、会话名和会话列表「搭建 · X」显示它。不要写「公共本体」这种泛称" })),
  decisions: Type.Optional(
    Type.Array(
      Type.Object({
        id: Type.String({ maxLength: 80, description: "决定项 id（例如 revenue_basis）" }),
        title: Type.String({ maxLength: 200, description: "业务话写的题目，例如「收入按哪种口径算」" }),
        choice: Type.Optional(Type.String({ maxLength: 200, description: "用户选的（还没问就不填）" })),
        recommended: Type.Optional(Type.String({ maxLength: 200, description: "推荐项" })),
        pending: Type.Optional(Type.Boolean({ description: "用户选了「先按推荐，之后再看」（ask_user 结果里的 pendingNote 列出的题）" })),
      }),
      { maxItems: 60, description: "这一批的决定项（按 id 覆盖或追加；没问到的也列上，页头写「已决定 N / 约 M」）" },
    ),
  ),
  ontology: sessionOntologyParam,
});

// ---------------------------------------------------------------- 试算的临时定义

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * preview_metric 的临时定义（还没写进草稿的选项）：metric 可以是名字或定义；定义里的 measure / numerator / denominator 可以直接写度量定义（提出来、没名字的起名），
 * 缺的默认值补上（时区、币种按本体设置，维度 []，粒度、口径、格式给默认），再跑和 save_ontology 同一套结构检查，问题带改法。
 */
export function tempDefinitions(o: Pick<Loaded, "draft" | "layer" | "timezone" | "currency">, metric: unknown, measures: unknown[]): { metric: string | MetricDef; measures: MeasureDef[]; problems: StructureProblem[] } {
  const ms: Obj[] = measures.filter(isObj).map((x) => ({ ...x }));
  if (typeof metric === "string") return { metric, measures: ms as unknown as MeasureDef[], problems: [] };
  const m: Obj = isObj(metric) ? { ...metric } : {};
  if (typeof m.name !== "string" || !m.name) m.name = "preview_option";
  for (const f of ["measure", "numerator", "denominator"] as const)
    if (isObj(m[f])) {
      const inner = { ...(m[f] as Obj) };
      if (typeof inner.name !== "string" || !inner.name) inner.name = `${String(m.name)}_${f}`;
      ms.push(inner);
      m[f] = inner.name;
    }
  if (m.type === undefined) m.type = m.numerator ? "ratio" : m.measure ? "simple" : "derived";
  // 没写维度：按度量所在类型能用的维度都给上（试算时按什么拆都行，真实模型走查 9：临时定义没写维度，带 groupBy 就被退回）
  if (m.dimensions === undefined) {
    const baseName = String(m.measure ?? m.numerator ?? "");
    const on = ms.find((x) => x.name === baseName)?.on ?? o.draft.measures.find((x) => x.name === baseName)?.on;
    const scope = { layer: o.layer, slug: o.layer === "core" ? "core" : "", core: null };
    m.dimensions = typeof on === "string" ? dimensionsFor(o.draft, scope, on).filter((d) => d !== "date") : [];
  }
  for (const [k, v] of Object.entries({ title: String(m.name), description: "", dimensions: [], perspective: "ours", format: "number" })) if (m[k] === undefined) m[k] = v;
  const cctx = { draft: o.draft, timezone: o.timezone ?? "UTC", currency: o.currency };
  const done = (kind: "metric" | "measure", v: Obj) => completeChange({ id: "", op: "add", kind, name: String(v.name), value: v } as ChangeOp, cctx).change.value as Obj;
  const metricDef = done("metric", m) as unknown as MetricDef;
  const measureDefs = ms.map((x) => done("measure", x)) as unknown as MeasureDef[];
  const after = withOption(o.draft, metricDef, measureDefs);
  const scope = { layer: o.layer, slug: o.layer === "core" ? "core" : "", core: null };
  const problems = [...shapeProblems(o.draft, after), ...(o.layer === "core" ? newStructureProblems(o.draft, after, { ...scope, checkExpr: lintExpr as unknown as ExprCheck }) : [])];
  // ratio 要同时有分子和分母，simple 要有度量（场景里不跑整套结构检查，这两条单独查；走查 9：ratio 漏写 denominator）
  const what = `指标「${String(m.name)}」`;
  // i18n-ignore：给模型看的工具错误
  if (m.type === "ratio" && (!m.numerator || !m.denominator) && !problems.some((x) => x.what.startsWith(what)))
    problems.push({ what, problem: `ratio 缺 ${!m.numerator ? "numerator（分子）" : "denominator（分母）"}`, fix: "ratio 指标同时写 numerator 和 denominator：都可以写度量名，或直接写度量定义 { on, agg, property, title }" });
  // i18n-ignore：给模型看的工具错误
  if (m.type === "simple" && !m.measure && !problems.some((x) => x.what.startsWith(what))) problems.push({ what, problem: "simple 缺 measure", fix: "simple 指标写 measure：度量名，或直接写度量定义 { on, agg, property, title }" });
  return { metric: metricDef, measures: measureDefs, problems };
}

/**
 * 试算被退回时附一份按模型自己的内容改好的写法（真实模型走查 9：ratio 漏写 denominator，A、B 各退一次）：
 * ratio 缺分母就补一个「同一类型的条数」占位，提醒换成真正的分母；simple 缺 measure 同理。
 */
export function previewExample(o: Pick<Loaded, "draft">, metric: unknown, period: unknown): string {
  const m: Obj = isObj(metric) ? { ...metric } : { name: String(metric) };
  const ref = (v: unknown) => (isObj(v) ? v : typeof v === "string" ? (o.draft.measures.find((x) => x.name === v) as unknown as Obj | undefined) ?? { name: v } : undefined);
  const num = ref(m.numerator ?? m.measure);
  const on = (num?.on as string | undefined) ?? o.draft.measures[0]?.on ?? "<类型名>";
  const placeholder = { on, agg: "count", title: "条数（换成真正的分母）" };
  const type = m.type ?? (m.numerator || m.denominator ? "ratio" : "simple");
  const fixed: Obj =
    type === "ratio"
      ? { name: m.name ?? "preview_option", title: m.title ?? m.name, type: "ratio", numerator: m.numerator ?? placeholder, denominator: m.denominator ?? placeholder }
      : { name: m.name ?? "preview_option", title: m.title ?? m.name, type: "simple", measure: m.measure ?? placeholder };
  // i18n-ignore：给模型看的写法示例
  return `正确写法（按你的内容改的；ratio 要同时写 numerator 和 denominator，度量可以直接写定义 { on, agg, property, filter, title }）：${JSON.stringify({ metric: fixed, period: period ?? "last_month" })}`;
}

/** 按不了的维度：给出能用的维度与按单个对象拆的写法（类型名本身不能当这个类型自己的维度，用它的名字属性） */
function groupByHelp(o: Pick<Loaded, "draft" | "layer">, metric: string | MetricDef, measures: MeasureDef[], groupBy: string[] | undefined): string {
  const def = withOption(o.draft, metric, measures);
  const m = def.metrics.find((x) => "name" in x && x.name === (typeof metric === "string" ? metric : metric.name)) as MetricDef | undefined;
  const on = def.measures.find((x) => x.name === (m?.measure ?? m?.numerator))?.on;
  const t = on ? def.types.find((x) => x.name === on) : undefined;
  const scope = { layer: o.layer, slug: o.layer === "core" ? "core" : "", core: null };
  const dims = on ? dimensionsFor(def, scope, on) : [];
  const own = (groupBy ?? []).filter((g) => g === on);
  // i18n-ignore：给模型看的工具错误
  return [
    own.length && t ? `「${on}」是度量所在的类型本身，不能当它自己的维度：要按每一个「${t.title}」拆，写它的名字属性，例如 "groupBy": ["${t.titleProperty}"]。` : "",
    dims.length ? `这个指标能按：${dims.slice(0, 30).join("、")}（关系那头的类型写类型名，例如按单个达人拆写 "influencer"）。` : "",
  ]
    .filter(Boolean)
    .join("");
}

/** 试算用到的团队维护类型里，从文件长出、还没导入的（数据不在 Kumi 里，算出来的数不含它们） */
function pendingScratchTypes(o: Pick<Loaded, "draft">, metric: string | MetricDef, measures: MeasureDef[]): string[] {
  const def = withOption(o.draft, metric, measures);
  const m = def.metrics.find((x) => "name" in x && x.name === (typeof metric === "string" ? metric : metric.name)) as MetricDef | undefined;
  if (!m) return [];
  const ons = new Set([m.measure, m.numerator, m.denominator].map((n) => def.measures.find((x) => x.name === n)?.on).filter((x): x is string => !!x));
  return scratchImportsOf(o.draft.build)
    .filter((x) => !x.importedAt && ons.has(x.type))
    .map((x) => x.title);
}

// ---------------------------------------------------------------- 编译

/** 本体搭建（Kumi）的工具（Agent 开了 ontologyCreator 才编译；评估运行不编译）。包括 M2-6 的 run_ontology_checks / save_benchmark_questions */
export async function compileOntologyBuilderTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval) return [];
  const cfg = (await agentCfgOf(tc));
  if (!isBuilder(cfg)) return [];
  for (const name of ONTOLOGY_BUILDER_TOOLS) {
    tc.labels.set(name, ONTOLOGY_BUILDER_LABELS[name]);
    tc.approvalPolicy.set(name, () => false);
    kit.markIdempotent(tc, name, true);
    kit.markReadOnly(tc, name, READ_KIND[name]);
  }
  const still = async (t: ToolContext, context: ChordContext) => {
    await kit.check(t, context);
    const now = (await agentCfgOf(t));
    if (!isBuilder(now)) fail(403, "这个对话已经不在本体搭建里：要接着改本体，先重新进入本体搭建");
  };
  const tool = <P extends Parameters<typeof Type.Object>[0]>(name: BuilderTool, description: string, parameters: ReturnType<typeof Type.Object<P>>, run: (p: any, t: ToolContext, context: ChordContext) => Promise<unknown>): KumiTool<ToolContext> =>
    ({
      name,
      label: ONTOLOGY_BUILDER_LABELS[name],
      description,
      parameters,
      executionMode: "sequential",
      async execute(_id: string, p: unknown, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await still(t, context);
        return kit.textResult(await run(p, t, context));
      },
    }) as never;

  const tools: KumiTool<ToolContext>[] = [
    tool(
      "get_ontology",
      "读本体草稿（不传 id = 公共本体）：定义、计数、结构检查（errors / warnings，含「缺业务说明」）、构建进度、已有的画像；场景另带引用得到的公共类型。" +
        "每一步开始前、改完定义后都先读一遍。needsDescription 不为空时，先给这些条目写好业务说明（save_ontology），再往下走。",
      getParams,
      async (p: Static<typeof getParams>, t) => {
        const locale = localeOf(t);
        const o = await loadOntology(t.ctx, p.id, "view");
        const { build, profiles, reviewed: _r, ...definition } = o.draft;
        const issues = lintDef(o.draft);
        const missing = undescribed(o.draft);
        // 进度按会话存：读这个会话自己的那份（没有就用最近一次的）
        const state = sessionBuildState(build, t.sessionId);
        // 已发布、这个会话还没搭过它：别的会话留下的步数（「第 8 步 · 基准问题」）不是现在的状态，说「已发布 vN，可以在它基础上继续完善」（走查 10/14 第 16 条）
        const ownState = !!(build as { sessions?: Record<string, unknown> } | undefined)?.sessions?.[t.sessionId];
        const published = o.v > 0 && !ownState;
        // 这个会话建的场景；公共本体里已经有别的业务（团队维护的类型不是这个会话长出来的）时，新业务要先建场景（走查 9 阻断 2）
        const scenario = await sessionScenario(t.ctx, t.sessionId);
        // 新建场景本体、场景还没建：读到的是公共本体，提示先建场景（走查 10/14 P0-3）
        const pending = o.layer === "core" && !scenario ? await pendingScenarioOf(t) : null;
        const others = o.layer === "core" && !scenario ? otherBusinessTypes(o.draft, t.sessionId) : [];
        const rec = storedReconcileOf(build);
        // M2-11：从文件长出、已经发布、还没导入的类型——用原来的文件接着导入
        const pendingImports = await pendingImportsOf(o.id, build);
        let coreTypes: { name: string; title: string }[] | undefined;
        if (o.layer === "scenario") {
          const row = await coreRow(t.ctx);
          const pub = row && !row.deletedAt ? await publishedOf(row.id) : null;
          coreTypes = (pub?.types ?? []).map((x) => ({ name: x.name, title: x.title }));
        }
        const out = {
          id: o.id,
          name: o.name,
          // 对用户说的名字：公共本体写「公共本体」，场景写场景名；core、id 只写进工具参数
          title: o.layer === "core" ? coreDisplayName(o.name, locale) : o.name,
          layer: o.layer,
          // 新建场景本体、场景还没建：放在最前面（公共本体大、结果被截断时也读得到）
          ...(pending ? { buildingScenario: { name: pending.name, note: pendingScenarioNote(pending.name) } } : {}),
          publishedVersion: o.v,
          unpublishedChanges: o.draftHash !== o.publishedHash,
          counts: { types: definition.types.length, links: definition.links.length, metrics: definition.metrics.length, measures: definition.measures.length, constraints: definition.constraints.length, actions: definition.actions.length },
          settings: { values: o.settings, timezone: o.timezone ?? null, currency: o.currency ?? null },
          errors: issues.filter((i) => i.severity === "error").map((i) => ({ code: i.code, path: i.path, text: zh(i.message, i.params) })),
          warnings: issues.filter((i) => i.severity === "warn").map((i) => ({ code: i.code, path: i.path, text: zh(i.message, i.params) })),
          needsDescription: missing.slice(0, 60),
          // progress 放最前面：页头按界面语言渲染它（结果太长被截断时也读得到开头）
          ...(state && published
            ? { build: { published: true, line: publishedLine(o.v, locale), decisions: state.decisions } }
            : state
              ? { build: { progress: buildProgressData(state), line: progressLine(state, locale), ...buildSummary(state, locale), decisions: state.decisions, ...(pendingLine(state, locale) ? { pendingLine: pendingLine(state, locale) } : {}) } }
              : published
                ? { build: { published: true, line: publishedLine(o.v, locale) } }
                : {}),
          ...(rec ? { reconcile: { line: reconcileLine(rec, locale), ...rec } } : {}),
          profiles: Object.entries(profiles ?? {}).map(([k, v]) => ({ source: k, rows: (v as { rows?: number }).rows, at: (v as { at?: number }).at })),
          ...(coreTypes ? { coreTypes } : {}),
          ...(pendingImports.length ? { pendingImports } : {}),
          ...(scenario && scenario.id !== o.id ? { sessionScenario: scenario } : {}),
          ...(others.length ? { otherBusiness: others.map((x) => x.title) } : {}),
          links: ontologyLinks(o),
          definition,
          next: pending
            ? pendingScenarioNote(pending.name)
            : others.length
            ? zh(
                "公共本体里已经有别的业务（{types}）。新业务不要写进公共本体：第 1 步先用选择题请用户确认场景名（例如「门店活动」），再 create_scenario；之后团队维护的类型（propose_type_from_data 的 ontology）、指标（save_ontology 的 target）、基准问题、构建进度都写进这个场景。来自集成的类型才放公共本体。",
                { types: others.slice(0, 8).map((x) => `「${x.title}」`).join("、") },
              )
            : scenario && scenario.id !== o.id
              ? zh("这个会话在搭场景「{name}」（id {id}）：读它用 get_ontology { id }，团队维护的类型、指标、基准问题、进度都写进它。", { name: scenario.name, id: scenario.id })
              : pendingImports.length
            ? zh("{types} 已经发布、还没导入数据：用 pendingImports 的 importArgs 调 preview_import，再 import_objects（文件就是用户之前上传的那份，不用重新上传）。", { types: pendingImports.map((x) => `「${x.title}」`).join("、") })
            : missing.length
            ? zh("还有 {n} 个条目没有业务说明（needsDescription）：先给它们各写一句营销人员看得懂的话，用 save_ontology 写进草稿，再继续。", { n: missing.length })
            : published
              ? zh("「{name}」已发布 v{v}：在它基础上继续完善（问用户想补什么），不要从头搭、不要把它说成「建到第几步」。", { name: o.layer === "core" ? coreDisplayName(o.name, "zh") : o.name, v: o.v })
            : state
              ? zh("从第 {step} 步继续（{line}）。", { step: state.step, line: progressLine(state, "zh") })
              : zh("还没开始构建：先 update_build_progress 记第 1 步（新建场景从第 0 步），再按 ontology-builder 的流程走。"),
        };
        return fit(out as unknown as Record<string, unknown>, "needsDescription", "说明清单太长已截断：先补前面这些");
      },
    ),
    tool(
      "list_sources",
      "第 2 步盘点：四个平台（Meta 广告、Google Ads、Shopify、GA4）各有没有接入、连没连接、缺哪些标准读动作和本体设置；工作空间里已发布的自定义集成（customIntegrations：你看得到的、四个平台以外的，带读动作，可以直接 sample_source 取样）；以及本会话里用户上传的表格附件。" +
        "每个平台的 problems 按处理顺序列出，handoff 写了怎么在这个对话里补上（缺集成 / 缺动作 → load_skill integration-creator；没连接 → 给用户连接链接；缺设置 → ask_user）。",
      listParams,
      async (_p, t) => {
        const locale = localeOf(t);
        const list = await platformSources(asUser(t.ctx), { locale });
        const ups = (await listUploads(t.ctx, t.sessionId).catch(() => [])).filter((u) => !u.pending && tableFormatOf(u));
        const platforms = list.map((s) => ({
          platform: s.platform,
          label: s.label,
          ready: s.ready,
          integration: s.integration ? { id: s.integration.id, name: s.integration.name, slug: s.integration.slug, published: s.integration.ready, connected: s.integration.connected, missingActions: s.integration.missing } : null,
          requiredActions: s.requiredActions,
          settings: s.settings,
          problems: s.problems.map((x) => ({ code: x.code, text: translate(locale, x.message, x.params), ...(x.next ? { next: x.next, handoff: handoffText(x.next) } : {}) })),
        }));
        const missing = platforms.filter((x) => !x.ready);
        // 四个平台以外、已发布的自定义集成（走查 2026-10-15 P2-3：以前不列，取样报「还没有集成」）
        const customIntegrations = await customSources(asUser(t.ctx));
        return {
          platforms,
          customIntegrations,
          attachments: ups.map((u) => ({ id: u.id, name: u.name })),
          ...(customIntegrations.length ? { customNote: zh("用户要用的数据在自定义集成里时，直接用 sample_source { integration: id, action: 读动作名 } 取样；它们不需要四个平台的标准读动作和本体设置。") } : {}),
          next: missing.length
            ? zh("还没就绪的平台：{list}。用户要用到的平台按 handoff 在这个对话里接通（一次一个），不用跳页面；暂时不用的可以先跳过，先用已就绪的平台往下走。", { list: missing.map((x) => x.label).join("、") })
            : zh("四个平台都已就绪：进入第 3 步，用 sample_source 给每个平台的关键读动作各取一页。"),
        };
      },
    ),
    tool(
      "sample_source",
      "第 3 步取样与画像：用运行者的凭据调一次读动作（1 页），返回打码后的样本行（只在对话里看，不要整段贴给用户）和画像（类型、空值率、不同值个数、格式）。" +
        "画像（只有统计数字）写进草稿，之后的检查会用。给 type 时按这个对象类型的来源映射画像。",
      sampleParams,
      async (p: Static<typeof sampleParams>, t, context) => {
        const locale = localeOf(t);
        const o = await loadOntology(t.ctx, p.ontology, "edit");
        const ty = p.type ? o.draft.types.find((x) => x.name === p.type) : undefined;
        if (p.type && !ty) fail(400, "草稿里没有对象类型「{type}」", { type: p.type });
        const src = ty?.sources?.find((s) => s.integration === p.integration || s.id === p.integration);
        let r;
        try {
          r = await sampleSource(asUser(t.ctx), {
            integration: src?.integration ?? p.integration,
            action: p.action,
            input: p.input ?? (src?.action === p.action ? src.input : undefined),
            items: p.items ?? (src?.action === p.action ? src.items : undefined),
            ...(src ? { map: src.map, properties: ty!.properties } : {}),
            setting: o.settings,
            timezone: o.timezone,
            ...(p.range ? { range: p.range } : {}),
            signal: context.abortSignal,
            publishedOnly: true,
          });
        } catch (e) {
          explainFailure(e, { integration: p.integration, action: p.action });
        }
        const profile = r!.profile;
        await writeBuildMeta(t.ctx, o.id, (d) => {
          const all = { ...(d.profiles ?? {}), [profile.source]: profile as unknown as Record<string, unknown> };
          const keep = Object.entries(all)
            .sort((a, b) => Number((b[1] as { at?: number }).at ?? 0) - Number((a[1] as { at?: number }).at ?? 0))
            .slice(0, PROFILES_MAX);
          return { profiles: Object.fromEntries(keep) };
        });
        const fields = Object.entries(profile.fields).map(([name, f]) => ({
          field: name,
          kind: f.kind,
          nullRate: f.nullRate,
          distinct: f.distinct,
          unique: f.unique,
          ...(Object.keys(f.formats ?? {}).length ? { formats: f.formats } : {}),
          ...(f.numeric ? { numeric: { min: f.numeric.min, max: f.numeric.max } } : {}),
          ...(f.dates ? { dates: { from: f.dates.from, to: f.dates.to } } : {}),
          ...(f.pii ? { personal: true } : {}),
          ...(f.notes?.length ? { notes: notes(f.notes, locale) } : {}),
        }));
        // 样本里的币种（演示主线缺陷 6：账户是 USD，核对样本时写成了 ¥）：结果里写明，运行保护按它核对回答里的金额写法
        const currencies = rowCurrencies(r!.rows);
        noteCurrencies(t.runId, currencies);
        return fit(
          {
            integration: r!.integration,
            action: r!.action,
            count: r!.count,
            items: r!.items,
            ...(currencies.length ? { currency: currencies.length === 1 ? currencies[0] : currencies } : {}),
            profileSaved: profile.source,
            fields,
            rows: r!.rows.slice(0, 10),
            next:
              zh("画像已存进草稿。看 fields 里的空值率和格式：和数据包的预期不一样的（字段缺失、类型不对）记下来，套模板（apply_platform_pack）后在说明里写清；样本行不要原样贴给用户。") +
              (currencies.length ? zh("金额按 currency（{currency}）写，不要按界面语言写成别的币种符号。", { currency: currencies.join(" / ") }) : "") +
              // 账户列表是空的（Meta 系统用户 token 常见，演示主线缺陷 8）：不要卡住，请用户填账户编号
              (r!.count === 0 && /ad_?accounts|list_accounts|customers?$/i.test(r!.action)
                ? zh("这次列出的账户是空的（用系统用户 token 连接时常见，不是没有账户）：用 ask_user 请用户直接填账户编号（字段名写设置键，例如 meta_account_id，type: string，说明里写「act_ 开头，在 Meta 商务管理平台的广告账户设置里能看到」），拿到后用 save_ontology 写进公共本体的设置（target 不传，kind: setting，name: values.meta_account_id），再用这个账户取样。")
                : ""),
          },
          "rows",
          "样本太长已截断",
        );
      },
    ),
    tool(
      "apply_platform_pack",
      "第 4 步套模板：按平台数据包给出要加进公共本体草稿的类型、属性、关系、指标（变更集，不写入），以及接通前还缺什么（problems + handoff）、这个平台的已知陷阱（pitfalls，向用户解释时用）和第 6 步要问的决定项（decisions）。" +
        "确认无误后用 save_ontology 提交 changes（要用户确认）。",
      packParams,
      async (p: Static<typeof packParams>, t) => {
        const locale = localeOf(t);
        const core = await loadOntology(t.ctx, "core", "edit");
        // 新建场景本体：数据包照样进公共本体（来自集成的类型只能在公共本体），提交后要建场景，口径、指标、基准问题写进场景
        const pendingScn = await pendingScenarioOf(t);
        const settings = { ...core.settings, ...(p.settings ?? {}) };
        const r = await applyPackFor(asUser(t.ctx), p.platform, { settings, integrationId: p.integration, locale, timezone: core.timezone, currency: core.currency }).catch((e) => {
          if (e instanceof PackIntegrationRefused) throw new ApiError(400, e.message);
          throw e;
        });
        const changes = mergeFragment(core.draft, r.fragment);
        const pack = packOf(p.platform);
        const added = (kind: string) => changes.filter((c) => c.kind === kind && c.op === "add").map((c) => c.name);
        return fit(
          {
            platform: p.platform,
            integration: r.integration ? { id: r.integration.id, name: r.integration.name, slug: r.integration.slug, connected: r.integration.connected } : null,
            ...(r.integrationNote ? { integrationNote: r.integrationNote } : {}),
            summary: { types: added("type"), properties: added("property").length, links: added("link"), metrics: added("metric"), measures: added("measure").length, total: changes.length },
            settings: r.settings,
            problems: r.problems.map((x) => ({ code: x.code, text: translate(locale, x.message, x.params), ...(x.next ? { next: x.next, handoff: handoffText(x.next) } : {}) })),
            pitfalls: pack.pitfalls.map((x) => ({ id: x.id, text: translate(locale, x.text) })),
            decisions: pack.decisions,
            // 集成里没有的可选标准读动作（例如 Shopify 的商品与库存）：不挡套用，补上后再套一次就有
            // get_product_inventory 只让按商品问库存更快（一次调用直接读），不影响带哪些类型：补上就生效，不用再套
            ...(r.optionalMissing.length
              ? {
                  optionalMissing: r.optionalMissing,
                  optionalNote: [
                    r.optionalMissing.some((x) => x !== "get_product_inventory")
                      ? zh("集成里没有 {actions}，这次没带用到它们的类型（例如商品与库存）。要的话用 integration-creator 给这个集成补上这几个标准读动作，再套一次数据包。", { actions: r.optionalMissing.filter((x) => x !== "get_product_inventory").join("、") })
                      : "",
                    r.optionalMissing.includes("get_product_inventory")
                      ? zh("集成里没有 get_product_inventory（按商品直接读库存）：按商品问库存会多一次调用（先查商品编号再查款式）。用 integration-creator 给这个集成补上就生效，不用再套数据包。")
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" "),
                }
              : {}),
            changes,
            next:
              (r.problems.length
              ? zh("先按 problems 的 handoff 把数据接通（变更集照样可以先提交：接通后就能用）。然后用 save_ontology 提交 changes（target 不传 = 公共本体），并把 settings 里还没写进本体设置的项一起写进公共本体的设置（数据包的类型在公共本体，设置也在公共本体）。")
              : zh("用 save_ontology 提交 changes（target core）；向用户用一两句业务话说明加了哪些东西（summary），陷阱（pitfalls）在第 6 步出题时用上。")) +
              (pendingScn ? zh("数据包里的平台类型放公共本体；") + pendingScenarioNote(pendingScn.name) : ""),
          },
          "changes",
          "变更集太长已截断：分平台、分批提交",
        );
      },
    ),
    tool(
      "read_weekly_report",
      "读用户上传的周报 / 投放表：每列的类型、空值、合计行、覆盖的日期，以及按本体的受限词表（指标 + 分组方式）给每列的候选（vocabulary、suggestion）。之后用 propose_mapping 提出「列 → 指标或分组」并核对数字。",
      reportParams,
      async (p: Static<typeof reportParams>, t) => {
        const locale = localeOf(t);
        const o = await loadOntology(t.ctx, p.ontology, "view");
        const file = await readReportFile(t, p.file);
        const r = readWeeklyReport(file, { sheet: p.sheet, def: o.draft, samples: 3 });
        return fit(
          {
            file: { name: file.name, rows: r.table.rows.length, columns: r.table.columns, ...(r.table.sheet ? { sheet: r.table.sheet } : {}) },
            period: r.period ?? null,
            columns: r.profile.columns.map((c) => ({ column: c.column, kind: c.kind, nullRate: c.nullRate, distinct: c.distinct, ...(c.unit ? { unit: c.unit } : {}), ...(c.samples ? { samples: c.samples } : {}), ...(c.pii ? { personal: true } : {}) })),
            totalRows: r.profile.totalRows,
            vocabulary: (r.vocabulary ?? []).map((v) => ({ id: v.id, title: translate(locale, v.title), kind: v.kind })),
            suggestion: (r.suggestion?.columns ?? []).map((s) => ({ column: s.column, candidates: (s.candidates ?? []).slice(0, 3).map((c) => ({ id: c.id, title: translate(locale, c.title), score: c.score })) })),
            notes: notes(r.notes, locale),
            next: zh("按 vocabulary 给每一列选一个候选（选不出的不填），调 propose_mapping 核对；数字对不上的列在第 6 步口径题里用上（例如周报的收入和哪种口径一致）。"),
          },
          "columns",
          "列太多已截断",
        );
      },
    ),
    tool(
      "propose_mapping",
      "核对你提出的「周报列 → 指标或分组」：候选必须在受限词表里、类型合得上；指标列再用草稿口径试算同一期间，和周报的数比（±1%）。" +
        "返回每列的结论与「周报 N 列中 M 列对上」，给用户看、给第 6 步选择题当依据。",
      mappingParams,
      async (p: Static<typeof mappingParams>, t, context) => {
        const locale = localeOf(t);
        const o = await loadOntology(t.ctx, p.ontology, "view");
        const file = await readReportFile(t, p.file);
        const r = readWeeklyReport(file, { sheet: p.sheet, def: o.draft });
        const vocabulary = r.vocabulary ?? [];
        const period = p.period ?? (r.period ? { from: r.period.from, to: r.period.to } : null);
        const previews: PreviewValue[] = [];
        const metricIds = new Set(vocabulary.filter((v) => v.kind === "metric").map((v) => v.id));
        if (period)
          for (const c of p.columns) {
            if (!metricIds.has(c.candidate) || previews.some((x) => x.candidate === c.candidate)) continue;
            try {
              const pv = await previewMetric(asUser(t.ctx), { ontology: o.id, metric: c.candidate, period: period as never, locale, signal: context.abortSignal });
              previews.push({ candidate: c.candidate, value: pv.result?.total?.value ?? null });
            } catch {
              previews.push({ candidate: c.candidate, value: null });
            }
          }
        const chk = checkColumnMapping(r, p.columns, { vocabulary, previews, ...(r.suggestion?.mapping ? { suggested: r.suggestion.mapping } : {}) });
        const toConfirm = chk.checks.filter((c) => c.status === "needs_review").map((c) => c.column);
        return {
          line: toConfirm.length
            ? zh("周报 {columns} 列中 {matched} 列对上，{verified} 列数字核对一致，{review} 列要你确认", { columns: chk.columns, matched: chk.matched, verified: chk.verified, review: toConfirm.length })
            : zh("周报 {columns} 列中 {matched} 列对上，{verified} 列数字核对一致", { columns: chk.columns, matched: chk.matched, verified: chk.verified }),
          matched: chk.matched,
          verified: chk.verified,
          columns: chk.columns,
          checks: chk.checks.map((c) => ({ column: c.column, candidate: c.candidate, status: c.status, ...(c.consistency ? { consistency: c.consistency } : {}), notes: notes(c.notes, locale) })),
          notes: notes(chk.notes, locale),
          ...(toConfirm.length ? { toConfirm } : {}),
          next: zh(
            "把结果用一句话告诉用户（line）。status 是 mismatch 的列：差异多半来自口径（含税、退款、时区），在第 6 步出选择题，选项用 preview_metric 算出各口径的数，周报的数和哪个一致就推荐哪个。" +
              "status 是 needs_review 的列（toConfirm）：你的判断没有佐证（没给置信度或是缺省值，没有数字核对，列名也对不上词表），不要当作已对上、不要拿它当口径题的推荐依据；" +
              "单独出一题请用户确认这一列对的是什么（选项里带「都不是」），能试算的先用 preview_metric 算出数字再问。置信度要按真实把握给（0–1），不要统一填 1 或 0.5。",
          ),
        };
      },
    ),
    tool(
      "score_links",
      "第 5 步关系覆盖率：两边各取一页样本，按关联字段对上，算「带值的比例」「其中能对上的比例」、写法是否一致、对不上的高频值；覆盖率低于 50% 时给可以直接粘贴的修复写法（只建议，不代改平台设置）。",
      linksParams,
      async (p: Static<typeof linksParams>, t, context) => {
        const locale = localeOf(t);
        const o = await loadOntology(t.ctx, p.ontology, "view");
        // 表格之间的关系不用它：propose_type_from_data 的 linkTo 直接算（走查 9：模型写 integration: "file" 报「还没有集成 file」，最后用 bash 手算）。
        // 只认结构：上传附件的 id（up_…）直接退回；别的名字（「file」「파일」……）照集成去查，查不到（integration_missing）时同样附上这句说明，不按词认（WP12 #116）
        for (const s of [p.a, p.b]) if (isUploadRef(s.integration)) throw new ApiError(400, UPLOAD_LINKS_HINT);
        const side = async (s: Static<typeof linksParams>["a"]) => {
          try {
            const r = await sampleSource(asUser(t.ctx), { integration: s.integration, action: s.action, input: s.input, items: s.items, setting: o.settings, timezone: o.timezone, signal: context.abortSignal });
            return r.rows.map((row) => ({ v: (row as Record<string, unknown>)[s.path] ?? null }));
          } catch (e) {
            throw linkSourceFailure(e) ?? explainFailure(e, { integration: s.integration, action: s.action });
          }
        };
        const a = await side(p.a);
        const b = await side(p.b);
        const sc = scoreLinks(a, "v", b, "v", { normalize: { ...(p.normalize ?? {}) }, platform: p.platform, titles: { a: p.a.title ?? "A", b: p.b.title ?? "B", field: p.field ?? p.a.path } });
        return {
          rows: sc.rows,
          presence: sc.presence,
          coverage: sc.coverage,
          overall: sc.overall,
          formatConsistency: sc.formatConsistency,
          unmatchedTop: sc.unmatchedTop,
          notes: notes(sc.notes, locale),
          fixes: sc.fixes.map((f) => ({ platform: f.platform, where: noteText(f.where, locale), paste: f.paste })),
          next:
            sc.overall < 0.5
              ? zh("覆盖率低：把原因（notes）和可以粘贴的写法（fixes）告诉用户，由用户在平台上改；在这条关系的说明里写清「对不上的归到未归因」。这是一页样本的估计，提醒用户。")
              : zh("覆盖率够用：在关系的说明里写一句依据（例如「近 30 天 85% 的订单能对上广告活动」），继续下一条关系。"),
        };
      },
    ),
    tool(
      "preview_metric",
      "试算指标：用草稿口径（或还没写进草稿的选项：metric 传一个指标定义、measures 传它要用的度量；numerator / denominator / measure 里也可以直接写度量定义 { on, agg, property, title }）实时算一个期间的数。选项里的数字一律用它算，不要自己读文件手算。给第 6 步选择题的每个选项算出数字（「（b）不含税不含运费 = ¥1,102,000」）。比率的分母可以在另一个有关系相连的类型上（「订单金额 ÷ 该等级在会员表里的全部人数」：分子 { on: 积分流水, agg: sum }，分母 { on: 会员, agg: count }，groupBy 用两边都有的维度如 member.level）。度量的属性不存在、筛选写不对会报错并给写法；「关联到了 / 没有关联到」另一类对象写 exists(link.关系) / !exists(link.关系)。暂不可算时返回原因，选项照样列出并写明原因，不能标成推荐。",
      previewParams,
      async (p: Static<typeof previewParams>, t, context) => {
        const locale = localeOf(t);
        // 不传 ontology：这个对话建了场景就在场景上试算
        const o = await loadOntology(t.ctx, p.ontology || (await sessionScenario(t.ctx, t.sessionId))?.id, "view");
        // 还没写进草稿的临时定义：指标里直接写的度量提出来，缺的默认值补上，再跑和 save_ontology 同一套结构检查（真实模型走查 8）
        const temp = tempDefinitions(o, p.metric, p.measures ?? []);
        if (temp.problems.length)
          throw new Error(`${structureRefusalText(temp.problems, [], "试算用的临时定义不对，按下面改好再试算（metric 传指标定义，measures 传它要用的度量；也可以在 numerator / denominator / measure 里直接写度量定义）：")}\n${previewExample(o, p.metric, p.period)}`);
        const pending = pendingScratchTypes(o, temp.metric, temp.measures);
        let pv;
        try {
          pv = await previewMetric(asUser(t.ctx), {
            ontology: o.id,
            metric: temp.metric,
            measures: temp.measures,
            period: p.period as never,
            groupBy: p.groupBy,
            filters: p.filters,
            locale,
            signal: context.abortSignal,
          });
        } catch (e) {
          if (e instanceof ApiError && e.code === "bad_group_by") throw new ApiError(e.status, `${translate("zh", e.message, e.params)}。${groupByHelp(o, temp.metric, temp.measures, p.groupBy)}`, { code: e.code });
          throw e;
        }
        const notImported = pending.length
          ? zh("「{types}」的数据还没导入（文件已上传，类型发布后才能导入）：现在算出来的数不含这些数据。先请用户发布、再用 get_ontology 的 pendingImports 导入，然后再试算；不要自己读文件手算，选项里的数字要出自试算。", { types: pending.join("」「") })
          : undefined;
        if (pv.unavailable) {
          // 分子、分母在不同类型上（「按会员人数」写成 流水 ÷ 会员）：能改写成同一类型上的去重计数，就别把选项标成算不出来（真实模型走查 10 严重 3）
          const crossType = pv.unavailable.details?.reason === CROSS_TYPE_REASON;
          return {
            metric: pv.metric,
            unavailable: translate(locale, pv.unavailable.message, pv.unavailable.params as Params),
            ...(notImported ? { notImported } : {}),
            next: crossType
              ? zh("分子和分母在两个类型上，而这两个类型之间没有直接的关系，对不齐。要用另一个类型的数做分母（例如「该等级在会员表里的全部人数」），先在两个类型之间建一条关系（积分流水 → 会员），分组用两边都有的维度（例如 member.level）；只要算有记录的人数，就在分子所在的类型上写按人去重计数的度量（agg: \"count_distinct\"）。这个选项现在算不出来：不能标成推荐，选项里写明「暂时做不到」。")
              : zh("这个选项现在算不出来：选择题里照样列出，写明原因。"),
          };
        }
        const m = pv.result!;
        // 算法（分子、分母各在哪个类型上、怎么汇总、筛选）：保存时和用户所选选项的试算比（真实模型走查 12 N1）
        const formula = metricFormula(withOption(o.draft, temp.metric, temp.measures), temp.metric);
        return fit(
          {
            metric: pv.metric,
            ...(formula ? { formula } : {}),
            period: m.period,
            total: m.total,
            ...(m.totals ? { totals: m.totals } : {}),
            rows: m.rows.slice(0, 50),
            source: m.sourceLabel,
            truncated: m.truncated,
            ...(m.warnings.length ? { warnings: m.warnings.map((w) => translate(locale, w.message, w.params as Params)) } : {}),
            ...(m.sourceErrors?.length ? { sourceErrors: m.sourceErrors.map((x) => ({ source: x.source, text: translate(locale, x.message, x.params as Params), ...(x.next ? { handoff: handoffText(x.next as StepNext) } : {}) })) } : {}),
            ...(notImported ? { notImported } : {}),
            next: m.truncated ? zh("结果只算了前 1,000 条（已截断）：选项里写明「只含前 1,000 条」，或缩短期间再算。") : zh("把数字写进选项说明（带单位和币种），并在推荐理由里写和周报 / 平台后台哪个数一致。"),
          },
          "rows",
          "分组太多已截断",
        );
      },
    ),
    tool(
      "reconcile_totals",
      "第 9 步对账：公共本体草稿算出的合计 vs 平台后台的原生合计（花费 ±1%、订单数 ±2%，按数据包），返回每项的差异、是否在容差内、差异来源提示。结果记进草稿，发布检查与 run_ontology_checks 会用。",
      reconcileParams,
      async (p: Static<typeof reconcileParams>, t, context) => {
        const locale = localeOf(t);
        const r = await reconcileOntology(t.ctx, { period: p.period as Period | undefined, platforms: p.platforms as StandardPlatform[] | undefined, signal: context.abortSignal });
        return {
          line: reconcileLine(r, locale),
          ...r,
          next: r.allWithin
            ? zh("都在容差内：告诉用户对账结果（差多少），继续第 9 步的其他检查（run_ontology_checks）。")
            : zh("有超出容差的项：按 notes 找原因（时区、币种、测试单、退款），回到第 6 步出口径题改正，改完再对一次。公共本体对账没过不能发布。"),
        };
      },
    ),
    tool(
      "update_build_progress",
      "记录构建进度：现在第几步，以及要人定的决定项（题目用业务话；choice = 用户选的；pending = 用户选了「先按推荐，之后再看」）。每步开始时调一次，每批问题答完后再调一次。" +
        "页头按它显示「正在搭建本体 · 第 N/5 步」（结果里的 phase 是归并后的大步），检查卡写「还有 N 项按推荐暂定」。只写草稿的构建进度，不改定义。",
      progressParams,
      async (p: Static<typeof progressParams>, t) => {
        const locale = localeOf(t);
        let line = "";
        let pending: string | null = null;
        let summary: ReturnType<typeof buildSummary> | null = null;
        let progress: BuildProgressData | null = null;
        let pendingTitles: string[] = [];
        // 不传 ontology：这个会话建了场景就记在场景上（不同场景、不同会话的进度互不覆盖，走查 9）
        const target = p.ontology || (await sessionScenario(t.ctx, t.sessionId))?.id || "core";
        // 新建场景本体、场景还没建：进度先记在会话上（create_scenario 后并进场景草稿），不写公共本体、不把会话目标改成公共本体（走查 10/14 P0-3）
        const pendingScn = await pendingScenarioOf(t);
        if (pendingScn) {
          const o = await getOntology(asUser(t.ctx), target).catch(() => null);
          if (!o || ontologyData(o).layer === "core") {
            const sb = await readSessionBuild(t.ctx.workspaceId, t.sessionId);
            const at = Date.now();
            const own = buildStateOf(sb?.pendingProgress);
            const next = mergeBuildState(own, { step: p.step, decisions: p.decisions as BuildDecision[] | undefined, ...(p.path ? { path: p.path as BuildPath } : {}) }, { at, sessionId: t.sessionId });
            noteBuildStep(t.sessionId, next.step);
            const prog = buildProgressData(next);
            await setPendingProgress(t.ctx, t.sessionId, next as unknown as Record<string, unknown>, prog.phase ?? 1, t.runId || undefined, p.name).catch((e) => console.warn("[ontology] 记搭建进度失败：" + (e instanceof Error ? e.message : String(e))));
            const pend = pendingLine(next, locale);
            return {
              progress: prog,
              line: progressLine(next, locale),
              ...buildSummary(next, locale),
              ...(pend ? { pendingLine: pend } : {}),
              next: zh("进度先记在这个对话上（页头会显示），场景建好后并进场景。") + pendingScenarioNote(pendingScn.name),
            };
          }
        }
        await writeBuildMeta(t.ctx, target, (d) => {
          const raw = (d.build as Record<string, unknown> | undefined) ?? {};
          const { build, state: next } = mergeSessionBuild(raw, { step: p.step, decisions: p.decisions as BuildDecision[] | undefined, ...(p.path ? { path: p.path as BuildPath } : {}) }, { at: Date.now(), sessionId: t.sessionId });
          line = progressLine(next, locale);
          pending = pendingLine(next, locale);
          summary = buildSummary(next, locale);
          progress = buildProgressData(next);
          pendingTitles = pendingTitlesOf(next);
          noteBuildStep(t.sessionId, next.step);
          return { build };
        });
        // 页头「正在搭建本体 · 第 N/5 步」：会话在本体搭建模式里时，按归并后的大步更新会话标记（带上在搭的是哪套本体）
        const phase = (progress as BuildProgressData | null)?.phase;
        if (phase) {
          const o = await getOntology(asUser(t.ctx), target).catch(() => null);
          // 名字：模型给的业务名；没给时用本体名（公共本体的默认名「公共本体」不算名字，build-modes buildTargetName 会去掉）
          const buildTarget = o ? { id: o.id, name: p.name?.trim() || o.name, layer: ontologyData(o).layer } : undefined;
          await setBuildStep(t.ctx, t.sessionId, "ontology", phase, t.runId || undefined, buildTarget).catch((e) => console.warn("[ontology] 更新搭建步数失败：" + (e instanceof Error ? e.message : String(e))));
        }
        return {
          ...(progress ? { progress, pendingTitles } : {}),
          line,
          ...(summary ? summary : {}),
          ...(pending ? { pendingLine: pending } : {}),
          next: zh("进度已记下（页头会显示）。按 ontology-builder 的流程做这一步。"),
        };
      },
    ),
  ];
  // M2-6 的检查与基准问题（run_ontology_checks / save_benchmark_questions）也是构建工具
  tools.push(...(await compileOntologyCheckTools(tc, kit)));
  // M2-5 的写入工具：save_ontology（要确认，确认卡是本体变更清单）、create_scenario、show_ontology_changes
  tools.push(...compileOntologyChangeTools(tc, kit));
  // M2-11 没有模板时从零搭建：propose_type_from_data（从文件或集成样本长出类型）
  tools.push(...compileOntologyScratchTools(tc, kit));
  return tools;
}
