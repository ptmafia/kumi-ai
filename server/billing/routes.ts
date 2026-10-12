// 计费 HTTP 接口（计划 §A.8）：/api/billing/*、/api/usage*、/api/admin/billing/*。B4 / B5 / B8 / B9 各自往这里加路由。
// B0 只挂好入口（server/api.ts），一个路由都没有：返回 false 交给后面的处理（最终 404）。
// 注意：Stripe webhook（POST /api/billing/stripe/webhook）要读原始请求体、不走登录，由 B5 在鉴权之前单独接。
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "../store.ts";
import { billingStatus } from "./limits.ts";
import { handlePaymentApi } from "./payment-routes.ts";
import { handleAdminBillingApi } from "./admin.ts";
import { handleUsageApi } from "./usage.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

/** parts 是去掉 /api 之后的路径段；处理了返回 true */
export async function handleBillingApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  // GET /api/billing/status（B4）：账号菜单那一行，所有角色可读 { plan, status, trialEndsAt, available }
  if (method === "GET" && parts[0] === "billing" && parts[1] === "status" && parts.length === 2) {
    h.send(res, await billingStatus(ctx));
    return true;
  }
  // B5：订阅与支付（结账、改套餐、席位、付款通知书、确认到账……），见 payment-routes.ts
  if (await handlePaymentApi(req, res, ctx, parts, method, url, h)) return true;
  // B9：平台管理「订阅」（工作空间列表与详情、改订阅、发放 / 扣回积分、恢复 Kumi 模型、作废账单、发票、价目），见 admin.ts
  if (await handleAdminBillingApi(req, res, ctx, parts, method, url, h)) return true;
  // B8：用量（GET /api/usage、/api/usage/export.csv），见 usage.ts
  if (await handleUsageApi(req, res, ctx, parts, method, url, h)) return true;
  return false;
}

/** 这条请求归计费路由管吗 */
export const isBillingPath = (parts: string[]): boolean =>
  parts[0] === "billing" || parts[0] === "usage" || (parts[0] === "admin" && parts[1] === "billing");
