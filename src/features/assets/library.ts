// 资产库（docs/superpowers/specs/2026-10-07-asset-model-design.md §4）：列表项、筛选、打开方式。纯函数，方便测试。
import type { Route } from "@/app/routes";
import { assetRoute } from "@/app/assetRoute";
import type { AssetKind, AssetPermission, AssetVisibility } from "../../../shared/types";
import { locale, t } from "@/lib/i18n";
import { compareNames } from "../../../shared/match.ts";
import { formatBytes } from "../../../shared/attachments";
import { assetDisplayName } from "../../../shared/ontology/core-titles.ts";
import { readStorage, removeStorage, writeStorage } from "@/lib/storage";
import { STATUS_LABEL } from "@/features/domains/model";
import { AB_STATUS_LABEL } from "@/features/abtests/model";
import { ONSITE_STATUS_LABEL } from "../../../shared/onsite/publish.ts";

/** 列表里公共本体的默认名按界面语言显示（走查 12 N13）；别的资产原样 */
export const withLocalNames = <T extends { kind: string; name: string }>(items: T[]): T[] =>
  items.map((a) => {
    const name = assetDisplayName(a, locale());
    return name === a.name ? a : { ...a, name };
  });

/** GET /assets 的列表项（server/assets/api.ts item()） */
export type LibraryItem = {
  id: string;
  kind: AssetKind;
  name: string;
  description: string;
  ownerId: string;
  ownerName: string;
  visibility: AssetVisibility;
  parentId: string | null;
  summary: Record<string, any>;
  size: number;
  permission: AssetPermission;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  /** 回收站里的条目：保留期清理彻底删除的时间（deletedAt + 30 天） */
  purgeAt?: number | null;
  /** 最高暴露程度（server/assets/links.ts exposureOf）：公开链接 > 全体成员 > 空间内链接 > 私有 */
  exposure?: Exposure;
  /** 单独分享给了几位成员（不含所有者；K-09） */
  grants?: number;
};

export type Exposure = "public" | "members" | "link" | "folder" | "private";

export type LibraryScope = "all" | "mine" | "shared" | "trash";
export type LibraryKindFilter = "all" | "page" | "file" | "app" | "message" | "table" | "conversation" | "agent" | "skill" | "mcp" | "integration" | "memory" | "template" | "evalset" | "review" | "ontology" | "automation" | "ui_config" | "form" | "landing_page" | "lp_component" | "plan" | "design_spec" | "ptengine_profile" | "domain" | "ab_test" | "onsite_message";

/**
 * 资产库里出现的类型（spec 2026-10-07-asset-governance-design.md §9.2）：外部服务（MCP）、系统集成、记忆也列出来，能按类型筛选，
 * 点开去管理它的地方；它们不能放进目录。模型连接只在设置里管，不进资产库。
 * 不列（一致性审查附录 A-1 / A-10 / A-24，服务端 GET /assets 的 hideSystem）：Kumi 系统 Agent（在「Kumi 助手」里配置）、
 * 工具（并进技能，在技能里管）、内置技能。
 */
export const LIBRARY_KINDS: AssetKind[] = ["folder", "page", "file", "app", "message", "table", "conversation", "agent", "skill", "mcp", "integration", "memory", "template", "evalset", "review", "ontology", "automation", "ui_config", "plan", "landing_page", "lp_component", "form", "design_spec", "ptengine_profile", "domain", "ab_test", "onsite_message"];

export const KIND_LABEL: Record<AssetKind, string> = {
  folder: t("目录"),
  page: t("页面"),
  file: t("kind::文件"),
  app: t("应用"),
  message: t("消息"),
  table: t("数据表"),
  conversation: t("会话"),
  agent: t("Agent"),
  skill: t("kind::技能"),
  tool: t("kind::工具"),
  mcp: "MCP",
  integration: t("kind::系统集成"),
  provider: t("模型连接"),
  memory: t("kind::记忆"),
  template: t("应用模板"),
  evalset: t("评估集"),
  review: t("评审单"),
  ontology: t("本体"),
  automation: t("kind::自动化"),
  ui_config: t("kind::界面"),
  form: t("kind::表单"),
  landing_page: t("kind::落地页"),
  lp_component: t("kind::组件"),
  plan: t("kind::企划"),
  design_spec: t("kind::设计规范"),
  ptengine_profile: t("kind::档案"),
  domain: t("kind::域名"),
  ab_test: t("kind::A/B 测试"),
  onsite_message: t("kind::站内触达"),
};

export const SCOPE_OPTIONS: { value: LibraryScope; label: string }[] = [
  { value: "all", label: t("全部") },
  { value: "mine", label: t("assets::我的") },
  { value: "shared", label: t("共享给我") },
  { value: "trash", label: t("回收站") },
];

export const KIND_OPTIONS: { value: LibraryKindFilter; label: string }[] = [
  { value: "all", label: t("所有类型") },
  ...(["page", "file", "app", "template", "evalset", "review", "message", "table", "conversation", "agent", "skill", "mcp", "integration", "memory", "ontology", "automation", "ui_config", "plan", "landing_page", "lp_component", "form", "design_spec", "ptengine_profile", "domain", "ab_test", "onsite_message"] as const).map((k) => ({ value: k, label: KIND_LABEL[k] })),
];

/**
 * 「所有类型」要不要排除会话（K-10）：每个会话（含调试会话）都是资产，混在产出里会把资产库淹没。
 * 根目录、「我的」、搜索默认不列会话（会话在「全部会话」页里）；放进目录的、共享给我的、回收站里的照常列出；
 * 类型筛选里选「会话」时只看会话。
 */
export const hidesConversations = (o: { folderId?: string; scope: LibraryScope; q: string }) => o.scope === "mine" || (o.scope === "all" && (!o.folderId || !!o.q.trim()));

/**
 * 类型下拉：排除会话时「所有类型」写明。domains = 平台配齐了自定义域名（GET /api/domains 的 enabled）：
 * 没配齐时「域名」整个类型不出现（docs/superpowers/specs/2026-11-22-domains.md，server/engine/cloudflare-platform.ts）。
 */
export function kindOptions(o: { folderId?: string; scope: LibraryScope; q: string; domains?: boolean }): { value: LibraryKindFilter; label: string }[] {
  const base = o.domains ? KIND_OPTIONS : KIND_OPTIONS.filter((x) => x.value !== "domain");
  if (!hidesConversations(o)) return base;
  return base.map((x) => (x.value === "all" ? { ...x, label: t("所有类型（不含会话）") } : x));
}

/** 「我的权限」（K-09）：公开范围说的是别人，这里说当前用户自己能做什么 */
export const PERMISSION_LABEL: Record<AssetPermission, string> = { none: t("无权限"), view: t("可查看"), edit: t("可编辑"), manage: t("可管理") };

export const VISIBILITY_SHORT: Record<AssetVisibility, string> = { private: t("私有"), view: t("成员可查看"), edit: t("成员可编辑") };

/**
 * 「公开范围」的显示（日文评审 #4）：按最高暴露程度——有公开链接时不能再写「私有」。
 * tone = warn 时用地球图标 + 警示色（任何人无需登录都能看）。
 */
export function exposureOf(item: Pick<LibraryItem, "visibility" | "exposure" | "grants">): { label: string; tone: "warn" | "normal"; exposure: Exposure } {
  const e: Exposure = item.exposure ?? (item.visibility === "private" ? "private" : "members");
  const n = item.grants ?? 0;
  if (e === "public") return { label: t("有公开链接（任何人可查看）"), tone: "warn", exposure: e };
  if (e === "link") return { label: t("知道链接的成员"), tone: "normal", exposure: e };
  // 单独分享给了成员（K-09）：不能再写「私有」
  if (e === "folder") return { label: n ? t("跟随目录，另分享给 {n} 位成员", { n }) : t("跟随目录"), tone: "normal", exposure: e };
  if (e === "private" && n) return { label: t("分享给 {n} 位成员", { n }), tone: "normal", exposure: e };
  return { label: VISIBILITY_SHORT[e === "members" && item.visibility === "private" ? "view" : item.visibility], tone: "normal", exposure: e };
}

/** 回收站保留期（与服务端 TRASH_DAYS 一致） */
export const TRASH_DAYS = 30;
const DAY = 86_400_000;
/** 离彻底删除还有几天（向上取整，最少 0）；服务端没给 purgeAt 时按 deletedAt + 30 天算 */
export function daysUntilPurge(item: Pick<LibraryItem, "deletedAt" | "purgeAt">, at = Date.now()): number | null {
  const purgeAt = item.purgeAt ?? (item.deletedAt ? item.deletedAt + TRASH_DAYS * DAY : null);
  if (purgeAt == null) return null;
  return Math.max(0, Math.ceil((purgeAt - at) / DAY));
}
export const purgeCountdown = (days: number) => (days <= 0 ? t("即将彻底删除") : t("{n} 天后彻底删除", { n: days }));

/** 每个范围的页标题（日文评审 #24） */
export const SCOPE_TITLE: Record<LibraryScope, string> = { all: t("资产库"), mine: t("我的资产"), shared: t("共享给我"), trash: t("回收站") };

/** 回收站里可以恢复、可以放进目录的类型（与服务端 TRASHABLE / FOLDERABLE 一致）；其余类型删除即彻底删除 */
/**
 * 直接移到回收站、不弹确认（只给撤销提示）：能恢复的单个资产。目录会连同里面的内容一起移走，仍要确认；
 * 本体（公共本体、场景）进回收站时对象和关系立即进入删除、绑定它的 Agent 不再能用它，也要确认；落地页进回收站即下线（对外的页面打不开），也要确认；
 * 已在回收站里的再删就是彻底删除，也要确认（docs/superpowers/reviews/2026-10-07-confirmations.md）。
 */
export const trashWithoutConfirm = (item: { kind: AssetKind; deletedAt?: number | null }) =>
  TRASHABLE.includes(item.kind) && !item.deletedAt && item.kind !== "folder" && item.kind !== "ontology" && item.kind !== "landing_page";

/** 可以放进目录的类型（与服务端 FOLDERABLE 一致，docs/superpowers/specs/2026-10-07-folder-permissions-design.md §2） */
export const FOLDERABLE: AssetKind[] = ["folder", "page", "file", "message", "conversation", "app", "template", "evalset", "agent", "skill", "tool", "mcp", "integration", "form", "landing_page", "lp_component", "plan", "design_spec", "ptengine_profile", "domain", "onsite_message"];

/** 与服务端 TRASHABLE 一致（server/assets/api.ts）：Kumi 自带模块的资产、组件、设计规范也进回收站 */
export const TRASHABLE: AssetKind[] = ["folder", "page", "file", "message", "conversation", "ontology", "form", "landing_page", "lp_component", "plan", "design_spec", "ptengine_profile", "domain", "ab_test", "onsite_message"];

/**
 * 列表请求：浏览目录时按 parentId 列一层；搜索、「我的 / 共享给我 / 回收站」看全部（不分目录）。
 * 类型筛选两种情况都能叠加；没选类型时限定为资产库里出现的类型。
 */
/** 资产库的排序（服务端排，配合游标翻页）：目录总在最前 */
export type LibrarySort = "updated" | "name" | "size";
export const LIBRARY_SORTS: { value: LibrarySort; label: string }[] = [
  { value: "updated", label: t("最近更新") },
  { value: "name", label: t("名称") },
  { value: "size", label: t("大小") },
];

export function listPath(o: { folderId?: string; scope: LibraryScope; kind: LibraryKindFilter; q: string; cursor?: string | null; sort?: LibrarySort }): string {
  const p = new URLSearchParams();
  p.set("kind", o.kind === "all" ? (hidesConversations(o) ? LIBRARY_KINDS.filter((k) => k !== "conversation") : LIBRARY_KINDS).join(",") : o.kind);
  // 「所有类型」不列自动入库的图片（在「图片」视图里看）；单选「文件」时照常列
  if (o.kind === "all") p.set("hideAuto", "1");
  if (o.scope !== "all") p.set("scope", o.scope);
  if (o.q.trim()) p.set("q", o.q.trim());
  else if (o.scope === "all" && o.folderId) p.set("parentId", o.folderId);
  if (o.sort && o.sort !== "updated") p.set("sort", o.sort);
  if (o.cursor) p.set("cursor", o.cursor);
  return `/assets?${p.toString()}`;
}

/** 浏览目录时列表请求 404：目录不存在、进了回收站或没有分享给你（稳定性 M20）——不是一个空目录，也不是可以重试的错误 */
export const folderMissing = (e: unknown, o: { folderId?: string; scope: LibraryScope; q: string }) => !!o.folderId && o.scope === "all" && !o.q.trim() && (e as { status?: number } | null)?.status === 404;

/** GET /assets 的一页：目录在前、其余按更新时间倒序（服务端排好）；ancestors 只在第一页有 */
export type LibraryPage = { items: LibraryItem[]; ancestors?: { id: string; name: string }[]; nextCursor: string | null; total?: number };

/**
 * 接上一页：保持服务端给的顺序（不跨页重排，否则目录在前 / 时间倒序会被打乱），按 id 去掉重复的
 * （翻页期间有资产被改动时，游标两侧可能出现同一条）。
 */
export function appendPage(prev: LibraryItem[], next: LibraryItem[]): LibraryItem[] {
  const seen = new Set(prev.map((i) => i.id));
  return [...prev, ...next.filter((i) => !seen.has(i.id))];
}

/** 移动对话框的目录候选：按名称搜索、一次最多 200 个（再多就提示细化搜索） */
/** 移动对话框的目录候选（server/assets/folder-options.ts）：能编辑的全部目录，带路径；超过上限时带关键词让服务端先筛 */
export type FolderOption = { id: string; name: string; parentId: string | null; path: string[] };
export function folderOptionsPath(q: string): string {
  return q.trim() ? `/assets/folder-options?${new URLSearchParams({ q: q.trim() }).toString()}` : "/assets/folder-options";
}
/** 「移到根目录」这一项的值 */
export const ROOT_TARGET = "__root";
/** 路径写成「父目录 › 子目录」；在根目录下的写「根目录」 */
export const folderPathText = (path: string[]) => (path.length ? path.join(" › ") : t("根目录"));

/**
 * 移动目标的选项与分组：根目录在最前；「最近移动到」（本机记的，≤5，不在「全部」里重复）；「全部目录」按名称、同名按路径排。
 * 第二行是路径，同名的「草稿」靠它分清；搜索匹配名称（含拼音）与路径。不能移进自己。
 */
export function moveTargetOptions(folders: FolderOption[], o: { recentIds: string[]; selfId: string }): { options: { value: string; label: string; description: string; keywords: string[]; group?: string }[]; groups: { key: string; title: string }[] } {
  const usable = folders.filter((f) => f.id !== o.selfId);
  const byId = new Map(usable.map((f) => [f.id, f]));
  const recent = o.recentIds.map((id) => byId.get(id)).filter((f): f is FolderOption => !!f);
  const recentSet = new Set(recent.map((f) => f.id));
  const lang = locale();
  const rest = usable.filter((f) => !recentSet.has(f.id)).sort((a, b) => compareNames(a.name, b.name, lang) || compareNames(a.path.join("/"), b.path.join("/"), lang));
  const opt = (f: FolderOption, group: string) => ({ value: f.id, label: f.name, description: folderPathText(f.path), keywords: [f.path.join(" ")], group });
  return {
    options: [{ value: ROOT_TARGET, label: t("全部资产（根目录）"), description: "", keywords: [] }, ...recent.map((f) => opt(f, "recent")), ...rest.map((f) => opt(f, "all"))],
    groups: [
      { key: "recent", title: t("最近移动到") },
      { key: "all", title: t("全部目录（{n}）", { n: rest.length }) },
    ],
  };
}

/** 链接分享（spec §9.1）。工作空间链接：本空间成员打开后获得「可查看」；公开链接：任何人只读打开 */
export type LinkAudience = "workspace" | "public";
export type AssetLink = { id: string; audience: LinkAudience; token: string; createdBy: string; createdAt: number; expiresAt: number | null };

/** 能公开分享的类型（与服务端 PUBLIC_KINDS 一致）：能独立呈现的内容 */
export const PUBLIC_LINK_KINDS: AssetKind[] = ["page", "file", "message"];
export const canOfferPublic = (kind: AssetKind | undefined, publicLinksEnabled: boolean) => publicLinksEnabled && !!kind && PUBLIC_LINK_KINDS.includes(kind);
/** 公开链接的说明：不能公开的类型不提；类型可以但空间没开启时提示去设置里开 */
export const publicLinkNote = (kind: AssetKind | undefined, publicLinksEnabled: boolean): string | null =>
  !kind || !PUBLIC_LINK_KINDS.includes(kind) || publicLinksEnabled ? null : t("公开链接未开启，工作空间所有者可以在「工作空间设置 → 分享」里开启");

/** 链接地址：工作空间链接 #/l/:token，公开链接 #/s/:token */
export const linkUrl = (audience: LinkAudience, token: string, origin: string) => `${origin}/#/${audience === "public" ? "s" : "l"}/${token}`;

/** 链接有效期选项（天数；null = 不过期） */
export const LINK_EXPIRY_OPTIONS: { value: string; days: number | null; label: string }[] = [
  { value: "never", days: null, label: t("不过期") },
  { value: "7", days: 7, label: t("7 天") },
  { value: "30", days: 30, label: t("30 天") },
  { value: "90", days: 90, label: t("90 天") },
];

/** 工作空间设置里是否允许公开链接（bootstrap 的 settings.sharing.publicLinks） */
export const publicLinksEnabled = (settings: unknown): boolean => (settings as { sharing?: { publicLinks?: boolean } } | null)?.sharing?.publicLinks === true;

/** 所有权转移（spec §4）：资产的所有者，或工作空间所有者角色可以转 */
/** 界面配置（每人一份、团队一份）不转移所有权 */
/** 可见范围跟随别的资产、自己不能单独分享 / 转移的类型：A/B 测试跟随它的落地页（server/assets/acl.ts） */
export const followsParentAccess = (kind: string | undefined) => kind === "ab_test";
export const canTransfer = (item: Pick<LibraryItem, "ownerId"> & { kind?: string }, me: { userId: string; role: string }) => item.kind !== "ui_config" && !followsParentAccess(item.kind) && (item.ownerId === me.userId || me.role === "owner");

/** 没有可以接收的成员时，转移菜单项禁用并写明原因（日文评审 #18） */
export const noTransferCandidatesReason = () => t("没有可以接收的成员（所有者或编辑者）");

/** 接收人候选：本空间成员中不是当前所有者、角色是所有者或编辑者的人（成员、查看者不能管理配置类资产） */
export function transferCandidates<P extends { id: string; role: string }>(people: P[], ownerId: string): P[] {
  return people.filter((p) => p.id !== ownerId && (p.role === "owner" || p.role === "editor"));
}

/** 是在浏览目录（显示面包屑、能在当前目录新建目录）还是在看一个跨目录的结果 */
export const browsing = (o: { scope: LibraryScope; q: string }) => o.scope === "all" && !o.q.trim();

/** 点开一个资产去哪：目录进目录；页面、文件、消息、数据表进资产详情；其他类型去各自的页面 */
/** 点开一个资产去哪：与通知、分享链接共用一套规则（src/app/assetRoute.ts） */
export const openRoute = (item: Pick<LibraryItem, "id" | "kind">): Route => assetRoute(item.kind, item.id);

/** 第二列的说明：类型 · 补充信息（文件名、数据表行数、来源…） */
export function itemMeta(item: LibraryItem): string {
  const s = item.summary ?? {};
  const extra =
    item.kind === "file"
      ? s.fileName || ""
      : item.kind === "table"
        ? Number(s.rows) === 1
          ? t("1 行")
          : t("{n} 行", { n: Number(s.rows) || 0 })
        : item.kind === "app" && s.unpublishedAt
          ? t("已停用")
          : // 文件夹上有代码标签（server/landing-pages/code.ts，summary.code.n）：里面的落地页都会带上
            item.kind === "folder" && Number(s.code?.n) > 0
            ? t("{n} 个代码标签", { n: Number(s.code.n) })
            : // Ptengine 档案：第一个采集域名（没有时写 sid）；连接失效时写明
              item.kind === "ptengine_profile"
              ? [String((Array.isArray(s.domains) ? s.domains[0] : "") || s.sid || ""), s.status === "reconnect" ? t("需要重新连接") : ""].filter(Boolean).join(" · ")
              : // 域名：状态（等待 DNS 设置 / 证书签发中 / 已连接 / 需要处理 / 已过期）
                item.kind === "domain" && s.status in STATUS_LABEL
                ? STATUS_LABEL[s.status as keyof typeof STATUS_LABEL]
                : // A/B 测试：状态（草稿 / 测试中 / 已推全…）
                  item.kind === "ab_test" && s.status in AB_STATUS_LABEL
                  ? AB_STATUS_LABEL[s.status as keyof typeof AB_STATUS_LABEL]
                  : // 站内触达：形式 · 状态（弹窗 / 悬浮条；草稿 / 投放中…）
                    item.kind === "onsite_message" && s.status in ONSITE_STATUS_LABEL
                    ? [s.form === "sticky_bar" ? t("悬浮条") : t("弹窗"), t(ONSITE_STATUS_LABEL[s.status as keyof typeof ONSITE_STATUS_LABEL])].join(" · ")
                    : "";
  return [KIND_LABEL[item.kind] ?? item.kind, extra].filter(Boolean).join(" · ");
}

/**
 * 列表第二行（K-33）：类型 · 补充信息 · 大小。消息不写字节数（「300 B」对用户没意义），写来源 Agent。
 * agentName：Agent id → 名字（看不到的 Agent 不写来源）。
 */
export function itemMetaLine(item: LibraryItem, agentName: (id: string) => string | undefined): string {
  if (item.kind === "message") {
    const agent = item.summary?.agentId ? agentName(String(item.summary.agentId)) : undefined;
    const from = agent ? t("来自 {agent}", { agent }) : "";
    return [itemMeta(item), from].filter(Boolean).join(" · ");
  }
  return item.size > 0 ? `${itemMeta(item)} · ${formatBytes(item.size)}` : itemMeta(item);
}

/** 存到资产库的默认目录（K-33）：上次把东西移进的目录，记在本机、按工作空间分开；移回根目录就清掉 */
type FolderRef = { id: string; name: string };
type StorageIO = { read: (k: string) => string | null; write: (k: string, v: string) => void; remove: (k: string) => void };
const defaultIO: StorageIO = { read: readStorage, write: writeStorage, remove: removeStorage };
const folderKey = (ws: string) => `kumi.library.lastFolder.${ws}`;
export function rememberFolder(ws: string, folder: FolderRef | null, io: StorageIO = defaultIO): void {
  if (folder) io.write(folderKey(ws), JSON.stringify(folder));
  else io.remove(folderKey(ws));
}
export function lastFolder(ws: string, io: StorageIO = defaultIO): FolderRef | null {
  try {
    const v = JSON.parse(io.read(folderKey(ws)) ?? "null");
    return v && typeof v.id === "string" && typeof v.name === "string" ? { id: v.id, name: v.name } : null;
  } catch {
    return null;
  }
}
export const forgetFolder = (ws: string, io: StorageIO = defaultIO) => io.remove(folderKey(ws));

/** 最近移动到的目录（移动对话框排在最前）：本机、按工作空间，最多 5 个，新的在前 */
const recentKey = (ws: string) => `kumi.library.recentFolders.${ws}`;
export function recentFolderIds(ws: string, io: StorageIO = defaultIO): string[] {
  try {
    const v = JSON.parse(io.read(recentKey(ws)) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}
export function pushRecentFolder(ws: string, id: string, io: StorageIO = defaultIO): void {
  io.write(recentKey(ws), JSON.stringify([id, ...recentFolderIds(ws, io).filter((x) => x !== id)].slice(0, 5)));
}

export const canManage = (item: Pick<LibraryItem, "permission">) => item.permission === "manage";
export const canEditItem = (item: Pick<LibraryItem, "permission">) => item.permission === "edit" || item.permission === "manage";

/** 删除的说明：可恢复的进回收站；其余彻底删除（会话、发布的应用等有外部副作用） */
/** 标题用固定短句（日文评审 #12）：名字可能很长，放在正文的单行芯片里（NameChip） */
export function deleteCopy(item: Pick<LibraryItem, "kind" | "name" | "deletedAt">): { title: string; description: string; confirmLabel: string } {
  if (item.deletedAt) return { title: t("彻底删除？"), description: t("彻底删除后无法恢复。"), confirmLabel: t("彻底删除") };
  if (TRASHABLE.includes(item.kind))
    return {
      title: t("移到回收站？"),
      description:
        item.kind === "folder"
          ? t("目录里的内容一起移到回收站。30 天内可以在回收站恢复，之后自动彻底删除。")
          : item.kind === "ontology"
            ? t("它的对象和关系一起删除，绑定它的 Agent 不再能用它。30 天内可以在回收站恢复，之后自动彻底删除。")
            : item.kind === "landing_page"
              ? t("已发布的页面会立刻下线，访问者打不开。30 天内可以在回收站恢复（恢复后是未发布状态，要再发布一次），之后自动彻底删除。")
              : t("30 天内可以在回收站恢复，之后自动彻底删除。"),
      confirmLabel: t("移到回收站"),
    };
  return { title: t("删除？"), description: item.kind === "app" ? t("已发布的应用会先停用，删除后无法恢复。") : t("删除后无法恢复。"), confirmLabel: t("删除") };
}
