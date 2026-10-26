/**
 * 学一下界面的纯函数（设计 docs/superpowers/specs/2026-10-26-l-design.md §4）：确认卡勾选与主按钮、每条「写进」那一行、结果卡每行的状态字。
 * 文案都是源文案（t() 在组件里写），这里只决定用哪一句、带什么参数，方便静态测试。
 */
import { learnConfirmLabel, learnTargetLabel, type LearnBatchItem, type LearnBatchView, type LearnCardData, type LearnCardItem, type LearnText } from "../../../shared/learn.ts";
import { msg } from "../../../shared/i18n/index.ts";
import { formatDay } from "@/lib/format";

/** YYYY-MM-DD → 界面的日期写法（10/26，不是今年的带年份） */
export const fmtYmd = (ymd: string) => formatDay(Date.parse(`${ymd}T00:00:00`));
/** 今天（本机日期 YYYY-MM-DD） */
export const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** 参数里的 skip（用户勾掉的序号）；记不进去的那几条本来就不写，也算「没勾」 */
export const skipOf = (args: Record<string, unknown>): Set<number> => new Set((Array.isArray(args.skip) ? args.skip : []).map(Number).filter(Number.isFinite));
export const isChecked = (it: LearnCardItem, skip: Set<number>) => !it.disabled && !skip.has(it.index);

/** 勾 / 不勾一条：返回新的参数 */
export function toggleItem(args: Record<string, unknown>, index: number, on: boolean): Record<string, unknown> {
  const s = skipOf(args);
  if (on) s.delete(index);
  else s.add(index);
  const { skip: _old, ...rest } = args;
  return s.size ? { ...rest, skip: [...s].sort((a, b) => a - b) } : rest;
}

/** 主按钮：所有者「记下这 N 条」；成员「记下：A 条给我，B 条交给 X」；一条都没勾为 null（按钮不能点） */
export function confirmOf(card: LearnCardData, args: Record<string, unknown>): LearnText | null {
  const skip = skipOf(args);
  const on = card.items.filter((x) => isChecked(x, skip));
  return learnConfirmLabel({ self: on.filter((x) => x.route !== "owner").length, owner: on.filter((x) => x.route === "owner").length, ownerName: card.owner });
}

/** 「写进」那一行 */
export function targetLine(it: LearnCardItem, owner?: string): LearnText {
  if (it.route === "owner") return it.kind === "definition" ? { m: msg("learn::交给 {owner} · 定下来之前仍按现在的口径算"), p: { owner: owner ?? "" } } : { m: msg("learn::团队的 · 交给 {owner}"), p: { owner: owner ?? "" } };
  if (it.route === "personal") return it.disabled ? { m: msg("learn::记给你") } : { m: msg("learn::记给你 · 马上生效") };
  if (it.kind === "definition") return { m: msg("learn::写进：本体口径 · 检查过再生效") };
  return it.newType ? { m: msg("learn::写进：{target}（第一次用，会一起建好这一类）"), p: { target: learnTargetLabel(it.kind) } } : { m: msg("learn::写进：{target}"), p: { target: learnTargetLabel(it.kind) } };
}

/** 成员团队条目下面那一行：只在个人记忆关着时写（不能先对他生效）；平常的说法在卡头说一次（cardNote） */
export function ownerNote(_it: LearnCardItem, _owner?: string): LearnText | null {
  // 个人记忆关着的说法并进卡头（cardNote），每条下面不再重复
  return null;
}

/** 卡头一句（成员）：团队的由所有者定，先记给他、同时交给所有者；点头前他问到时先按新的算 */
export function cardNote(card: LearnCardData): LearnText | null {
  const team = card.items.filter((x) => x.route === "owner");
  if (!team.length) return null;
  // 个人记忆关着（或只有口径）：不能先对他生效，只说交给所有者
  if (team.every((x) => x.kind === "definition" || x.personalOff))
    return team.some((x) => x.personalOff) ? { m: msg("learn::团队的策略、记忆、主推和口径由 {owner} 定：你的个人记忆关着，所以先不对你生效，{owner} 定了以后全队都按新的来"), p: { owner: card.owner ?? "" } } : { m: msg("learn::团队的策略、记忆、主推和口径由 {owner} 定：Kumi 交给对方确认，定下来之后全队都按新的来"), p: { owner: card.owner ?? "" } };
  return { m: msg("learn::团队的策略、记忆和主推由 {owner} 定：Kumi 先记给你，同时交给对方确认。对方点头前，你问到时先按新的算（有生效日期的从那天起），并说明还没定"), p: { owner: card.owner ?? "" } };
}

/** 冲突那一句：带期限的临时取代；改写的会替换；成员的写和团队记录冲突（他改不了团队的） */
export function conflictNote(it: LearnCardItem, owner?: string): LearnText | null {
  if (!it.conflict) return null;
  if (it.route === "owner") return it.override ? { m: msg("learn::{owner} 定了以后，这段时间临时取代现在这条"), p: { owner: owner ?? "" } } : { m: msg("learn::{owner} 定了以后会替换现在这条"), p: { owner: owner ?? "" } };
  return it.override ? { m: msg("learn::这段时间临时取代现在这条，过了回到原来的") } : { m: msg("learn::会替换现在这条") };
}

/** 「以后」那一行的内容：模型写的 usage 自带「以后」开头时去掉（卡上已经有「以后：」） */
// i18n-ignore：快路——去掉模型在 usage 开头重复写的「以后」（中日英三种写法）；没命中就照原样显示，只是多一个「以后」
export const usageText = (usage: string) => usage.replace(/^\s*(以后|今後|from now on)[\s：:，,]*/i, "");

/** 结果卡标题 */
export function resultTitle(v: LearnBatchView): LearnText {
  // 对你已经生效的：写进去了的（所有者定过的团队那份也算）、交给所有者时先给你记的那份、所有者没采用但还留给你的
  const forYou = v.items.filter((x) => x.status === "active" || ((x.status === "pending_owner" || x.status === "declined") && x.personal));
  const toOwner = v.items.filter((x) => x.status === "pending_owner");
  const waiting = v.items.filter((x) => x.status === "awaiting_check");
  if (toOwner.length) {
    // 交给所有者的在前；对你已生效的只数现在就生效的（11/1 才开始的不算）
    const now = forYou.filter((x) => !(x.start && x.start > todayYmd())).length;
    return now ? { m: msg("learn::交给 {owner} {m} 条，等对方点头；{n} 条已对你生效"), p: { n: now, m: toOwner.length, owner: v.owner ?? "" } } : { m: msg("learn::交给 {owner} {m} 条，等对方点头"), p: { m: toOwner.length, owner: v.owner ?? "" } };
  }
  if (!forYou.length && !waiting.length) {
    const declined = v.items.find((x) => x.status === "declined");
    return declined ? { m: msg("learn::{owner} 没采用，这次没有记下"), p: { owner: declined.decidedBy ?? v.owner ?? "" } } : { m: msg("learn::都撤回了") };
  }
  if (!forYou.length) return { m: msg("learn::口径 {w} 条等检查和发布"), p: { w: waiting.length } };
  return waiting.length ? { m: msg("learn::记下了 {n} 条，以后回答和执行都会用上；口径 {w} 条等检查和发布"), p: { n: forYou.length, w: waiting.length } } : { m: msg("learn::记下了 {n} 条，以后回答和执行都会用上"), p: { n: forYou.length } };
}

export type RowTone = "ok" | "wait" | "muted" | "err";
/** 结果卡一行的状态字与色调 */
export function rowStatus(it: LearnBatchItem, owner?: string): { text: LearnText; tone: RowTone } {
  switch (it.status) {
    case "reverted":
      return { text: it.kind === "definition" ? { m: msg("learn::已撤回 · 对话里的变更卡不发布就不会生效") } : { m: msg("learn::已撤回") }, tone: "muted" };
    case "failed":
      return { text: it.error ?? { m: msg("learn::没记进去") }, tone: "err" };
    case "awaiting_check":
      // 成员的口径：变更卡在所有者那边，他做不了什么
      if (it.route === "owner") return { text: { m: msg("learn::{owner} 定了 · 等 {owner} 检查和发布"), p: { owner: it.decidedBy ?? owner ?? "" } }, tone: "wait" };
      return { text: { m: msg("learn::等检查和发布 · 在对话里确认变更卡") }, tone: "wait" };
    case "pending_owner":
      if (it.kind !== "definition" && it.personal && it.start && it.start > todayYmd()) return { text: { m: msg("learn::交给 {owner} · {date} 起先对你生效"), p: { owner: owner ?? "", date: fmtYmd(it.start) } }, tone: "wait" };
      return { text: it.kind === "definition" ? { m: msg("learn::交给 {owner} · 定下来之前仍按现在的口径算"), p: { owner: owner ?? "" } } : it.personal ? { m: msg("learn::交给 {owner} · 先对你生效"), p: { owner: owner ?? "" } } : { m: msg("learn::交给 {owner}"), p: { owner: owner ?? "" } }, tone: "wait" };
    case "declined":
      return { text: it.personal ? { m: msg("learn::{owner} 没采用，只对你生效"), p: { owner: it.decidedBy ?? owner ?? "" } } : { m: msg("learn::{owner} 没采用"), p: { owner: it.decidedBy ?? owner ?? "" } }, tone: "muted" };
    default:
      // 带生效日期、还没到的（双 11 期间的原则）：写几号起生效
      if (it.start && it.start > todayYmd()) return { text: { m: msg("learn::{date} 起生效"), p: { date: fmtYmd(it.start) } }, tone: "wait" };
      return { text: it.route === "owner" && it.decidedBy ? { m: msg("learn::{who} 定了，全队都按这个来"), p: { who: it.decidedBy } } : { m: msg("learn::已生效") }, tone: "ok" };
  }
}

/** 选了「+ → 学一下」时发出去的话：前面带上「学一下：」；什么都没写（只传了文件）时就是「学一下」 */
export function learnPrefix(text: string, tr: (m: string) => string): string {
  const body = text.trim();
  const head = tr(msg("learn::学一下："));
  return body ? head + body : tr(msg("learn::学一下"));
}
