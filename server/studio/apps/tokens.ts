// 应用令牌（spec 2026-10-06 §4.3 / §8.3）：工具后端在 Cloudflare 上回调 Studio 的能力清单时用。
// app_ + 32 字节 base64url；库里只存 sha256。绑定（空间、用户、应用、签发时的权限、过期时间），只能用于
// POST /api/apps/:ref/invoke，且仍要经过能力管线的全部检查（已安装、已授权、用户本人权限）。
import { randomBytes } from "node:crypto";
import { LessThan } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { AppTokens } from "../../db/entities.ts";
import { authorize, now, sha, type Context } from "../../store";
import type { AppRef } from "./installs";

export const APP_TOKEN = /^app_[A-Za-z0-9_-]{43}$/;

export async function issueAppToken(ctx: Context, ref: AppRef, scopes: string[], ttlMs: number, o: { readOnly?: boolean } = {}): Promise<string> {
  await repo(AppTokens).delete({ expiresAt: LessThan(now()) });
  const token = "app_" + randomBytes(32).toString("base64url");
  await repo(AppTokens).insert({
    tokenHash: sha(token),
    workspaceId: ctx.workspaceId,
    userId: ctx.userId,
    appRef: ref,
    scopes: JSON.stringify(scopes),
    readOnly: !!o.readOnly,
    expiresAt: now() + ttlMs,
    createdAt: now(),
  });
  return token;
}

/** 解析令牌：不存在或过期返回 null；用户已不在空间里时 authorize 抛 403。 */
export async function resolveAppToken(token: string): Promise<{ ctx: Context; ref: AppRef; scopes: string[]; readOnly: boolean } | null> {
  if (!APP_TOKEN.test(token)) return null;
  const row = await repo(AppTokens).findOneBy({ tokenHash: sha(token) });
  if (!row || row.expiresAt <= now()) return null;
  return { ctx: await authorize(row.userId, row.workspaceId), ref: row.appRef as AppRef, scopes: JSON.parse(row.scopes) as string[], readOnly: !!row.readOnly };
}

/** 调用结束就作废（审查 M3）：令牌只在一次工具调用期间有效 */
export async function revokeAppToken(token: string): Promise<void> {
  await repo(AppTokens).delete({ tokenHash: sha(token) });
}
