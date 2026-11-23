/**
 * 新建对话框「一句话」起点的复述（计划 2026-11-22-ptengine-native Task 30 复核修正；静态稿 p5-02「起点 · 一句话（AI 先复述理解）」）：
 * 生成之前先让 AI 说出它从这句话里理解到的「对谁（人群）/ 什么形式、放在哪 / 投在哪」，每项界面上可点改，确认后才建草稿并生成。
 * 人群按理解写进草稿（本体人群 / 条件人群 / 全部访客），绝不静默换成全部访客——这句话没说对谁时，理解里写明「全部访客」与理由，让人看见。
 *
 * POST /api/onsite-messages/interpret { brief, profileId?, form? } → OnsiteInterpretation（编辑者以上；一次 completeOnce，计量 builder；只读，不写库）。
 * 模型只交 JSON；程序只核对：人群编号在这个档案的人群列表里、条件过 schema、形式 / 位置对得上——意思交给模型，不靠规则猜。
 */
import { z } from "zod";
import { authorize, fail, requireEdit, type Context } from "../store";
import type { Locale } from "../../shared/i18n/index.ts";
import { ONSITE_PLACEMENTS, conditionsSchema, type OnsiteCondition } from "../../shared/onsite/rules.ts";
import type { OnsiteAudience, OnsiteForm } from "../../shared/onsite/schema.ts";
import type { OnsiteAudienceItem, OnsiteInterpretation } from "../../shared/onsite/api.ts";

const LANG: Record<Locale, string> = { zh: "Simplified Chinese", ja: "Japanese", en: "English" };

// i18n-ignore：给模型看的系统提示（输出 JSON，理由的语言随调用方指定）
const SYSTEM = [
  "You read one sentence a DTC marketer wrote about an on-site message (a popup or a sticky bar on their website) and restate what it means, so they can confirm before anything is generated.",
  "Decide three things: who it is for (audience), the format and position, and nothing else.",
  "Audience: if one of the listed segments clearly matches who the sentence talks about, return its id in \"segment\". Otherwise, if the sentence describes visitors by visit behaviour, return \"conditions\" using only these fields (all ANDed): {\"field\":\"visitor\",\"is\":\"new\"|\"returning\"}, {\"field\":\"source\",\"op\":\"is\"|\"is_not\",\"values\":[\"ad\"|\"referral\"|\"search\"|\"social\"|\"ai_search\"|\"direct\"]}, {\"field\":\"utm_source\"|\"utm_medium\"|\"utm_campaign\",\"op\":\"is\"|\"is_not\"|\"contains\"|\"not_contains\",\"values\":[...]}, {\"field\":\"landing_page\",\"op\":\"is\"|\"contains\"|\"starts_with\"|\"not_contains\",\"values\":[...]}, {\"field\":\"device\",\"values\":[\"pc\"|\"mobile\"|\"tablet\"]}, {\"field\":\"country\",\"op\":\"is\"|\"is_not\",\"values\":[\"English country name, e.g. Japan\"]}. Only use what the sentence says; never invent UTM values. If the sentence does not say who, set both to null (it will go to all visitors) and say so in the reason.",
  "Format: \"popup\" or \"sticky_bar\" (a thin bar across the top or bottom). Position: popup \"center\" | \"bottom_right\"; sticky bar \"top\" | \"bottom\". Use what the sentence says; otherwise a popup in the center.",
  "reason: one short sentence that restates the audience in plain words (\"First-time visitors from Meta ads\"), written in the requested language.",
  'Reply with JSON only: {"segment":"<id>"|null,"conditions":[...]|null,"form":"popup"|"sticky_bar","placement":"center"|"bottom_right"|"top"|"bottom","reason":"..."}',
].join("\n");

const replySchema = z.object({
  segment: z.string().nullable().optional(),
  conditions: z.array(z.unknown()).nullable().optional(),
  form: z.enum(["popup", "sticky_bar"]),
  placement: z.enum(["center", "bottom_right", "top", "bottom"]),
  reason: z.string().max(400),
});

/** 解析与核对（纯函数，测试与线上共用）；不合格返回原因，让模型重来一次 */
export function parseInterpretation(text: string, items: OnsiteAudienceItem[]): { ok: true; value: Omit<OnsiteInterpretation, "profileId"> } | { ok: false; problem: string } {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return { ok: false, problem: "reply is not a JSON object" };
  let raw: z.infer<typeof replySchema>;
  try {
    const r = replySchema.safeParse(JSON.parse(text.slice(a, b + 1)));
    if (!r.success) return { ok: false, problem: `JSON shape is wrong: ${r.error.issues[0]?.message ?? ""}` };
    raw = r.data;
  } catch {
    return { ok: false, problem: "reply is not valid JSON" };
  }
  const form = raw.form as OnsiteForm;
  if (!ONSITE_PLACEMENTS[form].includes(raw.placement)) return { ok: false, problem: `placement must be one of ${ONSITE_PLACEMENTS[form].join(", ")} for this format` };
  let audience: OnsiteAudience = { source: "all" };
  let label: string | null = null;
  if (raw.segment) {
    const hit = items.find((s) => s.ref.oid === raw.segment);
    if (!hit) return { ok: false, problem: `segment "${raw.segment}" is not in the list; copy an id exactly or use conditions` };
    audience = { source: "segment", segment: hit.ref };
    label = hit.name;
  } else if (raw.conditions && raw.conditions.length) {
    const c = conditionsSchema.safeParse(raw.conditions);
    if (!c.success) return { ok: false, problem: `conditions are not in the allowed shape: ${c.error.issues[0]?.message ?? ""}` };
    audience = { source: "condition", conditions: c.data as OnsiteCondition[] };
  }
  return { ok: true, value: { audience, segmentName: label, form, placement: raw.placement as OnsiteInterpretation["placement"], reason: raw.reason.trim() } };
}

export async function interpretBrief(ctx: Context, input: { brief: string; profileId?: string }, ui: Locale): Promise<OnsiteInterpretation> {
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
  // 档案的人群（本体「人群」类型还没发布、读不到时只按条件 / 全部访客理解）
  let items: OnsiteAudienceItem[] = [];
  if (input.profileId) {
    const { listProfileAudiences } = await import("./audience.ts");
    items = await listProfileAudiences(ctx, input.profileId, ui).then((r) => r.items, () => []);
  }
  const list = items.map((s, i) => `${i + 1}. id=${s.ref.oid} | ${s.name}${s.rule ? ` | ${s.rule}` : ""}`).join("\n");
  // i18n-ignore：给模型看的用户提示
  const user = `Write the reason in ${LANG[ui]}.\nSentence: ${input.brief}\nSegments of this site:\n${list || "(none)"}`;
  const { completeOnce } = await import("../engine/complete.ts");
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let text: string;
    try {
      // i18n-ignore：给模型看的重试说明
      text = (await completeOnce({ ...ctx, trusted: false }, { system: SYSTEM, user: attempt ? `${user}\n\nYour previous reply had a problem, fix it and reply with JSON only: ${problem}` : user }, { source: "builder", sourceRef: input.profileId ?? "onsite-interpret", maxTokens: 600, timeoutMs: 45_000, temperature: 0.2 })) as string;
    } catch (e) {
      if ((e as { skip?: boolean }).skip) fail(409, "工作空间还没有能用的模型连接：先在设置里连一个模型", undefined, { code: "onsite_ai_no_model" });
      fail(502, "AI 这次没回答（{reason}），可以重试", { reason: String(e instanceof Error ? e.message : e).slice(0, 120) }, { code: "onsite_ai_failed" });
    }
    const r = parseInterpretation(text!, items);
    if (r.ok) return { ...r.value, profileId: input.profileId ?? null };
    problem = r.problem;
  }
  fail(502, "AI 给的草稿不合格（{reason}），没有写进去，可以重试", { reason: problem.slice(0, 200) }, { code: "onsite_ai_invalid" });
}
