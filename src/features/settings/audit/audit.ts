import type { Resource } from "../../../../shared/types";
import { ROLE_LABEL, type Role } from "@/app/permissions";

/** 操作审计（spec §12.4）。条目字段见 server/store.ts 的 auditEntries（SELECT *）。 */
export type AuditEntry = { id: string; workspaceId: string; userId: string; action: string; target: string; detail: Record<string, any>; createdAt: number };

/** action 代码 → 中文（基线 §6 列出的全部 11 个，与 server/api.ts 里的 audit(...) 调用一一对应）。 */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  "resource.create": "创建资源",
  "resource.update": "更新资源",
  "resource.delete": "删除资源",
  "resource.rollback": "回滚资源",
  "member.add": "添加成员",
  "member.remove": "移除成员",
  "settings.update": "修改脚本执行设置",
  "apikey.create": "创建 API Key",
  "apikey.revoke": "吊销 API Key",
  "mcp.authorize.start": "发起 MCP 授权",
  "mcp.authorize.complete": "完成 MCP 授权",
};
export const auditActionLabel = (code: string) => AUDIT_ACTION_LABEL[code] ?? code;

const KIND_LABEL: Record<string, string> = { agent: "Agent", tool: "工具", mcp: "MCP 服务", skill: "技能", memory: "记忆", provider: "模型连接", artifact: "资产" };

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
    const head = `${kind ? `${kind}` : ""}「${name}」`;
    return { text: e.action === "resource.rollback" && d.version ? `${head} → v${d.version}` : head, mono: false };
  }
  if (e.action.startsWith("member.")) {
    const m = l.members.find((x) => x.id === e.target);
    const role = d.role ? `（${ROLE_LABEL[d.role as Role] ?? d.role}）` : "";
    return m ? { text: `${m.name}${role}`, mono: false } : { text: `${e.target}${role}`, mono: true };
  }
  if (e.action.startsWith("apikey.")) {
    const k = l.keys.find((x) => x.id === e.target);
    return k ? { text: k.name, mono: false } : d.name ? { text: d.name, mono: false } : { text: e.target, mono: true };
  }
  if (e.action.startsWith("mcp.authorize.")) {
    const r = l.resources.find((x) => x.id === e.target);
    return r ? { text: `MCP 服务「${r.name}」`, mono: false } : { text: e.target, mono: true };
  }
  if (e.action === "settings.update") return { text: "脚本执行设置", mono: false };
  return { text: e.target, mono: true };
}

/**
 * 「加载更多」（裁定 M3-4）：服务端的 before 游标比较的是 SQLite rowid，而条目里只有文本 id（"aud_…"），
 * 前端拿不到 rowid；所以改为把 limit 每次加 100 重新请求，服务端单次最多 500 条（m3-facts §4.1 实测）。
 */
export const AUDIT_PAGE = 100;
export const AUDIT_MAX = 500;
export const nextAuditLimit = (limit: number): number | null => (limit >= AUDIT_MAX ? null : Math.min(limit + AUDIT_PAGE, AUDIT_MAX));
/** 这次拿满了 limit 条，而且还没到 500：可能还有更早的。 */
export const mayHaveMore = (fetched: number, limit: number) => fetched >= limit && limit < AUDIT_MAX;

/**
 * 操作审计列表的状态机（修复第 1 轮 F1：Important，计划本身的缺陷）。
 * 「加载更多」失败之前的写法会把整个状态换成 error 态，屏幕上已经显示的记录全部消失；
 * 现在 ready 态自带 `moreError`——失败时只挂一条局部错误，entries/limit 保持不动，首次/整页加载失败仍旧走 error 态。
 * 抽成纯函数是为了能脱离 React 直接测（与 useDiscardGuard.tsx 里 requestCloseAction/resolveConfirm 同一个理由）。
 */
export type AuditLoad = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; entries: AuditEntry[]; limit: number; moreError: string | null };
/** 「加载更多」失败：只在 ready 态生效，原样保留 entries/limit，挂上局部错误；不是 ready 态时原样返回，不会凭空长出 entries。 */
export const withMoreError = (load: AuditLoad, message: string): AuditLoad => (load.status === "ready" ? { ...load, moreError: message } : load);
/** 发起/重试「加载更多」时先清掉上一次的局部错误；ready 态之外原样返回。 */
export const withMoreCleared = (load: AuditLoad): AuditLoad => (load.status === "ready" ? { ...load, moreError: null } : load);
