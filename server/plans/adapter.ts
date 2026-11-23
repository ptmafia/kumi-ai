/**
 * 企划的 AI 编辑层适配器（server/modules/adapter.ts 的契约；设计 2026-11-19 §5.2、§5.4）。
 *
 * change 的两种形状：
 *   { act: "messaging" | "outline" | "wireframe", objects: [...], request?: "用户原话" }
 *       一幕里的对象序列（协议见 shared/plans/ops.ts，与 mastra 三个 agent 的 fence 对象一致）。**不改定稿**：叠在这一幕的基线上写成一份待采用候选
 *       （同一个会话里接着交的对象累积到同一份候选上；候选作废了、或别的会话留下的候选，就从定稿重新开始）。
 *       校验在这里：对象不合法 / 线框 HTML 过不了 lp-editor-core → 整笔不生效（400）；内容不完整（照 completeness.ts）不拦，缺项写进结果让 Agent 补写。
 *       离开条件（§5.4-9）同样约束 AI：定稿里还没有画像不能写构成，构成不到 3 块不能写线框。
 *   { intake: {...} }
 *       改企划的输入（LP 类型、引用、补充说明、语言、方法…）：输入不是提案，直接写（一笔修订，可撤回）。
 * adopt：Agent / MCP 按候选 hash 采用（全部或逐项），与界面上人采用同一个函数、同一套校验（service.ts adoptCandidate）。
 * 企划不发布：publish / publishPreview 如实拒绝（做成页面在企划里，Task 11）。
 */
import { fail } from "../store";
import { msg, translate } from "../../shared/i18n/index.ts";
import { registerModuleAdapter, staleRev, type ModuleAdapter } from "../modules/adapter.ts";
import { applyMessagingObjects, applyOutlineObjects, applyWireframeObjects, mergeItems } from "../../shared/plans/ops.ts";
import { renderBrief } from "../../shared/plans/brief.ts";
import { isPlanAct, leaveState, lpTypeSkillOf, MIN_OUTLINE_SECTIONS, normalizeIntake, stageOf, tasteSkillOf, type PlanAct, type PlanDraft } from "../../shared/plans/schema.ts";
import { baseKeyOf } from "./refs.ts";
import { adoptCandidate, candidateItems, candidateRow, candidateStale, candidateView, checkedWireframeSections, createPlan, gapsOf, loadCandidate, loadPlan, planContext, putCandidate, writeDraft } from "./service.ts";
import { randomUUID } from "node:crypto";

type PlanChange = { act?: unknown; objects?: unknown; request?: unknown; intake?: unknown };

const MAX_OBJECTS = 60;
// i18n-ignore：给模型看的一条示例（change 形状不对时随错误返回）
const CHANGE_EXAMPLE = '{"act":"outline","objects":[{"type":"storyline","summary":"…"},{"type":"section","name":"首屏","purpose":"first-view","bullets":[…],"copy":{"headline":"…","description":"…"}}],"request":"用户原话"}';
/** objects 被写成 JSON 字符串时先解析（模型常再包一层字符串）；字符串解析不了 / 不是数组时如实说（带示例），不当成空数组 */
function objectsOf(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v.trim()) {
    let x: unknown;
    try {
      x = JSON.parse(v);
    } catch {
      fail(400, "objects 是一段字符串，按 JSON 解析不了：直接传对象数组本身，不要包成字符串", undefined, { code: "invalid_change", details: { example: CHANGE_EXAMPLE } });
    }
    if (Array.isArray(x)) return x;
    fail(400, "objects 要是对象数组", undefined, { code: "invalid_change", details: { example: CHANGE_EXAMPLE } });
  }
  return [];
}
const uiOf = async (userId: string) => (await import("../forms/service.ts")).userLocale(userId);

/** 读的时候给 AI 的候选摘要（不带正文；正文用 part "candidate:<act>" 读） */
async function candidateSummaries(ctx: Parameters<ModuleAdapter["read"]>[0], p: Awaited<ReturnType<typeof loadPlan>>, pc: Awaited<ReturnType<typeof planContext>>) {
  const out: Record<string, unknown> = {};
  for (const act of ["messaging", "outline", "wireframe"] as PlanAct[]) {
    const row = await candidateRow(ctx, p.row.id, act);
    if (!row) continue;
    const v = await candidateView(ctx, p.draft, row, pc, false);
    out[act] = { hash: v.hash, label: v.label, stale: v.stale, items: v.items.map((i) => ({ id: i.id, op: i.op })), gaps: v.gaps.map((g) => g.text) };
  }
  return out;
}

/** 线框给 AI 读时默认只给名字（HTML 很长）；part "wireframe" 才给全文 */
const wireframeBrief = (d: PlanDraft) => ({ sections: d.wireframe.sections.map((s) => ({ name: s.name, chars: s.html.length })) });

export const planAdapter: ModuleAdapter<PlanChange> = {
  id: "plan",

  async create(ctx, input) {
    // AI 新建只带输入（intake）；三幕的内容一律走候选
    const ui = await uiOf(ctx.userId);
    return createPlan(ctx, { name: input.name, initial: input.initial }, ui);
  },

  async read(ctx, id, q) {
    const p = await loadPlan(ctx, id);
    const d = p.draft;
    const part = q?.part?.trim();
    if (part?.startsWith("candidate")) {
      const act = part.split(":")[1] ?? "";
      if (!isPlanAct(act)) fail(400, "part 写 candidate:messaging / candidate:outline / candidate:wireframe", undefined, { code: "invalid_part" });
      const row = await candidateRow(ctx, p.row.id, act as PlanAct);
      if (!row) return { rev: p.row.draftRev, content: { act, candidate: null } };
      const pc = await planContext(ctx, d);
      return { rev: p.row.draftRev, content: await candidateView(ctx, d, row, pc) };
    }
    const pc = await planContext(ctx, d);
    // 构成读带已采用文案的简报；线框读不带已采用文案的（构成里的文案可能被人改过，以构成为准）
    if (part === "brief") return { rev: p.row.draftRev, content: { brief: renderBrief(d.messaging, "outline") } };
    if (part === "brief:wireframe") return { rev: p.row.draftRev, content: { brief: renderBrief(d.messaging, "wireframe") } };
    if (part === "intake") return { rev: p.row.draftRev, content: { intake: d.intake, materials: pc.material } };
    if (isPlanAct(part)) return { rev: p.row.draftRev, content: { [part]: d[part], gaps: gapsOf(part, d, d[part], pc.hasData).map((g) => g.text), candidate: (await candidateSummaries(ctx, p, pc))[part] ?? null } };
    const { outdatedOf, resolveRefs } = await import("./refs.ts");
    // 构成要读的：页面偏好（给模型的说明）与方法（预设读技能里的文件；团队自建的是一条背景记录，内容现取）
    const { renderPreferences } = await import("../../shared/plans/preferences.ts");
    const { parseMethodology, methodologyFile } = await import("../../shared/plans/methodology.ts");
    const mref = parseMethodology(d.intake.methodology);
    const methodology =
      mref?.kind === "preset"
        ? { kind: "preset", slug: mref.slug, skill: "plan-outline", file: methodologyFile(mref.slug, d.intake.language) }
        : mref?.kind === "object"
          ? { kind: "team", ...(await resolveRefs(ctx, [{ kind: "object", id: mref.oid, title: "methodology" }]).then((r) => (r[0]?.missing ? { missing: true } : { content: r[0]?.content }))) }
          : null;
    return {
      rev: p.row.draftRev,
      content: {
        stage: stageOf(d),
        canLeave: leaveState(d),
        outdated: outdatedOf(d, pc.digests),
        language: d.intake.language,
        skills: { lpType: lpTypeSkillOf(d.intake.lpType), taste: tasteSkillOf(d.intake.language) },
        intake: d.intake,
        materials: pc.material,
        materialHasData: pc.hasData,
        messaging: d.messaging,
        // 画像 ↔ 本体人群（站内触达用；没有关联时不出现）
        ...(d.personaAudiences?.length ? { personaAudiences: d.personaAudiences } : {}),
        outline: d.outline,
        wireframe: wireframeBrief(d),
        outlineGuide: { preferences: renderPreferences(d.outline.preferences), methodology },
        gaps: { messaging: gapsOf("messaging", d, d.messaging, pc.hasData).map((g) => g.text), outline: gapsOf("outline", d, d.outline, pc.hasData).map((g) => g.text), wireframe: d.outline.sections.length ? gapsOf("wireframe", d, d.wireframe, pc.hasData).map((g) => g.text) : [] },
        candidates: await candidateSummaries(ctx, p, pc),
      },
    };
  },

  async applyChange(ctx, id, baseRev, change, label, meta) {
    const p = await loadPlan(ctx, id, "edit");
    if (p.row.draftRev !== baseRev) staleRev(p.row.draftRev);
    const c = (change && typeof change === "object" ? change : {}) as PlanChange;
    const ui = await uiOf(ctx.userId);
    // ── 改输入：直接写
    if (c.intake !== undefined && c.act === undefined) {
      const intake = normalizeIntake({ ...p.draft.intake, ...(c.intake as object) }, p.draft.intake.language);
      const next = { ...p.draft, intake };
      const rev = await writeDraft(ctx, p.row.id, baseRev, next);
      return { rev, summary: [translate(ui, msg("改了企划的输入"))], event: { draft: next } };
    }
    // ── 一幕的对象序列：写成候选
    if (!isPlanAct(c.act)) fail(400, "change 要写 { act: messaging / outline / wireframe, objects: [...] }，或 { intake: {...} } 改输入", undefined, { code: "invalid_change", details: { example: CHANGE_EXAMPLE } });
    const act = c.act as PlanAct;
    const objects = objectsOf(c.objects);
    if (!objects.length) fail(400, "objects 是空的：一笔改动至少一个对象", undefined, { code: "invalid_change", details: { example: CHANGE_EXAMPLE } });
    if (objects.length > MAX_OBJECTS) fail(400, "一笔最多 {n} 个对象，分几笔交", { n: MAX_OBJECTS }, { code: "invalid_change" });
    const d = p.draft;
    // 离开条件也约束 AI（§5.4-9）：构成基于采用过的诉求设计、线框基于至少 3 块的构成
    if (act === "outline" && !leaveState(d).messaging) fail(409, "诉求设计里还没有采用过画像：先让用户采用诉求设计的候选，再写构成", undefined, { code: "plan_step_locked", details: { need: "messaging" } });
    if (act === "wireframe" && !leaveState(d).outline) fail(409, "构成还不到 {n} 块（以采用过的为准）：先让用户采用构成，再画线框", { n: MIN_OUTLINE_SECTIONS }, { code: "plan_step_locked", details: { need: "outline" } });
    const pc = await planContext(ctx, d);
    // 基线：同一个会话、还没作废的候选接着叠；否则从定稿开始
    const existing = await candidateRow(ctx, p.row.id, act);
    const prev = existing ? await loadCandidate(ctx, existing) : null;
    const continueOn = !!existing && !!prev && !candidateStale(existing, prev.units, d, pc.digests) && !!meta?.sessionId && existing.sessionId === meta.sessionId;
    // 接着叠：诉求设计以**现在的定稿**为底，只带上旧候选动过的单元（审阅期间用户标的文案状态、核心文案不会被旧候选盖回）；
    // 构成 / 线框整幕判作废，能接着叠就说明定稿没变，旧候选本身就是底
    const base = continueOn ? (act === "messaging" && prev!.units ? mergeItems("messaging", d.messaging, prev!.content, prev!.units) : prev!.content) : d[act];
    const outlineNames = d.outline.sections.map((s) => s.name);
    const r =
      act === "messaging"
        ? applyMessagingObjects(base as PlanDraft["messaging"], objects, () => randomUUID())
        : act === "outline"
          ? applyOutlineObjects(base as PlanDraft["outline"], objects)
          : applyWireframeObjects(base as PlanDraft["wireframe"], objects, outlineNames);
    if (r.errors.length) fail(400, "这笔改动有不合法的对象，没有生效：{errors}", { errors: r.errors.slice(0, 8).join(" ") }, { code: "invalid_objects", details: { errors: r.errors.slice(0, 20) } });
    let next = r.next;
    // 受众分析的冷 / 热流量构成只在素材里有实测数据时才留（§10.3：有数据才显示；素材里没有数据时比例只能是编的）
    if (act === "outline" && !pc.hasData) {
      const o = next as PlanDraft["outline"];
      next = { ...o, audience: o.audience.map(({ traffic: _t, ...a }) => a) };
    }
    if (act === "wireframe") {
      const w = next as PlanDraft["wireframe"];
      const touched = new Set(r.touched.filter((t) => t.startsWith("wf:")).map((t) => t.slice(3)));
      const checked = checkedWireframeSections(w.sections.filter((s) => touched.has(s.name)));
      next = { ...w, sections: w.sections.map((s) => checked.find((x) => x.name === s.name) ?? s) };
    }
    // 诉求设计按条目：这份候选涉及哪些单元（之前累积的 + 这一笔动到的；reset 动到全部画像、卡片、诉求轴、时代气氛）
    let units: string[] | null = null;
    if (act === "messaging") {
      const m = next as PlanDraft["messaging"];
      const touched = new Set(continueOn ? (prev!.units ?? []) : []);
      for (const t of r.touched) {
        if (t === "reset") {
          for (const x of [...d.messaging.personas, ...m.personas]) touched.add(`persona:${x.name}`);
          for (const x of [...d.messaging.overview, ...m.overview]) touched.add(`card:${x.facet}`);
          touched.add("axes");
          touched.add("zeitgeist");
        } else touched.add(t);
      }
      units = [...touched];
    }
    const baseKey = baseKeyOf(act, d, pc.digests, units);
    const request = typeof c.request === "string" ? c.request.trim().slice(0, 2000) : "";
    const hash = await putCandidate(ctx, p.row.id, act, next, {
      units,
      baseKey,
      baseRev,
      inputDigest: act === "messaging" ? null : pc.digests[act],
      label: continueOn ? existing!.label : label,
      trigger: "chat",
      prompt: request || (continueOn ? existing!.prompt : null),
      sessionId: meta?.sessionId ?? null,
    });
    const items = candidateItems(act, d, { content: next, units });
    const gaps = gapsOf(act, d, next, pc.hasData);
    // i18n-ignore：给模型看的结果说明
    const summary = [
      `写成了「${act}」的待采用候选（hash ${hash.slice(0, 12)}…，${items.length} 项与定稿不同），定稿没变（rev 仍是 ${p.row.draftRev}）。`,
      ...(gaps.length ? [`还缺：${gaps.map((g) => g.text).join(" ")} 先补写这些对象（同一个对话里接着交，会叠到这份候选上；最多补两轮，仍缺就如实告诉用户缺什么）。`] : ["内容完整。"]),
      "请用户在企划里对照后采用；用户在对话里明确说「就用这个 / 采用」时，用 module_adopt 带上这个 hash 采用。",
    ];
    return { rev: p.row.draftRev, summary, event: { candidate: { act, hash } }, candidate: { act, hash, items, gaps } };
  },

  async adopt(ctx, id, input, meta) {
    if (!isPlanAct(input.act)) fail(400, "act 只能是 messaging / outline / wireframe", undefined, { code: "invalid_change" });
    const ui = await uiOf(ctx.userId);
    const r = await adoptCandidate(ctx, id, { act: input.act as PlanAct, hash: input.hash, ...(input.items ? { items: input.items } : {}) }, { source: "ai", sessionId: meta?.sessionId ?? null }, ui);
    return { rev: r.rev, summary: [r.label, `采用了 ${r.adopted.length} 项。`], event: { draft: r.draft } };
  },

  async snapshot(ctx, id) {
    const p = await loadPlan(ctx, id);
    return { rev: p.row.draftRev, snapshot: p.text };
  },

  async restore(ctx, id, snapshot, baseRev) {
    const p = await loadPlan(ctx, id, "edit");
    if (p.row.draftRev !== baseRev) staleRev(p.row.draftRev);
    const { parseDraft } = await import("../../shared/plans/schema.ts");
    // 撤回不动交接记录（做过的页面不会因为撤回企划而消失）
    const draft = { ...parseDraft(snapshot, p.draft.intake.language), handoffs: p.draft.handoffs };
    const rev = await writeDraft(ctx, p.row.id, baseRev, draft);
    return { rev, event: { draft } };
  },

  async publish() {
    fail(400, "企划不发布：要做成落地页时在企划里点「做成页面」", undefined, { code: "plan_not_publishable" });
  },

  async publishPreview(ctx) {
    const ui = await uiOf(ctx.userId);
    return { summary: [], blocking: [translate(ui, msg("企划不发布：要做成落地页时在企划里点「做成页面」"))] };
  },

  async stats(ctx, id) {
    const p = await loadPlan(ctx, id);
    const d = p.draft;
    const n = (s: string) => d.messaging.copies.filter((c) => c.status === s).length;
    return {
      stage: stageOf(d),
      canLeave: leaveState(d),
      personas: d.messaging.personas.length,
      copies: { adopted: n("adopted"), candidate: n("candidate"), avoided: n("avoided") },
      outlineSections: d.outline.sections.length,
      wireframeSections: d.wireframe.sections.length,
      handoffs: d.handoffs.length,
    };
  },
};

registerModuleAdapter(planAdapter);
