// 界面配置资产的接口（server/ui-config/service.ts）：只给登录用户（API Key 没有界面）。
//   GET    /api/ui-config                    生效的界面与来源（与 bootstrap 的 ui 相同）
//   PUT    /api/ui-config                    { scope: "me" | "team", config }：资产页表单保存（team 只有所有者）
//   POST   /api/ui-config/undo               { scope, version? }：撤回最近一次修改（version 是「撤回」对应的版本，中间又改过就 409）
//   POST   /api/ui-config/reset              恢复团队默认（清空个人补丁，新的一版）
//   POST   /api/ui-config/notice             { signature }：失效提示看过了
//   POST   /api/ui-config/home-pin           { ref, pinned }：应用放到首页 / 从首页拿掉（只改我的界面）
//   GET    /api/ui-config/assets/:id         资产页：内容、版本（每版的样子与改动说明）
//   POST   /api/ui-config/assets/:id/revert  { version }：回退到某一版
//   POST   /api/ui-config/assets/:id/use     用这份界面（把同事的个人改动复制成自己的）
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { audit, parse, requireInteractive, type Context } from "../store";
import { ackUiNotice, pinHome, resetUi, revertUi, saveUi, uiAssetView, uiStateFor, undoUi, useSharedUi } from "./service.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };
const scope = z.enum(["me", "team"]);

export async function handleUiConfigApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  requireInteractive(ctx);
  const { send, json } = h;
  if (parts.length === 1 && method === "GET") return send(res, await uiStateFor(ctx)), true;
  if (parts.length === 1 && method === "PUT") {
    const b = parse(z.object({ scope, config: z.unknown() }).strict(), await json(req, 16 * 1024));
    const out = await saveUi(ctx, b.scope, b.config, { action: "edit" });
    if (b.scope === "team") await audit(ctx, "ui_config.team", out.team.assetId ?? ctx.workspaceId, { via: "form" });
    return send(res, out), true;
  }
  if (parts.length === 2 && parts[1] === "undo" && method === "POST") {
    const b = parse(z.object({ scope: scope.default("me"), version: z.number().int().positive().optional() }).strict(), await json(req, 2 * 1024));
    const sc = b.scope ?? "me";
    const out = await undoUi(ctx, sc, b.version);
    if (sc === "team") await audit(ctx, "ui_config.team", out.team.assetId ?? ctx.workspaceId, { via: "undo" });
    return send(res, out), true;
  }
  if (parts.length === 2 && parts[1] === "reset" && method === "POST") return send(res, await resetUi(ctx)), true;
  if (parts.length === 2 && parts[1] === "notice" && method === "POST") {
    const b = parse(z.object({ signature: z.string().max(4000) }).strict(), await json(req, 8 * 1024));
    return send(res, await ackUiNotice(ctx, b.signature)), true;
  }
  if (parts.length === 2 && parts[1] === "home-pin" && method === "POST") {
    const b = parse(z.object({ ref: z.string().min(1).max(120), pinned: z.boolean() }).strict(), await json(req, 2 * 1024));
    return send(res, await pinHome(ctx, b.ref, b.pinned)), true;
  }
  if (parts[1] === "assets" && parts[2]) {
    const id = decodeURIComponent(parts[2]);
    if (parts.length === 3 && method === "GET") return send(res, await uiAssetView(ctx, id)), true;
    if (parts.length === 4 && parts[3] === "revert" && method === "POST") {
      const b = parse(z.object({ version: z.number().int().positive() }).strict(), await json(req, 2 * 1024));
      const out = await revertUi(ctx, id, b.version);
      if (out.team.assetId === id) await audit(ctx, "ui_config.team", id, { via: "revert", version: b.version });
      return send(res, out), true;
    }
    if (parts.length === 4 && parts[3] === "use" && method === "POST") return send(res, await useSharedUi(ctx, id)), true;
  }
  return false;
}
