// 按时间的自动化的对话入口（设计 docs/superpowers/specs/2026-10-15-automations-design.md）：用户说「每周一 10 点把上周复盘发给我」→
// Kumi 起草 → 确认卡（时间、每次做什么、结果发给谁、会不会改投放）→ 确认才建。按条件的（「…就提醒我」）走本体的 create_rule。
// - create_automation / update_automation：一律要人确认（tc.forced：Solo 与免确认名单都不放行——自动化会一直在后台跑）；
// - 只给 Kumi 自己回答的顶层对话；评估、自动化自己的会话（无人值守）、API Key 都没有。
import { Type, type Static } from "typebox";
import { type KumiTool, type ChordContext } from "../engine/agent-types.ts";
import { ApiError, type Context } from "../store";
import { translate } from "../../shared/i18n/index.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import type { AutomationCardData } from "../../shared/automations.ts";
import { repo } from "../db/data-source.ts";
import { Sessions, Users } from "../db/entities.ts";
import { CallRefused } from "../engine/approval";
import { listAssets } from "../assets/repo";
import { atLeast } from "../assets/acl";
import { checkDraft, createAutomation, recordOf, runAsChangeOf, updateAutomation, type AutomationDraft, type AutomationRecord } from "./service.ts";
import { Automations } from "../db/entities.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { automationRefusedInBuild } from "../../shared/automation-intent.ts";
import { sessionUserTexts } from "../engine/user-quote.ts";
import type { OntologyToolKit } from "../ontology/tools.ts";
import type { ToolContext } from "../engine/tools.ts";


export const AUTOMATION_TOOL_LABELS = { create_automation: "新建自动化", update_automation: "修改自动化" } as const;
const ALWAYS_CONFIRM = "自动化会按时间在后台一直运行，建和改都要人确认";
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const runnerName = async (id: string) => {
  const u = await repo(Users).findOne({ where: { id }, select: { id: true, name: true, email: true } });
  return u?.name || u?.email || "";
};
const zh = (e: unknown) => (e instanceof ApiError ? translate("zh", e.source, e.params as never) : e instanceof Error ? e.message : String(e));

const scheduleSchema = Type.Object(
  {
    freq: Type.Union([Type.Literal("daily"), Type.Literal("weekly"), Type.Literal("monthly")], { description: "daily 每天；weekly 每周几；monthly 每月几号" }),
    days: Type.Optional(Type.Array(Type.Integer({ minimum: 1, maximum: 31 }), { maxItems: 31, description: "weekly：1 = 周一 … 7 = 周日；monthly：1–31（没有这一天的月份在月末跑）。daily 不写" })),
    time: Type.String({ description: "工作空间时区的 HH:mm，例如 09:00。用户没说具体时刻时用 09:00，卡上会写明" }),
  },
  { description: "什么时候跑" },
);
const fields = {
  title: Type.String({ maxLength: 120, description: "短名，例如「周一投放复盘」" }),
  instruction: Type.String({
    maxLength: 4000,
    description: "到点时让 Kumi 做的完整要求：取哪些数、什么口径、时间范围（「上周一到周日」）、输出什么（结论 + 依据的数字）。写成可以直接执行的要求，不要写「提醒我」",
  }),
  schedule: scheduleSchema,
  recipients: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 50, description: "结果发给谁：成员的名字或邮箱，「me」= 用户自己。不写 = 只发给用户自己" })),
  save_to_library: Type.Optional(Type.Boolean({ description: "每次的结果同时存到资产库（用户说「存下来」「留档」「报告」时 true）" })),
  writes: Type.Optional(Type.Boolean({ description: "要求里会不会改平台里的设置（暂停活动、调预算…）。只出报告写 false。运行时改设置一律停下等用户确认" })),
  ends_on: Type.Optional(Type.String({ description: "有效期到哪天（YYYY-MM-DD，工作空间时区）；不写 = 一直有效" })),
};
const createParams = Type.Object({ ...fields, userQuote: Type.Optional(Type.String({ maxLength: 400, description: "The user's own words asking for this, copied exactly from their message in their language (not translated or paraphrased, at least 2 characters). Required while a build is in progress (start_build): without it, or if the words are not in the user's messages, no card is shown." })) });
const updateParams = Type.Object({
  automation: Type.String({ description: "要改的自动化：id 或名字" }),
  title: Type.Optional(fields.title),
  instruction: Type.Optional(fields.instruction),
  schedule: Type.Optional(scheduleSchema),
  recipients: fields.recipients,
  save_to_library: fields.save_to_library,
  writes: fields.writes,
  ends_on: Type.Optional(Type.Union([Type.String(), Type.Null()], { description: "有效期到哪天（YYYY-MM-DD）；null = 去掉有效期" })),
});
type CreateArgs = Static<typeof createParams>;
type UpdateArgs = Static<typeof updateParams>;

const draftOf = (a: Partial<CreateArgs>): AutomationDraft => ({
  title: String(a.title ?? ""),
  instruction: String(a.instruction ?? ""),
  schedule: a.schedule,
  recipients: a.recipients,
  saveToLibrary: a.save_to_library === true,
  writes: a.writes === true,
  endsAt: a.ends_on ?? null,
});

/** 名字或 id → 自己能编辑的自动化 */
async function target(ctx: Context, ref: string): Promise<{ id: string; name: string }> {
  const list = (await listAssets(asUser(ctx), { kinds: ["automation"] })).filter((a) => atLeast(a.permission, "edit"));
  const r = String(ref ?? "").trim();
  const hit = list.find((a) => a.id === r) ?? list.filter((a) => a.name === r)[0] ?? (list.filter((a) => a.name.includes(r)).length === 1 ? list.find((a) => a.name.includes(r)) : undefined);
  if (!hit) throw new CallRefused(list.length ? `找不到「${r}」。你能改的自动化：${list.map((a) => `${a.name}（${a.id}）`).join("、")}` : "还没有你能改的按时间的自动化。");
  return { id: hit.id, name: hit.name };
}

async function card(ctx: Context, op: "create" | "update", d: AutomationDraft, changed?: string[], before?: AutomationRecord): Promise<PreviewView> {
  let c;
  try {
    c = await checkDraft(asUser(ctx), d);
  } catch (e) {
    // 不出卡：原因交给模型改好再调
    throw new CallRefused(`${zh(e)}。按原因改好参数再调用。`);
  }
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
  // 改的人不是运行身份、改了要做的事或结果去哪：卡上写明保存后改为以你的身份运行（服务端 updateAutomation 同一口径强制）
  if (before && before.createdBy !== ctx.userId) {
    const runAs = await runAsChangeOf(asUser(ctx), before, c);
    data.runAs = { fromName: runAs?.fromName ?? (await runnerName(before.createdBy)), switches: !!runAs };
  }
  return { component: "automation", data: data as unknown as Record<string, unknown>, impact: [], editable: ["/title", "/instruction", "/schedule/time", "/save_to_library"], schema: createParams as unknown as Record<string, unknown>, fields: {}, warnings: [] };
}

export async function compileAutomationTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval || tc.ctx.apiKeyId || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg)) return [];
  const s = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  // 评估、自动化自己的会话（无人值守）里不建自动化
  if (!s || s.kind === "eval" || s.kind === "automation") return [];
  for (const [k, v] of Object.entries(AUTOMATION_TOOL_LABELS)) {
    tc.labels.set(k, v);
    tc.approvalPolicy.set(k, () => true);
    kit.markIdempotent(tc, k, false);
    (tc.forced ??= new Map()).set(k, async () => ALWAYS_CONFIRM);
  }
  const previews = (tc.previews ??= new Map());
  previews.set("create_automation", async (raw: unknown) => {
    const a = (raw ?? {}) as CreateArgs;
    // 搭建里：用户的原话（userQuote）核对不过就不出卡，让模型回到搭建（演示主线缺陷 1；WP12 #17 不再按关键词认）
    if (tc.build?.active) {
      const refused = automationRefusedInBuild(a.userQuote, await sessionUserTexts(tc), tc.build.kind);
      if (refused) throw new CallRefused(refused.message);
    }
    return card(tc.ctx, "create", draftOf(a));
  });
  previews.set("update_automation", async (raw: unknown) => {
    const a = (raw ?? {}) as UpdateArgs;
    const t = await target(tc.ctx, a.automation);
    const row = await repo(Automations).findOne({ where: { id: t.id, workspaceId: tc.ctx.workspaceId } });
    if (!row) throw new CallRefused("找不到这个自动化。");
    const rec = recordOf(row);
    const changed = ["title", "instruction", "schedule", "recipients", "save_to_library", "writes", "ends_on"].filter((k) => (a as Record<string, unknown>)[k] !== undefined);
    return card(tc.ctx, "update", {
      title: a.title ?? t.name,
      instruction: a.instruction ?? rec.instruction,
      schedule: a.schedule ?? rec.schedule,
      recipients: a.recipients ?? rec.recipients,
      saveToLibrary: a.save_to_library ?? rec.saveToLibrary,
      writes: a.writes ?? rec.writes,
      endsAt: a.ends_on === undefined ? rec.endsAt : a.ends_on,
    }, changed, rec);
  });

  return [
    {
      name: "create_automation",
      label: AUTOMATION_TOOL_LABELS.create_automation,
      description:
        "建一个按时间运行的自动化：用户说「每天 / 每周一 / 每月 1 号…帮我做 X」「每周一 10 点把上周复盘发给我」时用它，不要只回答、不要只给步骤。" +
        "到点 Kumi 以用户的身份做 instruction 里写的事（读数、分析、写报告），结果发给 recipients，save_to_library 时同时存到资产库。" +
        "要用户确认：确认卡写清时间、每次做什么、发给谁、会不会改投放；确认后才建。" +
        "条件满足才提醒的（「ROAS 低于 1 就提醒我」「预算花到 90% 告诉我」）不用它，用 create_rule。用户只是问「自动化是什么」时不要调用。" +
        "用户没要求定时做时不要主动调用：搭本体、搭场景、做应用时说的「每天盯…」是说它要看什么，搭完在结尾提一句可以让它每天自动检查就够；搭建中用户明确要了才调，userQuote 照抄用户提这个要求的原话。" +
        "参数不合法时不会出卡，按返回的原因改好再调。建好后告诉用户：在侧栏「自动化」里能看到、暂停、立刻运行一次。",
      parameters: createParams,
      executionMode: "sequential",
      async execute(_id: string, p: CreateArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        const r = await createAutomation(asUser(t.ctx), draftOf(p), { via: "tool" });
        return kit.textResult({ id: r.id, title: p.title, status: r.status, nextRunAt: r.nextRunAt ? new Date(r.nextRunAt).toISOString() : null, next: "已建好并开始按时间运行。用一两句话告诉用户下次什么时候跑、结果发给谁；在侧栏「自动化」里能看到、暂停、立刻运行一次。" });
      },
    } as unknown as KumiTool<ToolContext>,
    {
      name: "update_automation",
      label: AUTOMATION_TOOL_LABELS.update_automation,
      description: "改一个按时间的自动化（名字、每次做什么、时间、收件人、存不存资产库、有效期）。要用户确认，确认卡写改之后的样子。只传要改的字段。",
      parameters: updateParams,
      executionMode: "sequential",
      async execute(_id: string, p: UpdateArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        const tg = await target(t.ctx, p.automation);
        const before = await repo(Automations).findOne({ where: { id: tg.id, workspaceId: t.ctx.workspaceId }, select: { id: true, createdBy: true } });
        const r = await updateAutomation(asUser(t.ctx), tg.id, {
          ...(p.title !== undefined ? { title: p.title } : {}),
          ...(p.instruction !== undefined ? { instruction: p.instruction } : {}),
          ...(p.schedule !== undefined ? { schedule: p.schedule } : {}),
          ...(p.recipients !== undefined ? { recipients: p.recipients } : {}),
          ...(p.save_to_library !== undefined ? { saveToLibrary: p.save_to_library } : {}),
          ...(p.writes !== undefined ? { writes: p.writes } : {}),
          ...(p.ends_on !== undefined ? { endsAt: p.ends_on } : {}),
        });
        // 运行身份换成了用户（改了别人的自动化要做的事）：如实告诉用户
        const runAs = before && before.createdBy !== r.createdBy && r.createdBy === t.ctx.userId;
        return kit.textResult({
          id: r.id,
          status: r.status,
          nextRunAt: r.nextRunAt ? new Date(r.nextRunAt).toISOString() : null,
          ...(runAs ? { runsAs: "you" } : {}),
          next: runAs ? "已改好。之后它以用户的身份、按用户的权限运行，原创建者已收到通知。用一句话告诉用户改了什么，并说明这一点。" : "已改好。用一句话告诉用户改了什么。",
        });
      },
    } as unknown as KumiTool<ToolContext>,
  ];
}
