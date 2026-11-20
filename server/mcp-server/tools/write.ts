// 写工具（kumi:write，设计 §5.4）：全部不直接执行——按调用者身份计划（校验、生成与 Kumi 内部同一张确认卡的预览、服务端判风险），
// 写一行 detached 确认，再按客户端能力走确认通道（confirm.ts）。人在卡片 / 表单 / Kumi 页面上允许后，才以点按钮的人的身份重新计划并执行一次。
// 风险由服务端判定（设计 §7.5、AI-6），不信任调用方声明：平台写（集成动作）、批量、自动化里 writes: true → 高（只能在 Kumi 里确认）；
// 建 / 改只出报告的自动化、只提醒的规则、本体内的动作 → 中；记背景信息 → 低。外部客户端不能建 mode: auto（自动执行）的规则（设计 D8）。
import { fail, ApiError, type Context } from "../../store.ts";
import { repo } from "../../db/data-source.ts";
import { Automations, OntoObjects, Users } from "../../db/entities.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import type { PreviewView } from "../../../shared/cards/types.ts";
import type { AutomationCardData } from "../../../shared/automations.ts";
import type { RuleDraft, RuleThen, RuleWhen } from "../../../shared/ontology/rules.ts";
import { CONTEXT_SOURCE_PROP, isContextType } from "../../../shared/ontology/context.ts";
import { listAssets } from "../../assets/repo.ts";
import { atLeast } from "../../assets/acl.ts";
import { loadRuntime, type OntologyRuntime } from "../../ontology/runtime.ts";
import { getOntology } from "../../ontology/defs.ts";
import { findEntry } from "../../ontology/kumi-scope.ts";
import { fence, result, table } from "../format.ts";
import { loadCatalog } from "../ontology.ts";
import { takeWrite } from "../rate.ts";
import { confirmChannel, createConfirmation, registerWriteKind, resumeConfirmation, writerCtx, WRITE_OUTPUT_SCHEMA, type PlannedWrite, type Risk, type WriteKind } from "../confirm.ts";

export { WRITE_OUTPUT_SCHEMA };
import type { McpTool, ToolCall } from "../types.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
/** 给人看的时间：工作空间时区、按语言的写法（带时区缩写）；结构化结果里仍是毫秒时间戳 */
async function localTime(workspaceId: string, at: number, lang: Locale): Promise<string> {
  const { workspaceTimezone } = await import("../../workspace-timezone.ts");
  const tz = await workspaceTimezone(workspaceId).catch(() => "UTC");
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : "en-US", { timeZone: tz, year: "numeric", month: "short", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(at));
}
const T = (lang: Locale, s: string, p?: Record<string, string | number>) => translate(lang, s, p);
const zh = (e: unknown) => (e instanceof ApiError ? translate("zh", e.source, e.params) : e instanceof Error ? e.message : String(e));

/** 写工具的注解（设计 2026-10-25-m §3）：只新增、只在 Kumi 里的（记背景、建规则）不算破坏性；会覆盖原设置、会改平台或发到外部的算 */
const write = (destructive: boolean, openWorld: boolean): McpTool["annotations"] => ({ readOnlyHint: false, destructiveHint: destructive, idempotentHint: false, openWorldHint: openWorld });

/** 写工具的共同流程：限流 → 计划 → 写确认 → 选通道；带 requestState 重发时接着处理同一个确认 */
function writeTool(def: Omit<McpTool, "run" | "scope" | "outputSchema"> & { kind: WriteKind }): McpTool {
  registerWriteKind(def.kind);
  return {
    ...def,
    scope: "kumi:write",
    outputSchema: WRITE_OUTPUT_SCHEMA,
    async run(c: ToolCall) {
      if (c.state?.k === "confirm") return resumeConfirmation(c, c.state);
      const over = await takeWrite(c.ctx.mcp!.grantId);
      if (over) fail(429, "这个连接每小时最多提交 {n} 个写操作，请稍后再试", { n: over.limit }, { code: "mcp_rate_limited" });
      const planned = await def.kind.plan(writerCtx(c.ctx), c.args, c.lang);
      const { actionId } = await createConfirmation(c, def.name, planned);
      return confirmChannel(c, def.name, actionId, planned);
    },
  };
}

const runner = async (id: string) => {
  const u = await repo(Users).findOne({ where: { id }, select: { id: true, name: true, email: true } });
  return u?.name || u?.email || "";
};

// ---------------------------------------------------------------- 自动化（按时间）

const scheduleSchema = {
  type: "object",
  properties: {
    freq: { type: "string", enum: ["daily", "weekly", "monthly"] },
    days: { type: "array", items: { type: "integer", minimum: 1, maximum: 31 }, maxItems: 31, description: "weekly: 1 = Monday … 7 = Sunday; monthly: 1–31. Omit for daily" },
    time: { type: "string", description: "HH:mm in the workspace timezone; use 09:00 if the user gave no time" },
  },
  required: ["freq", "time"],
  additionalProperties: false,
};
type AutoArgs = { title?: string; instruction?: string; schedule?: unknown; deliver?: string[]; saveToLibrary?: boolean; writes?: boolean; endsOn?: string | null; automation?: string; status?: "active" | "paused" };
const draftOf = (a: AutoArgs) => ({
  title: String(a.title ?? ""),
  instruction: String(a.instruction ?? ""),
  schedule: a.schedule as never,
  recipients: a.deliver,
  saveToLibrary: a.saveToLibrary === true,
  writes: a.writes === true,
  endsAt: a.endsOn ?? null,
});

async function automationCard(ctx: Context, op: "create" | "update", d: ReturnType<typeof draftOf>, changed?: string[], before?: { createdBy: string }): Promise<{ preview: PreviewView; summary: string; writes: boolean; title: string }> {
  const { checkDraft, runAsChangeOf, recordOf } = await import("../../automations/service.ts");
  const c = await checkDraft(ctx, d);
  const data: AutomationCardData = {
    op,
    title: c.title,
    instruction: c.instruction,
    schedule: c.schedule,
    timezone: c.timezone,
    next: c.next,
    recipients: c.recipientNames.map((r) => ({ ...r, me: r.id === ctx.userId })),
    saveToLibrary: c.saveToLibrary,
    writes: c.writes,
    endsAt: c.endsAt,
    ...(changed ? { changed } : {}),
  };
  if (before && before.createdBy !== ctx.userId) {
    const row = await repo(Automations).findOne({ where: { createdBy: before.createdBy, workspaceId: ctx.workspaceId } });
    const runAs = row ? await runAsChangeOf(ctx, recordOf(row), c) : null;
    data.runAs = { fromName: runAs?.fromName ?? (await runner(before.createdBy)), switches: !!runAs };
  }
  const summary = `${op === "create" ? "新建自动化" : "修改自动化"}「${c.title}」：${c.instruction.slice(0, 120)}`;
  return { preview: { component: "automation", data: data as unknown as Record<string, unknown>, impact: [], editable: [], schema: { type: "object" }, fields: {}, warnings: [] }, summary, writes: c.writes, title: c.title };
}

/** 名字或 id → 自己能编辑的自动化 */
async function automationTarget(ctx: Context, ref: string): Promise<{ id: string; name: string }> {
  const list = (await listAssets(asUser(ctx), { kinds: ["automation"] })).filter((a) => atLeast(a.permission, "edit"));
  const r = String(ref ?? "").trim();
  const hit = list.find((a) => a.id === r) ?? list.find((a) => a.name === r) ?? (list.filter((a) => a.name.includes(r)).length === 1 ? list.find((a) => a.name.includes(r)) : undefined);
  if (!hit) fail(404, "找不到你能改的自动化「{name}」：先用 kumi_list_automations 看有哪些", { name: r.slice(0, 80) });
  return { id: hit!.id, name: hit!.name };
}

const createAutomationKind: WriteKind = {
  tool: "kumi_create_automation",
  async plan(ctx, raw, lang) {
    const a = raw as AutoArgs;
    const card = await automationCard(ctx, "create", draftOf(a));
    return { label: T(lang, msg("新建自动化「{title}」"), { title: card.title }), args: raw, preview: card.preview, risk: card.writes ? "high" : "medium", summary: T(lang, msg("新建自动化「{title}」，按时运行：{what}"), { title: card.title, what: String(a.instruction ?? "").slice(0, 120) }) };
  },
  async execute(ctx, raw, lang) {
    const { createAutomation } = await import("../../automations/service.ts");
    const r = await createAutomation(ctx, draftOf(raw as AutoArgs), { via: "tool" });
    return { status: "done", message: T(lang, msg("已建好自动化「{title}」，下次运行：{next}"), { title: String((raw as AutoArgs).title ?? ""), next: r.nextRunAt ? await localTime(ctx.workspaceId, Number(r.nextRunAt), lang) : "—" }), data: { id: r.id, status: r.status, nextRunAt: r.nextRunAt } };
  },
};

const updateAutomationKind: WriteKind = {
  tool: "kumi_update_automation",
  async plan(ctx, raw, lang) {
    const a = raw as AutoArgs;
    const t = await automationTarget(ctx, String(a.automation ?? ""));
    const { recordOf } = await import("../../automations/service.ts");
    const row = await repo(Automations).findOne({ where: { id: t.id, workspaceId: ctx.workspaceId } });
    if (!row) fail(404, "找不到你能改的自动化「{name}」：先用 kumi_list_automations 看有哪些", { name: t.name });
    const rec = recordOf(row!);
    const changed = ["title", "instruction", "schedule", "deliver", "saveToLibrary", "writes", "endsOn", "status"].filter((k) => (a as Record<string, unknown>)[k] !== undefined);
    if (!changed.length) fail(400, "没有要改的内容");
    const card = await automationCard(ctx, "update", { title: a.title ?? t.name, instruction: a.instruction ?? rec.instruction, schedule: (a.schedule ?? rec.schedule) as never, recipients: a.deliver ?? rec.recipients, saveToLibrary: a.saveToLibrary ?? rec.saveToLibrary, writes: a.writes ?? rec.writes, endsAt: (a.endsOn === undefined ? rec.endsAt : a.endsOn) as never }, changed, rec);
    const statusNote = a.status === "paused" ? T(lang, msg("（暂停）")) : a.status === "active" ? T(lang, msg("（恢复运行）")) : "";
    return { label: T(lang, msg("修改自动化「{title}」"), { title: t.name }), args: raw, preview: card.preview, risk: card.writes ? "high" : "medium", summary: T(lang, msg("修改自动化「{title}」{status}"), { title: t.name, status: statusNote }) };
  },
  async execute(ctx, raw, lang) {
    const a = raw as AutoArgs;
    const t = await automationTarget(ctx, String(a.automation ?? ""));
    const { updateAutomation, setAutomationStatus } = await import("../../automations/service.ts");
    let r = await updateAutomation(ctx, t.id, {
      ...(a.title !== undefined ? { title: a.title } : {}),
      ...(a.instruction !== undefined ? { instruction: a.instruction } : {}),
      ...(a.schedule !== undefined ? { schedule: a.schedule as never } : {}),
      ...(a.deliver !== undefined ? { recipients: a.deliver } : {}),
      ...(a.saveToLibrary !== undefined ? { saveToLibrary: a.saveToLibrary } : {}),
      ...(a.writes !== undefined ? { writes: a.writes } : {}),
      ...(a.endsOn !== undefined ? { endsAt: a.endsOn } : {}),
    });
    if (a.status && a.status !== r.status) r = await setAutomationStatus(ctx, t.id, a.status);
    return { status: "done", message: T(lang, msg("已改好自动化「{title}」"), { title: t.name }), data: { id: r.id, status: r.status, nextRunAt: r.nextRunAt } };
  },
};

const autoProps = {
  title: { type: "string", maxLength: 120, description: "Short name, e.g. \"Monday ad review\"" },
  instruction: { type: "string", maxLength: 4000, description: "The complete task Kumi runs each time: which numbers, which definition, which time range, what to output. Not \"remind me\"." },
  schedule: scheduleSchema,
  deliver: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: 50, description: "Who receives the result: member names or emails, \"me\" = the user. Default: only the user" },
  saveToLibrary: { type: "boolean", description: "Also save each result in Kumi's library" },
  writes: { type: "boolean", description: "true only if the task changes platform settings (pause ads, budgets); such runs still ask before each change" },
  endsOn: { type: ["string", "null"], description: "Last day (YYYY-MM-DD, workspace timezone); omit = no end" },
};

const createAutomationTool = writeTool({
  name: "kumi_create_automation",
  annotations: write(true, true),
  title: "Schedule a recurring Kumi task",
  description:
    "Create a scheduled automation (\"every Monday at 10:00 send me last week's ad review\"). Only creates a confirmation request—it is NOT created until the user confirms. " +
    "For condition alerts (\"tell me when ROAS < 1\") use kumi_create_rule instead.",
  inputSchema: { type: "object", properties: autoProps, required: ["title", "instruction", "schedule"], additionalProperties: false },
  kind: createAutomationKind,
});

const updateAutomationTool = writeTool({
  name: "kumi_update_automation",
  annotations: write(true, true),
  title: "Change, pause or resume an automation",
  description: "Change a scheduled automation (title, task, time, recipients…) or pause / resume it. Pass only the fields to change. Only creates a confirmation request—nothing changes until the user confirms.",
  inputSchema: { type: "object", properties: { automation: { type: "string", maxLength: 200, description: "Automation id or name (from kumi_list_automations)" }, status: { type: "string", enum: ["active", "paused"] }, ...autoProps }, required: ["automation"], additionalProperties: false },
  kind: updateAutomationKind,
});

// ---------------------------------------------------------------- 自动规则（按条件）

type RuleArgs = { ontology?: string; when?: RuleWhen; then?: RuleThen[]; title?: string; check?: string; id?: string; status?: "active" | "paused" };

/** 外部建的规则：响应规范化；不许自动执行 */
function normalizeThen(raw: unknown, kumiId: string): RuleThen[] {
  const out: RuleThen[] = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    if (!x || typeof x !== "object") continue;
    if ("action" in x && (x as { mode?: string }).mode === "auto") fail(403, "外部 AI 客户端不能建自动执行的规则：动作只能「准备好等人确认」（mode: prepare），要自动执行请在 Kumi 里设置", undefined, { code: "rule_auto_forbidden" });
    if ("notify" in x && Array.isArray((x as { notify: unknown[] }).notify)) out.push({ notify: [...new Set((x as { notify: unknown[] }).notify.map((n) => (n === "me" || n === "self" ? "creator" : String(n))))] });
    else if ("ask" in x || "agent" in x) out.push({ agent: kumiId, ask: String((x as { ask?: unknown }).ask ?? "").trim().slice(0, 500) || "看看原因，给出建议" });
    else if ("action" in x) out.push({ action: String((x as { action: unknown }).action), mode: "prepare", ...((x as { params?: Record<string, unknown> }).params ? { params: (x as { params?: Record<string, unknown> }).params } : {}) });
  }
  if (!out.some((x) => "notify" in x)) out.unshift({ notify: ["creator"] });
  return out;
}

async function ruleOntology(ctx: Context, ref: string | undefined): Promise<string> {
  const cat = await loadCatalog(ctx);
  if (!cat.rt) fail(404, "这个工作空间还没有你能查看的已发布本体：先在 Kumi 里搭建并发布本体（或请有权限的人分享给你）", undefined, { code: "ontology_unavailable" });
  const e = ref ? findEntry(cat.entries, ref) : (cat.entries.find((x) => x.layer === "core") ?? cat.entries[0]);
  if (!e) fail(400, "没有本体「{name}」。可以用的有：{list}；先用 kumi_describe_ontology 看目录", { name: String(ref).slice(0, 80), list: cat.entries.map((x) => `${x.title}（${x.slug}）`).slice(0, 12).join("、") }, { code: "unknown_ontology" });
  return e!.id;
}

async function rulePlan(ctx: Context, a: RuleArgs, lang: Locale, op: "create" | "update"): Promise<PlannedWrite> {
  const rules = await import("../../ontology/rules.ts");
  const { rulePreview } = await import("../../ontology/rule-preview.ts");
  const { ruleConditionText, ruleSentence } = await import("../../../shared/ontology/rules.ts");
  const { unitOf } = await import("../../ontology/runtime.ts");
  // 先拦自动执行（设计 D8）：不论本体在不在、规则合不合法
  if (a.then !== undefined) normalizeThen(a.then, "");
  const existing = op === "update" ? await rules.getRule(ctx, String(a.id ?? "")) : null;
  const ontologyId = existing ? existing.ontologyId : await ruleOntology(ctx, a.ontology);
  const kumiId = ctx.agentScope?.[0] ?? "";
  const then = a.then !== undefined ? normalizeThen(a.then, kumiId) : (existing?.then ?? normalizeThen(undefined, kumiId));
  const draft: RuleDraft & { title: string } = { title: String(a.title ?? existing?.title ?? "").trim(), when: (a.when ?? existing?.when) as RuleWhen, check: (a.check ?? existing?.check) as RuleDraft["check"], then };
  if (!draft.when) fail(400, "缺触发条件（when）");
  const checked = await rules.checkRuleDraft(ctx, ontologyId, draft);
  const u = unitOf(checked.rt, ontologyId);
  if (!draft.title && u) draft.title = ruleConditionText(ruleSentence({ when: checked.when, then: [] }, { def: u.def, core: u.layer === "scenario" ? (checked.rt.core?.def ?? null) : null }, "zh")).replace(/[。.]$/, "").slice(0, 80);
  const norm: RuleDraft & { title: string } = { ...draft, when: checked.when, check: checked.check, then: checked.then };
  const preview = await rulePreview(ctx, {
    op,
    ...(existing ? { ruleId: existing.id, before: existing } : {}),
    ontologyId,
    ontologyName: (await getOntology(ctx, ontologyId).catch(() => null))?.name ?? "",
    draft: norm,
    createdBy: ctx.userId,
    level: checked.level,
    tz: checked.tz,
    rt: checked.rt,
    locale: lang,
    agentName: () => "Kumi",
    sessionId: `mcp:${ctx.mcp?.grantId ?? ""}`,
    onFixable: (e: ApiError, readable: string) => fail(400, "这条规则试跑没通过：{reason}", { reason: readable || zh(e) }, { code: "rule_check" }),
  });
  const sentence = u ? ruleConditionText(ruleSentence(norm, { def: u.def, core: u.layer === "scenario" ? (checked.rt.core?.def ?? null) : null }, lang)) : norm.title;
  const statusNote = a.status === "paused" ? T(lang, msg("（暂停）")) : a.status === "active" ? T(lang, msg("（恢复运行）")) : "";
  return {
    label: op === "create" ? T(lang, msg("建自动规则「{title}」"), { title: norm.title }) : T(lang, msg("改自动规则「{title}」"), { title: existing?.title ?? norm.title }),
    args: { ...a, ...(op === "create" ? { ontology: ontologyId } : {}) } as Record<string, unknown>,
    preview,
    risk: "medium",
    summary: (op === "create" ? T(lang, msg("建自动规则：{sentence}"), { sentence }) : T(lang, msg("改自动规则「{title}」{status}：{sentence}"), { title: existing?.title ?? norm.title, status: statusNote, sentence })).slice(0, 400),
  };
}

const createRuleKind: WriteKind = {
  tool: "kumi_create_rule",
  plan: (ctx, raw, lang) => rulePlan(ctx, raw as RuleArgs, lang, "create"),
  async execute(ctx, raw, lang) {
    const a = raw as RuleArgs;
    const rules = await import("../../ontology/rules.ts");
    const ontologyId = await ruleOntology(ctx, a.ontology);
    const r = await rules.createRule(ctx, ontologyId, { title: a.title, when: a.when as RuleWhen, check: a.check as RuleDraft["check"], then: normalizeThen(a.then, ctx.agentScope?.[0] ?? "") }, { mode: "tool" });
    // 按状态提醒（默认）：现在已经符合的下一次检查就会提醒；只在刚越过时提醒的才不补发
    const { ruleByState } = await import("../../../shared/ontology/rules.ts");
    const message = ruleByState(r.when, r.then) ? msg("已建好自动规则「{title}」，开始按时检查：每次检查都会提醒当时符合条件的，现在已经符合的下一次检查就会提醒") : msg("已建好自动规则「{title}」，开始按时检查（现在已经符合的不会补发通知）");
    return { status: "done", message: T(lang, message, { title: r.title }), data: { id: r.id, title: r.title, status: r.status } };
  },
};
const updateRuleKind: WriteKind = {
  tool: "kumi_update_rule",
  plan: (ctx, raw, lang) => rulePlan(ctx, raw as RuleArgs, lang, "update"),
  async execute(ctx, raw, lang) {
    const a = raw as RuleArgs;
    const rules = await import("../../ontology/rules.ts");
    const rule = await rules.getRule(ctx, String(a.id ?? ""));
    let r = rule;
    if (a.when !== undefined || a.then !== undefined || a.title !== undefined || a.check !== undefined)
      r = await rules.updateRule(ctx, rule.id, { ...(a.title !== undefined ? { title: a.title } : {}), ...(a.when !== undefined ? { when: a.when } : {}), ...(a.check !== undefined ? { check: a.check as RuleDraft["check"] } : {}), ...(a.then !== undefined ? { then: normalizeThen(a.then, ctx.agentScope?.[0] ?? "") } : {}) });
    if (a.status && a.status !== r.status) r = await rules.setRuleStatus(ctx, rule.id, a.status);
    return { status: "done", message: T(lang, msg("已改好自动规则「{title}」"), { title: r.title }), data: { id: r.id, title: r.title, status: r.status } };
  },
};

const ruleWhenSchema = {
  type: "object",
  description:
    'Trigger, one of: { "segment": "<segment name>", "on": "enter" | "leave" } · { "metric": { "name": "<metric>", "period": "today" | "yesterday" | "last_N_days" | "this_month", "op": ">" | ">=" | "<" | "<=", "value": <number>, "of"?: "<object type to check one by one>", "segment"?: "<segment>" } } · { "type": "<object type>", "where": "<condition expression>" }',
};
const ruleThenSchema = {
  type: "array",
  maxItems: 5,
  items: { type: "object" },
  description: 'What to do: { "notify": ["me" | "owner" | "<member id>"] } (default: notify the user) · { "ask": "<what Kumi should analyse>" } · { "action": "<action name>", "mode": "prepare" } (prepare for confirmation). Automatic execution is not available to external clients.',
};

const createRuleTool = writeTool({
  name: "kumi_create_rule",
  annotations: write(false, false),
  title: "Create a condition alert",
  description:
    "Create an automatic rule that checks a condition on a schedule (\"alert me when ROAS stays below 1 for 2 days\"). The confirmation shows the rule as one sentence and how often it would have fired in the last 30 days. Only creates a confirmation request—nothing is created until the user confirms.",
  inputSchema: { type: "object", properties: { ontology: { type: "string", description: "Ontology id/slug (default: the shared ontology)" }, when: ruleWhenSchema, then: ruleThenSchema, title: { type: "string", maxLength: 80 }, check: { type: "string", description: "daily@HH:mm (default daily@09:00)" } }, required: ["when"], additionalProperties: false },
  kind: createRuleKind,
});
const updateRuleTool = writeTool({
  name: "kumi_update_rule",
  annotations: write(true, false),
  title: "Change or pause a condition alert",
  description: "Change a rule's condition, schedule, responses or title, or pause / resume it. Pass only what changes. Only creates a confirmation request.",
  inputSchema: { type: "object", properties: { id: { type: "string", maxLength: 80, description: "Rule id (kumi_list_automations)" }, status: { type: "string", enum: ["active", "paused"] }, when: ruleWhenSchema, then: ruleThenSchema, title: { type: "string", maxLength: 80 }, check: { type: "string" } }, required: ["id"], additionalProperties: false },
  kind: updateRuleKind,
});

// ---------------------------------------------------------------- 背景信息

type RecordArgs = { type?: string; entries?: Record<string, unknown>[] };
/** 背景信息的类型（名字、标题、同义词） */
function contextTypeOf(rt: OntologyRuntime, name: string) {
  const n = String(name ?? "").trim().toLowerCase();
  const all = [...rt.types.values()].filter((t) => isContextType(t));
  const hit = all.find((t) => t.name === n) ?? all.find((t) => (t.title || "").toLowerCase() === n || (t.synonyms ?? []).some((s) => s.toLowerCase() === n));
  if (!hit) fail(400, "没有背景信息「{name}」：已有的是 {types}", { name: String(name).slice(0, 60), types: all.map((t) => t.title).join("、") || "—" });
  return hit!;
}

async function recordPlan(ctx: Context, a: RecordArgs, lang: Locale) {
  const cat = await loadCatalog(ctx);
  if (!cat.rt) fail(404, "这个工作空间还没有你能查看的已发布本体：先在 Kumi 里搭建并发布本体（或请有权限的人分享给你）", undefined, { code: "ontology_unavailable" });
  const t = contextTypeOf(cat.rt!, String(a.type ?? ""));
  await getOntology(ctx, t.ontologyId, { need: "edit" }).catch(() => fail(403, "你不能改「{name}」：请有编辑权限的人来记", { name: t.title }));
  const entries = Array.isArray(a.entries) ? a.entries.slice(0, 20) : [];
  if (!entries.length) fail(400, "至少写一条要记的内容");
  const { checkEntry } = await import("../../ontology/context/tools.ts");
  const bad: string[] = [];
  const values = entries.map((e, i) => {
    const r = checkEntry(t, e ?? {}, "insert");
    if (r.unknown.length) bad.push(`#${i + 1}: ${r.unknown.join(", ")}`);
    r.problems.forEach((x) => bad.push(`#${i + 1}: ${x}`));
    return r.value;
  });
  if (bad.length) fail(400, "这条背景信息不合格：{reasons}", { reasons: bad.join("；").slice(0, 600) });
  const rows = values.flatMap((v, i) => t.properties.filter((p) => !p.retired && p.name !== CONTEXT_SOURCE_PROP && v[p.name] !== undefined && v[p.name] !== null && v[p.name] !== "").map((p) => ({ label: `${values.length > 1 ? `#${i + 1} · ` : ""}${p.title}`.slice(0, 80), before: null, after: typeof v[p.name] === "object" ? JSON.stringify(v[p.name]) : (v[p.name] as string | number) })));
  const preview: PreviewView = { component: "diff", data: { rows: rows.slice(0, 60), ontologyAction: { name: "record_context", title: T(lang, msg("记进背景信息")), op: "create", typeTitle: t.title, object: null, linksAdded: [], linksRemoved: [], warnings: [] } }, impact: [], editable: [], schema: { type: "object" }, fields: {}, warnings: [] };
  return { t, values, preview };
}

const recordContextKind: WriteKind = {
  tool: "kumi_record_context",
  async plan(ctx, raw, lang) {
    const { t, values, preview } = await recordPlan(ctx, raw as RecordArgs, lang);
    return { label: T(lang, msg("记进背景信息「{type}」"), { type: t.title }), args: raw, preview, risk: "low" as Risk, summary: T(lang, msg("把 {n} 条记进背景信息「{type}」"), { n: values.length, type: t.title }) };
  },
  async execute(ctx, raw, lang) {
    const { t, values } = await recordPlan(ctx, raw as RecordArgs, lang);
    const { loadInstanceRuntime } = await import("../../ontology/catalog.ts");
    const { insertObject } = await import("../../ontology/objects.ts");
    const irt = await loadInstanceRuntime(ctx.workspaceId);
    const done: { id: string; title: string }[] = [];
    // i18n-ignore：写进数据的来源说明（团队内容，与对话录入同一写法）
    const source = `外部 AI 客户端录入（${ctx.mcp?.clientName ?? "MCP"}）`;
    for (const v of values) {
      const r = await insertObject(ctx, irt, t.name, { ...v, [CONTEXT_SOURCE_PROP]: source });
      done.push({ id: String(r.object._oid), title: String(v[t.titleProperty] ?? "") });
    }
    return { status: "done", message: T(lang, msg("已记进背景信息「{type}」{n} 条"), { type: t.title, n: done.length }), data: { entries: done } };
  },
};

const recordContextTool = writeTool({
  name: "kumi_record_context",
  annotations: write(false, false),
  title: "Record business context",
  description:
    "Record something the team should remember into Kumi's business context (\"our featured product this month is the trench coat\", \"competitor A cut prices to 599\"). Use the context type name and its fields (see kumi_find_context). Only creates a confirmation request—nothing is saved until the user confirms.",
  inputSchema: {
    type: "object",
    properties: { type: { type: "string", maxLength: 120, description: "Context type name or title" }, entries: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", additionalProperties: true }, description: "Each entry: field name (or title) → value; dates as YYYY-MM-DD" } },
    required: ["type", "entries"],
    additionalProperties: false,
  },
  kind: recordContextKind,
});

// ---------------------------------------------------------------- 本体动作（改预算、暂停广告……）

type ActionArgsIn = { action?: string; object?: string; objects?: string[]; params?: Record<string, unknown> };

/** 能执行动作的运行时：调用者能编辑的已发布本体（与 Kumi 同一规则：编辑者以上） */
async function actionRuntime(ctx: Context): Promise<OntologyRuntime> {
  if (ctx.role === "viewer" || ctx.role === "member") fail(403, "执行本体动作需要编辑权限：这个连接是以你的身份连的，你现在没有编辑权限；需要的话请联系所有者");
  const list = (await listAssets(asUser(ctx), { kinds: ["ontology"], withData: false })).filter((a) => Number((a.summary as { v?: unknown } | undefined)?.v) > 0 && (a.permission === "edit" || a.permission === "manage"));
  if (!list.length) fail(404, "没有你能执行动作的本体");
  return loadRuntime(asUser(ctx), { ids: list.map((a) => a.id) });
}
const findAction = (rt: OntologyRuntime, name: string) => {
  const want = String(name ?? "").replace(/^onto_/, "");
  return rt.actions.get(name) ?? rt.actions.get(want) ?? [...rt.actions.values()].find((x) => x.name.endsWith("." + want) || x.title === name);
};

async function actionPlanOf(ctx: Context, a: ActionArgsIn, lang: Locale) {
  const rt = await actionRuntime(ctx);
  const action = findAction(rt, String(a.action ?? ""));
  if (!action) fail(404, "动作「{name}」不在本体的已发布版本里：先用 kumi_list_actions 看有哪些", { name: String(a.action ?? "").slice(0, 80) }, { code: "action_not_found" });
  const { actionType, planAction } = await import("../../ontology/actions.ts");
  const t = actionType(rt, action!);
  await getOntology(ctx, t.ontologyId, { need: "edit" }).catch(() => fail(403, "你没有编辑本体的权限，不能执行动作「{name}」", { name: action!.title }));
  const objects = a.objects?.length ? a.objects : a.object ? [a.object] : [];
  const args = { ...(objects.length > 1 ? { toIds: objects.slice(1) } : {}), ...(objects[0] ? { object: objects[0] } : {}), ...(a.params ? { params: a.params } : {}) };
  const plan = await planAction(ctx, rt, action!, args);
  if (plan.errors.length) fail(400, "动作「{title}」这次不能执行：{reasons}", { title: action!.title, reasons: plan.errors.map((e) => translate(lang, e.message, e.params as never)).join(lang === "en" ? "; " : "；") }, { code: "action_check" });
  return { rt, action: action!, plan, args, t };
}

const runActionKind: WriteKind = {
  tool: "kumi_run_action",
  async plan(ctx, raw, lang) {
    const a = raw as ActionArgsIn;
    const { rt, action, plan, t } = await actionPlanOf(ctx, a, lang);
    const { actionPreview, integrationActionPreview } = await import("../../ontology/action-preview.ts");
    const schema = { type: "object", properties: { action: { type: "string" }, object: { type: "string" }, objects: { type: "array", items: { type: "string" } }, params: action.parameters ?? { type: "object" } } };
    const preview = action.kind === "integration" && plan.integrationRef ? await integrationActionPreview(ctx, action, plan, t, schema) : actionPreview(action, plan, schema);
    const many = (a.objects?.length ?? 0) > 1;
    const risk: Risk = action.kind === "integration" || many ? "high" : "medium";
    const object = plan.object?.title ?? "";
    void rt;
    return {
      label: object ? T(lang, msg("本体动作 · {action}「{object}」"), { action: action.title, object }) : T(lang, msg("本体动作 · {action}"), { action: action.title }),
      args: raw,
      preview,
      risk,
      summary: object ? T(lang, msg("对「{object}」执行「{action}」"), { object, action: action.title }) + (plan.changes.length ? `：${plan.changes.slice(0, 3).map((c) => `${c.title} ${String(c.before ?? "—")} → ${String(c.after ?? "—")}`).join("；")}` : "") : T(lang, msg("执行「{action}」"), { action: action.title }),
    };
  },
  async execute(ctx, raw, lang, o) {
    const { rt, action, plan, args } = await actionPlanOf(ctx, raw as ActionArgsIn, lang);
    const { reviewRoute, submitActionReview } = await import("../../ontology/action-review.ts");
    const { executeAction } = await import("../../ontology/actions.ts");
    const via = `mcp:${o.grantId}`;
    const route = await reviewRoute(ctx, action, plan);
    if (route && "reviewers" in route) {
      const { review } = await submitActionReview(ctx, rt, action, plan, args, { sessionId: "", via, reviewers: route.reviewers, locale: lang });
      return { status: "review", message: T(lang, msg("还没有执行：已提交「{names}」评审，通过后会自动执行"), { names: route.reviewers.map((r) => r.name).join("、") }), data: { reviewId: review.id } };
    }
    const out = await executeAction(ctx, rt, action, plan, args, { actionId: o.actionId, via });
    if (out.unknown) return { status: "unknown", message: T(lang, msg("结果不明：没有收到平台的确认，不知道改没改成。请到平台核对，不要重复操作")) };
    return { status: "done", message: T(lang, msg("已执行「{action}」"), { action: action.title }) + (out.changes.length ? `：${out.changes.map((c) => c.title).join("、")}` : ""), data: { changes: out.changes.map((c) => ({ property: c.property, title: c.title })) } };
  },
};

const runActionTool = writeTool({
  name: "kumi_run_action",
  annotations: write(true, true),
  title: "Change something on a platform",
  description:
    "Run an ontology action such as changing a campaign's budget, pausing or resuming ads, or updating a product's status. Find the object first with kumi_resolve_entity and check the action's parameters with kumi_list_actions. " +
    "Only creates a confirmation request; platform writes are high-risk and can only be confirmed by the user in Kumi. Never say it was done before kumi_action_status says executed.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", maxLength: 120, description: "Action name (kumi_list_actions)" },
      object: { type: "string", maxLength: 200, description: "The object's oid (kumi_resolve_entity)" },
      objects: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: 50, description: "Several objects at once (bulk; always high risk)" },
      params: { type: "object", additionalProperties: true, description: "Action parameters, e.g. { \"daily_budget\": 800 }" },
    },
    required: ["action"],
    additionalProperties: false,
  },
  kind: runActionKind,
});

/** 对象的类型名：_oid 是哈希（shared/ontology/ids.ts），要查——已存对象查表，实时对象查最近取到过的 */
async function objectTypeOf(workspaceId: string, oid: string): Promise<string> {
  const row = await repo(OntoObjects).findOne({ where: { workspaceId, id: oid }, select: { type: true, deletedAt: true } });
  if (row && (row.deletedAt === null || row.deletedAt === undefined)) return row.type;
  const { knownType } = await import("../../ontology/live.ts");
  return knownType(workspaceId, oid) ?? fail(404, "认不出这个对象：先用 kumi_resolve_entity 找到它，再用它的 oid");
}

const listActionsTool: McpTool = {
  name: "kumi_list_actions",
  title: "List available actions",
  description: "List the ontology actions you can submit for an object type or a specific object: names, parameters with allowed ranges, and risk (high = platform write, confirmed only in Kumi).",
  inputSchema: { type: "object", properties: { type: { type: "string", maxLength: 120 }, object: { type: "string", maxLength: 200, description: "An object's oid" } }, additionalProperties: false },
  outputSchema: { type: "object", additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:write",
  async run(c) {
    const rt = await actionRuntime(writerCtx(c.ctx));
    const { actionType } = await import("../../ontology/actions.ts");
    const want = String(c.args.type ?? "").toLowerCase();
    const oid = String(c.args.object ?? "");
    const typeOfOid = oid ? await objectTypeOf(c.ctx.workspaceId, oid) : "";
    const list = [...rt.actions.values()]
      .map((a) => {
        let typeName = "";
        let typeTitle = "";
        try {
          const t = actionType(rt, a);
          typeName = t.name;
          typeTitle = t.def.title;
        } catch {
          /* 作用类型不可用的动作不列 */
        }
        return { a, typeName, typeTitle };
      })
      .filter((x) => x.typeName && (!want || x.typeName.toLowerCase() === want || x.typeTitle.toLowerCase() === want || x.typeName.endsWith("." + want)) && (!typeOfOid || x.typeName === typeOfOid || x.typeName.endsWith("." + typeOfOid)))
      .map(({ a, typeTitle }) => ({ name: a.name, title: a.title, on: typeTitle, ...(a.description ? { description: a.description } : {}), params: a.parameters ?? {}, risk: a.kind === "integration" ? "high" : "medium" }));
    const head = list.length ? T(c.lang, msg("能提交的动作有 {n} 个："), { n: list.length }) : T(c.lang, msg("没有能提交的动作。"));
    return result(c.lang, [head, list.length ? fence(c.lang, "Kumi · actions", table(list.map((x) => ({ name: x.name, title: x.title, on: x.on, risk: x.risk })), {}).text) : null], { data: { actions: list } }, { untrusted: ["/data"] });
  },
};

export const WRITE_TOOLS: McpTool[] = [createAutomationTool, updateAutomationTool, createRuleTool, updateRuleTool, recordContextTool, runActionTool, listActionsTool];
