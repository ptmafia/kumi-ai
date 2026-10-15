import type { Resource } from "../../../../shared/types";
import { AUDIT_ACTIONS, auditActionSource, type AuditFilter } from "../../../../shared/audit";
import { ASSET_KIND_LABEL, assetRoute } from "@/app/assetRoute";
import type { Route } from "@/app/routes";
import { ROLE_LABEL, type Role } from "@/app/permissions";
import { t } from "@/lib/i18n";

/**
 * 操作审计（spec §12.4）。条目字段见 server/store.ts 的 auditEntries；seq 是自增序号，按它倒序，也是翻页游标。
 * actorName / targetName / targetKind 由服务端按批补上（server/audit-view.ts），旧服务端没有。
 */
export type AuditEntry = {
  id: string;
  seq: number;
  workspaceId: string;
  userId: string;
  action: string;
  target: string;
  detail: Record<string, any>;
  createdAt: number;
  actorName?: string | null;
  targetName?: string | null;
  targetKind?: string | null;
  targetAvailable?: boolean;
  /** 查看者无权看到的资产（成员私有内容）：服务端不给名字 */
  targetHidden?: boolean;
  /** 所有者看不到内容的私有资产：有名字、打不开（K-19） */
  targetPrivate?: boolean;
  /** 点开时用的资产 id（运行记录的对象是它所在的会话）；没有就用 target */
  targetId?: string;
  /** 本体对象：所属类型（标识与标题） */
  targetType?: { name: string; title: string };
  /** 自动规则、本体对象所在的本体 */
  targetOntology?: { id: string; layer: "core" | "scenario" };
};

/** action 代码 → 可读标签（shared/audit.ts 列出 server/ 里每一处 audit(...) 的代码，日文评审第 5 条）。 */
export const AUDIT_ACTION_LABEL: Record<string, string> = Object.fromEntries(Object.entries(AUDIT_ACTIONS).map(([code, source]) => [code, t(source)]));
/** 带细节时说得更具体（公开 / 工作空间链接、开关开 / 关）；不认识的代码原样显示 */
export const auditActionLabel = (code: string, detail?: Record<string, unknown>) => {
  const source = auditActionSource(code, detail);
  return source ? t(source) : code;
};

const KIND_LABEL: Record<string, string> = {
  ...(ASSET_KIND_LABEL as Record<string, string>),
  agent: t("Agent"),
  tool: t("kind::工具"),
  mcp: t("kind::MCP 服务"),
  skill: t("kind::技能"),
  memory: t("kind::记忆"),
  provider: t("kind::模型连接"),
  artifact: t("kind::资产"),
};

export type AuditLookups = { members: { id: string; name: string; email?: string }[]; keys: { id: string; name: string }[]; resources: Resource[] };

/**
 * 操作人：用成员列表把 userId 映射成名字（API Key 发起的操作记的是创建这个 Key 的成员，m3-facts §4.2）；
 * 服务端拿不到 userId 时记成 "api-key:<keyId>"（server/store.ts 的 audit），映射成 "API Key · {名称}"；
 * 映射不到的原样显示 ID（spec §12.4），这时用等宽字体。
 */
export function auditActor(userId: string, l: AuditLookups, serverName?: string | null): { text: string; mono: boolean } {
  if (userId.startsWith("api-key:")) {
    const id = userId.slice("api-key:".length);
    const name = serverName ?? l.keys.find((k) => k.id === id)?.name;
    return name ? { text: t("API Key · {name}", { name }), mono: false } : { text: userId, mono: true };
  }
  const name = l.members.find((m) => m.id === userId)?.name ?? serverName;
  return name ? { text: name, mono: false } : { text: userId, mono: true };
}

/** 审计条目的对象点开去哪（对象还在、看得到才给）：资产按类型，自动规则去它的详情，本体对象去所在本体的「对象」页签并打开它 */
export function auditTargetRoute(e: AuditEntry): Route | null {
  if (!e.targetAvailable || !e.targetKind) return null;
  if (e.targetKind === "ontology_rule") return { name: "automation", id: e.target };
  if (e.targetKind === "ontology_object") {
    const o = e.targetOntology;
    if (!o || !e.targetType) return null;
    const at = { tab: "objects" as const, type: e.targetType.name, oid: e.target };
    return o.layer === "core" ? { name: "ontologyCore", ...at } : { name: "ontologyScene", id: o.id, ...at };
  }
  return assetRoute(e.targetKind, e.targetId ?? e.target);
}

/** 操作对象：尽量写成人能看懂的名字，查不到时退回 target 原文（等宽）。 */
export function auditTarget(e: AuditEntry, l: AuditLookups): { text: string; mono: boolean } {
  const d = e.detail ?? {};
  if (e.action === "settings.sharing") return { text: t("分享设置"), mono: false };
  if (e.action === "settings.publish") return { text: t("应用发布设置"), mono: false };
  if (e.action === "settings.personalMemory") return { text: t("个人记忆设置"), mono: false };
  // 个人记忆的开关与清空：对象是操作人自己的记忆（内容不进审计）
  if (e.action === "memory.settings" || e.action === "memory.clear") return { text: t("个人记忆"), mono: false };
  // 清空默认模型时没有具体的连接
  if (e.action === "settings.defaultModel" && !d.providerId) return { text: t("默认模型"), mono: false };
  if (e.action === "asset.trash.empty") return { text: t("回收站"), mono: false };
  // 回答 Agent 的提问：对象是那张提问卡（act_…），写它的标题
  if (e.action === "question.answer") return { text: typeof d.title === "string" && d.title ? t("提问「{title}」", { title: d.title }) : t("一次提问"), mono: false };
  // 自动规则、本体对象（界面扫描 I5：不露出 rule_… 与对象编号）
  if (e.targetKind === "ontology_rule") {
    if (!e.targetName) return { text: t("自动规则（非公开）"), mono: false };
    return { text: e.targetPrivate ? t("{kind}「{name}」（非公开）", { kind: t("自动规则"), name: e.targetName }) : t("自动规则「{name}」", { name: e.targetName }), mono: false };
  }
  if (e.targetKind === "ontology_object") {
    if (!e.targetName) return { text: t("本体对象（非公开）"), mono: false };
    if (e.targetPrivate) return { text: t("「{name}」（非公开）", { name: e.targetName }), mono: false };
    return { text: e.targetType ? t("{type}「{name}」", { type: e.targetType.title, name: e.targetName }) : t("「{name}」", { name: e.targetName }), mono: false };
  }
  // 看不到名字的私有资产（非所有者）：只写类型
  if (e.targetHidden) {
    const kind = KIND_LABEL[e.targetKind ?? ""];
    return { text: kind ? t("{kind}（非公开）", { kind }) : t("非公开的资产"), mono: false };
  }
  if (e.targetPrivate && e.targetName) {
    const kind = KIND_LABEL[e.targetKind ?? ""];
    return { text: kind ? t("{kind}「{name}」（非公开）", { kind, name: e.targetName }) : t("「{name}」（非公开）", { name: e.targetName }), mono: false };
  }
  // 服务端补好的名字：资产带类型（「页面「周报」」），其余直接用名字
  if (e.targetName && !e.action.startsWith("resource.") && !e.action.startsWith("member.") && !e.action.startsWith("mcp.authorize.")) {
    const kind = KIND_LABEL[e.targetKind ?? ""];
    const head = kind ? t("{kind}「{name}」", { kind, name: e.targetName }) : e.targetName;
    // 本体的发布、回滚、自动应用：带上发布后的版本号
    const v = /^ontology\.(publish|rollback|auto_apply)$/.test(e.action) && typeof d.v === "number" ? d.v : null;
    return { text: v ? `${head} → v${v}` : head, mono: false };
  }
  if (e.action.startsWith("resource.")) {
    const r = l.resources.find((x) => x.id === e.target);
    const name = d.name ?? r?.name ?? e.targetName;
    // 服务端从资产表补的类型更具体（同是 artifact，资产表里分页面 / 文件），优先用它，和资产操作那一行的叫法一致
    const kind = KIND_LABEL[e.targetKind ?? d.kind ?? r?.kind ?? ""];
    if (!name) return { text: e.target, mono: true };
    const head = kind ? t("{kind}「{name}」", { kind, name }) : t("「{name}」", { name });
    return { text: e.action === "resource.rollback" && d.version ? `${head} → v${d.version}` : head, mono: false };
  }
  if (e.action.startsWith("member.")) {
    const m = l.members.find((x) => x.id === e.target);
    // 改角色、转让：写出之前 → 之后
    if ((e.action === "member.role" || e.action === "member.owner.transfer") && d.role && d.previous) {
      const name = m?.name ?? e.targetName ?? e.target;
      const change = `${ROLE_LABEL[d.previous as Role] ?? d.previous} → ${ROLE_LABEL[d.role as Role] ?? d.role}`;
      return { text: t("{name}（{role}）", { name, role: change }), mono: !(m?.name ?? e.targetName) };
    }
    const role = d.role ? (ROLE_LABEL[d.role as Role] ?? d.role) : "";
    const who = (name: string) => (role ? t("{name}（{role}）", { name, role }) : name);
    const name = m?.name ?? e.targetName ?? (typeof d.email === "string" ? d.email : null);
    return name ? { text: who(name), mono: false } : { text: who(e.target), mono: true };
  }
  if (e.action.startsWith("apikey.")) {
    const k = l.keys.find((x) => x.id === e.target);
    return k ? { text: k.name, mono: false } : d.name ? { text: d.name, mono: false } : { text: e.target, mono: true };
  }
  if (e.action.startsWith("mcp.authorize.")) {
    const name = l.resources.find((x) => x.id === e.target)?.name ?? e.targetName;
    return name ? { text: t("MCP 服务「{name}」", { name }), mono: false } : { text: e.target, mono: true };
  }
  // 本体动作：「暂停广告活动「双11 Meta m4」」（P1 营销人员通读：对象一栏只有对象编号）；旧记录没写标题时照旧
  if (e.action === "ontology.action" && typeof d.title === "string" && typeof d.object === "string") return { text: t("{action}「{object}」", { action: d.title, object: d.object }), mono: false };
  if (e.action === "ontology.agent_action.enable") {
    const name = l.resources.find((x) => x.id === e.target)?.name ?? e.targetName;
    if (name) return { text: t("Agent「{name}」", { name }), mono: false };
  }
  // 评估：任务本身不是资产，没有名字可显示，不露出 evrun_ 这样的 ID；评估集、报告、Agent 的自动评估由服务端按资产补名字（上面那条分支）
  if (e.action.startsWith("eval.run.")) return { text: t("audit::评估任务"), mono: false };
  if (e.action === "eval.settings") return { text: t("评判模型"), mono: false };
  return { text: e.target, mono: true };
}

/**
 * 「加载更多」（spec §12.4）：每页 100 条，之后的每一页带上 before=已加载的最早一条的 seq，服务端返回比它更早的。
 * （M3 时服务端游标比较的是 SQLite rowid、条目里没有，只能把 limit 递增到 500，即裁定 M3-4；合并 main 的 ORM 改造后条目带 seq，改成真正的游标。）
 */
export const AUDIT_PAGE = 100;
/** 筛选条件 → 查询串（空的不带）。列表与 CSV 导出共用 */
export function auditQuery(filter: AuditFilter = {}): string {
  const q = new URLSearchParams();
  if (filter.from) q.set("from", String(filter.from));
  if (filter.to) q.set("to", String(filter.to));
  if (filter.actor) q.set("actor", filter.actor);
  if (filter.action) q.set("action", filter.action);
  return q.toString();
}
export const auditUrl = (before: number | null, filter: AuditFilter = {}) => {
  const q = auditQuery(filter);
  return `/audit?limit=${AUDIT_PAGE}${before === null ? "" : `&before=${before}`}${q ? `&${q}` : ""}`;
};
/** CSV 导出地址（经接口层下载：要带工作空间头）；tz 让服务端按导出者的时区写时间 */
export const auditExportUrl = (filter: AuditFilter, tz: string) => {
  const q = auditQuery(filter);
  return `/audit/export.csv?${q ? `${q}&` : ""}tz=${encodeURIComponent(tz)}`;
};

/** 日期输入（YYYY-MM-DD，本地时区）→ 时间段：起始日 0 点到结束日次日 0 点；没填的一侧不限 */
export function auditRange(fromDay: string, toDay: string): Pick<AuditFilter, "from" | "to"> {
  const day = (s: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : undefined;
  };
  const from = day(fromDay);
  const to = day(toDay);
  return { ...(from ? { from } : {}), ...(to ? { to: to + 86_400_000 } : {}) };
}

/** 完整时间：2026/10/07 16:25:03（本地时区，24 小时制；审计要能精确到秒） */
export function auditTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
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
