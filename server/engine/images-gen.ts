/**
 * 出图（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1「生图」、§6）：与 completeOnce 并列的一次性模型调用。
 *
 * - 连接：模型连接上的能力位「能出图」（imageGeneration）+ 出图模型名（imageModel），不新增 provider 类型。
 *   选哪条：调用人看得到、开了出图、有密钥的连接里，工作空间默认模型那条优先，其次 Kumi 助手用的那条，再其次最早建的。
 * - 接口（照 mastra `api/image-generation/stream.ts`）：主路径 `POST {baseUrl}/images`（model、prompt、n、aspect_ratio、output_format、
 *   参考图以 input_references 传入）；OpenAI 兼容服务没有这条路径（404 / 405）时退到 `POST {baseUrl}/images/generations`
 *   （size 取比例最近的三种之一；这条路径不收参考图，有参考图时直接报错，不悄悄变成纯文生图）。
 * - 参考图 / 商品图：只收图片资产（调用人要能看）或 https 外链（safeFetch，限 10MB）；PNG / JPEG / WebP 且 ≤ 4.9MB 原样传，
 *   大的 PNG / JPEG 先转 WebP；读不了 / 格式不对整次失败（code reference_unusable / product_image_unusable），不降级成纯文生图。
 * - 计量与积分闸按调用人：调用前 canStartWithProvider（与 completeOnce 同一个闸），调用后 meterModelUsage 记一行（来源 image_gen；
 *   服务返回的 usage.cost 当成本，没有时按价目表）。
 * - 结果：每张经 storeImage 存成图片资产（origin ai，资产库标「AI 生成」；归发起人，不登记为 ownerAssetId 的引用——用上时才登记）；
 *   分享图（og）先居中裁成 1200×630。onImage 每存好一张回调一次（后台任务据此逐张写进度、重跑时不重复入库）。
 */
import type { Resource } from "../../shared/types.ts";
import {
  buildImagePrompt, IMAGE_PROMPT_MAX, MAX_IMAGE_COUNT, MAX_PRODUCT_IMAGES, OG_SIZE, orderInputImages, paletteLine, providerAspect, sizeForAspect,
  type GeneratedImage, type ImageAspectInput, type ImageRef, type ImageStyle, type WireframeKind,
} from "../../shared/images-gen.ts";
import { sniffImage } from "../../shared/images.ts";
import { fail, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";

/** 一次出图请求最长等多久（mastra 同样 120 秒） */
export const IMAGE_GEN_TIMEOUT_MS = 120_000;
/** 原样传给模型的参考图上限（mastra MAX_INLINE_REFERENCE_BYTES） */
const REFERENCE_INLINE_MAX = 4_900_000;
/** 服务返回的 JSON 上限（n 张 base64 图，单张几 MB） */
const RESPONSE_MAX = 64 * 1024 * 1024;
const DEFAULT_BASE: Record<string, string> = { openai: "https://api.openai.com/v1", openrouter: "https://openrouter.ai/api/v1" };

/**
 * 出图连接：工作空间自带 Key 的模型连接（provider），或平台托管（managed：工作空间没有自带出图连接、平台配了
 * KUMI_MODEL_KEY_OPENROUTER 与 KUMI_IMAGE_MODEL 时；按 Kumi 模型的积分闸与积分计量）
 */
export type ImageGenConnection = { provider: Resource | null; managed: boolean; model: string; baseUrl: string; openRouter: boolean };

/** 出图错误：code 给前端分辨（参考图 / 商品图用不了、没有能出图的连接、服务出错） */
export class ImageGenError extends Error {
  constructor(
    readonly code: "image_gen_unavailable" | "reference_unusable" | "product_image_unusable" | "image_gen_failed" | "image_gen_no_image",
    readonly source: string,
    readonly params?: Record<string, string | number>,
  ) {
    super(source);
  }
}

/** 这条连接能不能出图（能力位 + 模型名 + 协议） */
export async function connectionOf(p: Resource): Promise<ImageGenConnection | null> {
  const d = (p.data ?? {}) as { protocol?: string; builtinProvider?: string; baseUrl?: string; model?: string; imageGeneration?: boolean; imageModel?: string };
  const { imageGenProtocol } = await import("../store.ts");
  if (!d.imageGeneration || !String(d.imageModel ?? "").trim() || !imageGenProtocol(d)) return null;
  let baseUrl = String(d.baseUrl ?? "").trim();
  if (d.protocol === "builtin") {
    const { builtinModel } = await import("./catalog.ts");
    baseUrl = builtinModel(String(d.builtinProvider), String(d.model ?? ""))?.baseUrl ?? DEFAULT_BASE[String(d.builtinProvider)] ?? "";
  }
  if (!/^https?:\/\//i.test(baseUrl)) return null;
  // i18n-ignore：结构 · 按主机名认 OpenRouter（与语言无关；没命中就按 OpenAI 兼容走主路径 + 备用路径）
  const openRouter = d.protocol === "openrouter" || d.builtinProvider === "openrouter" || /^https:\/\/openrouter\.ai\//i.test(baseUrl);
  return { provider: p, managed: false, model: String(d.imageModel).trim(), baseUrl: baseUrl.replace(/\/+$/, ""), openRouter };
}

/** 托管出图的每张单价（微美元，KUMI_IMAGE_PRICE_MICROS）：计量取 max(服务返回的成本, 张数 × 单价)；没配 / 不是正数时 null */
export function hostedImagePriceMicros(): number | null {
  const v = Number(process.env.KUMI_IMAGE_PRICE_MICROS);
  return Number.isFinite(v) && v > 0 ? Math.ceil(v) : null;
}

/**
 * 平台托管的出图：KUMI_MODEL_KEY_OPENROUTER、KUMI_IMAGE_MODEL、KUMI_IMAGE_PRICE_MICROS 都配了才有
 * （没有单价就不开放——服务不返回成本时会变成免费）；Key 只在发请求时经 kumi-catalog 现取
 */
export async function hostedImageConnection(): Promise<ImageGenConnection | null> {
  const model = String(process.env.KUMI_IMAGE_MODEL ?? "").trim();
  const { hostedImageKey, hostedImageBaseUrl } = await import("../billing/kumi-catalog.ts");
  if (!model || !hostedImageKey() || hostedImagePriceMicros() === null) return null;
  return { provider: null, managed: true, model, baseUrl: hostedImageBaseUrl().replace(/\/+$/, ""), openRouter: true };
}

/**
 * 调用人能用的出图连接（没有时 null）：自带 Key 的优先——调用人看得到（别人私有的不算）、开了出图、有密钥、不是沿用来的；
 * 工作空间默认模型优先，其次 Kumi 助手的，再其次最早建的。都没有时用平台托管的（配了的话）
 */
export async function imageGenConnection(ctx: Context): Promise<ImageGenConnection | null> {
  return (await ownImageConnection(ctx)) ?? (await hostedImageConnection());
}

async function ownImageConnection(ctx: Context): Promise<ImageGenConnection | null> {
  const { resources } = await import("../store.ts");
  const { storedDefaultProviderId } = await import("../default-model.ts");
  const list = (await resources(ctx, "provider")).filter((p) => p.hasSecret && !(p.data as { inherited?: unknown })?.inherited);
  const conns = (await Promise.all(list.map(connectionOf))).filter((c): c is ImageGenConnection => !!c);
  if (!conns.length) return null;
  const def = await storedDefaultProviderId(ctx.workspaceId);
  const { assistantSettings } = await import("./kumi.ts");
  const kumi = (await assistantSettings(ctx.workspaceId).catch(() => null))?.providerId ?? null;
  const rank = (c: ImageGenConnection) => (c.provider!.id === def ? 0 : c.provider!.id === kumi ? 1 : 2);
  return conns.sort((a, b) => rank(a) - rank(b) || a.provider!.createdAt - b.provider!.createdAt || a.provider!.id.localeCompare(b.provider!.id))[0]!;
}

// ── 参考图 / 商品图 ────────────────────────────────────────────────────

type InputImage = { data: Uint8Array; mime: string };

export type { ImageRef } from "../../shared/images-gen.ts";

async function readRef(ctx: Context, ref: ImageRef, signal?: AbortSignal): Promise<InputImage> {
  let raw: Uint8Array;
  if ("assetId" in ref) {
    // 与 GET /api/files 同一条读权限（canReadImage）：能看这张图片资产，或能看任一引用它的资产——
    // 协作者打开别人的页面，「参考当前图」用的是页面所有者的图
    const { repo } = await import("../db/data-source.ts");
    const { Assets, AssetFiles } = await import("../db/entities.ts");
    const { canReadImage } = await import("../images/service.ts");
    const { readStoredBytes } = await import("./assets.ts");
    const row = await repo(Assets).findOne({ where: { id: ref.assetId, workspaceId: ctx.workspaceId } });
    if (!row || row.kind !== "file" || row.deletedAt || !row.locatorId) throw new Error("not found");
    const f = await repo(AssetFiles).findOne({ where: { id: row.locatorId }, select: { id: true, sha: true } });
    const sha = String(f?.sha ?? "");
    if (!sha || !(await canReadImage(ctx, row, sha))) throw new Error("not readable");
    raw = new Uint8Array(await readStoredBytes(ctx, sha));
  } else {
    const { fetchImageBytes } = await import("../images/service.ts");
    raw = await fetchImageBytes(ref.url, 30_000, signal ? { signal } : {});
  }
  // 类型按字节判断，不信声明（mastra normalizeReferenceImage 同理）
  const mime = sniffImage(raw);
  if (mime && ["image/png", "image/jpeg", "image/webp"].includes(mime) && raw.byteLength <= REFERENCE_INLINE_MAX) return { data: raw, mime };
  if (mime === "image/png" || mime === "image/jpeg") {
    const { toWebp } = await import("../images/convert.ts");
    const r = await toWebp(raw, mime);
    if (r.converted && r.bytes.byteLength <= REFERENCE_INLINE_MAX) return { data: r.bytes, mime: r.mime };
  }
  throw new Error(mime ? "unsupported or too large" : "not an image");
}

// ── 调服务 ────────────────────────────────────────────────────────────

const dataUrl = (i: InputImage) => `data:${i.mime};base64,${Buffer.from(i.data).toString("base64")}`;

/** 主路径的请求体（照 mastra openRouterRequestBody；测试据此核对） */
export function imagesRequestBody(o: { model: string; prompt: string; count: number; aspect: ImageAspectInput; images: InputImage[]; style?: ImageStyle }): Record<string, unknown> {
  return {
    model: o.model,
    prompt: o.prompt,
    n: o.count,
    aspect_ratio: providerAspect(o.aspect),
    // 不要 PNG：base64 的 PNG 一张就好几 MB（mastra 同理）；存进资产库时再转 WebP
    output_format: "jpeg",
    // 线框是灰阶线稿，质量档只加阴影与质感，价格却跟着涨（mastra LINE_ART_QUALITY）
    ...(o.style === "wireframe" ? { quality: "low" } : {}),
    ...(o.images.length ? { input_references: o.images.map((i) => ({ type: "image_url", image_url: { url: dataUrl(i) } })) } : {}),
  };
}

type Usage = { input: number; output: number; costUsd?: number };

async function postJson(url: string, apiKey: string, body: unknown, signal: AbortSignal): Promise<{ status: number; json: any; text: string }> {
  const { safeFetch, readLimited } = await import("../network.ts");
  const res = await safeFetch(url, {
    method: "POST",
    signal,
    timeoutMs: IMAGE_GEN_TIMEOUT_MS,
    maxBodyBytes: 40 * 1024 * 1024,
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}`, "x-title": "Kumi" },
    body: JSON.stringify(body),
  });
  const text = await readLimited(res, RESPONSE_MAX);
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 不是 JSON：按出错处理 */
  }
  return { status: res.status, json, text };
}

/** 服务回的图：data[].b64_json，或 data[].url（再取一次）；n 是上限，服务可以少给（mastra extractOpenRouterImages） */
async function imagesOf(json: any, count: number, signal: AbortSignal): Promise<Uint8Array[]> {
  const data: { b64_json?: string; url?: string }[] = Array.isArray(json?.data) ? json.data : [];
  const out: Uint8Array[] = [];
  for (const item of data.slice(0, count)) {
    if (typeof item?.b64_json === "string" && item.b64_json) out.push(new Uint8Array(Buffer.from(item.b64_json, "base64")));
    else if (typeof item?.url === "string" && /^https:\/\//i.test(item.url)) {
      const { fetchImageBytes } = await import("../images/service.ts");
      out.push(await fetchImageBytes(item.url, 30_000, { signal }).catch(() => new Uint8Array()));
    }
  }
  return out.filter((b) => b.byteLength > 0);
}

const usageOf = (json: any): Usage => {
  const u = json?.usage ?? {};
  const n = (x: unknown) => (Number.isFinite(Number(x)) ? Math.max(0, Math.round(Number(x))) : 0);
  return { input: n(u.input_tokens ?? u.prompt_tokens), output: n(u.output_tokens ?? u.completion_tokens), ...(Number.isFinite(Number(u.cost)) && Number(u.cost) > 0 ? { costUsd: Number(u.cost) } : {}) };
};

/** 上游出错的原文（截短；只进日志与「查看详情」，不直接给界面） */
const upstreamDetail = (r: { status: number; text: string }) => `HTTP ${r.status}${r.text ? `: ${r.text.replace(/\s+/g, " ").slice(0, 300)}` : ""}`;

async function callImages(conn: ImageGenConnection, apiKey: string, o: { prompt: string; count: number; aspect: ImageAspectInput; images: InputImage[]; style?: ImageStyle }, signal: AbortSignal): Promise<{ images: Uint8Array[]; usage: Usage }> {
  const main = await postJson(`${conn.baseUrl}/images`, apiKey, imagesRequestBody({ model: conn.model, ...o }), signal);
  let r = main;
  // OpenAI 兼容服务没有 /images：退到 /images/generations（只认 size、不收参考图）
  if (!conn.openRouter && (main.status === 404 || main.status === 405)) {
    if (o.images.length) throw Object.assign(new ImageGenError("image_gen_failed", msg("这个模型连接的出图接口不收参考图，去掉参考图和商品图再试")), { detail: upstreamDetail(main) });
    r = await postJson(`${conn.baseUrl}/images/generations`, apiKey, { model: conn.model, prompt: o.prompt, n: o.count, size: sizeForAspect(providerAspect(o.aspect)), output_format: "jpeg" }, signal);
  }
  if (r.status < 200 || r.status >= 300) throw Object.assign(new ImageGenError("image_gen_failed", msg("出图服务出错了（{status}），稍后再试；一直不行就检查模型连接里的出图模型"), { status: r.status }), { detail: upstreamDetail(r) });
  const images = await imagesOf(r.json, o.count, signal);
  return { images, usage: usageOf(r.json) };
}

// ── 入口 ─────────────────────────────────────────────────────────────

export type GenerateImagesInput = {
  prompt: string;
  count: number;
  aspect: ImageAspectInput;
  /** 风格参考（最多一张）：当前图或另选的图 */
  reference?: ImageRef | null;
  /** 商品图（最多 3 张，原样放进画面） */
  products?: ImageRef[];
  style?: ImageStyle;
  wireframeKind?: WireframeKind;
  /** 用这套设计规范的品牌色 */
  designSpecId?: string | null;
  /**
   * 在哪份资产里用（落地页 / 企划…）：只用于权限校验（发起时要有编辑权）与计量的来源引用。
   * 生成的图归发起人（与上传同一规则，设计 §10-2）；候选不登记为这份资产的引用——用上（保存草稿 / 设置）时由那边按源登记
   */
  ownerAssetId?: string | null;
};

/** 在中止信号下等一个不认信号的操作（读对象存储等）：中止时立即抛出 */
const underSignal = <T,>(p: Promise<T>, signal: AbortSignal): Promise<T> =>
  signal.aborted
    ? Promise.reject(signal.reason)
    : new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
      });

/** 测试替身：换掉计量这一步（null 恢复；托管时计量失败不交图的测试用） */
type MeterFn = (typeof import("../billing/meter.ts"))["meterModelUsage"];
let meterDouble: MeterFn | null = null;
export function _setImageMeterForTests(fn: MeterFn | null): void {
  meterDouble = fn;
}

/** 测试替身：换掉「调服务」这一步（null 恢复）——默认走真实 HTTP（测试里多半起一个假的 images 服务） */
let callDouble: typeof callImages | null = null;
export function _setImagesCallForTests(fn: typeof callImages | null): void {
  callDouble = fn;
}

/**
 * 出图：校验 → 读参考图 / 商品图 → 积分闸 → 调服务 → 计量 → 逐张入库（onImage）。返回存好的图（可能少于 count：服务少给了）。
 * 没有能出图的连接抛 ImageGenError(image_gen_unavailable)；参考图 / 商品图读不了抛对应的 code；服务出错抛 image_gen_failed。
 */
export async function generateImages(
  ctx: Context,
  input: GenerateImagesInput,
  o: { signal?: AbortSignal; sourceRef?: string | null; /** 计量幂等键（后台任务：image_gen:<任务>:<第几次尝试>） */ meterKey?: string; onImage?: (index: number, image: GeneratedImage) => Promise<void> } = {},
): Promise<GeneratedImage[]> {
  const prompt = input.prompt.trim().slice(0, IMAGE_PROMPT_MAX);
  if (!prompt) fail(400, "先写一句想要的画面");
  const count = Math.min(MAX_IMAGE_COUNT, Math.max(1, Math.floor(input.count) || 1));
  if ((input.products?.length ?? 0) > MAX_PRODUCT_IMAGES) fail(400, "商品图最多 {n} 张", { n: MAX_PRODUCT_IMAGES });
  const conn = await imageGenConnection(ctx);
  if (!conn) throw new ImageGenError("image_gen_unavailable", msg("还没有能出图的模型连接：在「工作空间设置 → 模型连接」里给一条连接打开「图像生成」并填出图模型"));
  const signal = o.signal ?? new AbortController().signal;
  // 参考图、商品图先读（读不了整次失败，不花积分）
  let reference: InputImage | undefined;
  if (input.reference) {
    try {
      reference = await underSignal(readRef(ctx, input.reference, signal), signal);
    } catch (e) {
      if (signal.aborted) throw e;
      throw new ImageGenError("reference_unusable", msg("这张图当不了参考图（读不到，或不是 PNG / JPEG / WebP）；换一张，或不用参考图"));
    }
  }
  const products: InputImage[] = [];
  for (const p of input.products ?? []) {
    try {
      products.push(await underSignal(readRef(ctx, p, signal), signal));
    } catch (e) {
      if (signal.aborted) throw e;
      throw new ImageGenError("product_image_unusable", msg("有一张商品图用不了（读不到，或不是 PNG / JPEG / WebP）；换一张再试"));
    }
  }
  let palette = "";
  if (input.designSpecId && input.style !== "wireframe") {
    const { specForUse } = await import("../design-spec/service.ts");
    const spec = await specForUse(ctx, input.designSpecId).catch(() => null);
    if (spec) palette = paletteLine([...spec.fields.colors].sort((a, b) => (Number(b.percentage) || 0) - (Number(a.percentage) || 0)));
  }
  const full = buildImagePrompt({ prompt, style: input.style, wireframeKind: input.wireframeKind, palette, productCount: products.length, hasStyleReference: !!reference });
  const images = products.length ? orderInputImages(products, reference) : reference ? [reference] : [];

  const { resourceSecret } = await import("../store.ts");
  const { canStart, canStartWithProvider } = await import("../billing/credits.ts");
  // 积分闸：平台托管按 Kumi 模型（暂停 / 逾期 / 积分用完 402）；自带 Key 与 completeOnce 同一个闸
  if (conn.managed) await canStart(ctx, { managed: true });
  else await canStartWithProvider(ctx, conn.provider, conn.model);
  const apiKey = conn.managed ? (await import("../billing/kumi-catalog.ts")).hostedImageKey() : await resourceSecret(ctx, conn.provider!.id);
  const r = await (callDouble ?? callImages)(conn, apiKey, { prompt: full, count, aspect: input.aspect, images, style: input.style }, AbortSignal.any([signal, AbortSignal.timeout(IMAGE_GEN_TIMEOUT_MS + 10_000)]));
  // 计量：服务已经出过图（哪怕少给了）就记一次。自带 Key：记账失败只记日志（钱是工作空间自己的 Key 付的）；
  // 平台托管：成本取 max(服务返回的成本, 张数 × 单价)，记账失败这一轮就失败、不交图（不然就是白送）；meterKey 让同一次尝试重放时不重复扣
  const serviceCost = r.usage.costUsd !== undefined ? r.usage.costUsd * 1_000_000 : undefined;
  const cost = conn.managed ? Math.max(serviceCost ?? 0, r.images.length * (hostedImagePriceMicros() ?? 0)) : serviceCost;
  try {
    await (meterDouble ?? (await import("../billing/meter.ts")).meterModelUsage)({
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      source: "image_gen",
      sourceRef: o.sourceRef ?? input.ownerAssetId ?? null,
      providerId: conn.provider?.id ?? null,
      model: conn.model,
      // 平台托管：按服务返回的 usage.cost 换算积分（扣减在同一事务里）
      managed: conn.managed,
      usage: { input: r.usage.input, output: r.usage.output, cacheRead: 0, cacheWrite: 0 },
      ...(cost !== undefined ? { costMicros: cost } : {}),
      ...(o.meterKey ? { meterKey: o.meterKey } : {}),
    });
  } catch (e) {
    const { log } = await import("../log.ts");
    log.warn("[images] 出图计量失败", { err: e instanceof Error ? e.message : String(e), managed: conn.managed });
    if (conn.managed) throw new ImageGenError("image_gen_failed", msg("出图的用量没记上，这一轮不交图，请重试"));
  }
  if (!r.images.length) throw new ImageGenError("image_gen_no_image", msg("出图服务这次没有返回图片，换个说法再试"));

  const { storeImage } = await import("../images/service.ts");
  const out: GeneratedImage[] = [];
  const name = `ai-${prompt.replace(/\s+/g, " ").slice(0, 40)}`;
  for (let i = 0; i < r.images.length; i++) {
    // 到了总时限（或停机）：不再入库，交给调用方写进任务
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    let bytes = r.images[i]!;
    if (input.aspect === "og") {
      const { toCover } = await import("../images/convert.ts");
      const mime = sniffImage(bytes);
      if (mime) bytes = (await toCover(bytes, mime, OG_SIZE.width, OG_SIZE.height)) ?? bytes;
    }
    const s = await storeImage(ctx, { bytes, origin: "ai", name });
    const img: GeneratedImage = { assetId: s.assetId, url: s.url, width: s.width, height: s.height };
    out.push(img);
    await o.onImage?.(i, img);
  }
  return out;
}
