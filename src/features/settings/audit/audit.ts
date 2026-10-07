import type { Resource } from "../../../../shared/types";
import { ROLE_LABEL, type Role } from "@/app/permissions";
import { t } from "@/lib/i18n";

/** 操作审计（spec §12.4）。条目字段见 server/store.ts 的 auditEntries；seq 是自增序号，按它倒序，也是翻页游标。 */
export type AuditEntry = { id: string; seq: number; workspaceId: string; userId: string; action: string; target: string; detail: Record<string, any>; createdAt: number };

/** action 代码 → 中文（基线 §6 列出的全部 11 个，与 server/api.ts 里的 audit(...) 调用一一对应）。 */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  "resource.create": t("创建资源"),
  "resource.update": t("更新资源"),
  "resource.delete": t("删除资源"),
  "resource.rollback": t("回滚资源"),
  "member.add": t("audit::添加成员"),
  "member.remove": t("移除成员"),
  "settings.update": t("修改脚本执行设置"),
  "apikey.create": t("创建 API Key"),
  "apikey.revoke": t("吊销 API Key"),
  "mcp.authorize.start": t("发起 MCP 授权"),
  "mcp.authorize.complete": t("完成 MCP 授权"),
};
export const auditActionLabel = (code: string) => AUDIT_ACTION_LABEL[code] ?? code;

const KIND_LABEL: Record<string, string> = { agent: t("Agent"), tool: t("kind::工具"), mcp: t("kind::MCP 服务"), skill: t("kind::技能"), memory: t("kind::记忆"), provider: t("kind::模型连接"), artifact: t("kind::资产") };

export type AuditLookups = { members: { id: string; name: string }[]; keys: { id: string; name: string }[]; resources: Resource[] };

/**
 * 操作人：用成员列表把 userId 映射成名字（API Key 发起的操作记的是创建这个 Key 的成员，m3-facts §4.2）；
 * 服务端拿不到 userId 时记成 "api-key:<keyId>"（server/store.ts 的 audit），映射成 "API Key · {名称}"；
 * 映射不到的原样显示 ID（spec §12.4），这时用等宽字体。
 */
export function auditActor(userId: string, l: AuditLookups): { text: string; mono: boolean } {
  const member = l.members.find((m) => m.id === userId);
  if (member) return { text: member.name, mono: false };
  if (userId.startsWith("api-key:")) {
    const id = userId.slice("api-key:".length);
    const key = l.keys.find((k) => k.id === id);
    return key ? { text: `API Key · ${key.name}`, mono: false } : { text: userId, mono: true };
  }
  return { text: userId, mono: true };
}

/** 操作对象：尽量写成人能看懂的名字，查不到时退回 target 原文（等宽）。 */
export function auditTarget(e: AuditEntry, l: AuditLookups): { text: string; mono: boolean } {
  const d = e.detail ?? {};
  if (e.action.startsWith("resource.")) {
    const r = l.resources.find((x) => x.id === e.target);
    const name = d.name ?? r?.name;
    const kind = KIND_LABEL[d.kind ?? r?.kind ?? ""];
    if (!name) return { text: e.target, mono: true };
    const head = kind ? t("{kind}「{name}」", { kind, name }) : t("「{name}」", { name });
    return { text: e.action === "resource.rollback" && d.version ? `${head} → v${d.version}` : head, mono: false };
  }
  if (e.action.startsWith("member.")) {
    const m = l.members.find((x) => x.id === e.target);
    const role = d.role ? (ROLE_LABEL[d.role as Role] ?? d.role) : "";
    const who = (name: string) => (role ? t("{name}（{role}）", { name, role }) : name);
    return m ? { text: who(m.name), mono: false } : { text: who(e.target), mono: true };
  }
  if (e.action.startsWith("apikey.")) {
    const k = l.keys.find((x) => x.id === e.target);
    return k ? { text: k.name, mono: false } : d.name ? { text: d.name, mono: false } : { text: e.target, mono: true };
  }
  if (e.action.startsWith("mcp.authorize.")) {
    const r = l.resources.find((x) => x.id === e.target);
    return r ? { text: t("MCP 服务「{name}」", { name: r.name }), mono: false } : { text: e.target, mono: true };
  }
  if (e.action === "settings.update") return { text: t("脚本执行设置"), mono: false };
  return { text: e.target, mono: true };
}

/**
 * 「加载更多」（spec §12.4）：每页 100 条，之后的每一页带上 before=已加载的最早一条的 seq，服务端返回比它更早的。
 * （M3 时服务端游标比较的是 SQLite rowid、条目里没有，只能把 limit 递增到 500，即裁定 M3-4；合并 main 的 ORM 改造后条目带 seq，改成真正的游标。）
 */
export const AUDIT_PAGE = 100;
export const auditUrl = (before: number | null) => `/audit?limit=${AUDIT_PAGE}${before === null ? "" : `&before=${before}`}`;
/** 下一页的游标：已加载的最早一条的 seq。没有条目、或有条目没带可用的 seq 时返回 null——不带游标再请求只会拿回第一页。 */
export function nextCursor(entries: AuditEntry[]): number | null {
  if (!entries.length || !entries.every((e) => Number.isFinite(e.seq) && e.seq > 0)) return null;
  return Math.min(...entries.map((e) => e.seq));
}
/** 这一页拿满了 100 条，而且接得上游标：可能还有更早的。 */
const hasMoreAfter = (page: AuditEntry[], entries: AuditEntry[]) => page.length >= AUDIT_PAGE && nextCursor(entries) !== null;

/**
 * 操作审计列表的状态机（修复第 1 轮 F1：Important，计划本身的缺陷）。
 * 「加载更多」失败之前的写法会把整个状态换成 error 态，屏幕上已经显示的记录全部消失；
 * 现在 ready 态自带 `moreError`——失败时只挂一条局部错误，entries/hasMore 保持不动，首次/整页加载失败仍旧走 error 态。
 * 抽成纯函数是为了能脱离 React 直接测（与 useDiscardGuard.tsx 里 requestCloseAction/resolveConfirm 同一个理由）。
 */
export type AuditLoad = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; entries: AuditEntry[]; hasMore: boolean; moreError: string | null };
export const firstAuditPage = (page: AuditEntry[]): AuditLoad => ({ status: "ready", entries: page, hasMore: hasMoreAfter(page, page), moreError: null });
/** 更早的一页接在后面；按 id 去重（游标本身保证不重叠，这里只是兜底）。不是 ready 态时原样返回。 */
export function appendAuditPage(load: AuditLoad, page: AuditEntry[]): AuditLoad {
  if (load.status !== "ready") return load;
  const seen = new Set(load.entries.map((e) => e.id));
  const entries = [...load.entries];
  for (const e of page)
    if (!seen.has(e.id)) {
      seen.add(e.id);
      entries.push(e);
    }
  return { status: "ready", entries, hasMore: hasMoreAfter(page, entries), moreError: null };
}
/** 「加载更多」失败：只在 ready 态生效，原样保留 entries/hasMore，挂上局部错误；不是 ready 态时原样返回，不会凭空长出 entries。 */
export const withMoreError = (load: AuditLoad, message: string): AuditLoad => (load.status === "ready" ? { ...load, moreError: message } : load);
/** 发起/重试「加载更多」时先清掉上一次的局部错误；ready 态之外原样返回。 */
export const withMoreCleared = (load: AuditLoad): AuditLoad => (load.status === "ready" ? { ...load, moreError: null } : load);
