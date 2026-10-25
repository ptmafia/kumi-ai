// 对话式上手在会话页里的纯函数（OnboardingNote / OnboardingResume 用，便于测试）。
import { remaining, STEP_TITLE, TRACK_STEPS, type OnboardingNoteDetails, type OnboardingState, type OnboardingStep } from "../../../shared/onboarding";

type Item = { type: string; id: string; data?: unknown };
type TurnLike = { items: readonly Item[] };

const onboardingItems = (turns: readonly TurnLike[]) =>
  turns.flatMap((t) => t.items).filter((i): i is { type: "onboarding"; id: string; data: OnboardingNoteDetails } => i.type === "onboarding");

/** 现在能点的那一条：会话里最后一条、步骤等于当前步骤的 Kumi 说明（之前问过的同一步只留着文字） */
export function activeNoteId(turns: readonly TurnLike[], state: OnboardingState | null): string | null {
  if (!state?.current) return null;
  const hit = onboardingItems(turns)
    .filter((i) => i.data.step === state.current)
    .at(-1);
  return hit?.id ?? null;
}

/**
 * 输入框上方「接着做」那一行要不要出：上手还没走完、没在等一次运行结束（建规则、试一个），而且能点的那一条已经不在会话最后
 * （中途打字问了别的）或者根本没有（被删了）。dismissed：这次已经关掉过
 */
export function resumeView(turns: readonly TurnLike[], state: OnboardingState | null, o: { dismissed: boolean; running: boolean }): { step: OnboardingStep; left: number; title: string } | null {
  if (!state?.current || o.dismissed || o.running) return null;
  if (state.await && (state.await.kind === "today" || state.await.kind === "try")) return null;
  const active = activeNoteId(turns, state);
  const last = turns.at(-1)?.items.at(-1);
  if (active && last?.id === active) return null;
  return { step: state.current, left: remaining(state).length, title: STEP_TITLE[state.current] };
}

/** 第几步（① ② ③…）：按这条线的步骤顺序（这里没出现的步骤不占号）；收尾那一句、诞生记录没有 */
export function stepNumber(state: Pick<OnboardingState, "track" | "na"> | null, step: OnboardingNoteDetails["step"]): string | null {
  if (!state || step === "closing" || step === "birth") return null;
  const i = TRACK_STEPS[state.track].filter((x) => !(state.na ?? []).includes(x)).indexOf(step);
  return i < 0 ? null : "①②③④⑤⑥⑦⑧"[i];
}

/**
 * 角色这一步在输入框里打的一句话交给孵化（h 流第三节：模板对不上时）：只认一句普通的话——带附件、引用、/ 命令、@ 了别的 Agent、
 * 选了「让 Kumi 搭」、正在运行、不在角色这一步时照常发（返回 null）。返回去掉首尾空白的那句话。
 */
export function describeText(state: Pick<OnboardingState, "current" | "await"> | null, o: { draft: string; attachments: number; references: number; running: boolean; mentioned: boolean; build: boolean }): string | null {
  if (state?.current !== "role" || state.await) return null;
  const text = o.draft.trim();
  // 太长的不是「一句话」（服务端 1–500 字）：照常发给 Kumi，不卡在孵化上
  if (!text || text.length > 500 || text.startsWith("/") || o.attachments || o.references || o.running || o.mentioned || o.build) return null;
  return text;
}
