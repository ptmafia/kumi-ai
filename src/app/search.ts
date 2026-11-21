import type { AgentConfig, AppRef, AppSummary, Bootstrap, PinnedApp, Resource, Session } from "../../shared/types";
import { canIterate, type AppMenuInfo } from "@/features/apps/appMenu";
import type { AgentAvatar as AvatarValue } from "../../shared/agent-avatar.ts";
import { t } from "@/lib/i18n";
import { SETTINGS_ENTRY, SETTINGS_LABEL, visibleSettingsTabs } from "@/features/settings/nav";
import { TAB_LABEL } from "@/features/connections/model";
import { CONNECTION_TABS, type Route, type SettingsTab } from "./routes";
import { canRun, type Role } from "./permissions";
import { canStartWith } from "@/features/agents/publish";
import { sessionDisplayName } from "./sessions";
import { searchItems as matchItems } from "../../shared/match.ts";
import { assetRoute } from "./assetRoute";
import { moduleSearchPages, type ModuleState } from "@/features/modules/entries";

/** 页面、设置项、系统集成（走查 K-06）：label 是界面上的真实名字（设置项写成「工作空间设置 → 模型连接」），keywords 是同义词 */
export type PageHit = { key: string; label: string; route: Route; kind: "page" | "setting" | "integration" };
/** 本地匹配的结果（会话走服务端，见 sessionSearchPath）：agentsTotal / integrationsTotal 是截断前的数量（「查看全部」用） */
export type SearchResult = { agents: Resource[]; agentsTotal: number; pages: PageHit[]; integrationsTotal: number };
/** 每类最多列几个；被截断时末尾给「查看全部」 */
export const SEARCH_LIMITS = { sessions: 8, agents: 6, pages: 8, integrations: 5, recent: 5, automations: 5, ontology: 6, assets: 6, apps: 5 } as const;

/** ⌘K 里搜的资产类型（内容类，含官方模块的表单 / 落地页、企划与设计规范）：会话、Agent、应用各有自己的组（应用含装上的商店应用，见 openAppItems），本体走本体索引，配置类在「连接与能力」 */
export const SEARCH_ASSET_KINDS = ["folder", "page", "file", "message", "table", "form", "landing_page", "plan", "design_spec", "ptengine_profile"] as const;
/** ⌘K 的资产检索：服务端按名称 / 说明匹配（去空格再比一次）、按权限过滤，最多 SEARCH_LIMITS.assets 个 */
export const assetSearchPath = (q: string) =>
  `/assets?${new URLSearchParams({ q: q.trim(), limit: String(SEARCH_LIMITS.assets), kind: SEARCH_ASSET_KINDS.join(",") })}`;
/** GET /assets 的一行里 ⌘K 用到的部分 */
export type AssetHit = { id: string; kind: string; name: string; description?: string; summary?: Record<string, unknown> };

/** GET /ontology/search-index（server/ontology/search-index.ts）：看得到的本体、对象类型与指标的名字 */
export type OntologyIndex = {
  ontologies: { id: string; name: string; layer: "core" | "scenario"; description: string }[];
  types: OntologyIndexEntry[];
  metrics: OntologyIndexEntry[];
};
type OntologyIndexEntry = { ontologyId: string; ontologyName: string; layer: "core" | "scenario"; name: string; title: string; synonyms: string[]; description: string };

/** 设置项的同义词：用户会按「要做的事」搜（邀请同事、改密钥），不一定知道页面叫什么 */
const SETTING_KEYWORDS: Record<SettingsTab, () => string> = {
  assistant: () => t("search::Kumi 助手 团队说明 自定义指令 默认模型"),
  models: () => t("search::模型 服务商 OpenAI Anthropic 默认模型"),
  members: () => t("search::邀请 同事 角色 移除"),
  billing: () => t("search::套餐 升级 付款 发票 账单 积分 席位"),
  usage: () => t("search::用量 积分 消耗 tokens"),
  "api-keys": () => t("search::密钥 令牌 外部系统 调用"),
  "connected-apps": () => t("search::MCP Claude ChatGPT Cursor Codex 外部客户端 授权 断开连接"),
  publish: () => t("search::应用 发布"),
  sharing: () => t("search::公开链接 分享链接"),
  audit: () => t("search::日志 记录 导出"),
  data: () => t("search::数据 保留 加密 存储 执行服务 执行环境 沙箱"),
  personalization: () => t("search::记忆 记住 忘掉 关于你 聊天记录 偏好"),
};
const CONNECTION_KEYWORDS: Record<(typeof CONNECTION_TABS)[number], () => string> = {
  mcp: () => t("search::MCP 服务"),
  skills: () => t("search::技能包 SKILL.md 上传 工具 HTTP 接口 内置工具"),
  integrations: () => t("search::集成 接入 Google Slack OAuth 授权"),
  agents: () => t("search::Agent 专用 自动规则 应用"),
};

/** 能去的页面与设置项（设置只给这个角色看得到的那几页） */
function pageEntries(role: Role, modules: readonly ModuleState[] | null): (PageHit & { keywords: string })[] {
  const connections = t("连接与能力");
  const pages: (PageHit & { keywords: string })[] = [
    { key: "sessions", label: t("全部会话"), route: { name: "sessions" }, kind: "page", keywords: t("search::会话 归档") },
    { key: "assets", label: t("资产库"), route: { name: "assets" }, kind: "page", keywords: t("search::文件 页面 目录 回收站") },
    { key: "ontology", label: t("本体"), route: { name: "ontology" }, kind: "page", keywords: t("search::对象类型 指标 口径 场景 公共本体 对象") },
    { key: "automations", label: t("kind::自动化"), route: { name: "automations" }, kind: "page", keywords: t("search::定时 每天 每周 每月 报告 盯盘 自动规则 提醒") },
    { key: "apps", label: t("全部应用"), route: { name: "apps", tab: "discover" }, kind: "page", keywords: t("search::应用 安装 探索应用 商店") },
    // Kumi 自带模块的列表页（开着的才有，静态稿 01）
    ...moduleSearchPages(modules),
    { key: "connections", label: connections, route: { name: "connections", tab: "integrations" }, kind: "page", keywords: "" },
    ...CONNECTION_TABS.map((tab) => ({
      key: `connections:${tab}`,
      label: `${connections} → ${TAB_LABEL[tab]}`,
      route: { name: "connections" as const, tab },
      kind: "page" as const,
      keywords: CONNECTION_KEYWORDS[tab](),
    })),
  ];
  const settings = visibleSettingsTabs(role).map((tab) => ({
    key: `settings:${tab}`,
    label: `${SETTINGS_ENTRY} → ${SETTINGS_LABEL[tab]}`,
    route: { name: "settings" as const, tab },
    kind: "setting" as const,
    keywords: SETTING_KEYWORDS[tab](),
  }));
  // 评估收进「Kumi 助手 → 质量」后（一致性审查附录 A-6），⌘K 仍能按「评估」直达
  const qualityTab = t("tab::质量");
  const quality = visibleSettingsTabs(role).includes("assistant")
    ? [{ key: "settings:assistant:quality", label: `${SETTINGS_ENTRY} → ${SETTINGS_LABEL.assistant} → ${qualityTab}`, route: { name: "settings" as const, tab: "assistant" as const, quality: { tab: "overview" as const } }, kind: "setting" as const, keywords: t("search::评估 评估集 评分 通过率") }]
    : [];
  return [...pages, ...settings, ...quality];
}

/**
 * 全局搜索（spec §5.2）的本地部分：Agent、页面、设置项与系统集成（走查 K-06）。会话不在 bootstrap 里（规模化审查 S-03），
 * 走服务端搜索（sessionSearchPath）。匹配函数先用现有的「小写 + 包含」，统一的匹配函数（拼音、假名）合并后替换。
 */
export function searchEverything(data: Pick<Bootstrap, "resources">, query: string, opts: { role: Role; modules?: readonly ModuleState[] | null } = { role: "member" }): SearchResult {
  const q = query.trim();
  // 「Agent · 开始新会话」只列我能用的：查看者不能发起会话（K-24）；草稿要能编辑它（成员对 Agent 最多查看，只列已发布的）
  const agents = canRun(opts.role) ? data.resources.filter((r) => r.kind === "agent" && canStartWith(r as Resource<AgentConfig>)) : [];
  if (!q) return { agents: agents.slice(0, SEARCH_LIMITS.agents), agentsTotal: agents.length, pages: [], integrationsTotal: 0 };
  // 共用匹配函数（shared/match.ts）：名称（含拼音首字母 / 全拼、假名互通）> 描述 > 同义词，按得分排序
  const matchedAgents = matchItems(agents, q, (a) => ({ name: a.name, description: (a.data as any)?.description }));
  const pages = matchItems(pageEntries(opts.role, opts.modules ?? null), q, (p) => ({ name: p.label, keywords: [p.keywords] }))
    .slice(0, SEARCH_LIMITS.pages)
    .map(({ keywords: _k, ...p }) => p);
  const matchedIntegrations = matchItems(
    data.resources.filter((r) => r.kind === "integration"),
    q,
    (r) => ({ name: r.name, description: (r.data as any)?.description }),
  );
  const integrations: PageHit[] = matchedIntegrations
    .slice(0, SEARCH_LIMITS.integrations)
    .map((r) => ({ key: `integration:${r.id}`, label: r.name, route: { name: "connections", tab: "integrations", id: r.id }, kind: "integration" }));
  return { agents: matchedAgents.slice(0, SEARCH_LIMITS.agents), agentsTotal: matchedAgents.length, pages: [...pages, ...integrations], integrationsTotal: matchedIntegrations.length };
}

/** ⌘K 的会话搜索：只搜真实会话（含已归档；名称与最后一次提问），最多 SEARCH_LIMITS.sessions 个 */
export const sessionSearchPath = (q: string) =>
  `/sessions?${new URLSearchParams({ kind: "conversation", archived: "all", limit: String(SEARCH_LIMITS.sessions), q: q.trim() })}`;

/** ⌘K 里能搜到的自动化（GET /automations 的一行的子集） */
export type AutomationHit = { id: string; title: string; description: string; trigger: "time" | "condition" };

/** 结果列表里的一行：方向键在这些行之间移动（跳过组标题），回车打开 route */
export type SearchItem = {
  id: string;
  group: "apps" | "pages" | "ontology" | "assets" | "automations" | "sessions" | "agents";
  kind: PageHit["kind"] | "session" | "agent" | "more" | "iterate" | "app" | "automation_time" | "automation_condition" | "ontology" | "ontology_type" | "ontology_metric" | "asset";
  label: string;
  route: Route;
  archived?: boolean;
  /** Agent 的头像（底色与头像） */
  color?: string;
  avatar?: AvatarValue;
  /** 接着改：哪个应用、它的图标；hint 是右侧的快捷键提示（当前打开的应用上按 E） */
  appRef?: AppRef;
  appName?: string;
  iconUrl?: string;
  hint?: string;
  /** 右侧的小字：本体结果写「在哪个本体 · 是什么」，资产写类型 */
  meta?: string;
  /** 资产结果：类型图标用（assetIcon） */
  asset?: AssetHit;
};

/** ⌘K 里「接着改」最多列几个应用 */
export const ITERATE_LIMIT = 5;

/**
 * ⌘K 的「接着改「应用名」」（docs/ui-patterns.md「应用页与应用菜单」）：能接着改的应用（本空间的、有编辑权、角色不是查看者）——
 * 固定的应用加上当前打开的应用，当前打开的排第一（右侧提示快捷键 E）。空查询只给当前打开的那一个；
 * 有查询时按应用名匹配，「接着改 / 编辑 / 修改」这类词匹配所有能改的应用。选中后与侧边栏菜单、应用页 E 同一个「接着改」对话框。
 */
export function iterateItems(query: string, pinned: PinnedApp[], current: AppMenuInfo | null, canEditWorkspace: boolean): SearchItem[] {
  const q = query.trim();
  const editable = (a: Pick<AppMenuInfo, "source" | "canEdit">) => canIterate(a, canEditWorkspace);
  const list: AppMenuInfo[] = [];
  if (current && editable(current)) list.push(current);
  for (const p of [...pinned].sort((a, b) => a.position - b.position)) if (editable(p) && !list.some((x) => x.ref === p.ref)) list.push({ ...p, installed: true, pinned: true });
  const verbs = t("search::接着改 编辑 修改 改进 迭代");
  const matched = q ? matchItems(list, q, (a) => ({ name: a.name, keywords: [verbs] })) : list.slice(0, current && editable(current) ? 1 : 0);
  // 当前打开的应用始终排第一
  const ordered = current ? [...matched.filter((a) => a.ref === current.ref), ...matched.filter((a) => a.ref !== current.ref)] : matched;
  return ordered.slice(0, ITERATE_LIMIT).map((a) => ({
    id: `iterate:${a.ref}`,
    group: "apps",
    kind: "iterate",
    label: t("接着改「{name}」", { name: a.name }),
    route: { name: "app", ref: a.ref },
    appRef: a.ref,
    appName: a.name,
    ...(a.iconUrl ? { iconUrl: a.iconUrl } : {}),
    ...(current?.ref === a.ref ? { hint: "E" } : {}),
  }));
}

/** GET /apps 的一行里 ⌘K 用到的部分 */
export type AppHit = Pick<AppSummary, "ref" | "name" | "description" | "iconUrl" | "installed" | "available">;

/**
 * ⌘K 按名字打开应用（方案 D：应用不常驻侧栏，靠「工作空间」菜单、⌘K 和对 Kumi 说一句话打开）：
 * 候选是 GET /apps 的目录（本空间看得到的应用 + 商店应用；还没取回来时先用固定的应用），按名称（含拼音、假名）> 描述匹配，
 * 「打开 / 应用」这类词也算命中（「打开 花费」）；装了的排前面，不可用且没装的不列。只在有搜索词时列，最多 SEARCH_LIMITS.apps 个，
 * 多了末尾「查看全部 n 个应用」去全部应用页。没装的应用打开后是授权页（装上再用）。
 */
export function openAppItems(query: string, catalog: AppHit[] | null, pinned: PinnedApp[]): SearchItem[] {
  const q = query.trim();
  if (!q) return [];
  const list: AppHit[] = catalog ?? pinned.map((p) => ({ ref: p.ref, name: p.name, description: "", ...(p.iconUrl ? { iconUrl: p.iconUrl } : {}), installed: true, available: p.available }));
  const verbs = t("search::打开 应用");
  const matched = matchItems(
    list.filter((a) => a.installed || a.available),
    q,
    (a) => ({ name: a.name, description: a.description, keywords: [verbs] }),
  );
  const ordered = [...matched.filter((a) => a.installed), ...matched.filter((a) => !a.installed)];
  const out: SearchItem[] = ordered.slice(0, SEARCH_LIMITS.apps).map((a) => ({
    id: `app:${a.ref}`,
    group: "apps",
    kind: "app",
    label: a.name,
    route: { name: "app", ref: a.ref },
    appRef: a.ref,
    appName: a.name,
    ...(a.iconUrl ? { iconUrl: a.iconUrl } : {}),
    ...(a.installed ? {} : { meta: t("未安装") }),
  }));
  if (ordered.length > out.length) out.push({ id: "more:apps", group: "apps", kind: "more", label: t("查看全部 {n} 个应用", { n: ordered.length }), route: { name: "apps", tab: "discover" } });
  return out;
}

/**
 * 扁平的结果列表：页面与设置（含系统集成）→ 本体 → 资产 → 自动化 → 会话 → Agent；被截断的类末尾加「查看全部」，带上搜索词跳到对应列表页。
 * sessions = 服务端搜索的结果（还没回来时 null：先不列会话，不显示上一次的旧结果）；空查询时会话取 bootstrap 的「最近」。
 */
export function searchItems(
  query: string,
  local: SearchResult,
  sessions: { items: Session[]; total?: number } | null,
  recent: Session[],
  automations: AutomationHit[] | null = null,
  more: { ontology?: SearchItem[]; assets?: SearchItem[] } = {},
): SearchItem[] {
  const q = query.trim();
  const out: SearchItem[] = [];
  for (const p of local.pages) out.push({ id: p.key, group: "pages", kind: p.kind, label: p.label, route: p.route });
  if (q && local.integrationsTotal > SEARCH_LIMITS.integrations)
    out.push({ id: "more:integrations", group: "pages", kind: "more", label: t("查看全部 {n} 个系统集成", { n: local.integrationsTotal }), route: { name: "connections", tab: "integrations", q } });
  // 本体（本体、对象类型、指标）与资产：只在有搜索词时列（界面扫描 I3）
  if (q) out.push(...(more.ontology ?? []), ...(more.assets ?? []));
  // 自动化（按时间的 + 本体自动规则）：只在有搜索词时列，按名字与「做什么」匹配
  const autos = q && automations ? matchItems(automations, q, (a) => ({ name: a.title, description: a.description })) : [];
  for (const a of autos.slice(0, SEARCH_LIMITS.automations)) out.push({ id: `automation:${a.id}`, group: "automations", kind: a.trigger === "condition" ? "automation_condition" : "automation_time", label: a.title, route: { name: "automation", id: a.id } });
  if (autos.length > SEARCH_LIMITS.automations) out.push({ id: "more:automations", group: "automations", kind: "more", label: t("查看全部 {n} 个自动化", { n: autos.length }), route: { name: "automations" } });
  const list = q ? (sessions?.items ?? []) : recent.filter((s) => !s.archived).slice(0, SEARCH_LIMITS.recent);
  for (const s of list) out.push({ id: `session:${s.id}`, group: "sessions", kind: "session", label: sessionDisplayName(s), route: { name: "chat", sessionId: s.id }, archived: !!s.archived });
  if (q && sessions && (sessions.total ?? 0) > sessions.items.length)
    out.push({ id: "more:sessions", group: "sessions", kind: "more", label: t("查看全部 {n} 个会话", { n: sessions.total ?? 0 }), route: { name: "sessions", q } });
  for (const a of local.agents) out.push({ id: `agent:${a.id}`, group: "agents", kind: "agent", label: a.name, route: { name: "home", agentId: a.id }, color: (a.data as any)?.color, avatar: (a.data as any)?.avatar });
  if (q && local.agentsTotal > local.agents.length)
    out.push({ id: "more:agents", group: "agents", kind: "more", label: t("查看全部 {n} 个 Agent", { n: local.agentsTotal }), route: { name: "connections", tab: "agents", q } });
  return out;
}

/**
 * ⌘K 的本体结果（界面扫描 I3）：本体、对象类型、指标一起按共用匹配函数（名称 > 拼音 > 说明 > 标识与同义词）排序，最多 SEARCH_LIMITS.ontology 个。
 * 本体打开概览；对象类型打开「对象」页签并选中这个类型；指标打开「指标」页签。只在有搜索词时列。
 */
export function ontologyItems(query: string, index: OntologyIndex | null): SearchItem[] {
  const q = query.trim();
  if (!q || !index) return [];
  const where = (layer: "core" | "scenario", id: string) => (layer === "core" ? ({ name: "ontologyCore" } as const) : ({ name: "ontologyScene", id } as const));
  const layerLabel = (layer: "core" | "scenario") => (layer === "core" ? t("layer::公共本体") : t("layer::场景本体"));
  const candidates: (SearchItem & { description: string; keywords: string[] })[] = [
    ...index.ontologies.map((o) => ({ id: `ontology:${o.id}`, group: "ontology" as const, kind: "ontology" as const, label: o.name, meta: layerLabel(o.layer), route: where(o.layer, o.id), description: o.description, keywords: [] })),
    ...index.types.map((ty) => ({
      id: `ontology_type:${ty.ontologyId}:${ty.name}`,
      group: "ontology" as const,
      kind: "ontology_type" as const,
      label: ty.title,
      meta: t("{ontology} · 对象类型", { ontology: ty.ontologyName }),
      route: { ...where(ty.layer, ty.ontologyId), tab: "objects" as const, type: ty.name },
      description: ty.description,
      keywords: [ty.name, ...ty.synonyms],
    })),
    ...index.metrics.map((m) => ({
      id: `ontology_metric:${m.ontologyId}:${m.name}`,
      group: "ontology" as const,
      kind: "ontology_metric" as const,
      label: m.title,
      meta: t("{ontology} · 指标", { ontology: m.ontologyName }),
      route: { ...where(m.layer, m.ontologyId), tab: "metrics" as const },
      description: m.description,
      keywords: [m.name, ...m.synonyms],
    })),
  ];
  return matchItems(candidates, q, (c) => ({ name: c.label, description: c.description, keywords: c.keywords }))
    .slice(0, SEARCH_LIMITS.ontology)
    .map(({ description: _d, keywords: _k, ...it }) => it);
}

/** ⌘K 的资产结果：服务端检索的这一页，被截断时末尾「查看全部 n 个资产」带上搜索词去资产库 */
export function assetItems(query: string, page: { items: AssetHit[]; total?: number } | null, kindLabel: (kind: string) => string): SearchItem[] {
  const q = query.trim();
  if (!q || !page) return [];
  const out: SearchItem[] = page.items.slice(0, SEARCH_LIMITS.assets).map((a) => ({ id: `asset:${a.id}`, group: "assets", kind: "asset", label: a.name, meta: kindLabel(a.kind), route: assetRoute(a.kind, a.id), asset: a }));
  if ((page.total ?? 0) > out.length) out.push({ id: "more:assets", group: "assets", kind: "more", label: t("查看全部 {n} 个资产", { n: page.total ?? 0 }), route: { name: "assets", q } });
  return out;
}

/** 方向键移动高亮：首尾循环；没有结果时是 -1 */
export const moveActive = (i: number, delta: number, n: number): number => (n ? (((i < 0 ? (delta > 0 ? -1 : 0) : i) + delta) % n + n) % n : -1);

/** ⌘K / Ctrl+K 打开搜索：两种都认（Mac 上习惯 ⌘，其他系统 Ctrl）；带 Shift / Alt 的组合留给浏览器与输入法 */
export type ShortcutEvent = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean };
/**
 * 焦点在输入框、文本框、下拉里也能唤起（稳定性 M16：首页打开时焦点就在输入框，按 ⌘K 没反应），但只认本平台的主修饰键：
 * Mac 文本框里的 Ctrl+K 是「删到行尾」，留给系统；对话框里的输入框不抢（不在对话框上再叠一层搜索）。
 * 可编辑区域（富文本）里不抢：那里的 ⌘K 常是编辑器自己的快捷键（插入链接等）。
 */
export type ShortcutTarget = { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown } | null;
export function isSearchShortcut(e: ShortcutEvent, target: ShortcutTarget, mac = isMacPlatform()): boolean {
  if (e.isComposing || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return false;
  if (!target) return true;
  if (target.isContentEditable) return false;
  if (!/^(INPUT|TEXTAREA|SELECT)$/i.test(target.tagName ?? "")) return true;
  if (target.closest?.('[role="dialog"], [role="alertdialog"]')) return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}
/** 快捷键的写法：给 aria-keyshortcuts 与按钮上的提示用；Mac 写 ⌘K，其他系统写 Ctrl K */
export const isMacPlatform = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
export const searchShortcut = (mac = isMacPlatform()) => (mac ? { aria: "Meta+K", hint: "⌘K" } : { aria: "Control+K", hint: "Ctrl K" });
