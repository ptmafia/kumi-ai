// Ptengine 档案接口的契约（server/integrations/ptengine/api.ts；设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §14、§15）。
// 界面（src/features/ptengine）与服务端共用；不含任何凭证。

/** 登录后能导入的一个档案；imported：这个工作空间已经导入过（资产 id、在不在回收站、调用者能不能打开） */
export type ImportableProfile = {
  sid: string;
  name: string;
  area: string;
  domains: string[];
  imported?: { assetId: string; trashed: boolean; canOpen: boolean };
};

/** 登录的下一步：要验证码（verify），或选档案（pick）。ticket 是加密的登录票据，15 分钟内有效，只放在页面内存里 */
export type PtengineLoginStep =
  | { step: "verify"; ticket: string; email: string }
  | { step: "pick"; ticket: string; email: string; area: "JP" | "EN"; profiles: ImportableProfile[] };

export type PtengineImportResult = {
  imported: { assetId: string; sid: string; name: string }[];
  skipped: { sid: string; reason: "exists" | "trashed" | "not_visible"; assetId?: string }[];
  /** 本体的 Ptengine 数据源：set = 这次选上了导入的档案；kept = 已经选了别的已导入档案，没动；none = 还没有公共本体；failed = 没写进去 */
  ontology: { status: "set" | "kept" | "none" | "failed"; sid?: string };
  /**
   * 公共本体里的 Ptengine 数据包（先建了落地页 / 表单的空间，导入时补套）：ready = 已接上、能取数；review = 已放进本体草稿，
   * 要能发布的人在本体里确认 changes 项改动后发布；failed = 没套上。没有 = 公共本体还是空的（之后按默认口径生成时带上）
   */
  pack?: { status: "ready" } | { status: "review"; changes: number } | { status: "failed" };
};

export type PtengineProfileDependent = { id: string; name: string; kind: "ontology" };

export type PtengineProfileDetail = {
  id: string;
  name: string;
  sid: string;
  area: "JP" | "EN";
  status: "connected" | "reconnect";
  /** 需要重新连接的原因：expired（凭证过期）/ rejected（Ptengine 不认了）/ renew_failed（续期被拒）/ access_lost */
  statusReason: string | null;
  account: { email: string };
  timeZone: string;
  domains: string[];
  trackingSnippet: string;
  importedAt: number;
  importedBy: string;
  connectedAt: number;
  connectedBy: string;
  expiresAt: number;
  permission: string;
  canReconnect: boolean;
  dependents: PtengineProfileDependent[];
  ptengineUrl: string;
};

// ── 导入后一键初始化（计划 2026-11-22-ptengine-native Task 10；设计 2026-11-22-ptengine-native-design.md §2.6）────────────
// 清单从库里推导（档案行、域名、scheduled_jobs 里的初始化记录与重新部署状态、本体草稿），导入完成页与档案详情的「初始化」卡片用同一份。

/** 可恢复的后台步骤：本体数据包、自动归属域名、新版分析探测 */
export type PtengineInitStep = "ontology" | "assign" | "v5";
export type PtengineInitStepState = "pending" | "running" | "done" | "failed";

/** 重新部署的进度（与 shared/landing-pages/code.ts RedeployState 同形，只取清单要用的几项） */
export type PtengineInitRedeploy = { status: "queued" | "running" | "done" | "partial" | "failed" | "truncated"; total: number; ok: number; failed: number };

export type PtengineInitView = {
  profileId: string;
  name: string;
  sid: string;
  /** Ptengine 采集域名 */
  domains: string[];
  /** 初始化开始 / 全部后台步骤结束的时间；没有初始化记录（保留期过了）时 null，清单只按库推导 */
  startedAt: number | null;
  finishedAt: number | null;
  /** 能重试、能添加域名（编辑者以上且对档案有编辑权限） */
  canEdit: boolean;
  /** 能撤回自动归属（档案的管理者） */
  canUndo: boolean;
  connection: { status: "connected" | "reconnect"; canReconnect: boolean };
  /**
   * 本体数据源：running 后台在放数据包；ready 已接上；review 数据包在草稿里、changes 与本体页同一个数法；
   * later 公共本体还空着（之后按默认口径生成时带上）；other 本体用的是另一个档案；failed 没放进去（可重试）
   */
  ontology:
    | { state: "running" }
    | { state: "ready" }
    | { state: "review"; changes: number }
    | { state: "later" }
    | { state: "other"; sourceName: string }
    | { state: "failed"; error: string | null };
  /**
   * 域名：off 这个 Kumi 没开通自定义域名；connected / pending 档案已有域名（已连接 / 还没连上）；
   * suggest 推荐 lp.<主域>（host 为空 = 推荐的已被占用，给通用的「添加域名…」）；none 档案还没有采集域名
   */
  domain:
    | { state: "off" }
    | { state: "connected" | "pending"; domainId: string; host: string; unicode: string; status: string }
    | { state: "suggest"; host: string | null; unicode: string | null; covered: boolean; regDomain: string | null }
    | { state: "none" };
  /** 初始化自动归到这个档案的域名（按 domains.autoProfileId）：撤回后 undone = true 仍列出以便「撤销」；被改到别的档案 movedElsewhere = true（照实写，不给撤销） */
  assigned: { domainId: string; host: string; unicode: string; /** 和采集域名同一个的主域（为什么归到这个档案） */ matched: string; at: number; undone: boolean; /** 已被改到别的档案（撤销不可用；undone 也为 true） */ movedElsewhere: boolean; pages: number; redeploy: PtengineInitRedeploy | null }[];
  assign: { state: PtengineInitStepState | "off"; error: string | null };
  /** 已发布的落地页：在这个档案域名上的 / 还在 Kumi 地址上的（调用者看得到的） */
  pages: { onProfile: number; onKumi: number };
  /** 新版分析（只读探测，CP-5）：unchecked = 还没探测过 */
  v5: { state: "enabled" | "not_enabled" | "checking" | "failed" | "unchecked"; checkedAt: number | null; error: string | null; enableUrl: string };
};

/** optional：建议做、不做也不影响（推荐域名）——不计入「需要你」，不挡折叠与「初始化已完成」 */
export type PtengineInitTone = "done" | "todo" | "running" | "warn" | "failed" | "info" | "optional";
export type PtengineInitItemKey = "connection" | "ontology" | "tracking" | "domain" | "assigned" | "pages" | "v5";

/** 清单的每一项与它的状态（完成页、初始化卡片、计数同一套） */
export function initItems(v: PtengineInitView): { key: PtengineInitItemKey; tone: PtengineInitTone; domainId?: string }[] {
  const out: { key: PtengineInitItemKey; tone: PtengineInitTone; domainId?: string }[] = [];
  out.push({ key: "connection", tone: v.connection.status === "connected" ? "done" : "failed" });
  const o = v.ontology.state;
  out.push({ key: "ontology", tone: o === "running" ? "running" : o === "review" ? "todo" : o === "failed" ? "failed" : "done" });
  out.push({ key: "tracking", tone: "done" });
  // 档案的域名就是自动归属的那个：并进自动归属那一行，不另列
  const d = v.domain;
  const dup = (d.state === "connected" || d.state === "pending") && v.assigned.some((a) => a.domainId === d.domainId && !a.undone);
  // 自动归属跑完前不推荐（免得推荐的按钮跑完后被归属结果换掉）
  const assigning = v.assign.state === "pending" || v.assign.state === "running";
  if (d.state !== "off" && !dup && !assigning) out.push({ key: "domain", tone: d.state === "connected" ? "done" : d.state === "pending" ? "todo" : "optional" });
  if (v.assign.state === "running" || v.assign.state === "pending") out.push({ key: "assigned", tone: "running" });
  else if (v.assign.state === "failed") out.push({ key: "assigned", tone: "failed" });
  for (const a of v.assigned) {
    const r = a.redeploy?.status;
    const tone: PtengineInitTone = a.undone ? "info" : r === "queued" || r === "running" ? "running" : r === "failed" || r === "partial" || r === "truncated" ? "failed" : "done";
    out.push({ key: "assigned", tone, domainId: a.domainId });
  }
  if (v.pages.onKumi > 0) out.push({ key: "pages", tone: "info" });
  const s = v.v5.state;
  out.push({ key: "v5", tone: s === "enabled" ? "done" : s === "not_enabled" ? "warn" : s === "failed" ? "failed" : s === "checking" ? "running" : "todo" });
  return out;
}

/** 计数：已完成 / 需要你（待办、提醒）/ 没有完成（失败）/ 进行中；说明行与可选项不计 */
export function initCounts(v: PtengineInitView): { done: number; todo: number; failed: number; running: number; total: number } {
  const items = initItems(v).filter((i) => i.tone !== "info" && i.tone !== "optional");
  const done = items.filter((i) => i.tone === "done").length;
  const running = items.filter((i) => i.tone === "running").length;
  const failed = items.filter((i) => i.tone === "failed").length;
  return { done, running, failed, todo: items.length - done - running - failed, total: items.length };
}

/** 多档案时这一组要不要默认展开：只看失败、新版分析没开通、本体待确认、进行中 */
export const initNeedsAttention = (v: PtengineInitView): boolean =>
  v.ontology.state === "review" || v.v5.state === "not_enabled" || initItems(v).some((i) => i.tone === "failed" || i.tone === "running");

/** 还有后台步骤在跑（完成页 / 卡片据此轮询） */
export const initBusy = (v: PtengineInitView): boolean => initItems(v).some((i) => i.tone === "running");
