/**
 * 站内触达「生成草稿」（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 27；设计 §9.5「AI 一次产出」）：
 * 一次模型调用产出 创意文案 + 投放规则建议 + 一句依据，依据必须引用真实对象（本体对象 id、企划画像）。
 *
 * - 素材（只读，按调用者的权限）：这条的一句话、人群（本体人群对象的名字与属性——规模在属性里就带上）、企划画像（名字、JTBD 与分析要点）、
 *   投放页面的名字、公共本体里与这条有关的定性背景（findContext：库存、季节、热点、代言人、策略……，每条带对象 id）。每条素材有它真实的 id。
 * - 模型只交 JSON：标题、正文、按钮、次按钮、位置、规则建议、依据一句与引用的 id。服务端校验：引用的 id 必须在这次给的素材里（不编），
 *   有素材时至少引一条；文案长度有上限；位置只收这种形式的。不合格时把问题告诉模型重来一次，仍不合格 502 onsite_ai_invalid（什么都不写）。
 * - 写入 = 一笔修订（source ai，标签「AI 生成草稿」，可撤回）：按形式的骨架填上文案、套设计规范的颜色，依据与规则建议记在创意的 basis 里
 *   （AI 面板顶上固定显示依据那一行）。条件写：baseRev 不是现在的修订号 409 stale_rev（生成途中有人改过，不覆盖）。
 * - 不调 Ptengine、不影响访客、不改人群与规则（规则建议由投放页签「采用」，Task 28 / 30）。
 */
import { fail, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { repo } from "../db/data-source.ts";
import { Assets, OntoObjects } from "../db/entities.ts";
import {
  blankPopupFragment,
  blankStickyFragment,
  resolveFrame,
  ruleSuggestionOf,
  type OnsiteBasis,
  type OnsiteEvidence,
} from "../../shared/onsite/creative.ts";
import { ONSITE_PLACEMENTS } from "../../shared/onsite/rules.ts";
import { audienceForDisplay, jsonOfRow, type OnsiteForm, type OnsitePersonaRef } from "../../shared/onsite/schema.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

/** 一条素材：id 是真实对象的 id（本体对象 oid；画像是 persona:<企划 id>:<画像名>） */
export type Material = { id: string; kind: "segment" | "persona" | "context" | "page"; title: string; detail: string; evidence: OnsiteEvidence | null };

const LIMITS = { headline: 60, body: 160, cta: 24, dismiss: 24, basis: 160 };

/** 这条站内触达能引用的素材（只读） */
export async function materialsFor(ctx: Context, row: { brief: string | null; audience: string; personaRef: string | null; pageRefs: string }): Promise<Material[]> {
  const out: Material[] = [];
  const audience = audienceForDisplay(row.audience);
  const seg = audience.source === "segment" ? audience.segment : audience.source === "persona" ? audience.segment : null;
  if (seg) {
    const o = await repo(OntoObjects).findOne({ where: { id: seg.oid, workspaceId: ctx.workspaceId, ontologyId: seg.ontologyId } }).catch(() => null);
    const visible = o && !o.deletedAt ? await (await import("../assets/repo.ts")).getAsset(asUser(ctx), seg.ontologyId, { need: "view", kinds: ["ontology"], withData: false }).then(() => true, () => false) : false;
    if (o && visible) {
      const props = jsonOfRow<Record<string, unknown>>(o.value, {});
      const title = String(props.name ?? props.title ?? o.key ?? o.id).slice(0, 80);
      const detail = Object.entries(props)
        .filter(([, v]) => v !== null && v !== undefined && typeof v !== "object")
        .slice(0, 12)
        .map(([k, v]) => `${k}: ${String(v).slice(0, 120)}`)
        .join("; ");
      out.push({ id: o.id, kind: "segment", title, detail, evidence: { kind: "object", id: o.id, label: title } });
    }
  }
  const persona = (() => {
    try {
      return row.personaRef ? (JSON.parse(row.personaRef) as OnsitePersonaRef) : null;
    } catch {
      return null;
    }
  })();
  if (persona) {
    try {
      const { loadPlan } = await import("../plans/service.ts");
      const plan = await loadPlan(asUser(ctx), persona.planId, "view");
      const p = plan.draft.messaging.personas.find((x) => x.name === persona.name);
      if (p) {
        const detail = p.analysis.map((a) => `${a.bullet}${a.point ? `：${a.point}` : ""}`).join("; ").slice(0, 800);
        const core = plan.draft.messaging.copies.find((c) => c.id === plan.draft.messaging.coreCopyId)?.text;
        out.push({ id: `persona:${persona.planId}:${persona.name}`, kind: "persona", title: p.name, detail: `${detail}${core ? `; core copy: ${core}` : ""}`, evidence: { kind: "persona", planId: persona.planId, name: persona.name, label: p.name } });
      }
    } catch {
      /* 企划看不到 / 不在了：不用它 */
    }
  }
  const pageId = jsonOfRow<string[]>(row.pageRefs, [])[0];
  if (pageId) {
    const a = await repo(Assets).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
    if (a) out.push({ id: `page:${a.id}`, kind: "page", title: a.name, detail: "", evidence: null });
  }
  // 公共本体里的定性背景（库存、季节、热点、代言人、策略……）：按一句话与人群 / 画像排序，最多 8 条
  try {
    const { getOntology } = await import("../ontology/defs.ts");
    const core = await getOntology(asUser(ctx), "core");
    const { loadRuntime } = await import("../ontology/runtime.ts");
    const rt = await loadRuntime(asUser(ctx), { ids: [core.id] });
    const { findContext } = await import("../ontology/context/retrieve.ts");
    const about = [row.brief ?? "", ...out.map((m) => m.title)].join(" ").slice(0, 500);
    const r = await findContext(asUser(ctx), rt, { about, limit: 8 });
    for (const e of r.entries.slice(0, 8)) {
      if (e.external) continue;
      const detail = Object.entries(e.fields)
        .slice(0, 8)
        .map(([k, v]) => `${k}: ${String(v).slice(0, 160)}`)
        .join("; ");
      out.push({ id: e.id, kind: "context", title: `${e.typeTitle} · ${e.title}`.slice(0, 120), detail, evidence: { kind: "object", id: e.id, label: e.title.slice(0, 80) } });
    }
  } catch {
    /* 没有公共本体 / 读不到：没有背景素材 */
  }
  return out;
}

// i18n-ignore：给模型看的系统提示（输出 JSON，语言随调用方指定）
const SYSTEM = [
  "You write on-site messages (a popup or a sticky bar shown on a web page) for a DTC marketing team.",
  "Return ONLY one JSON object, no prose: {\"headline\":string,\"body\":string,\"cta\":string,\"dismiss\":string,\"rules\":{\"start\":{...},\"frequency\":string,\"device\":\"all\"|\"pc\"|\"mobile\",\"placement\":string},\"basis\":string,\"evidence\":[string]}.",
  "headline <= 16 CJK chars or 8 English words; body <= 40 CJK chars; cta = action + benefit (never 'Submit'); dismiss = a polite 'not now'. For a sticky bar, body may be empty.",
  "Speak to the persona's job-to-be-done. State real scarcity as fact (from materials only); never invent numbers, never manufacture anxiety.",
  "rules.placement: popup \"center\" | \"bottom_right\"; sticky bar \"top\" | \"bottom\".",
  "rules.start: {\"kind\":\"delay\",\"seconds\":n} (0 = at once) | {\"kind\":\"scroll\",\"percent\":10..100 step 10} | {\"kind\":\"exit_intent\",\"mobileSeconds\":n} (phones can't detect leaving: show after n seconds there) | {\"kind\":\"idle\",\"seconds\":n}; rules.frequency: \"per_visit\" | \"per_visitor\" | \"every_view\".",
  "basis: ONE sentence explaining why this message, to whom, at this moment — cite the materials (audience size, persona JTBD, stock/season/topic).",
  "evidence: the exact ids (copy them verbatim from the materials list) of the materials the basis cites. Use only ids that appear in the materials.",
].join("\n");

type Draft = { headline: string; body: string; cta: string; dismiss: string; rules: unknown; basis: string; evidence: string[] };

function parseDraft(text: string): Draft | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]) as Record<string, unknown>;
    const s = (k: string) => (typeof v[k] === "string" ? (v[k] as string).trim() : "");
    return { headline: s("headline"), body: s("body"), cta: s("cta"), dismiss: s("dismiss"), rules: v.rules, basis: s("basis"), evidence: Array.isArray(v.evidence) ? v.evidence.filter((x): x is string => typeof x === "string") : [] };
  } catch {
    return null;
  }
}

/** 模型交的这一份哪里不合格（给模型看的英文说明；合格返回 null） */
export function draftProblems(d: Draft | null, form: OnsiteForm, materials: Material[]): string[] {
  if (!d) return ["The reply was not a JSON object."];
  const out: string[] = [];
  if (!d.headline) out.push("headline is empty.");
  if (!d.cta) out.push("cta is empty.");
  if (form === "popup" && !d.body) out.push("body is empty.");
  for (const [k, max] of Object.entries(LIMITS)) if ((d as unknown as Record<string, string>)[k]?.length > max) out.push(`${k} is longer than ${max} characters.`);
  if (!d.basis) out.push("basis is empty.");
  const ids = new Set(materials.filter((m) => m.evidence).map((m) => m.id));
  const bad = d.evidence.filter((id) => !ids.has(id));
  if (bad.length) out.push(`evidence contains ids that are not in the materials: ${bad.join(", ")}.`);
  if (ids.size && !d.evidence.some((id) => ids.has(id))) out.push("evidence must cite at least one material id.");
  const r = ruleSuggestionOf(d.rules);
  if (!r) out.push("rules is not in the required shape (start, frequency, device, placement).");
  else if (!ONSITE_PLACEMENTS[form].includes(r.placement)) out.push(`rules.placement must be one of ${ONSITE_PLACEMENTS[form].map((x) => `"${x}"`).join(", ")} for this ${form === "sticky_bar" ? "sticky bar" : "popup"}.`);
  return out;
}

const LANG: Record<Locale, string> = { zh: "Simplified Chinese", ja: "Japanese", en: "English" };

/** 生成草稿（POST /onsite-messages/:id/generate）。编辑者以上 + 对这条 edit；baseRev 是开始时看到的创意修订号 */
export async function generateOnsiteDraft(ctx: Context, id: string, input: { baseRev: number; brief?: string }, ui: Locale): Promise<{ rev: number; basis: OnsiteBasis }> {
  const { loadCreative, writeCreative, blankCreative } = await import("./creative.ts");
  const cur = await loadCreative(ctx, id, "edit", ui);
  if (cur.rev !== input.baseRev) (await import("../modules/adapter.ts")).staleRev(cur.rev);
  const form = cur.row.form as OnsiteForm;
  const materials = await materialsFor(ctx, { ...cur.row, brief: input.brief || cur.row.brief });
  const brief = input.brief || cur.row.brief || "";
  const list = materials.map((m) => `- id: ${m.id}\n  kind: ${m.kind}\n  title: ${m.title}${m.detail ? `\n  detail: ${m.detail}` : ""}${m.evidence ? "" : "\n  (context only, not citable)"}`).join("\n");
  // i18n-ignore：给模型看的用户提示（结构化素材）
  const user = `Write in ${LANG[ui]}.\nForm: ${form === "sticky_bar" ? "sticky bar" : "popup"}.\nBrief from the user: ${brief || "(none)"}\nMaterials:\n${list || "(none)"}`;
  const { completeOnce } = await import("../engine/complete.ts");
  let draft: Draft | null = null;
  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    // i18n-ignore：给模型看的重试说明
    const prompt = attempt === 0 ? user : `${user}\n\nYour previous reply had these problems, fix them and reply with the JSON only:\n- ${problems.join("\n- ")}`;
    let text: string;
    try {
      text = (await completeOnce(asUser(ctx), { system: SYSTEM, user: prompt }, { source: "builder", sourceRef: id, maxTokens: 1500, timeoutMs: 60_000, temperature: 0.7 })) as string;
    } catch (e) {
      if ((e as { skip?: boolean }).skip) fail(409, "工作空间还没有能用的模型连接：先在设置里连一个模型", undefined, { code: "onsite_ai_no_model" });
      fail(502, "AI 这次没回答（{reason}），可以重试", { reason: String(e instanceof Error ? e.message : e).slice(0, 120) }, { code: "onsite_ai_failed" });
    }
    draft = parseDraft(text!);
    problems = draftProblems(draft, form, materials);
    if (!problems.length) break;
  }
  if (problems.length || !draft) fail(502, "AI 给的草稿不合格（{reason}），没有写进去，可以重试", { reason: problems.join(" ").slice(0, 200) }, { code: "onsite_ai_invalid", details: { problems } });
  const d = draft!;
  // 按形式的骨架填上文案：标题、正文、按钮、次按钮；设计规范的颜色由 blankCreative 套好
  const blank = await blankCreative(ctx, form, ui);
  const { core } = await import("../landing-pages/core.ts");
  const doc = core.parse(blank.source);
  const setText = (ptId: string, text: string) => {
    const el = doc.querySelector(`[data-pt-id="${ptId}"]`);
    if (el) el.textContent = text;
  };
  setText("pt-headline", d.headline);
  setText("pt-cta", d.cta);
  if (form === "popup") {
    setText("pt-body", d.body);
    setText("pt-dismiss", d.dismiss || translate(ui, msg("先不用，谢谢")));
  }
  const ids = new Set(d.evidence);
  const basis: OnsiteBasis = { line: d.basis.slice(0, LIMITS.basis * 2), evidence: materials.filter((m) => m.evidence && ids.has(m.id)).map((m) => m.evidence!), rules: ruleSuggestionOf(d.rules), at: Date.now() };
  // 位置是投放规则的一项：模型建议的 placement 记在依据的规则建议里（投放页签「采用建议」时一起采用），信封的位置跟着这一条现在的规则
  const envelope = blank.envelope;
  const w = await writeCreative(ctx, id, input.baseRev, { source: core.serialize(doc), envelope, basis, backdrop: cur.doc.backdrop }, { label: translate(ui, msg("AI 生成草稿")), source: "ai" });
  // 第一次出草稿（新建对话框「生成草稿」）：名字换成标题——列表、编辑页顶栏、确认卡上认得出是哪一条（之后可以改名，再生成不会盖掉）
  if (input.baseRev === 0 && d.headline.trim()) {
    const { patchAsset } = await import("../assets/repo.ts");
    await patchAsset(asUser(ctx), id, { name: d.headline.trim().slice(0, 200) }).catch(() => undefined);
  }
  const { audit } = await import("../store");
  await audit(ctx, "onsite_message.generate", id, { rev: w.rev, evidence: basis.evidence.length }).catch(() => undefined);
  return { rev: w.rev, basis };
}
