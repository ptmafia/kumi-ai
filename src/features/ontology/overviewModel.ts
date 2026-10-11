// 概览页的主行动区（计划 M2-9 第 1 条）：第一屏只回答三件事——这套本体是什么、现在能不能用、下一步做什么。
// 按状态给出唯一的主按钮；参考 Fivetran / Segment 的连接器概览：状态一句话 + 一个主按钮，管理项收在下面。
import { t } from "@/lib/i18n";
import type { StatusKey } from "./model";
import type { DataAccessItem } from "./templateModel";

/**
 * publish = 检查并发布；connect = 去接数据（交给本体构建助手，在一个对话里接平台、传表格）；ask = 去问问题（用在用的 Agent 开新会话）；
 * bind = 绑定到 Agent（去 Agent 页）；assistant = 交给构建助手继续；review = 先处理待处理（Agent 提出、还没通过的修改拦着发布）
 */
export type HeroAction = "publish" | "connect" | "ask" | "bind" | "assistant" | "review";

export function heroPlan(o: { status: StatusKey; canEdit: boolean; canPublish: boolean; gaps: number; agents: number; blocking?: number }): { primary: HeroAction | null; secondary: HeroAction[] } {
  const none = { primary: null, secondary: [] };
  if (o.status === "empty") return none;
  if (!o.canEdit) return o.status !== "draft" && o.agents > 0 ? { primary: "ask", secondary: [] } : none;
  if ((o.status === "draft" || o.status === "dirty") && o.blocking) return { primary: "review", secondary: [] };
  if (o.status === "draft" || o.status === "dirty") return o.canPublish ? { primary: "publish", secondary: ["assistant"] } : { primary: "assistant", secondary: [] };
  // 已发布：有 Agent 在用时问问题最要紧，缺的数据放次要（不一直催用户接他不用的平台）
  if (o.agents > 0) return { primary: "ask", secondary: o.gaps ? ["connect"] : [] };
  return o.gaps ? { primary: "connect", secondary: ["bind"] } : { primary: "bind", secondary: [] };
}

/** 缺口：接上后能多回答题的项（只有「同意存储后可答」的不算，P0 接不上） */
export const gapItems = (items: DataAccessItem[] | null | undefined): DataAccessItem[] => (items ?? []).filter((x) => x.questions.length > 0);

const gapPhrase = (x: DataAccessItem) => (x.kind === "upload" ? t("上传「{type}」", { type: x.label }) : t("接入 {platform}", { platform: x.label }));

/** 「去接数据」交给本体构建助手的预填：缺什么、各能多回答几道题，请它在这个对话里接好 */
export function connectPrefill(gaps: DataAccessItem[]): string {
  return t("帮我把本体还缺的数据接上：{list}。缺平台就在这个对话里接，缺表格就请我上传。", { list: gaps.map(gapPhrase).join(t("、")) });
}

/** 主行动区里「还缺」那一句：Shopify、「营销活动」 */
export const gapNames = (gaps: DataAccessItem[]) => gaps.map((x) => (x.kind === "upload" ? t("「{type}」", { type: x.label }) : x.label)).join(t("、"));

/**
 * 可以这样问：去掉要先上传数据才答得出的题——定义上能答，但团队维护的类型还没有数据，问了也只会得到「找不到」。
 * 读不到基准问题时（undefined）原样返回，按定义举例。
 */
export function askableQuestions(questions: string[] | undefined, items: DataAccessItem[] | null | undefined): string[] | undefined {
  if (!questions) return questions;
  const blocked = new Set((items ?? []).flatMap((x) => x.questions));
  return questions.filter((q) => !blocked.has(q));
}

type Count = { a: number; total: number } | null;
/**
 * 现在能不能用：版本、在用的 Agent，基准问题现在（已发布的版本）能回答几道；有修改时再写发布后能回答几道。
 * total 含只等平台接入、等同意存储的题：只接了 Meta 时写「12 道里能回答 4 道」，不写成「4 / 4」让人以为全齐了。
 */
export function readinessLine(o: { status: StatusKey; v: number; agents: number; now: Count; after: Count }): string {
  if (o.status === "draft") return t("还没发布，Agent 还用不了。") + (o.after?.total ? t("发布后，{total} 道基准问题里能回答 {a} 道。", o.after) : "");
  const head =
    o.status === "dirty"
      ? o.agents
        ? t("v{v} 在用（{n} 个 Agent），有修改还没发布。", { v: o.v, n: o.agents })
        : t("v{v} 已发布，有修改还没发布。", { v: o.v })
      : o.agents
        ? t("v{v} 已发布，{n} 个 Agent 在用。", { v: o.v, n: o.agents })
        : t("v{v} 已发布，还没有 Agent 在用。", { v: o.v });
  if (!o.now?.total) return head;
  const more = o.status === "dirty" && o.after && o.after.a !== o.now.a;
  return head + (more ? t("{total} 道基准问题里，现在能回答 {a} 道，发布后能回答 {b} 道。", { ...o.now, b: o.after!.a }) : t("{total} 道基准问题里，现在能回答 {a} 道。", o.now));
}

/**
 * 能回答几道，和「数据接入」「还缺…：接上后还能多回答 n 道」用同一个口径：定义上能答、但还要先接数据 / 上传文件的题，
 * 不算现在能回答（走查 8：概览同时写「15 道能回答」和「还缺「合作」：接上后还能多回答 11 道」）。
 * answerable 是定义上能回答的题；读不到时不改。
 */
export function withData(count: { a: number; total: number } | null, answerable: string[] | undefined, items: DataAccessItem[] | null | undefined): { a: number; total: number } | null {
  if (!count || !answerable) return count;
  const waiting = new Set((items ?? []).flatMap((x) => x.questions));
  const n = answerable.filter((q) => waiting.has(q)).length;
  return { ...count, a: Math.max(0, count.a - n) };
}

/** 「还不能发布」对话框里「交给构建助手处理」的预填：哪套本体、发布检查列出的问题（去重，最多 12 条） */
export function fixPrefill(name: string, problems: string[]): string {
  const list = [...new Set(problems.map((x) => x.trim()).filter(Boolean))];
  const shown = list.slice(0, 12).map((x, i) => `${i + 1}. ${x}`);
  const more = list.length > shown.length ? "\n" + t("还有 {n} 条", { n: list.length - shown.length }) : "";
  return t("{name}还不能发布，发布检查列出了这些问题。帮我逐条处理，要我定的用选择题问我，处理完告诉我能不能发布：", { name }) + "\n" + shown.join("\n") + more;
}
