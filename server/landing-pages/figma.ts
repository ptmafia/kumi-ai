/**
 * 照 Figma 还原落地页（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.2 figma_read、§8「新建 · 照 Figma 还原」）。
 *
 * - 连接：工作空间里按内置模板（shared/figma.ts，个人访问令牌 X-Figma-Token）建的 Figma 集成。没有就按模板建一个（只读、定义固定，
 *   唯一的卡点是填令牌——与「连接 X」按内置只读模板建集成同一个思路），连不上时返回 figma_not_connected：带集成地址、接入步骤、
 *   调用者能不能填（全空间凭据只有所有者能填），Agent 引导用户填好后回到同一个对话继续（「缺什么连什么」）。
 * - 读：不给节点 → 文件概览（页面与顶层 Frame）；给节点 → 节点树裁剪成布局要点（trimFigmaNode：类型、名字、尺寸、自动布局、
 *   填充色、文字与字体、圆角、描边、阴影；隐藏的不要；自由摆放的子节点带相对坐标）。
 * - 图片：带图片填充的节点、整组都是矢量的节点（图标、标志）经 images 接口导出 PNG（2 倍），下载存成图片资产（origin figma，归这份落地页的所有者，
 *   服务端转 WebP；storeMedia → server/images/service.ts storeImage：只收 png / jpeg / gif / webp / avif、≤ 10MB）并登记为这份页面的引用，
 *   返回图片资产地址，节点树里对应节点带上 image。主应用 CSP 不放宽（控制者裁定）。
 */
import { fail, ApiError, resources, addResource, validateResource, type Context } from "../store";
import type { IntegrationConfig, Resource } from "../../shared/types.ts";
import { figmaIntegration, isFigmaTemplate, normalizeNodeId, parseFigmaUrl } from "../../shared/figma.ts";
import { platformGuide } from "../../shared/platform-guides.ts";
import { storeMedia, MEDIA_MAX_BYTES } from "./media.ts";

/** 一次最多给几个节点 */
export const MAX_NODE_IDS = 10;
/** 裁剪后的节点树最多多少个节点（多的截掉，truncated；结果整份进模型上下文，不能太大） */
const MAX_NODES = 600;
/** 裁剪后的节点树总共最多多少字节（序列化后；所有 Frame 合计）：超出就不再展开、标 truncated，请 Agent 按子区域的 nodeId 分段读 */
export const MAX_TREE_BYTES = 64 * 1024;
/** 一次最多导出几张图 */
const MAX_EXPORTS = 40;
const TEXT_MAX = 500;

// ── 裁剪 ───────────────────────────────────────────────────────────────

type Rgba = { r: number; g: number; b: number; a?: number };
type Paint = { type: string; visible?: boolean; opacity?: number; color?: Rgba; gradientStops?: { color: Rgba; position: number }[] };
export type FigmaNode = {
  id: string;
  name?: string;
  type: string;
  visible?: boolean;
  characters?: string;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number } | null;
  fills?: Paint[];
  strokes?: Paint[];
  strokeWeight?: number;
  cornerRadius?: number;
  rectangleCornerRadii?: number[];
  opacity?: number;
  effects?: { type: string; visible?: boolean; color?: Rgba; offset?: { x: number; y: number }; radius?: number; spread?: number }[];
  layoutMode?: "NONE" | "HORIZONTAL" | "VERTICAL";
  layoutWrap?: "NO_WRAP" | "WRAP";
  itemSpacing?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  layoutSizingHorizontal?: string;
  layoutSizingVertical?: string;
  style?: { fontFamily?: string; fontWeight?: number; fontSize?: number; lineHeightPx?: number; letterSpacing?: number; textAlignHorizontal?: string; italic?: boolean; textCase?: string; textDecoration?: string };
  children?: FigmaNode[];
};

/** 裁剪后的节点（给 Agent 看的布局要点） */
export type LayoutNode = {
  id: string;
  type: string;
  name: string;
  w: number;
  h: number;
  /** 相对所在 Frame 左上角的坐标：只有父节点不是自动布局（自由摆放）时才有 */
  x?: number;
  y?: number;
  layout?: { mode: "row" | "column"; gap?: number; padding?: [number, number, number, number]; justify?: string; align?: string; wrap?: true };
  sizing?: { w?: string; h?: string };
  fill?: string;
  color?: string;
  stroke?: string;
  radius?: number | number[];
  opacity?: number;
  shadow?: string;
  text?: string;
  font?: { family?: string; size?: number; weight?: number; lineHeight?: number; letterSpacing?: number; align?: string; italic?: true; case?: string; decoration?: string };
  /** 要导出成图片（带图片填充，或整组都是矢量）；导出后换成 image */
  export?: true;
  image?: string;
  children?: LayoutNode[];
};

const round = (v: number) => Math.round(v * 100) / 100;
const hex2 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
function colorOf(c: Rgba | undefined, opacity = 1): string | undefined {
  if (!c) return undefined;
  const a = (c.a ?? 1) * opacity;
  return `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${a < 0.999 ? hex2(a) : ""}`;
}
const visiblePaints = (ps: Paint[] | undefined) => (ps ?? []).filter((p) => p.visible !== false && (p.opacity ?? 1) > 0);
function paintText(ps: Paint[] | undefined): string | undefined {
  const p = visiblePaints(ps).find((x) => x.type === "SOLID" || x.type.startsWith("GRADIENT_"));
  if (!p) return undefined;
  if (p.type === "SOLID") return colorOf(p.color, p.opacity ?? 1);
  const stops = (p.gradientStops ?? []).map((s) => colorOf(s.color)).filter(Boolean);
  return `${p.type.replace("GRADIENT_", "").toLowerCase()}-gradient(${stops.join(", ")})`;
}
const AXIS: Record<string, string> = { MIN: "start", CENTER: "center", MAX: "end", SPACE_BETWEEN: "space-between", BASELINE: "baseline" };
const VECTORISH = new Set(["VECTOR", "BOOLEAN_OPERATION", "STAR", "LINE", "REGULAR_POLYGON", "ELLIPSE"]);
const GROUPISH = new Set(["GROUP", "FRAME", "INSTANCE", "COMPONENT"]);
const hasImageFill = (n: FigmaNode) => visiblePaints(n.fills).some((p) => p.type === "IMAGE");

/** 整棵（可见部分）都是矢量、且至少有一个真正的矢量（VECTOR / 布尔运算 / 星形 / 多边形）：图标、标志，当一张图导出 */
function allVector(n: FigmaNode): boolean {
  const kids = (n.children ?? []).filter((c) => c.visible !== false);
  if (VECTORISH.has(n.type)) return n.type !== "ELLIPSE" || kids.length === 0;
  if (!GROUPISH.has(n.type) || !kids.length) return false;
  return kids.every((c) => allVector(c) || (c.type === "RECTANGLE" && !hasImageFill(c)));
}
const hasRealVector = (n: FigmaNode): boolean => (n.type !== "ELLIPSE" && VECTORISH.has(n.type)) || (n.children ?? []).some((c) => c.visible !== false && hasRealVector(c));

/** 节点树 → 布局要点；exports 是要导出成图片的节点 id */
export function trimFigmaNode(root: FigmaNode, budget: { left: number; bytes: number } = { left: MAX_NODES, bytes: MAX_TREE_BYTES }): { root: LayoutNode; exports: string[]; truncated: boolean } {
  const exports: string[] = [];
  let truncated = false;
  const origin = root.absoluteBoundingBox ?? { x: 0, y: 0, width: 0, height: 0 };
  const walk = (n: FigmaNode, freeParent: boolean): LayoutNode => {
    budget.left--;
    const box = n.absoluteBoundingBox ?? { x: origin.x, y: origin.y, width: 0, height: 0 };
    const out: LayoutNode = { id: n.id, type: n.type, name: String(n.name ?? "").slice(0, 120), w: round(box.width), h: round(box.height) };
    if (freeParent) {
      out.x = round(box.x - origin.x);
      out.y = round(box.y - origin.y);
    }
    if (n.layoutMode === "HORIZONTAL" || n.layoutMode === "VERTICAL") {
      const l: NonNullable<LayoutNode["layout"]> = { mode: n.layoutMode === "HORIZONTAL" ? "row" : "column" };
      if (n.itemSpacing) l.gap = round(n.itemSpacing);
      const pad: [number, number, number, number] = [n.paddingTop ?? 0, n.paddingRight ?? 0, n.paddingBottom ?? 0, n.paddingLeft ?? 0].map(round) as [number, number, number, number];
      if (pad.some(Boolean)) l.padding = pad;
      l.justify = AXIS[n.primaryAxisAlignItems ?? "MIN"] ?? "start";
      l.align = AXIS[n.counterAxisAlignItems ?? "MIN"] ?? "start";
      if (n.layoutWrap === "WRAP") l.wrap = true;
      out.layout = l;
    }
    const sizing = { ...(n.layoutSizingHorizontal ? { w: n.layoutSizingHorizontal.toLowerCase() } : {}), ...(n.layoutSizingVertical ? { h: n.layoutSizingVertical.toLowerCase() } : {}) };
    if (sizing.w || sizing.h) out.sizing = sizing;
    if (n.type === "TEXT") {
      const color = paintText(n.fills);
      if (color) out.color = color;
      const text = String(n.characters ?? "");
      out.text = text.length > TEXT_MAX ? text.slice(0, TEXT_MAX) + "…" : text;
      const s = n.style ?? {};
      const font: NonNullable<LayoutNode["font"]> = {};
      if (s.fontFamily) font.family = s.fontFamily;
      if (s.fontSize) font.size = round(s.fontSize);
      if (s.fontWeight) font.weight = s.fontWeight;
      if (s.lineHeightPx) font.lineHeight = round(s.lineHeightPx);
      if (s.letterSpacing) font.letterSpacing = round(s.letterSpacing);
      if (s.textAlignHorizontal && s.textAlignHorizontal !== "LEFT") font.align = s.textAlignHorizontal.toLowerCase();
      if (s.italic) font.italic = true;
      if (s.textCase && s.textCase !== "ORIGINAL") font.case = s.textCase.toLowerCase();
      if (s.textDecoration && s.textDecoration !== "NONE") font.decoration = s.textDecoration.toLowerCase();
      out.font = font;
    } else {
      const fill = paintText(n.fills);
      if (fill) out.fill = fill;
    }
    const stroke = visiblePaints(n.strokes)[0];
    if (stroke && n.strokeWeight) out.stroke = `${round(n.strokeWeight)}px ${paintText([stroke]) ?? ""}`.trim();
    if (n.rectangleCornerRadii?.some(Boolean) && new Set(n.rectangleCornerRadii).size > 1) out.radius = n.rectangleCornerRadii.map(round);
    else if (n.cornerRadius) out.radius = round(n.cornerRadius);
    if (n.opacity !== undefined && n.opacity < 1) out.opacity = round(n.opacity);
    const sh = (n.effects ?? []).find((e) => e.visible !== false && e.type === "DROP_SHADOW");
    if (sh) out.shadow = `${round(sh.offset?.x ?? 0)}px ${round(sh.offset?.y ?? 0)}px ${round(sh.radius ?? 0)}px ${round(sh.spread ?? 0)}px ${colorOf(sh.color) ?? ""}`.trim();
    // 体积预算：这个节点自己的字段（不含子节点）；导出的节点之后还要加一个图片地址，预留 100 字节
    budget.bytes -= Buffer.byteLength(JSON.stringify(out)) + 16;
    // 图片填充、或整组都是矢量：当一张图导出，不再往下展开（根节点本身不整张导出）
    if (n !== root && (hasImageFill(n) || (allVector(n) && hasRealVector(n)))) {
      out.export = true;
      budget.bytes -= 100;
      exports.push(n.id);
      return out;
    }
    const kids = (n.children ?? []).filter((c) => c.visible !== false);
    if (kids.length) {
      const free = !out.layout;
      const children: LayoutNode[] = [];
      for (const c of kids) {
        if (budget.left <= 0 || budget.bytes <= 0) {
          truncated = true;
          break;
        }
        children.push(walk(c, free));
      }
      out.children = children;
    }
    return out;
  };
  const r = walk(root, false);
  return { root: r, exports, truncated };
}

// ── 连接 ───────────────────────────────────────────────────────────────

type Integ = Resource<IntegrationConfig>;

/** 接入步骤（给 Agent 转述；界面上集成抽屉里有同一份「在 Figma 上要做的事」） */
const guideSteps = () => platformGuide("figma")?.steps ?? [];

/** 工作空间里按 Figma 模板建的集成（连上的优先），没有返回 null */
async function findFigma(ctx: Context): Promise<{ integ: Integ; connected: boolean } | null> {
  const list = ((await resources(ctx, "integration")) as Integ[]).filter((r) => isFigmaTemplate(r.data));
  if (!list.length) return null;
  const { connectionsOf } = await import("../integrations/credentials.ts");
  const conns = await connectionsOf(ctx, list);
  const pick = [...list].sort((a, b) => Number(!!conns[b.id]?.connected) - Number(!!conns[a.id]?.connected) || b.updatedAt - a.updatedAt)[0]!;
  return { integ: pick, connected: !!conns[pick.id]?.connected };
}

/** 按内置模板建一个（标识被占着时依次换 figma-2、-3…）；直接是可用状态，等人填令牌 */
async function createFigma(ctx: Context): Promise<Integ> {
  const { name, ...rest } = figmaIntegration();
  for (let n = 1; ; n++) {
    const data = await validateResource(ctx, "integration", { ...rest, slug: n === 1 ? rest.slug : `${rest.slug}-${n}`, status: "ready" });
    try {
      return (await addResource(ctx, "integration", name, data)) as Integ;
    } catch (e) {
      if (n >= 9 || (e as { status?: number }).status !== 409) throw e;
    }
  }
}

/** 工作空间的 Figma 集成（没有就按内置模板建一个）；没连上时 409 figma_not_connected（带连接地址与步骤） */
export async function figmaConnection(ctx: Context): Promise<Integ> {
  const found = await findFigma(ctx);
  const integ = found?.integ ?? (await createFigma(ctx));
  if (!found?.connected) await notConnected(ctx, integ);
  return integ;
}

/** 这次读要不要读节点（给了 nodeIds，或链接里带 node-id）：要读节点就会导出图片，得先有落地页 */
export function figmaNodesWanted(input: { url: string; nodeIds?: string[] }): boolean {
  return !!input.nodeIds?.length || !!parseFigmaUrl(input.url)?.nodeId;
}

async function notConnected(ctx: Context, integ: Integ): Promise<never> {
  const { integrationConnectUrl } = await import("../engine/tools.ts");
  fail(409, "工作空间还没连上 Figma：请用户打开连接地址，按步骤生成个人访问令牌填进去（只有工作空间所有者能填），填好后回到这个对话说一声，再调 figma_read", undefined, {
    code: "figma_not_connected",
    details: { integration: { id: integ.id, name: integ.name }, connectUrl: integrationConnectUrl(integ.id), canConnect: ctx.role === "owner", steps: guideSteps() },
  });
}

// ── 读 ─────────────────────────────────────────────────────────────────

export type FigmaReadResult = {
  file: { key: string; name: string };
  pages?: { id: string; name: string; frames: { id: string; name: string; width: number; height: number }[] }[];
  frames: { id: string; name: string; width: number; height: number; layout: LayoutNode }[];
  images: { nodeId: string; name: string; url: string; width: number; height: number }[];
  /** 超过一次导出的上限、这次没导出的节点：用它们（或所在区域）的 nodeId 再读一次就会导出 */
  exportLater?: string[];
  /** 导出或下载失败的节点：用占位图 */
  exportFailed?: string[];
  truncated?: true;
};

/** 调 Figma 的一个动作；平台错误换成说得清的拒绝 */
async function call(ctx: Context, integ: Integ, action: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
  const { callIntegration, ENGINE_MAX_RESPONSE_BYTES } = await import("../integrations/engine.ts");
  let r;
  try {
    r = await callIntegration(ctx, integ, action, input, { maxBytes: ENGINE_MAX_RESPONSE_BYTES, timeoutMs: 60_000, ...(signal ? { signal } : {}) });
  } catch (e) {
    if (e instanceof ApiError && e.code === "integration_not_connected") await notConnected(ctx, integ);
    throw e;
  }
  if (r.status === 403 || r.status === 401) fail(403, "Figma 拒绝了这次读取：令牌失效、权限不够，或这个令牌的账号打不开这份设计稿。请用户换一个能打开它的令牌", undefined, { code: "figma_forbidden", details: { status: r.status } });
  if (r.status === 404) fail(404, "Figma 里找不到这份设计稿或这个节点，请用户确认链接", undefined, { code: "figma_not_found" });
  if (r.status === 429) fail(429, "Figma 限流了，请过一会儿再试", undefined, { code: "figma_rate_limited" });
  if (!r.ok) fail(502, "Figma 返回了错误（{status}）", { status: r.status }, { code: "figma_error" });
  if (r.truncated || typeof r.data !== "object" || !r.data) fail(413, "这部分设计稿太大了，连浅层结构都读不下：先用 figma_read 不带节点看概览，再按其中某个 Frame 或区域的 nodeId 读；或请用户在 Figma 里选中一个更小的区域，复制它的链接", undefined, { code: "figma_too_large" });
  return r.data;
}

/** 一张图下载进媒体库；失败返回 null */
async function download(ctx: Context, pageId: string, url: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const { safeFetch } = await import("../network.ts");
    const res = await safeFetch(url, { timeoutMs: 30_000, ...(signal ? { signal } : {}), headers: { accept: "image/png,image/jpeg" } });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MEDIA_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    return (await storeMedia(ctx, pageId, new Uint8Array(Buffer.concat(chunks)), "figma")).url;
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  }
}

const frameOf = (n: FigmaNode) => ({ id: n.id, name: String(n.name ?? ""), width: round(n.absoluteBoundingBox?.width ?? 0), height: round(n.absoluteBoundingBox?.height ?? 0) });
const isFrameLike = (n: FigmaNode) => ["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE", "GROUP"].includes(n.type);

/**
 * 读一份设计稿：url 是 Figma 链接，nodeIds（可选，逗号分隔或数组）覆盖链接里的 node-id；pageId 是图片存到哪份落地页（调用方已核过编辑权限）。
 * 不给节点 → 概览（pages，不需要页面：pageId 可以是 null）；给了 → 每个节点一个 Frame（页面 / Section 展开成它下面的顶层 Frame），
 * 这时要导出图片，pageId 必须有（调用方在没有页面时先用 figmaNodesWanted 判断、figmaConnection 确认连上了再拒绝）。
 */
export async function readFigma(ctx: Context, pageId: string | null, input: { url: string; nodeIds?: string[] }, signal?: AbortSignal): Promise<FigmaReadResult> {
  const parsed = parseFigmaUrl(input.url);
  if (!parsed) fail(400, "这不是 Figma 设计稿的链接（要 figma.com/design/… 或 /file/… 的链接）", undefined, { code: "figma_bad_url" });
  const ids = (input.nodeIds?.length ? input.nodeIds : parsed!.nodeId ? [parsed!.nodeId] : []).map(normalizeNodeId);
  if (ids.some((x) => !x)) fail(400, "节点 id 的格式不对（形如 1:2，或链接里的 node-id=1-2）", undefined, { code: "figma_bad_url" });
  if (ids.length > MAX_NODE_IDS) fail(400, "一次最多读 {n} 个节点", { n: MAX_NODE_IDS }, { code: "figma_bad_url" });
  const integ = await figmaConnection(ctx);
  const key = parsed!.key;

  if (!ids.length) {
    const f = await call(ctx, integ, "get_file", { file_key: key, depth: 2 }, signal);
    const pages = ((f.document?.children ?? []) as FigmaNode[]).filter((p) => p.type === "CANVAS").map((p) => ({ id: p.id, name: String(p.name ?? ""), frames: (p.children ?? []).filter((c) => c.visible !== false && (isFrameLike(c) || c.type === "SECTION")).slice(0, 60).map(frameOf) }));
    return { file: { key, name: String(f.name ?? "") }, pages, frames: [], images: [] };
  }

  if (!pageId) throw new Error("readFigma: 读节点要有落地页（导出的图片存进它）");
  // 整棵读不下（响应超过上限）：退一步只读两层，先给出区域的结构与 nodeId，结果标 truncated，Agent 再按区域分段读
  let shallow = false;
  let data: any;
  try {
    data = await call(ctx, integ, "get_file_nodes", { file_key: key, ids: (ids as string[]).join(",") }, signal);
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "figma_too_large")) throw e;
    shallow = true;
    data = await call(ctx, integ, "get_file_nodes", { file_key: key, ids: (ids as string[]).join(","), depth: 2 }, signal);
  }
  const roots: FigmaNode[] = [];
  for (const id of ids as string[]) {
    const doc = data.nodes?.[id]?.document as FigmaNode | undefined;
    if (!doc) fail(404, "Figma 里找不到节点 {id}，请用户确认链接", { id }, { code: "figma_not_found" });
    // 页面、Section：展开成它下面的顶层 Frame
    if (doc!.type === "CANVAS" || doc!.type === "SECTION") roots.push(...(doc!.children ?? []).filter((c) => c.visible !== false && isFrameLike(c)));
    else roots.push(doc!);
  }
  const budget = { left: MAX_NODES, bytes: MAX_TREE_BYTES };
  let truncated = shallow;
  const exports: string[] = [];
  const frames = roots.map((r) => {
    const t = trimFigmaNode(r, budget);
    truncated ||= t.truncated;
    exports.push(...t.exports);
    return { ...frameOf(r), layout: t.root };
  });

  // 导出图片：一次请求拿全部地址，下载 4 张一批
  const want = [...new Set(exports)];
  const doNow = want.slice(0, MAX_EXPORTS);
  const urls = new Map<string, string>();
  if (doNow.length) {
    const img = await call(ctx, integ, "get_images", { file_key: key, ids: doNow.join(","), format: "png", scale: 2 }, signal);
    for (let i = 0; i < doNow.length; i += 4)
      await Promise.all(
        doNow.slice(i, i + 4).map(async (id) => {
          const src = img.images?.[id];
          if (typeof src !== "string" || !src.startsWith("https://")) return;
          const local = await download(ctx, pageId, src, signal);
          if (local) urls.set(id, local);
        }),
      );
  }
  const images: FigmaReadResult["images"] = [];
  const attach = (n: LayoutNode) => {
    if (n.export) {
      const u = urls.get(n.id);
      if (u) {
        n.image = u;
        delete n.export;
        images.push({ nodeId: n.id, name: n.name, url: u, width: n.w, height: n.h });
      }
    }
    n.children?.forEach(attach);
  };
  frames.forEach((f) => attach(f.layout));
  const exportLater = want.slice(MAX_EXPORTS);
  const exportFailed = doNow.filter((id) => !urls.has(id));
  return { file: { key, name: String(data.name ?? "") }, frames, images, ...(exportLater.length ? { exportLater } : {}), ...(exportFailed.length ? { exportFailed } : {}), ...(truncated ? { truncated: true as const } : {}) };
}
