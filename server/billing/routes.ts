// 计费 HTTP 接口（计划 §A.8）：/api/billing/*、/api/usage*、/api/admin/billing/*。B4 / B5 / B8 / B9 各自往这里加路由。
// B0 只挂好入口（server/api.ts），一个路由都没有：返回 false 交给后面的处理（最终 404）。
// 注意：Stripe webhook（POST /api/billing/stripe/webhook）要读原始请求体、不走登录，由 B5 在鉴权之前单独接。
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "../store.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

/** parts 是去掉 /api 之后的路径段；处理了返回 true */
export async function handleBillingApi(_req: IncomingMessage, _res: ServerResponse, _ctx: Context, _parts: string[], _method: string, _url: URL, _h: Helpers): Promise<boolean> {
  return false;
}

/** 这条请求归计费路由管吗 */
export const isBillingPath = (parts: string[]): boolean =>
  parts[0] === "billing" || parts[0] === "usage" || (parts[0] === "admin" && parts[1] === "billing");
