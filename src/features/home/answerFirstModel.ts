// 首页「接上就答」的纯函数（AnswerFirst.tsx 用，便于测试）
import { localeTag, t } from "@/lib/i18n";
import type { AnswerFirstChoice, AnswerFirstOption, AnswerFirstState, FirstAnswer } from "../../../shared/ontology/answer-first.ts";

export type AnswerFirstView = { kind: "choose"; choices: AnswerFirstChoice[] } | { kind: "default" | "confirmed"; answer: FirstAnswer | null } | null;

/**
 * 要显示什么：要人选一个（choose）→ 选择卡；默认本体已生效（default）→ 数字卡 + 口径提示；刚在这里确认过（confirmed、手上还有数）→ 只留数字卡。
 * 其余（还没接平台、人搭的本体、打开时就已确认过）不占首页，照旧。
 */
export function answerFirstView(s: AnswerFirstState | null): AnswerFirstView {
  if (!s) return null;
  if (s.state === "choose" && s.choices?.length) return { kind: "choose", choices: s.choices };
  if (s.state === "default") return { kind: "default", answer: s.answer ?? null };
  if (s.state === "confirmed" && s.answer) return { kind: "confirmed", answer: s.answer };
  return null;
}

/** 候选的第二行：编号与同一条记录带上的币种（「act_2002 · JPY」） */
export const choiceOptionLine = (o: AnswerFirstOption): string => [o.value, ...Object.values(o.also ?? {})].join(" · ");

/** 「昨天（10/16）」：期间的叫法 + 按界面语言写的日期 */
export function periodText(a: Pick<FirstAnswer, "period" | "periodLabel">): string {
  const [y, m, d] = a.period.from.split("-").map(Number);
  if (!y || !m || !d) return a.periodLabel;
  const date = new Intl.DateTimeFormat(localeTag(), { month: "numeric", day: "numeric", timeZone: "UTC" }).format(Date.UTC(y, m - 1, d));
  return t("{label}（{date}）", { label: a.periodLabel, date });
}
