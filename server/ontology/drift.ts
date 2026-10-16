/**
 * 检查变化（计划 M2-7；设计 §3.7）：只针对公共本体的来源。手动触发（公共本体页概览「检查变化」）；定时检查在 P1。
 * 对每个来源用运行者的凭据取 1 页样本，和上次检查记下的基线（只有字段路径与值的种类）比：
 *   字段消失 / 改名、类型变化、新字段、单选的新取值、来源报错（400 / 404 → 待处理，交给助手）；
 * 再看对账突变（同一段时间的合计和上次检查相比变了超过 5%）、命名漂移（UTM 来源的不同写法、新活动归不进任何营销活动），
 * 并按已发布的分组规则把新活动归进营销活动。
 * 能自动应用的（只新增）一次发布成一个新版本（autoApply）；其余的修改写进草稿、标待处理，交给本体变更清单评审（M2-5）。
 * 结果记在草稿 build.drift（构建元数据，不进定义哈希，不算未发布的修改）。原始样本只在内存里，不落盘。
 */
import { ApiError, audit, fail, resources, type Context } from "../store";
import { engineMaxResponseBytes } from "../integrations/engine.ts";
import { callSource, mcpSourceIntegrations } from "./mcp-source.ts";
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { sha256Hex } from "../../shared/ontology/hash.ts";
import { getPointer, applyMap } from "../../shared/ontology/map-expr.ts";
import { renderInput } from "../../shared/ontology/template.ts";
import { addDays } from "../../shared/ontology/time.ts";
import { dateInZone } from "../../shared/ontology/expr.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { sourcePlatform, standardAction } from "../../shared/ontology/standard-actions.ts";
import { classifyChange } from "../../shared/ontology/classify.ts";
import { diffDefs } from "../../shared/ontology/diff.ts";
import { ruleEnds, sourceVariants } from "../../shared/ontology/grouping.ts";
import { applyEdits, autoApplyRecordOf, compareSource, driftStateOf, pendingDriftItems, findingText, DRIFT_RECONCILE_THRESHOLD, type DriftEdit, type DriftItem, type DriftReport, type DriftState, type Finding, type ReconcileSnapshot, type SourceBaseline } from "../../shared/ontology/drift.ts";
import type { BuildNote } from "../../shared/ontology/build/profile.ts";
import type { ChangeClass, ObjectTypeDef, OntologyDef, SourceBinding } from "../../shared/ontology/types.ts";
import type { IntegrationConfig, Resource } from "../../shared/types.ts";
import { getOntology, ontologyData } from "./defs.ts";
import { connectUrlOf } from "./live.ts";
import { loadRuntime } from "./runtime.ts";
import { reconcile, type ReconcileSpec } from "./build/reconcile.ts";
import { PACKS } from "./packs/index.ts";
import { autoApply, updateDraft } from "./auto-apply.ts";
import { applyGroupingRules, GROUPING_TEXT } from "./grouping.ts";
import { runUsageSteps, type ProcessOptions } from "./gaps.ts";
import { gapReportOf } from "../../shared/ontology/gaps.ts";

const RANK: Record<ChangeClass, number> = { auto: 0, review: 1, owner: 2 };
const note = (message: string, params?: Params): BuildNote => (params ? { message, params } : { message });
const itemId = (...parts: (string | undefined)[]) => sha256Hex(parts.map((p) => p ?? "").join("\n")).slice(0, 12);

type Sampled = { records: unknown[] } | { error: { status?: number; code: string; text: BuildNote; next?: DriftItem["next"] } };

/** 取一页原始记录（只在内存里用） */
async function samplePage(ctx: Context, integ: Resource<IntegrationConfig> | undefined, s: SourceBinding, setting: Record<string, string>, timezone: string, label: string, typeTitle: string): Promise<Sampled> {
  if (!integ) return { error: { code: "integration_missing", text: note(msg("{platform} 的集成「{slug}」不在了，{type}现在查不到"), { platform: label, slug: s.integration, type: typeTitle }), next: { kind: "assistant" } } };
  if (!integ.data.actions?.some((a) => a.name === s.action)) return { error: { code: "action_missing", text: note(msg("集成「{name}」没有读动作「{action}」了，{type}现在查不到"), { name: integ.name, action: s.action, type: typeTitle }), next: { kind: "assistant" } } };
  const today = dateInZone(Date.now(), timezone);
  const size = standardAction(sourcePlatform(s), s.action)?.page.size?.value ?? s.page?.size?.value;
  let input: Record<string, unknown>;
  try {
    input = renderInput(structuredClone(s.input), { setting, range: { from: addDays(today, -7), to: addDays(today, -1) }, page: size ? { size } : {} });
  } catch {
    return { error: { code: "missing_setting", text: note(msg("{platform} 还缺本体设置，{type}这次没法检查"), { platform: label, type: typeTitle }), next: { kind: "settings" } } };
  }
  let res;
  try {
    res = await callSource(ctx, integ, s.action, input, { maxBytes: engineMaxResponseBytes() });
  } catch (e) {
    if (e instanceof ApiError && e.code === "integration_not_connected") return { error: { code: "not_connected", text: note(msg("你还没连接「{name}」，{type}这次没检查"), { name: integ.name, type: typeTitle }), next: { kind: "connect", connectUrl: connectUrlOf(integ.id) } } };
    if (e instanceof ApiError) return { error: { code: "unreachable", text: note(msg("{platform} 这次连不上（{reason}），{type}没检查，稍后再试"), { platform: label, reason: translate("zh", e.source, e.params as Params), type: typeTitle }) } };
    throw e;
  }
  if (!res.ok) {
    const st = res.status;
    if (st === 400 || st === 404)
      return { error: { status: st, code: "platform_changed", text: note(msg("{platform} 的「{action}」返回 HTTP {status}：平台接口可能改了，{type}现在取不到数，让助手看看"), { platform: label, action: s.action, status: st, type: typeTitle }), next: { kind: "assistant" } } };
    if (st === 401 || st === 403) return { error: { status: st, code: "auth_failed", text: note(msg("{platform} 拒绝了访问（HTTP {status}）：重新连接「{name}」"), { platform: label, status: st, name: integ.name }), next: { kind: "connect", connectUrl: connectUrlOf(integ.id) } } };
    return { error: { status: st, code: "platform_error", text: note(msg("{platform} 这次返回了错误（HTTP {status}），{type}没检查，稍后再试"), { platform: label, status: st, type: typeTitle }) } };
  }
  const raw = getPointer(res.data, s.items);
  return { records: Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [] };
}

/** 一组修改相对已发布的分类（取最严的） */
function classOf(published: OntologyDef, edits: DriftEdit[], pii?: boolean): ChangeClass {
  const changes = diffDefs(published, applyEdits(published, edits));
  let worst: ChangeClass = changes.length ? "auto" : "review";
  for (const c of changes) {
    const k = classifyChange(c, published, "core");
    if (RANK[k] > RANK[worst]) worst = k;
  }
  return pii && worst === "auto" ? "review" : worst;
}

const changeIdsOf = (base: OntologyDef, edits: DriftEdit[]) => diffDefs(base, applyEdits(base, edits)).map((c) => c.id);

function packSpecs(platforms: Set<string>): ReconcileSpec[] {
  return PACKS.filter((p) => platforms.has(p.platform)).flatMap((p) =>
    (p.reconcile ?? []).map((r) => ({ measure: r.measure, action: r.action, input: r.input, total: r.scale ? { path: r.total, scale: r.scale } : r.total, tolerance: r.tolerance, platform: p.platform })),
  );
}

const pctText = (r: number) => `${Math.round(r * 1000) / 10}%`;

export type DriftCheckResult = DriftReport & { pending: number };

/** 检查变化（编辑者以上）。locale：新属性的标题、说明用哪种语言写 */
export async function checkDrift(ctx: Context, o: { locale?: Locale; usage?: ProcessOptions } = {}): Promise<DriftCheckResult> {
  const locale = o.locale ?? "zh";
  const tx = (s: string) => translate(locale, s);
  const a = await getOntology(ctx, "core", { need: "edit" });
  const data = ontologyData(a);
  const published = data.published;
  if (!published || !data.v) fail(400, "公共本体还没发布：发布后才能检查变化", undefined, { code: "unpublished" });
  const pub = published!;
  const state: DriftState = driftStateOf(data.draft?.build);
  const setting = data.settings?.values ?? {};
  const timezone = data.settings?.timezone || "UTC";
  // 走 MCP 的平台（Ptengine）：MCP 连接当成集成（mcp-source.ts）；同一个标识系统集成优先
  const integs = new Map([...(await mcpSourceIntegrations(ctx)), ...((await resources(ctx, "integration")) as Resource<IntegrationConfig>[])].map((r) => [r.data?.slug ?? r.id, r]));

  const items: DriftItem[] = [];
  const baselines: Record<string, SourceBaseline> = { ...(state.baselines ?? {}) };
  type Found = { f: Finding; t: ObjectTypeDef; s: SourceBinding; label: string; cls: ChangeClass | null };
  const found: Found[] = [];
  const platforms = new Set<string>();
  let sources = 0;
  const sourceValues: string[] = [];

  for (const t of pub.types) {
    if (t.origin !== "source" || t.retired) continue;
    for (const s of t.sources ?? []) {
      sources++;
      const platform = sourcePlatform(s);
      platforms.add(platform);
      const label = platformLabel(platform, integs.get(s.integration)?.name ?? s.integration);
      const page = await samplePage(ctx, integs.get(s.integration), s, setting, timezone, label, t.title);
      if ("error" in page) {
        const pending = page.error.code === "platform_changed" || page.error.code === "integration_missing" || page.error.code === "action_missing";
        items.push({ id: itemId("source_error", t.name, s.id, page.error.code), kind: "source_error", status: pending ? "pending" : "info", platform: label, type: t.name, source: s.id, text: page.error.text, ...(page.error.next ? { next: page.error.next } : {}) });
        continue;
      }
      const { findings, baseline } = compareSource({ type: t, source: s, records: page.records, baseline: baselines[s.id] ?? null, platform: label, setting, tx });
      if (baseline) baselines[s.id] = baseline;
      for (const f of findings) found.push({ f, t, s, label, cls: f.edits?.length ? classOf(pub, f.edits, f.pii) : null });
      // 命名漂移：分析工具里的来源写法
      if (platform === "ga4" && "source" in s.map)
        for (const r of page.records) {
          const v = applyMap(r, { source: s.map.source }, { setting }).value.source;
          if (typeof v === "string") sourceValues.push(v);
        }
    }
  }

  // ── 自动应用：只新增的一次发布 ──
  const on = data.settings?.autoApply !== false;
  const autoFound = found.filter((x) => x.cls === "auto");
  let autoApplied: DriftReport["autoApplied"] = null;
  let base = pub;
  if (autoFound.length && on) {
    const edits = autoFound.flatMap((x) => x.f.edits!);
    const changes = diffDefs(pub, applyEdits(pub, edits));
    const notes = new Map<string, BuildNote>();
    // 一条变更对应的句子：取第一个产生它的发现
    for (const x of autoFound) for (const id of changeIdsOf(pub, x.f.edits!)) if (!notes.has(id)) notes.set(id, findingText(x.f, "applied"));
    const r = await autoApply(ctx, a.id, changes, { notes });
    if (r.status === "applied") {
      autoApplied = { v: r.v, count: autoFound.length };
      base = applyEdits(pub, edits);
    }
  }
  for (const x of found) {
    const applied = x.cls === "auto" && !!autoApplied;
    const status = applied ? "applied" : x.f.kind === "no_records" ? "info" : "pending";
    items.push({
      id: itemId(x.f.kind, x.t.name, x.s.id, x.f.prop),
      kind: x.f.kind,
      status,
      ...(x.cls ? { class: x.cls } : {}),
      platform: x.label,
      type: x.t.name,
      source: x.s.id,
      text: findingText(x.f, status, { autoApplyOff: !on && x.cls === "auto" }),
      ...(status === "pending" && x.f.edits?.length ? { changes: changeIdsOf(base, x.f.edits) } : {}),
      ...(status === "pending" ? { next: { kind: "assistant" as const } } : {}),
    });
  }
  // 待评审的修改写进草稿（修改是幂等的；草稿里别的修改不动）
  const pendingEdits = found.filter((x) => x.f.edits?.length && !(x.cls === "auto" && autoApplied)).flatMap((x) => x.f.edits!);

  // ── 分组规则：能明确判定的新活动归进营销活动 ──
  if (pub.groupingRules?.length) {
    try {
      const g = await applyGroupingRules(ctx);
      const ends = ruleEnds(pub, pub.groupingRules[0]);
      const member = ends?.member.title ?? "";
      const target = ends?.target.title ?? "";
      if (g.linked.length) {
        const by = new Map<string, number>();
        for (const l of g.linked) by.set(l.target, (by.get(l.target) ?? 0) + 1);
        const summary = [...by.entries()].map(([k, n]) => `${k} ${n}`).join("、");
        items.push({ id: itemId("grouped", String(Date.now())), kind: "grouped", status: "applied", class: "auto", text: note(GROUPING_TEXT.grouped, { n: g.linked.length, member, target, summary }) });
      }
      for (const c of g.conflicts.slice(0, 20)) items.push({ id: itemId("grouping_conflict", c.member), kind: "grouping_conflict", status: "pending", text: note(GROUPING_TEXT.conflict, { member, name: c.member, targets: c.targets.join("、") }), next: { kind: "grouping" } });
      for (const m of g.missingTargets) items.push({ id: itemId("grouping_target", m.rule), kind: "grouping_conflict", status: "pending", text: note(GROUPING_TEXT.missingTarget, { rule: pub.groupingRules.find((r) => r.name === m.rule)?.title || m.rule, key: m.key }), next: { kind: "grouping" } });
      if (g.unmatched.length) items.push({ id: itemId("ungrouped"), kind: "ungrouped", status: "info", text: note(GROUPING_TEXT.ungrouped, { n: g.unmatched.length, member, target, names: g.unmatched.slice(0, 5).join("、") + (g.unmatched.length > 5 ? "…" : "") }), next: { kind: "grouping" } });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
    }
  }

  // ── 命名漂移：UTM 来源的不同写法 ──
  for (const g of sourceVariants(sourceValues).slice(0, 5))
    items.push({ id: itemId("utm_variants", g.join("|")), kind: "utm_variants", status: "info", platform: "GA4", text: note(msg("GA4 里同一个来源有几种写法：{values}。按来源分组时会分成几行，建议统一 UTM 写法"), { values: g.join("、") }) });

  // ── 对账突变：同一段时间的合计和上次检查相比 ──
  let snapshot: ReconcileSnapshot | undefined = state.reconcile;
  const specs = packSpecs(platforms);
  if (specs.length) {
    try {
      const rt = await loadRuntime(ctx, { ids: [a.id] });
      const prev = state.reconcile;
      const report = await reconcile(ctx, rt, specs, prev ? { period: prev.period } : {});
      const results = report.results.map((r) => ({ key: `${r.measure}:${r.platform}`, title: r.title, platform: r.source, ...(r.comparison?.ours != null ? { ontology: r.comparison.ours } : {}), ...(r.comparison?.theirs != null ? { platformTotal: r.comparison.theirs } : {}) }));
      if (prev)
        for (const r of results) {
          const was = prev.results.find((x) => x.key === r.key);
          if (!was) continue;
          for (const field of ["platformTotal", "ontology"] as const) {
            const a0 = was[field];
            const a1 = r[field];
            if (typeof a0 !== "number" || typeof a1 !== "number" || a0 === 0) continue;
            const change = Math.abs(a1 - a0) / Math.abs(a0);
            if (change > DRIFT_RECONCILE_THRESHOLD) {
              items.push({ id: itemId("reconcile_jump", r.key), kind: "reconcile_jump", status: "pending", platform: r.platform, text: note(msg("{title}（{platform}）{from} 到 {to} 的合计和上次检查相比变了 {pct}（{before} → {after}），定义没改：平台可能改了口径，核对一下"), { title: r.title, platform: r.platform, from: prev.period.from, to: prev.period.to, pct: pctText(change), before: a0, after: a1 }), next: { kind: "assistant" } });
              break;
            }
          }
        }
      // 基准：第一次记下；之后保持同一段时间，过 60 天换一段
      const stale = prev && Date.now() - prev.at > 60 * 86_400_000;
      if (!prev || stale) snapshot = { at: Date.now(), period: report.period, results };
      else snapshot = { ...prev, results: prev.results.map((x) => results.find((y) => y.key === x.key && (y.platformTotal !== undefined || y.ontology !== undefined)) ?? x) };
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
    }
  }

  // 上次待处理、这次没再发现、草稿里还有变更的，接着算待处理
  const carried = (state.report?.items ?? []).filter((i) => i.status === "pending" && i.changes?.length && !items.some((x) => x.id === i.id));

  const report: DriftReport = { at: Date.now(), by: ctx.userId || "system", v: autoApplied?.v ?? data.v, items: [...items, ...carried], autoApplied, sources, ...(!on ? { autoApplyOff: true } : {}) };
  await updateDraft(ctx, a.id, (d) => {
    const next = pendingEdits.length ? applyEdits(d, pendingEdits) : d;
    const build = { ...((d.build as Record<string, unknown>) ?? {}), drift: { report, baselines, ...(snapshot ? { reconcile: snapshot } : {}) } };
    return { ...next, build };
  });
  await audit(ctx, "ontology.drift_check", a.id, { sources, items: report.items.length, autoApplied: autoApplied?.v ?? null, pending: report.items.filter((i) => i.status === "pending").length });
  // 改进建议与从真实提问补基准题（P1 E1）：结果写在 build.gaps，和这次检查合成同一份报告；出错不影响检查变化
  await runUsageSteps(ctx, a.id, Date.now(), o.usage);
  const fresh = ontologyData(await getOntology(ctx, "core"));
  const merged = withGapItems(report, fresh.draft?.build) ?? report;
  return { ...merged, pending: pendingDriftItems({ draft: fresh.draft, published: fresh.published }).length };
}

/** 检查变化的报告并上改进建议的处理结果（P1 E1）：概览「检查变化」的三组一起显示 */
function withGapItems(report: DriftReport | null, build: unknown): DriftReport | null {
  const gaps = gapReportOf(build);
  if (!gaps?.items.length) return report;
  if (!report) return { at: gaps.at, by: "system", v: 0, items: gaps.items, autoApplied: null, sources: 0 };
  return { ...report, items: [...report.items, ...gaps.items.filter((i) => !report.items.some((x) => x.id === i.id))] };
}

/** 最近一次检查的结果与待处理（概览读） */
export async function driftStatus(ctx: Context): Promise<{ report: DriftReport | null; pending: DriftItem[]; autoApply: ReturnType<typeof autoApplyRecordOf> }> {
  const a = await getOntology(ctx, "core");
  const data = ontologyData(a);
  const report = driftStateOf(data.draft?.build).report ?? null;
  return { report: withGapItems(report, data.draft?.build), pending: pendingDriftItems({ draft: data.draft, published: data.published }), autoApply: autoApplyRecordOf(data.draft?.build) };
}
