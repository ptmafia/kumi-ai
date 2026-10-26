/**
 * 「等你处理」· 提问（会话里 Kumi 在等一个回答）：只给运行发起人。
 * 推荐只在 Kumi 发问时标了推荐项（x-kumi-recommended）时写，理由 = 这题的 x-kumi-reason（模型声明），没写用推荐项的说明；都没有就只列选项。
 * 一题单选、其余题都有默认值或不必填、选项不超过 4 个（「自己填」不算）时，选项直接是按钮（answerQuestion 回答）；否则只给「在会话里回答」。
 */
import { msg } from "../../../shared/i18n/index.ts";
import { dt, type DecisionAction, type DecisionItem } from "../../../shared/decisions.ts";
import type { FormField, FormOption, FormSchema } from "../../../shared/schema-form.ts";
import { fail } from "../../store.ts";
import { registerDecisionSource } from "../registry.ts";
import { json, myWaitingActions } from "./common.ts";

/** 行内能回答的最多几个选项 */
export const QUESTION_INLINE_OPTIONS = 4;

type Choice = { key: string; options: { value: string; title: string; recommended: boolean; description?: string }[]; reason?: string };

const hasDefault = (f: FormField) => (f as { default?: unknown }).default !== undefined;

/** 这张表单能不能在行内答：一题单选（选项都能直接点），其余题有默认值或不必填 */
export function inlineChoice(form: FormSchema | undefined): Choice | null {
  const props = Object.entries(form?.properties ?? {});
  const required = new Set(form?.required ?? []);
  const singles = props.filter(([, f]) => f.type === "string" && ((f.oneOf?.length ?? 0) > 0 || (f.enum?.length ?? 0) > 0));
  if (singles.length !== 1) return null;
  const [key, f] = singles[0] as [string, Extract<FormField, { type: "string" }>];
  if (props.some(([k, x]) => k !== key && required.has(k) && !hasDefault(x))) return null;
  const opts: FormOption[] = f.oneOf ?? (f.enum ?? []).map((v) => ({ const: v, title: v }));
  if (opts.some((o) => o["x-kumi-other"])) return null;
  if (!opts.length || opts.length > QUESTION_INLINE_OPTIONS) return null;
  const reason = typeof f["x-kumi-reason"] === "string" && f["x-kumi-reason"].trim() ? f["x-kumi-reason"].trim() : undefined;
  return { key, options: opts.map((o) => ({ value: String(o.const), title: String(o.title ?? o.const), recommended: o["x-kumi-recommended"] === true, ...(o.description ? { description: String(o.description) } : {}) })), ...(reason ? { reason } : {}) };
}

/** 推荐项与理由（没有推荐项或说不出理由时 null）——行内答不了时也照样写推荐 */
export function questionRecommendation(form: FormSchema | undefined): { title: string; reason: string; index: number | null } | null {
  for (const f of Object.values(form?.properties ?? {})) {
    if (f.type !== "string" || !f.oneOf?.length) continue;
    const i = f.oneOf.findIndex((o) => o["x-kumi-recommended"] === true);
    if (i < 0) continue;
    const o = f.oneOf[i];
    const reason = (typeof f["x-kumi-reason"] === "string" && f["x-kumi-reason"].trim()) || (o.description ? String(o.description).trim() : "");
    if (!reason) return null;
    return { title: String(o.title ?? o.const), reason, index: i };
  }
  return null;
}

registerDecisionSource({
  kind: "question",
  async list(ctx, now) {
    if (ctx.role === "viewer") return [];
    return (await myWaitingActions(ctx, now, "question")).map(({ row, sessionId, sessionName }): DecisionItem => {
      const q = json<{ title?: string; form?: FormSchema }>(row.args, {});
      const choice = inlineChoice(q.form);
      const rec = questionRecommendation(q.form);
      const actions: DecisionAction[] = choice
        ? choice.options.map((o, i) => ({ id: `option:${i}`, label: dt(msg("decisions::{option}"), { option: o.title.slice(0, 40) }), undo: "none" as const }))
        : [{ id: "open", label: dt(msg("decisions::在会话里回答")), undo: "none", open: { name: "chat", sessionId } }];
      const recAction = choice && rec && rec.index !== null ? `option:${rec.index}` : choice ? null : "open";
      return {
        id: `question:${row.id}`,
        kind: "question",
        urgency: "blocking",
        title: dt(msg("decisions::{question}"), { question: String(q.title ?? row.name).slice(0, 80) }),
        blocker: dt(msg("decisions::会话「{session}」· Kumi 分析到一半，在等你这一个回答"), { session: sessionName }),
        since: Number(row.createdAt),
        score: 75,
        ...(rec && recAction ? { recommendation: { text: dt(msg("decisions::按「{option}」"), { option: rec.title.slice(0, 40) }), reason: dt(msg("decisions::{reason}"), { reason: rec.reason.slice(0, 160) }), actionId: recAction } } : {}),
        actions,
        link: { name: "chat", sessionId },
      };
    });
  },
  async decide(ctx, { item, action }) {
    const id = item.id.slice("question:".length);
    const { repo } = await import("../../db/data-source.ts");
    const { Actions } = await import("../../db/entities.ts");
    const row = await repo(Actions).findOneBy({ id, workspaceId: ctx.workspaceId });
    const q = json<{ form?: FormSchema }>(row?.args, {});
    const choice = inlineChoice(q.form);
    const i = Number(action.id.split(":")[1]);
    if (!choice || !action.id.startsWith("option:") || !choice.options[i]) fail(409, "这件事已经处理过了，或者已经不需要你定了");
    const values: Record<string, unknown> = {};
    for (const [k, f] of Object.entries(q.form?.properties ?? {})) if (hasDefault(f)) values[k] = (f as { default?: unknown }).default;
    values[choice.key] = choice.options[i].value;
    const { answerQuestion, FormAnswerError } = await import("../../engine/cards/ask-user.ts");
    try {
      await answerQuestion(ctx, id, { values: values as never });
    } catch (e) {
      if (e instanceof FormAnswerError) fail(400, "这个回答要在会话里补全，去会话里回答");
      throw e;
    }
    return { done: dt(msg("decisions::已回答「{option}」，Kumi 接着分析"), { option: choice.options[i].title.slice(0, 40) }) };
  },
});
