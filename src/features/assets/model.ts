import type { ArtifactConfig, Resource, Session } from "../../../shared/types";
import { formatDay } from "@/lib/format";
import { t } from "@/lib/i18n";

export type Asset = Resource<ArtifactConfig>;
/** POST / PUT /resources 的请求体上限（server/api.ts 的 json(req, 150000)，按字节数、> 才拒绝，m3-facts §5.1 实测）。 */
export const UPDATE_BODY_LIMIT = 150000;
/** 缩略图按这个尺寸渲染，再按卡片宽度等比缩小（spec §11.1）。 */
export const THUMB_WIDTH = 1280;
export const THUMB_HEIGHT = 800;

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
const agentOf = (a: Asset, resources: Resource[]) => resources.find((r) => r.kind === "agent" && r.id === a.data?.agentId);

/** 来源 Agent 的显示名：没有来源或来源已删除时写明。 */
export function assetAgentName(a: Asset, resources: Resource[]): string {
  if (!a.data?.agentId) return t("没有来源 Agent");
  return agentOf(a, resources)?.name ?? t("来源 Agent 已删除");
}

/**
 * 资产页头 / 卡片的来源段（UX 审查 #3）：没有来源返回 null（整段不显示，不写「没有来源 Agent」）；
 * 来源是 Kumi（系统 Agent，或工作空间 Kumi 的 id）写「Kumi」；其他 Agent 写名字；来源已删除写明。
 */
export function assetSourceLabel(a: Asset, resources: Resource[], kumiAgentId?: string): string | null {
  const id = a.data?.agentId;
  if (!id) return null;
  if (kumiAgentId && id === kumiAgentId) return "Kumi";
  const ag = agentOf(a, resources);
  if (!ag) return t("来源已删除");
  return (ag.data as { system?: unknown } | undefined)?.system === "kumi" ? "Kumi" : ag.name;
}

/**
 * 卡片第二行："{Agent} · {日期}"。spec §11.1 写的是"{Agent} · v{N} · {日期}"，但版本号只能靠
 * GET /resources/:id/versions 拿，而它会把每个旧版本的完整 HTML 一起返回；列表页不为每张卡片发这个请求（裁定 M3-8）。
 */
export const assetCardMeta = (a: Asset, resources: Resource[], kumiAgentId?: string) => [assetSourceLabel(a, resources, kumiAgentId), formatDay(a.updatedAt)].filter(Boolean).join(" · ");

export type AssetSource = "all" | "none" | `agent:${string}`;

/** 筛选条：全部、每个来源 Agent（有资产的才列）、没有来源或来源已删除的归一组（spec §11.1）。 */
export function assetSourceOptions(assets: Asset[], resources: Resource[]): { value: AssetSource; label: string; count: number }[] {
  const agents = resources.filter((r) => r.kind === "agent");
  const byAgent = agents
    .map((g) => ({ value: `agent:${g.id}` as const, label: g.name, count: assets.filter((a) => a.data?.agentId === g.id).length }))
    .filter((o) => o.count > 0);
  const orphan = assets.filter((a) => !agentOf(a, resources)).length;
  return [{ value: "all", label: t("全部"), count: assets.length }, ...byAgent, ...(orphan ? [{ value: "none" as const, label: t("没有来源 Agent"), count: orphan }] : [])];
}

/**
 * 筛选项的稳定 key（终审 M6，写法照 memory.ts 的 memoryScopeOptionsKey）：assetSourceOptions 每次渲染都返回新数组，
 * AssetsPage 那个"选中的来源没有资产了就回到全部"的 effect 不能直接依赖它，否则每次渲染都重跑。
 */
export const assetSourceOptionsKey = (options: { value: AssetSource }[]): string => options.map((o) => o.value).join(",");

export function filterAssets(assets: Asset[], source: AssetSource, query: string, resources: Resource[]): Asset[] {
  const q = query.trim().toLowerCase();
  return assets.filter((a) => {
    if (source === "none" && agentOf(a, resources)) return false;
    if (source.startsWith("agent:") && a.data?.agentId !== source.slice(6)) return false;
    return !q || `${a.name} ${a.data?.description ?? ""}`.toLowerCase().includes(q);
  });
}

/**
 * 「来自会话 ↗」的状态（spec §11.2：会话已删除时禁用）。found = 按 id 查会话的结果（GET /sessions?ids=，sourceSessionPath）：
 * 查到 → 可打开；查过但没有（删了，或看不到）→ 已删除；还没查到（加载中、出错）→ 不确定，按可打开处理（裁定 M3-7）。
 */
export function sourceSessionState(sessionId: string | undefined, found: Pick<Session, "id">[] | null): "none" | "ok" | "deleted" | "unknown" {
  if (!sessionId) return "none";
  if (!found) return "unknown";
  return found.some((s) => s.id === sessionId) ? "ok" : "deleted";
}
export const sourceSessionPath = (sessionId: string) => `/sessions?kind=all&archived=all&ids=${encodeURIComponent(sessionId)}`;

/**
 * 修改描述的请求体（PUT 会生成一个新版本）。来源 Agent 已删除时把 agentId 置空：服务端校验 agentId 必须存在，
 * 原样发回去必然 404（m3-facts §5.2 实测，裁定 M3-6）。
 */
export function assetUpdateBody(a: Asset, description: string, resources: Resource[]) {
  const agentId = a.data?.agentId && agentOf(a, resources) ? a.data.agentId : "";
  return { kind: "artifact" as const, name: a.name, data: { ...a.data, description: description.trim(), agentId } };
}

/**
 * 描述为空时的更新请求体字节数。正文最大 1MB，不能每次按键都整份序列化：页面用 useMemo 算一次这个数，
 * 再用 updateBytesWith 加上描述的部分（预检评审"过度设计"第 3 条）。
 */
export const assetUpdateBaseBytes = (a: Asset, resources: Resource[]) => utf8Bytes(JSON.stringify(assetUpdateBody(a, "", resources)));
/** 换成这段描述后的字节数：描述在请求体里只出现一次，多出来的就是它 JSON 转义后的字节数（去掉两边的引号）。 */
export const updateBytesWith = (baseBytes: number, description: string) => baseBytes + utf8Bytes(JSON.stringify(description.trim())) - 2;

/** 请求体超过服务端上限时，描述不能在这里改：返回可见的原因（裁定 M3-5）；能改时返回 null。 */
export function updateBlockedReason(bytes: number): string | null {
  if (bytes <= UPDATE_BODY_LIMIT) return null;
  return t("这份资产太大，描述暂时不能在这里修改。");
}
export const assetUpdateBlocked = (a: Asset, description: string, resources: Resource[]): string | null =>
  updateBlockedReason(updateBytesWith(assetUpdateBaseBytes(a, resources), description));

/**
 * 改描述的请求（终审 M1）：调用方先 GET 这份资产的最新一份，这里只换 description。不能拿页面上的快照整份 PUT 回去——
 * Agent 在这期间写入的新版本正文会被快照里的旧正文覆盖。150KB 的上限也按最新的正文重新算（新版本可能更大）：超过时不发请求，给出原因。
 */
export function assetDescriptionUpdate(latest: Asset, description: string, resources: Resource[]): { blocked: string } | { body: ReturnType<typeof assetUpdateBody> } {
  const blocked = assetUpdateBlocked(latest, description, resources);
  return blocked ? { blocked } : { body: assetUpdateBody(latest, description, resources) };
}

/** 当前版本号：版本表里存的是被替换掉的旧版本（m2-facts §2.1），当前 = 最大版本号 + 1；没有旧版本时是 v1。 */
/**
 * 已发布应用的版本号：应用自己的发布版本（data.version，与应用页、版本历史一致）；不是资产存档的序号（走查 s5：资产页写 v2、应用页写 v5）。
 * 不是应用返回 0（用资产存档的版本）。
 */
export const appVersionOf = (asset: Pick<Asset, "data">): number => (asset.data?.format === "app" ? Number((asset.data as { version?: unknown }).version) || 0 : 0);
export const currentVersion = (versions: { version: number }[]) => (versions.length ? Math.max(...versions.map((v) => v.version)) + 1 : 1);

export const thumbScale = (width: number) => (width > 0 ? width / THUMB_WIDTH : 0);

/** 资产的展示类型：html 走沙箱 iframe；file 资产按 MIME 决定怎么预览 */
export type AssetKind = "html" | "pdf" | "image" | "font" | "text" | "zip" | "app" | "other";
const TEXT_MIME = /^(text\/|application\/(json|xml|javascript|x-yaml|yaml|x-sh|sql|toml)\b)/i;
export function assetKind(a: Pick<Asset, "data">): AssetKind {
  if (a.data?.format === "app") return "app";
  if (a.data?.format !== "file") return "html";
  const m = a.data.mimeType ?? "";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("image/")) return "image";
  // 字体资产（server/fonts/service.ts）：预览样张
  if (m.startsWith("font/")) return "font";
  if (m === "application/zip") return "zip";
  if (TEXT_MIME.test(m)) return "text";
  return "other";
}
export const ASSET_KIND_LABEL: Record<AssetKind, string> = { html: t("HTML 页面"), pdf: "PDF", image: t("kind::图片"), font: t("字体"), text: t("文本"), zip: t("项目包"), app: t("已发布应用"), other: t("kind::文件") };

/** 把已发布应用嵌入其他产品的代码 */
export const embedCodeOf = (url: string) => `<iframe src="${url}" style="width:100%;height:640px;border:0" loading="lazy"></iframe>`;
/** 扩展名标签（缩略卡上的大字），没有扩展名时用类型名 */
export function assetExtLabel(a: Pick<Asset, "name" | "data">): string {
  const n = a.data?.fileName ?? a.name;
  const dot = n.lastIndexOf(".");
  return dot > 0 && n.length - dot <= 6 ? n.slice(dot + 1).toUpperCase() : ASSET_KIND_LABEL[assetKind(a)];
}
/** 文本预览的上限：更大的文件只给下载 */
export const TEXT_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

/** 资产详情能不能改（描述、删除、下线……）：应用只有作者能改；其他资产编辑者以上可改 */
export function assetEditable(asset: Pick<Asset, "data">, role: "owner" | "editor" | "member" | "viewer", userId: string): boolean {
  if (role === "viewer") return false;
  const d = asset.data as { format?: string; ownerId?: string };
  return d.format !== "app" || d.ownerId === userId;
}
