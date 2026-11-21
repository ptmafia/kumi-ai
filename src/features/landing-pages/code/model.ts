/**
 * 代码标签的界面逻辑（纯函数，可单测）：新建、排序、校验提示、名字与标识、「这一下做了什么 + 线上怎么样了」的提示文案。
 * 模型、服务端同一套校验与渲染在 shared/landing-pages/code.ts；服务端保存时再挡一次（以服务端为准，这里是为了在按保存之前就把话说清楚）。
 */
import { joinList, t } from "@/lib/i18n";
import { headProbeHtml, HEAD_PROBE_TOKEN, isValidGtmId, type CodePosition, type CodeSnippet, type RedeployState } from "../../../../shared/landing-pages/code.ts";

export type { CodePosition, CodeSnippet, RedeployState };

export function newSnippet(type: "gtm" | "custom"): CodeSnippet {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return type === "gtm" ? { id, name: "", enabled: true, type, containerId: "" } : { id, name: "", enabled: true, type, position: "head", code: "" };
}

/** 浏览器端判定 head 代码会不会把 head 提前闭合（与服务端同一份哨兵文档；没有 DOMParser 时不挡，交给服务端） */
export function headClosesInBrowser(code: string): boolean {
  if (!code.trim() || typeof DOMParser === "undefined") return false;
  try {
    const doc = new DOMParser().parseFromString(headProbeHtml(code), "text/html");
    return !Array.from(doc.head?.childNodes ?? []).some((n) => n.nodeType === 8 && (n as Comment).data === HEAD_PROBE_TOKEN);
  } catch {
    return false;
  }
}

export type SnippetIssue = "gtm_invalid" | "code_required" | "head_unsafe";
/** 一条的毛病（两类红字分开给：内容为空 / 放错了地方，合成一个会告诉用户一个不是他犯的错） */
export function snippetIssue(s: CodeSnippet, headCloses: (code: string) => boolean = headClosesInBrowser): SnippetIssue | null {
  if (s.type === "gtm") return isValidGtmId(s.containerId) ? null : "gtm_invalid";
  if (!(s.code ?? "").trim()) return "code_required";
  if ((s.position ?? "head") === "head" && headCloses(s.code ?? "")) return "head_unsafe";
  return null;
}

/** 把第 from 条挪到第 to 位（整条抽出再插入，不是相邻交换）；越界或原地不动原样返回 */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = list.slice();
  const [m] = next.splice(from, 1);
  next.splice(to, 0, m!);
  return next;
}

export const positionLabel = (p: CodePosition | undefined): string => (p === "bodyStart" ? t("body 开头") : p === "bodyEnd" ? t("body 结尾") : t("head"));
export const typeLabel = (s: Pick<CodeSnippet, "type">): string => (s.type === "gtm" ? t("GTM 容器") : t("自定义代码"));
/** 列表里显示的名字：没起名的 GTM 用容器 ID，自定义用「未命名标签」 */
export const displayName = (s: CodeSnippet): string => s.name.trim() || (s.type === "gtm" && s.containerId?.trim() ? s.containerId.trim() : t("未命名标签"));
/** 「最能说明自己是谁的那个值」：GTM 是容器 ID，自定义是注入位置 */
export const identityOf = (s: CodeSnippet): string => (s.type === "gtm" ? s.containerId?.trim() || "—" : positionLabel(s.position));

/** 线上更新的结局（顺序有讲究：没有页面先判；截断比部分失败要紧——只报「已更新 N 个」会让人以为整棵子树都覆盖到了） */
export type ApplyKind = "none" | "pending" | "done" | "partial" | "truncated" | "failed";
export function applyKind(s: RedeployState | null): ApplyKind {
  if (!s) return "none";
  if (s.status === "queued" || s.status === "running") return "pending";
  if (s.status === "none") return "none";
  return s.status;
}

/**
 * 一次动作的整句提示：lead 说「你做了什么」（已保存 / 已删除「X」/ 已停用「X」/ 顺序已保存），后半句说线上页面怎么样了。
 * lead = null：纯重推（重试 / 继续），一个字都没存，绝不复用以「已保存」开头的句子。
 * 后半句每种结局都要写满真话（漏一条就会静默少半句）。
 */
export function applyLine(lead: string | null, s: RedeployState | null): string {
  const k = applyKind(s);
  const n = s?.total ?? 0;
  const ok = s?.ok ?? 0;
  const fail = s?.failed.length ?? 0;
  const hosted = s?.hosted ?? 0;
  if (lead === null) {
    if (k === "pending") return t("正在更新 {n} 个发布在外的页面", { n });
    if (k === "done") return t("已更新 {n} 个线上页面", { n: ok + hosted });
    if (k === "partial") return t("已更新 {ok} 个线上页面，{fail} 个失败", { ok, fail });
    if (k === "truncated") return t("已更新 {ok} 个线上页面，还有 {rest} 个没更新", { ok, rest: Math.max(0, n - (s?.processed ?? 0)) });
    if (k === "failed") return t("线上页面更新失败");
    return t("线上页面已是最新");
  }
  if (k === "pending") return t("{lead}，正在更新 {n} 个发布在外的页面", { lead, n });
  if (k === "done") return t("{lead}，{n} 个线上页面已更新", { lead, n: ok + hosted });
  if (k === "partial") return t("{lead}；{ok} 个线上页面已更新，{fail} 个失败", { lead, ok, fail });
  if (k === "truncated") return t("{lead}；本次更新了 {ok} 个线上页面，还有 {rest} 个没更新", { lead, ok, rest: Math.max(0, n - (s?.processed ?? 0)) });
  if (k === "failed") return t("{lead}，但线上页面的代码更新失败", { lead });
  return hosted ? t("{lead}，{n} 个线上页面已更新", { lead, n: hosted }) : t("{lead}，线上已更新", { lead });
}

/** 失败的页面名（只列名字，不外露服务端原因；超过 max 的给个数；看不到的页面服务端不给名字，只算进个数） */
export function failedNames(s: RedeployState | null, max = 5): string {
  const total = s?.failed.length ?? 0;
  if (!total) return "";
  const names = (s?.failed ?? []).map((f) => f.name.trim()).filter(Boolean);
  if (!names.length) return t("失败的 {n} 个页面你没有查看权限", { n: total });
  const shown = names.slice(0, max);
  return total > shown.length ? t("失败的页面：{names} 等 {n} 个", { names: joinList(shown), n: total }) : t("失败的页面：{names}", { names: joinList(shown) });
}
