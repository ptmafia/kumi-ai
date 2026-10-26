/**
 * 「等你处理」的来源：成员学到的团队说法（kind learned，有空再看；契约 docs/superpowers/specs/2026-10-26-decision-contract.md §4，
 * 学一下设计 docs/superpowers/specs/2026-10-26-l-design.md §2「成员的旅程」/ §4.3）。
 *   - list：所有者 / 编辑者看得到别人交上来、还没定的批（一批一件）；推荐「记下」，理由逐条写要记的是什么（是什么：学完），以及会替换哪条现有记录；
 *     批里有背景信息（策略、决定、主推）时只给能改公共本体的人（不借这条路写团队背景信息）；
 *   - accept：团队那份写进去、成员自己那份收回（server/learn/service.ts acceptTeam，逐条占位，失败的留在清单里写明原因）；里面有口径的，
 *     替拍板的人开一个新对话，让 Kumi 把口径做成本体变更卡（检查过、发布后才生效），「在会话里看」去那个对话；
 *     撤回 = 团队那份拿掉、成员那份恢复、回到清单；
 *   - dismiss：不记（成员自己那份留着，改写成只对他生效）；先不：决策台自己管。
 * 文案三语在 shared/i18n/locales/{en,ja}/learn.ts。
 */
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { deferAction, dt, type DecisionItem, type DecisionText } from "../../../shared/decisions.ts";
import { isContextKind, type LearnKind } from "../../../shared/learn.ts";
import { decisionSource, registerDecisionSource } from "../registry.ts";
import { fail, type Context } from "../../store.ts";
import { log } from "../../log.ts";

const SCORE = 50;
/** 理由里每条写多长（是什么：学完） */
const CLIP = 40;
const clip = (s: string) => (s.length > CLIP ? s.slice(0, CLIP - 1) + "…" : s);

async function localeOf(userId: string): Promise<Locale> {
  const { repo } = await import("../../db/data-source.ts");
  const { Users } = await import("../../db/entities.ts");
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return u?.locale === "en" || u?.locale === "ja" ? u.locale : "zh";
}

/** 口径交给 Kumi：替拍板的人开一个新对话，说清要加的口径与出处；开不了返回 null（不影响别的条目记下） */
async function handDefinitions(ctx: Context, defs: { term: string; after: string; quote: string; who: string; source: string }[]): Promise<string | null> {
  if (!defs.length) return null;
  try {
    const locale = await localeOf(ctx.userId);
    const { kumiAgentId } = await import("../../engine/kumi.ts");
    const { createSession } = await import("../../engine/sessions.ts");
    const { runWithHarness } = await import("../../engine/wiring.ts");
    const agentId = await kumiAgentId(ctx, locale);
    const name = translate(locale, msg("learn::学一下：口径 · {source}"), { source: defs[0].source }).slice(0, 80);
    const s = await createSession(ctx, agentId, name, { kind: "conversation" });
    const lines = defs.map((d) => translate(locale, msg("learn::「{term}」：{after}（原话：「{quote}」）"), { term: d.term, after: d.after, quote: d.quote }));
    const text = translate(locale, msg("learn::把 {who} 从「{source}」学到的口径加进团队本体：{list}。做成本体变更卡，检查过、我发布后才生效。"), { who: defs[0].who, source: defs[0].source, list: lines.join("；") });
    await runWithHarness(ctx, agentId, s.id, text, { queue: true });
    return s.id;
  } catch (e) {
    log.warn("learn.definitions_handoff_failed", { error: String(e instanceof Error ? e.message : e).slice(0, 300) });
    return null;
  }
}

// 测试先注册了假的 learned 来源（tests/decisions-contract.test.ts）时不再注册，免得同一类注册两次
if (!decisionSource("learned"))
  registerDecisionSource({
    kind: "learned",
    async list(ctx: Context): Promise<DecisionItem[]> {
      if (ctx.role !== "owner" && ctx.role !== "editor") return [];
      const { pendingTeamBatches } = await import("../../learn/service.ts");
      const { userName } = await import("../../learn/plan.ts");
      const { getOntology } = await import("../../ontology/defs.ts");
      const canEditCore = await getOntology({ ...ctx, trusted: false }, "core", { need: "edit" }).then(
        () => true,
        () => false,
      );
      const out: DecisionItem[] = [];
      for (const b of await pendingTeamBatches(ctx)) {
        if (!canEditCore && b.rows.some((r) => isContextKind(r.kind as LearnKind))) continue;
        const who = (await userName(b.userId)) || "—";
        const n = b.rows.length;
        const personal = b.rows.some((r) => !!r.personalId);
        const defs = b.rows.filter((r) => r.kind === "definition").length;
        const conflict = b.rows.find((r) => !!r.before && (JSON.parse(r.input || "{}") as { replaceOid?: string }).replaceOid);
        // 逐条写要记的是什么（所有者拍板前要看得到内容）
        const list = b.rows.map((r) => `${clip(r.title)}：${clip(r.after)}`).join("；");
        const reason: DecisionText = conflict
          ? dt(msg("learn::要记的：{list}。第 {k} 条会替换现有的「{rule}」"), { list, k: Number(conflict.idx) + 1, rule: conflict.before ?? "" })
          : dt(msg("learn::要记的：{list}。每条都有「{source}」里的原话出处"), { list, source: b.sourceName });
        out.push({
          id: `learned:${b.batchId}`,
          kind: "learned",
          urgency: "later",
          title: dt(msg("learn::{who}想让团队记住「{source}」里的 {n} 条"), { who, source: b.sourceName, n }),
          blocker: personal ? dt(msg("learn::学一下 · 记给对方自己的已经生效")) : dt(msg("learn::学一下 · 定下来之前还没有生效")),
          since: b.createdAt,
          score: SCORE,
          recommendation: {
            text: defs ? dt(msg("learn::推荐记下 {n} 条（口径 {d} 条检查过才生效）"), { n, d: defs }) : dt(msg("learn::推荐记下 {n} 条"), { n }),
            reason,
            source: dt(msg("learn::学一下 · {name}"), { name: b.sourceName }),
            actionId: "accept",
          },
          actions: [
            { id: "accept", label: dt(msg("learn::按推荐记下 {n} 条"), { n }), undo: "revert" },
            { id: "dismiss", label: dt(msg("learn::不用")), undo: "none" },
            deferAction(),
          ],
        });
      }
      return out;
    },
    async decide(ctx, { item, action }) {
      const batchId = item.id.slice("learned:".length);
      const L = await import("../../learn/service.ts");
      if (action.id === "dismiss") {
        await L.dismissTeam(ctx, batchId);
        return { done: dt(msg("learn::不记了，对方自己的那份还在")) };
      }
      const r = await L.acceptTeam(ctx, batchId);
      // 一条都没记下：不写回执，原因原样交给界面（失败的那几条还在清单里）
      if (!r.accepted.length) {
        if (r.failed.length) fail(409, "这几条没能记下：{reason}", { reason: translate("zh", r.failed[0].m, r.failed[0].p) });
        fail(409, "这件事已经处理过了，或者已经不需要你定了");
      }
      const sessionId = await handDefinitions(ctx, r.definitions);
      const n = r.accepted.length;
      const done = r.definitions.length
        ? sessionId
          ? dt(msg("learn::已记下 {n} 条；口径 {d} 条 Kumi 在新对话里准备变更卡"), { n, d: r.definitions.length })
          : dt(msg("learn::已记下 {n} 条；口径 {d} 条没能交给 Kumi，在对话里说一声就行"), { n, d: r.definitions.length })
        : r.failed.length
          ? dt(msg("learn::已记下 {n} 条；{m} 条没记下，还在清单里"), { n, m: r.failed.length })
          : dt(msg("learn::已记下 {n} 条，团队以后都按这个来"), { n });
      return { done, revert: { label: dt(msg("learn::撤回")), data: { ids: r.accepted } }, ...(sessionId ? { link: { name: "chat" as const, sessionId } } : {}) };
    },
    async revert(ctx, { data }) {
      const L = await import("../../learn/service.ts");
      await L.undoAccept(ctx, ((data as { ids?: string[] } | null)?.ids ?? []).map(String));
      return { done: dt(msg("learn::已撤回，回到原来的版本")) };
    },
  });
