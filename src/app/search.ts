import type { AgentConfig, Bootstrap, Resource, Session } from "../../shared/types";
import { t } from "@/lib/i18n";
import { SETTINGS_ENTRY, SETTINGS_LABEL, visibleSettingsTabs } from "@/features/settings/nav";
import { TAB_LABEL } from "@/features/connections/model";
import { CONNECTION_TABS, type Route, type SettingsTab } from "./routes";
import { canRun, type Role } from "./permissions";
import { canStartWith } from "@/features/agents/publish";

/** 页面、设置项、系统集成（走查 K-06）：label 是界面上的真实名字（设置项写成「设置 → 模型连接」），keywords 是同义词 */
export type PageHit = { key: string; label: string; route: Route; kind: "page" | "setting" | "integration" };
export type SearchResult = { sessions: Session[]; agents: Resource[]; pages: PageHit[] };

/** 设置项的同义词：用户会按「要做的事」搜（邀请同事、改密钥），不一定知道页面叫什么 */
const SETTING_KEYWORDS: Record<SettingsTab, () => string> = {
  models: () => t("search::模型 服务商 OpenAI Anthropic 默认模型"),
  members: () => t("search::邀请 同事 角色 移除"),
  "api-keys": () => t("search::密钥 令牌 外部系统 调用"),
  sandbox: () => t("search::沙箱 E2B Cloudflare 执行环境"),
  publish: () => t("search::应用 发布"),
  sharing: () => t("search::公开链接 分享链接"),
  audit: () => t("search::日志 记录 导出"),
  data: () => t("search::数据 保留 加密 存储"),
};
const CONNECTION_KEYWORDS: Record<(typeof CONNECTION_TABS)[number], () => string> = {
  tools: () => t("search::HTTP 接口 内置工具"),
  mcp: () => t("search::MCP 服务"),
  skills: () => t("search::技能包 SKILL.md 上传"),
  memory: () => t("search::记忆 记住"),
  integrations: () => t("search::集成 接入 Google Slack OAuth 授权"),
};

/** 能去的页面与设置项（设置只给这个角色看得到的那几页） */
function pageEntries(role: Role): (PageHit & { keywords: string })[] {
  const connections = t("连接与能力");
  const pages: (PageHit & { keywords: string })[] = [
    { key: "agents", label: t("nav::Agent"), route: { name: "agents" }, kind: "page", keywords: t("search::新建 Agent 编辑") },
    { key: "sessions", label: t("全部会话"), route: { name: "sessions" }, kind: "page", keywords: t("search::会话 归档") },
    { key: "assets", label: t("资产库"), route: { name: "assets" }, kind: "page", keywords: t("search::文件 页面 目录 回收站") },
    { key: "evals", label: t("nav::评估"), route: { name: "evals", tab: "overview" }, kind: "page", keywords: t("search::质量 评估集 评分") },
    { key: "apps", label: t("探索应用"), route: { name: "apps", tab: "discover" }, kind: "page", keywords: t("search::应用 安装") },
    { key: "connections", label: connections, route: { name: "connections", tab: "tools" }, kind: "page", keywords: "" },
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
  return [...pages, ...settings];
}

/** 全局搜索（spec §5.2）：纯前端，数据来自 bootstrap。有查询时也搜页面、设置项与系统集成（走查 K-06）。 */
export function searchEverything(
  data: Pick<Bootstrap, "sessions" | "resources">,
  query: string,
  opts: { role: Role } = { role: "member" },
): SearchResult {
  const q = query.trim().toLowerCase();
  // 「Agent · 开始新会话」只列我能用的：查看者不能发起会话（K-24）；草稿要能编辑它（成员对 Agent 最多查看，只列已发布的）
  const agents = canRun(opts.role) ? data.resources.filter((r) => r.kind === "agent" && canStartWith(r as Resource<AgentConfig>)) : [];
  if (!q)
    return {
      sessions: data.sessions.filter((s) => !s.archived).slice(0, 5),
      agents: agents.slice(0, 6),
      pages: [],
    };
  const sessions = data.sessions
    .filter((s) => s.name.toLowerCase().includes(q))
    .sort((a, b) => a.archived - b.archived || b.updatedAt - a.updatedAt)
    .slice(0, 8);
  const matchedAgents = agents
    .filter((a) => `${a.name} ${(a.data as any)?.description ?? ""}`.toLowerCase().includes(q))
    .slice(0, 6);
  // 名字命中排在只命中同义词的前面
  const entries = pageEntries(opts.role);
  const byName = entries.filter((p) => p.label.toLowerCase().includes(q));
  const byKeyword = entries.filter((p) => !byName.includes(p) && p.keywords.toLowerCase().includes(q));
  const integrations: PageHit[] = data.resources
    .filter((r) => r.kind === "integration" && `${r.name} ${(r.data as any)?.description ?? ""}`.toLowerCase().includes(q))
    .slice(0, 5)
    .map((r) => ({ key: `integration:${r.id}`, label: r.name, route: { name: "connections", tab: "integrations", id: r.id }, kind: "integration" }));
  const pages = [...byName, ...byKeyword].slice(0, 8).map(({ keywords: _k, ...p }) => p);
  return { sessions, agents: matchedAgents, pages: [...pages, ...integrations] };
}

/** ⌘K / Ctrl+K 打开搜索：两种都认（Mac 上习惯 ⌘，其他系统 Ctrl）；带 Shift / Alt 的组合留给浏览器与输入法 */
export type ShortcutEvent = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean };
/** 焦点在可输入的地方（输入框、文本框、下拉、可编辑区域）时不抢：那里的 ⌘K 可能是编辑器自己的快捷键（插入链接等） */
export type ShortcutTarget = { tagName?: string; isContentEditable?: boolean } | null;
export function isSearchShortcut(e: ShortcutEvent, target: ShortcutTarget): boolean {
  if (e.isComposing || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return false;
  if (!target) return true;
  return !target.isContentEditable && !/^(INPUT|TEXTAREA|SELECT)$/i.test(target.tagName ?? "");
}
/** 快捷键的写法：给 aria-keyshortcuts 与按钮上的提示用；Mac 写 ⌘K，其他系统写 Ctrl K */
export const isMacPlatform = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
export const searchShortcut = (mac = isMacPlatform()) => (mac ? { aria: "Meta+K", hint: "⌘K" } : { aria: "Control+K", hint: "Ctrl K" });
