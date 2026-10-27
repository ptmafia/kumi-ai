// Kumi 托管 Shopify 应用的 webhook 与 App URL（docs/superpowers/specs/2026-10-27-ho-design.md §2.4）。不登录、在鉴权与 CSRF 检查之前（server/api.ts）。
// - POST /api/integrations/shopify/webhooks：一个地址收 app/uninstalled 与三个强制合规主题（customers/data_request、customers/redact、shop/redact）。
//   先用原始请求体验 X-Shopify-Hmac-Sha256（Kumi 的 client secret），不过 401；X-Shopify-Shop-Domain 要是合法店铺域名。
//   受影响的只有「走托管、店铺是这一家」的 Shopify 集成（所有工作空间里）——商家自带的应用不是 Kumi 应用的安装，不碰。
//   处理都是幂等的（Shopify 会重试）；处理出错抛出 → 500，Shopify 重试。
// - GET /api/integrations/shopify/launch：Shopify 后台里点开 Kumi（App URL）时到这里，HMAC 对就跳回 Kumi 的连接页，不改任何状态；不对 400。
// 没配 Kumi 的 Shopify 应用：两个地址都 404。客户的邮箱、电话一律不进通知与审计。
import type { IncomingMessage, ServerResponse } from "node:http";
import { In, Like } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetIntegrations, Assets, Memberships, OntoLinks, OntoObjects } from "../db/entities.ts";
import { audit, fail, type Context } from "../store";
import { log } from "../log";
import { shopifyShopOf } from "../../shared/connect-first.ts";
import { hostedPlatformOf, hostedPublicUrl, hostedSecret } from "./hosted.ts";
import { isShopDomain, shopifyBodyValid, shopifyQueryValid } from "./shopify-hmac.ts";
import { dropHostedCredential, hostedShopOf } from "./credentials.ts";
import type { IntegrationConfig } from "./schema";

type Send = (res: ServerResponse, body: unknown, status?: number) => void;
/** webhook 正文上限（Shopify 的合规 webhook 很小；订单列表也只是编号） */
const MAX_BODY = 512 * 1024;
/** 同步下来的 Shopify 记录：sources 里是 shopify_* 来源（server/ontology/sync-store.ts） */
const SHOPIFY_SOURCE = '%"source":"shopify%';
/** 认识的主题：卸载与三个强制合规主题 */
const WEBHOOK_TOPICS = new Set(["app/uninstalled", "customers/data_request", "customers/redact", "shop/redact"]);

async function rawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) fail(413, "请求内容过大");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

const systemCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true });

/** 所有工作空间里走托管、店铺是这一家的 Shopify 集成（回收站里的不算） */
async function hostedIntegrationsOf(shop: string): Promise<{ workspaceId: string; id: string; name: string }[]> {
  const rows = await repo(AssetIntegrations).find({ where: { config: Like(`%${shop}.myshopify.com%`) }, select: { id: true, config: true } });
  const ok = rows.filter((r) => {
    try {
      const cfg = JSON.parse(r.config) as IntegrationConfig;
      return hostedPlatformOf(cfg) === "shopify" && shopifyShopOf(cfg.baseUrl) === shop;
    } catch {
      return false;
    }
  });
  if (!ok.length) return [];
  const assets = await repo(Assets).find({ where: { locatorId: In(ok.map((r) => r.id)), kind: "integration" }, select: { id: true, workspaceId: true, name: true, deletedAt: true } });
  // 只认用 Kumi 的应用在这家店授权成功过的（信封里记了店铺，安全复核 M1）：只填了店铺名、从没授权过的工作空间不算
  const out: { workspaceId: string; id: string; name: string }[] = [];
  for (const a of assets.filter((x) => x.deletedAt == null)) if ((await hostedShopOf(a.workspaceId, a.id)) === shop) out.push({ workspaceId: a.workspaceId, id: a.id, name: a.name });
  return out;
}

/** 工作空间的所有者（通知收件人） */
async function ownersOf(workspaceId: string): Promise<string[]> {
  return (await repo(Memberships).find({ where: { workspaceId, role: "owner" }, select: { userId: true } })).map((m) => m.userId);
}

async function notifyOwners(workspaceId: string, integrationId: string, name: string, data: Record<string, unknown>) {
  const { notify } = await import("../assets/notifications.ts");
  for (const userId of await ownersOf(workspaceId)) await notify({ workspaceId, userId, actorId: "", kind: "shopify_privacy", assetId: integrationId, data: { name, assetKind: "integration", ...data } });
}

/** 删掉一个工作空间里同步下来的 Shopify 记录（keep 返回 true 的留着；不给 = 全删），连带指向它们的关联；返回删了几条 */
async function deleteSynced(workspaceId: string, match?: (value: Record<string, unknown>) => boolean, narrow?: string): Promise<number> {
  const where = { workspaceId, origin: "sync", sources: Like(SHOPIFY_SOURCE), ...(narrow ? { value: Like(`%${narrow}%`) } : {}) };
  const rows = await repo(OntoObjects).find({ where, select: { id: true, value: true } });
  const ids = rows
    .filter((r) => {
      if (!match) return true;
      try {
        return match(JSON.parse(r.value) as Record<string, unknown>);
      } catch {
        return false;
      }
    })
    .map((r) => r.id);
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500);
    await repo(OntoLinks).delete({ workspaceId, fromId: In(batch) });
    await repo(OntoLinks).delete({ workspaceId, toId: In(batch) });
    await repo(OntoObjects).delete({ workspaceId, id: In(batch) });
  }
  if (ids.length) (await import("../ontology/live-cache.ts")).invalidateLiveCache(workspaceId);
  return ids.length;
}

const digits = (v: unknown): string | null => {
  const s = String(v ?? "");
  return /^[0-9]{1,20}$/.test(s) ? s : null;
};

/** 一个主题的处理（受影响的集成已经找好）：都是幂等的 */
async function handleTopic(topic: string, shop: string, payload: Record<string, unknown>, targets: { workspaceId: string; id: string; name: string }[]) {
  const domain = `${shop}.myshopify.com`;
  const byWs = new Map<string, { id: string; name: string }>();
  for (const t of targets) if (!byWs.has(t.workspaceId)) byWs.set(t.workspaceId, t);
  if (topic === "app/uninstalled") {
    // 卸载即作废这家店给 Kumi 应用的全部令牌：删掉、标「需要重新授权」（卡片与问数会说重新安装）
    for (const t of targets) await dropHostedCredential(systemCtx(t.workspaceId), t.id, "uninstalled");
    for (const [ws, t] of byWs) {
      await notifyOwners(ws, t.id, t.name, { topic: "uninstalled", shop: domain });
      await audit(systemCtx(ws), "shopify.privacy.uninstalled", t.id, { shop: domain });
    }
    return;
  }
  if (topic === "customers/data_request") {
    // Kumi 不存客户的邮箱、电话（同步时就不存个人信息字段）；请所有者按自己的隐私流程回复客户。通知与审计里只有编号
    const customer = digits((payload.customer as { id?: unknown } | undefined)?.id);
    for (const [ws, t] of byWs) {
      const records = customer ? (await repo(OntoObjects).find({ where: { workspaceId: ws, origin: "sync", sources: Like(SHOPIFY_SOURCE), value: Like(`%${customer}%`) }, select: { id: true, value: true } })).filter((r) => r.value.includes(`"customer_id":"${customer}"`) || r.value.includes(`"customer_id":${customer}`)).length : 0;
      await notifyOwners(ws, t.id, t.name, { topic: "data_request", shop: domain, ...(customer ? { customer } : {}), count: records });
      await audit(systemCtx(ws), "shopify.privacy.data_request", t.id, { shop: domain, ...(customer ? { customer } : {}), records });
    }
    return;
  }
  if (topic === "customers/redact") {
    const customer = digits((payload.customer as { id?: unknown } | undefined)?.id);
    const orders = new Set((Array.isArray(payload.orders_to_redact) ? payload.orders_to_redact : []).map(digits).filter((x): x is string => !!x));
    for (const [ws, t] of byWs) {
      let removed = 0;
      // 这个客户本人的记录、以及带着他编号的订单（同步下来的派生数据，删了不影响 Shopify 里的原始数据）
      if (customer) removed += await deleteSynced(ws, (v) => String(v.customer_id ?? "") === customer, customer);
      for (const o of orders) removed += await deleteSynced(ws, (v) => String(v.order_id ?? "") === o, o);
      await audit(systemCtx(ws), "shopify.privacy.customers_redact", t.id, { shop: domain, ...(customer ? { customer } : {}), orders: orders.size, removed });
    }
    return;
  }
  if (topic === "shop/redact") {
    // 卸载 48 小时后：这家店的数据整份删掉（同步记录、凭据）
    for (const t of targets) await dropHostedCredential(systemCtx(t.workspaceId), t.id, "redact");
    for (const [ws, t] of byWs) {
      const removed = await deleteSynced(ws);
      await audit(systemCtx(ws), "shopify.privacy.shop_redact", t.id, { shop: domain, removed });
    }
    return;
  }
  // 别的主题（以后订阅的）：收下不处理
  log.info("Shopify webhook：没有处理的主题", { topic });
}

/** server/api.ts 在鉴权之前调用；返回 true = 处理了 */
export async function handleShopifyRequest(req: IncomingMessage, res: ServerResponse, parts: string[], method: string, send: Send): Promise<boolean> {
  if (!(parts[0] === "integrations" && parts[1] === "shopify" && parts.length === 3)) return false;
  const secret = hostedSecret("shopify") ?? "";
  if (parts[2] === "webhooks" && method === "POST") {
    if (!secret || !hostedPublicUrl()) fail(404, "接口不存在");
    const raw = await rawBody(req);
    if (!shopifyBodyValid(raw, req.headers["x-shopify-hmac-sha256"], secret)) {
      send(res, { error: "invalid hmac" }, 401);
      return true;
    }
    const domain = String(req.headers["x-shopify-shop-domain"] ?? "").toLowerCase();
    const topic = String(req.headers["x-shopify-topic"] ?? "");
    // 请求头没签名（只签了请求体）：主题只收认识的四个，店铺以签过名的请求体为准、必须与请求头一致；请求体必须是 JSON 对象
    // （安全复核 H1：同一把 secret 签的授权回调查询串换个编码也能当请求体签名，那样的请求体不是 JSON、也没有店铺字段）
    let payload: Record<string, unknown> | null = null;
    try {
      const v = JSON.parse(raw.toString("utf8"));
      if (v && typeof v === "object" && !Array.isArray(v)) payload = v;
    } catch {
      payload = null;
    }
    const bodyShop = payload ? String((topic === "app/uninstalled" ? (payload.myshopify_domain ?? payload.domain) : payload.shop_domain) ?? "").toLowerCase() : "";
    if (!payload || !WEBHOOK_TOPICS.has(topic) || !isShopDomain(domain) || bodyShop !== domain) {
      send(res, { error: "invalid webhook" }, 400);
      return true;
    }
    // i18n-ignore：结构（已校验过的店铺域名去掉后缀，与语言无关；没命中不会发生：上面已按店铺域名格式校验）
    const shop = domain.replace(/\.myshopify\.com$/, "");
    await handleTopic(topic, shop, payload, await hostedIntegrationsOf(shop));
    send(res, { ok: true });
    return true;
  }
  if (parts[2] === "launch" && method === "GET") {
    const base = hostedPublicUrl();
    if (!secret || !base) fail(404, "接口不存在");
    const q = new URL(req.url ?? "/", "http://x").searchParams;
    if (!shopifyQueryValid(q, secret) || !isShopDomain(q.get("shop"))) fail(400, "这个链接没通过 Shopify 签名校验：请从 Shopify 后台重新打开 Kumi");
    res.writeHead(302, { Location: `${base}/#/connections/integrations`, "Cache-Control": "no-store" });
    res.end();
    return true;
  }
  return false;
}
