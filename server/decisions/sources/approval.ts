/**
 * 「等你处理」· 确认（会话里停在确认卡上的运行）：只给运行发起人。
 * 推荐 = 卡上准备好的操作；理由 = 你在会话里的原话 + 卡上的预估（预览里第一行「前 → 后」）。
 * 拍板复用 decideApproval：允许（平台操作，界面先等 5 秒）/ 不，改成…（交回对话）/ 拒绝。通用工具没有反向动作，执行后不给「恢复原样」。
 */
import { msg } from "../../../shared/i18n/index.ts";
import { dt, type DecisionItem, type DecisionText } from "../../../shared/decisions.ts";
import { registerDecisionSource } from "../registry.ts";
import { json, myWaitingActions } from "./common.ts";

type Preview = { data?: { ontologyAction?: { title?: string; object?: { title?: string } }; rows?: { label?: string; before?: unknown; after?: unknown }[] }; impact?: { label?: string; value?: unknown }[] };

const shown = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v).slice(0, 40) : String(v).slice(0, 40));

/** 要定什么：本体动作写「{动作}「{对象}」」，其余用卡片的名字 */
export function approvalTitle(name: string, p: Preview | null): DecisionText {
  const oa = p?.data?.ontologyAction;
  if (oa?.title && oa.object?.title) return dt(msg("decisions::{action}「{object}」"), { action: oa.title, object: oa.object.title });
  if (oa?.title) return dt(msg("decisions::{action}"), { action: oa.title });
  return { m: name };
}

/** 卡上的预估：第一行「前 → 后」，没有就第一项影响 */
function estimate(p: Preview | null): string | null {
  const r = p?.data?.rows?.find((x) => x && x.label);
  if (r) return `${r.label} ${shown(r.before)} → ${shown(r.after)}`;
  const i = p?.impact?.find((x) => x && x.label);
  return i ? `${i.label} ${shown(i.value)}` : null;
}

registerDecisionSource({
  kind: "approval",
  async list(ctx, now) {
    if (ctx.role === "viewer") return [];
    return (await myWaitingActions(ctx, now, "approval")).map(({ row, sessionId, sessionName, lastWords }): DecisionItem => {
      const p = json<Preview | null>(row.preview, null);
      const title = approvalTitle(row.name, p);
      const est = estimate(p);
      const reason = lastWords && est ? dt(msg("decisions::你在会话里说：「{words}」；卡上的预估：{estimate}"), { words: lastWords, estimate: est }) : lastWords ? dt(msg("decisions::你在会话里说：「{words}」"), { words: lastWords }) : est ? dt(msg("decisions::卡上的预估：{estimate}"), { estimate: est }) : null;
      return {
        id: `approval:${row.id}`,
        kind: "approval",
        urgency: "blocking",
        title,
        blocker: dt(msg("decisions::会话「{session}」· Kumi 做到一半，等你点头"), { session: sessionName }),
        since: Number(row.createdAt),
        score: 80,
        ...(reason ? { recommendation: { text: est ? dt(msg("decisions::按卡上的执行：{estimate}"), { estimate: est }) : dt(msg("decisions::按卡上准备好的执行")), reason: lastWords ? dt(msg("decisions::你在会话里说：「{words}」"), { words: lastWords }) : reason, source: dt(msg("decisions::会话「{session}」"), { session: sessionName }), actionId: "approve" } } : {}),
        actions: [
          { id: "approve", label: dt(msg("decisions::允许执行")), undo: "delay", primary: true },
          { id: "revise", label: dt(msg("decisions::不，改成…")), undo: "none", input: { placeholder: dt(msg("decisions::比如：改成降到 ¥1,000，周末再看")), required: true, submit: dt(msg("decisions::发给 Kumi")), hint: dt(msg("decisions::Kumi 会按这句重新准备，在会话「{session}」里接着做"), { session: sessionName }) } },
          { id: "reject", label: dt(msg("decisions::拒绝")), undo: "none" },
        ],
        link: { name: "chat", sessionId },
      };
    });
  },
  async decide(ctx, { item, action, input }) {
    const { decideApproval } = await import("../../engine/approval.ts");
    const actionId = item.id.slice("approval:".length);
    if (action.id === "approve") {
      await decideApproval(ctx, actionId, true);
      return { done: dt(msg("decisions::已允许，Kumi 接着做")) };
    }
    if (action.id === "revise") {
      await decideApproval(ctx, actionId, false, input ?? "", undefined, { revise: true });
      return { done: dt(msg("decisions::已把你的意见交回对话：{text}"), { text: (input ?? "").slice(0, 80) }) };
    }
    await decideApproval(ctx, actionId, false, "");
    return { done: dt(msg("decisions::已拒绝，没有执行")) };
  },
});
