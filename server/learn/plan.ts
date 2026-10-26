// 学一下的「算一遍」（docs/superpowers/specs/2026-10-26-l-design.md §3 / §4.1）：出确认卡前、确认后执行前各算一次（不信前端传回的卡片内容）。
//   1. 条目合格：1–8 条、类别、必填（主推要商品、口径要叫法）、日期格式；
//   2. 原话核对：每条的 quote 必须是原文里的一句（shared/declared/quote.ts verifyQuote，与语言无关）；段号按原话在原文里的位置算；
//   3. 去哪：能写团队的直接写（背景信息按本体编辑权限、团队记忆与口径按编辑者以上），成员的团队条目交给所有者（拍板事项 5）；
//      只关于自己的写个人记忆；记不进去的（没有公共本体、个人记忆关着）带原因、默认不勾；
//   4. 冲突：replaces 指向的已有条目（或 similarTo 找到的同期条目）就是卡上的「现在」，由服务端读出。
import type { ToolContext } from "../engine/tools.ts";
import { CallRefused } from "../engine/approval.ts";
import type { Context } from "../store";
import { repo } from "../db/data-source.ts";
import { Users } from "../db/entities.ts";
import { msg } from "../../shared/i18n/index.ts";
import { verifyQuote } from "../../shared/declared/quote.ts";
import { fold } from "../../shared/text/fold.ts";
import { graphemeLength } from "../../shared/text/segment.ts";
import { MEMORY_CONTENT_MAX, memoryRejectReason } from "../../shared/personal-memory.ts";
import type { ObjectTypeDef } from "../../shared/ontology/types.ts";
import { LEARN_CONTEXT_TEMPLATE, LEARN_MAX_ITEMS, isContextKind, isLearnKind, paragraphOf, type LearnCardData, type LearnCardItem, type LearnItemInput, type LearnRoute, type LearnText } from "../../shared/learn.ts";
import { sourceTexts, type LearnSource, type SourceText } from "./source-text.ts";

export type SaveArgs = { title: string; source: LearnSource; items: LearnItemInput[]; same?: number; unclear?: string[]; skip?: number[] };
export type PlannedItem = LearnCardItem & {
  input: LearnItemInput;
  /** 背景信息：写进哪一类（已有的类型名；newType 时是模板名） */
  typeName?: string;
  templateId?: string;
  /** 背景信息：要写的行（主推每个商品一行） */
  rows?: Record<string, unknown>[];
  /** 替换的已有条目 */
  replaceOid?: string;
  replaceRow?: Record<string, unknown>;
};
export type LearnPlan = { card: LearnCardData; items: PlannedItem[]; source: SourceText & { name: string }; ownerId: string; ownerName: string };

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const YMD = /^\d{4}-\d{2}-\d{2}$/;
/** 原话最少几个字（字素） */
export const QUOTE_MIN = 6;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isTeamWriter = (ctx: Context) => ctx.role === "owner" || ctx.role === "editor";

/** 显示名（找不到时空串） */
export async function userName(userId: string): Promise<string> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, name: true } });
  return u?.name ?? "";
}

/** 一条背景信息要写的行（按模板的字段名；来源另记） */
export function contextRows(kind: LearnItemInput["kind"], it: LearnItemInput): Record<string, unknown>[] {
  const dates = { ...(it.start ? { start_date: it.start } : {}), ...(it.end ? { end_date: it.end } : {}) };
  if (kind === "strategy") return [{ principle: it.title, detail: it.after, ...dates }];
  if (kind === "decision") return [{ decision: it.title, reason: it.after, ...(it.start ? { decision_date: it.start } : {}) }];
  if (kind === "featured") return (it.products ?? []).map((p) => ({ product: String(p).trim().slice(0, 120), reason: it.after, ...dates })).filter((r) => r.product);
  return [];
}

/** 卡上要显示的条目（不含内部字段） */
export function cardItemOf(p: PlannedItem): LearnCardItem {
  const { input: _i, typeName: _t, templateId: _tp, rows: _r, replaceOid: _o, replaceRow: _rr, ...card } = p;
  return card;
}

export async function planLearning(tc: ToolContext, a: SaveArgs): Promise<LearnPlan> {
  const items = Array.isArray(a?.items) ? a.items : [];
  if (!items.length) throw new CallRefused("items 是空的：没有和现在不一样的就不要调用 save_learnings，直接告诉用户这份里没有新东西、对上了哪几条。");
  if (items.length > LEARN_MAX_ITEMS) throw new CallRefused(`一张卡最多 ${LEARN_MAX_ITEMS} 条：把同一类的合并成一条（例如主推商品写进同一条的 products），再调。`);
  const bad: string[] = [];
  items.forEach((it, i) => {
    const n = `第 ${i + 1} 条`;
    if (!isLearnKind(it?.kind)) bad.push(`${n}的 kind 只能是 strategy / decision / featured / note / definition / preference`);
    for (const k of ["title", "after", "usage", "quote"] as const) if (!str(it?.[k], 2000)) bad.push(`${n}缺 ${k}`);
    if (it?.kind === "featured" && !(it.products ?? []).some((p) => String(p ?? "").trim())) bad.push(`${n}是主推：products 写商品名`);
    if (it?.kind === "definition" && !str(it.term, 80)) bad.push(`${n}是口径：term 写指标叫法`);
    for (const k of ["start", "end"] as const) if (it?.[k] && !YMD.test(String(it[k]))) bad.push(`${n}的 ${k} 写成 YYYY-MM-DD`);
  });
  if (bad.length) throw new CallRefused(`没出确认卡：${bad.join("；")}。`);

  const src = await sourceTexts(tc, a.source);
  // 原话至少 QUOTE_MIN 个字（两三个字的「预算」「Meta」给不了出处），整句落在原文的一段里
  const quoteBad = items.map((it, i) => (graphemeLength(fold(String(it.quote ?? ""))) >= QUOTE_MIN && verifyQuote(it.quote, src.texts) ? null : i + 1)).filter((x): x is number => x !== null);
  if (quoteBad.length)
    throw new CallRefused(`没出确认卡：第 ${quoteBad.join("、")} 条的 quote 在原文里找不到。quote 要从原文里照抄一句（原文的语言、原样的字），不要改写、翻译或拼接两处。`);

  const ctx = tc.ctx;
  const teamWriter = isTeamWriter(ctx);
  const { workspaceOwner } = await import("../assets/repo.ts");
  const ownerId = await workspaceOwner(ctx.workspaceId);
  const ownerName = (await userName(ownerId)) || "—";
  const { memoryActive, workspaceMemoryEnabled } = await import("../memory/store.ts");
  const memOn = (await memoryActive({ workspaceId: ctx.workspaceId, userId: ctx.userId })).memory;
  const memOff: LearnText | null = memOn ? null : (await workspaceMemoryEnabled(ctx.workspaceId)) ? { m: msg("learn::你的个人记忆关着（在「个性化」里打开）") } : { m: msg("learn::个人记忆在这个工作空间关着") };

  // 背景信息：公共本体在不在、能不能改
  const ctxTools = await import("../ontology/context/tools.ts");
  const rt = await ctxTools.runtimeOf(tc).catch(() => null);
  const { getOntology } = await import("../ontology/defs.ts");
  const editable = new Map<string, boolean>();
  const canEdit = async (ontologyId: string) => {
    if (!editable.has(ontologyId))
      editable.set(
        ontologyId,
        await getOntology(asUser(ctx), ontologyId, { need: "edit" }).then(
          () => true,
          () => false,
        ),
      );
    return editable.get(ontologyId)!;
  };
  const { rowsOf } = await import("../ontology/context/retrieve.ts");
  const { similarTo } = await import("../ontology/context/similar.ts");
  const { contextTemplateOf, contextTypeFromTemplate } = await import("../ontology/context/templates.ts");

  const out: PlannedItem[] = [];
  for (const [index, it] of items.entries()) {
    const base = {
      index,
      kind: it.kind,
      title: str(it.title, 200),
      after: str(it.after, 600),
      usage: str(it.usage, 300),
      quote: str(it.quote, 400),
      paragraph: paragraphOf(src.full, it.quote),
      before: str(it.before, 400) || null,
      ...(it.start ? { start: it.start } : {}),
      ...(it.end ? { end: it.end } : {}),
      input: it,
    };
    if (isContextKind(it.kind)) {
      const templateId = LEARN_CONTEXT_TEMPLATE[it.kind]!;
      if (!rt) {
        out.push({ ...base, route: "team", templateId, disabled: { m: msg("learn::还没有公共本体，接上数据后才能记进背景信息") } });
        continue;
      }
      const t = ctxTools.contextTypeByTemplate(rt, templateId);
      const team = t ? await canEdit(t.ontologyId) : await canEdit("core");
      const route: LearnRoute = team ? "team" : "owner";
      const def: ObjectTypeDef = t ?? contextTypeFromTemplate(contextTemplateOf(templateId)!, { has: () => true });
      const rows = contextRows(it.kind, it);
      for (const r of rows) {
        const c = ctxTools.checkEntry(def, r, "insert");
        if (c.problems.length) bad.push(`第 ${index + 1} 条：${c.problems.join("、")}`);
      }
      let replaceOid: string | undefined;
      let replaceRow: Record<string, unknown> | undefined;
      if (t && it.kind !== "featured") {
        const { rows: existing } = await rowsOf(asUser(ctx), rt, t).catch(() => ({ rows: [] as Record<string, unknown>[] }));
        if (it.replaces) {
          replaceRow = existing.find((r) => String(r._oid) === String(it.replaces));
          if (!replaceRow) bad.push(`第 ${index + 1} 条的 replaces 不是「${t.title}」里的条目（用查背景信息给的 id）`);
        } else replaceRow = similarTo(t, existing, rows[0] ?? {})[0]?.row;
        replaceOid = replaceRow ? String(replaceRow._oid) : undefined;
      }
      out.push({
        ...base,
        route,
        templateId,
        typeName: t?.name ?? contextTemplateOf(templateId)!.name,
        rows,
        ...(t ? {} : team ? { newType: true } : {}),
        ...(replaceRow ? { replaceOid, replaceRow, conflict: true, ...(it.end && !replaceRow.end_date ? { override: true } : {}), before: String(replaceRow[def.titleProperty] ?? base.before ?? "").slice(0, 400) || base.before, beforeAt: Number(replaceRow._createdAt) || undefined } : {}),
        ...(route === "owner" && memOff ? { personalOff: true } : {}),
      });
      continue;
    }
    if (it.kind === "preference") {
      // 记忆写不进去的（太长、含密钥或个人信息）出卡前就写明原因
      const why = memOff ? null : memoryRejectReason(base.after, { agentWritten: false });
      const bad: LearnText | null = memOff ?? (why === "too_long" ? { m: msg("learn::太长了，记忆每条最多 {n} 字"), p: { n: MEMORY_CONTENT_MAX } } : why ? { m: msg("learn::这条不适合记成记忆（含密钥、个人信息之类）") } : null);
      out.push({ ...base, route: "personal", ...(bad ? { disabled: bad } : {}) });
      continue;
    }
    // 团队记忆、口径：编辑者以上直接写（口径在对话里经本体变更卡），成员交给所有者
    const route: LearnRoute = teamWriter ? "team" : "owner";
    out.push({ ...base, route, ...(route === "owner" && memOff && it.kind !== "definition" ? { personalOff: true } : {}) });
  }
  if (bad.length) throw new CallRefused(`没出确认卡：${bad.join("；")}。`);
  // 不出现「交给自己」：所有者本人走不到 owner 路线（能改公共本体）；万一（公共本体被设成别人管）也照常交给所有者
  const name = str(a.title, 120) || src.name || "—";
  const card: LearnCardData = {
    source: name,
    same: Math.max(0, Math.min(99, Math.round(Number(a.same) || 0))),
    unclear: (Array.isArray(a.unclear) ? a.unclear : []).map((x) => str(x, 200)).filter(Boolean).slice(0, 3),
    items: out.map(cardItemOf),
    ...(out.some((x) => x.route === "owner") ? { owner: ownerName } : {}),
  };
  return { card, items: out, source: { ...src, name }, ownerId, ownerName };
}
