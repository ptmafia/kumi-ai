/**
 * Figma（落地页「照 Figma 还原」，设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「新建」）：
 * - 链接解析 parseFigmaUrl：/design/、/file/、/proto/ 三种（分支链接读分支的文件），node-id 的 1-2 / 1%3A2 都换成 Figma 接口用的 1:2。
 * - 内置平台模板 figmaIntegration：个人访问令牌（请求头 X-Figma-Token，不需要注册 Figma OAuth 应用），只读三个动作——
 *   读文件概览（页面与顶层 Frame）、读节点、导出图片。工作空间里按模板建的集成由 isFigmaTemplate 认（地址与动作写法一致）。
 * Figma 不是本体的数据平台（不进 shared/ontology 的 PLATFORMS）：它只给落地页还原用，接入步骤在 shared/platform-guides.ts。
 */

export const FIGMA_BASE_URL = "https://api.figma.com";
export const FIGMA_SLUG = "figma";
/** 文件 key：字母数字 */
// i18n-ignore：结构 · Figma 文件 key 与节点 id 的写法（与语言无关）；没命中 = 不是 Figma 链接
const FILE_KEY_RE = /^[A-Za-z0-9]{6,128}$/;
// i18n-ignore：同上 · 节点 id：1:2、实例里的 I1:2;3:4（链接里冒号写成 -）
const NODE_ID_RE = /^I?\d+[:-]\d+(?:;I?\d+[:-]\d+)*$/;

/** 节点 id 规整成 Figma 接口用的写法（1-2 → 1:2）；不合法返回 null */
export function normalizeNodeId(raw: unknown): string | null {
  const v = String(raw ?? "").trim();
  let s = v;
  try {
    s = decodeURIComponent(v);
  } catch {
    s = v;
  }
  if (!NODE_ID_RE.test(s)) return null;
  return s.replace(/(\d+)-(\d+)/g, "$1:$2");
}

/** Figma 链接 → 文件 key 与节点 id（没带 node-id 为 null）；不是 Figma 设计稿链接返回 null */
export function parseFigmaUrl(raw: unknown): { key: string; nodeId: string | null } | null {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || (host !== "figma.com" && !host.endsWith(".figma.com"))) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  if (!["design", "file", "proto"].includes(parts[0] ?? "")) return null;
  const key = parts[2] === "branch" && parts[3] ? parts[3] : parts[1];
  if (!key || !FILE_KEY_RE.test(key)) return null;
  const node = u.searchParams.get("node-id");
  return { key, nodeId: node ? normalizeNodeId(node) : null };
}

type FigmaAction = { name: string; title: string; description: string; method: "GET"; path: string; input: Record<string, unknown>; effect: "read" };
export type FigmaIntegrationDef = {
  name: string;
  slug: string;
  description: string;
  docsUrl: string;
  baseUrl: string;
  auth: { type: "api_key"; in: "header"; name: "X-Figma-Token" };
  credentialScope: "workspace";
  headers: Record<string, string>;
  actions: FigmaAction[];
};

const fileKey = { type: "string", pattern: "^[A-Za-z0-9]{6,128}$" };
const ids = { type: "string", minLength: 1, maxLength: 2000 };

/** 三个只读动作（名字、方法、路径是模板的指纹） */
export const FIGMA_ACTIONS: readonly FigmaAction[] = [
  // i18n-ignore：集成动作的名字与说明（工作空间里的资产内容，给填的人与 Agent 看）
  { name: "get_file", title: "读设计稿概览", description: "读一个 Figma 文件的页面与顶层 Frame（depth 2）。", method: "GET", path: "/v1/files/{file_key}", input: { type: "object", properties: { file_key: fileKey, depth: { type: "integer", minimum: 1, maximum: 4, default: 2 } }, required: ["file_key"] }, effect: "read" },
  // i18n-ignore：同上
  { name: "get_file_nodes", title: "读节点", description: "按节点 id（逗号分隔）读节点树。", method: "GET", path: "/v1/files/{file_key}/nodes", input: { type: "object", properties: { file_key: fileKey, ids, depth: { type: "integer", minimum: 1, maximum: 100 } }, required: ["file_key", "ids"] }, effect: "read" },
  // i18n-ignore：同上
  { name: "get_images", title: "导出图片", description: "把节点渲染成图片，返回临时下载地址。", method: "GET", path: "/v1/images/{file_key}", input: { type: "object", properties: { file_key: fileKey, ids, format: { type: "string", enum: ["png", "jpg"], default: "png" }, scale: { type: "number", minimum: 0.01, maximum: 4, default: 2 } }, required: ["file_key", "ids"] }, effect: "read" },
];

/** 内置 Figma 模板（save_integration / addResource 的参数，不含 status） */
export function figmaIntegration(): FigmaIntegrationDef {
  return {
    name: "Figma",
    slug: FIGMA_SLUG,
    // i18n-ignore：集成的说明（工作空间里的资产内容）
    description: "读取 Figma 设计稿的节点与图片，用来照设计稿还原落地页（只读）。用个人访问令牌（权限 file_content:read）。",
    docsUrl: "https://www.figma.com/developers/api#access-tokens",
    baseUrl: FIGMA_BASE_URL,
    auth: { type: "api_key", in: "header", name: "X-Figma-Token" },
    credentialScope: "workspace",
    headers: {},
    actions: FIGMA_ACTIONS.map((a) => ({ ...a, input: structuredClone(a.input) })),
  };
}

type ActionLike = { name?: unknown; method?: unknown; path?: unknown; effect?: unknown };
/** 这份集成定义是不是按 Figma 模板建的：地址、令牌请求头一致，三个动作都在、写法对、只读 */
export function isFigmaTemplate(cfg: { baseUrl?: unknown; auth?: unknown; actions?: unknown } | null | undefined): boolean {
  if (!cfg || cfg.baseUrl !== FIGMA_BASE_URL) return false;
  const auth = cfg.auth as { type?: unknown; in?: unknown; name?: unknown } | undefined;
  if (auth?.type !== "api_key" || (auth.in ?? "header") !== "header" || String(auth.name ?? "").toLowerCase() !== "x-figma-token") return false;
  const acts = Array.isArray(cfg.actions) ? (cfg.actions as ActionLike[]) : [];
  return FIGMA_ACTIONS.every((d) => acts.some((a) => a.name === d.name && String(a.method).toUpperCase() === d.method && a.path === d.path && a.effect === "read"));
}
