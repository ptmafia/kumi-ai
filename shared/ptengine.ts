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
