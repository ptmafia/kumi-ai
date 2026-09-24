import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { LessThan } from "typeorm";
import { repo, isUniqueViolation, isSerializationFailure } from "./db/data-source.ts";
import { Users, AuthSessions } from "./db/entities.ts";
import {
  id,
  now,
  sha,
  hashPassword,
  checkPassword,
  fail,
  parse,
  transaction,
  workspaces,
  authorize,
  contextForApiKey,
  type Context,
} from "./store";

export const accountSchema = z.object({
  email: z
    .string()
    .email()
    .max(200)
    .transform((s) => s.toLowerCase()),
  name: z.string().min(1).max(60),
  password: z.string().min(10).max(128),
});
export async function getUser(
  req: IncomingMessage,
): Promise<{ id: string; email: string; name: string } | undefined> {
  const raw = req.headers.cookie
    ?.split(";")
    .find((x) => x.trim().startsWith("pi_session="))
    ?.trim()
    .slice("pi_session=".length);
  if (!raw) return undefined;
  const row = await repo(AuthSessions)
    .createQueryBuilder("s")
    .innerJoin("users", "u", "s.userId = u.id")
    .select(["u.id AS id", "u.email AS email", "u.name AS name"])
    .where("s.token = :token", { token: sha(raw) })
    .andWhere("s.expiresAt > :t", { t: now() })
    .getRawOne();
  return row ? { id: row.id, email: row.email, name: row.name } : undefined;
}
export async function requireUser(req: IncomingMessage) {
  const u = await getUser(req);
  if (!u) fail(401, "请先登录");
  return u!;
}
export const RATE_LIMIT_PER_MINUTE = 60;
const rateWindows = new Map<string, { count: number; resetAt: number }>();
/** Returns false once a key exceeds its per-minute request budget. */
export function checkRateLimit(keyId: string) {
  const at = now();
  const window = rateWindows.get(keyId);
  if (!window || window.resetAt <= at) {
    rateWindows.set(keyId, { count: 1, resetAt: at + 60_000 });
    return true;
  }
  if (window.count >= RATE_LIMIT_PER_MINUTE) return false;
  window.count++;
  return true;
}
export function resetRateLimits() {
  rateWindows.clear();
}
export function bearerToken(req: IncomingMessage) {
  const raw = req.headers.authorization;
  if (!raw || !raw.startsWith("Bearer ")) return "";
  const token = raw.slice(7).trim();
  return token.startsWith("pi_") ? token : "";
}
export async function requestContext(req: IncomingMessage): Promise<Context> {
  const token = bearerToken(req);
  if (token) {
    const ctx = await contextForApiKey(token);
    if (!ctx) fail(401, "API Key 无效、已过期或已吊销");
    if (!checkRateLimit(ctx.apiKeyId!))
      fail(
        429,
        `该 API Key 每分钟最多 ${RATE_LIMIT_PER_MINUTE} 次请求，请稍后重试`,
      );
    return ctx!;
  }
  const u = await requireUser(req);
  const ws = String(
    req.headers["x-workspace-id"] || (await workspaces(u.id))[0]?.id || "",
  );
  return authorize(u.id, ws);
}
export async function setLogin(res: ServerResponse, userId: string) {
  const token = randomBytes(32).toString("base64url");
  await repo(AuthSessions).delete({ expiresAt: LessThan(now()) });
  await repo(AuthSessions).insert({
    token: sha(token),
    userId,
    expiresAt: now() + 7 * 86400000,
  });
  res.setHeader(
    "Set-Cookie",
    `pi_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`,
  );
}
export async function logout(req: IncomingMessage, res: ServerResponse) {
  const token = req.headers.cookie
    ?.split(";")
    .find((x) => x.trim().startsWith("pi_session="))
    ?.trim()
    .slice(11);
  if (token)
    await repo(AuthSessions).delete({ token: sha(token) });
  res.setHeader(
    "Set-Cookie",
    "pi_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0",
  );
}
const attempts = new Map<string, { count: number; since: number }>();
export function limitLogin(req: IncomingMessage) {
  const key = req.socket.remoteAddress || "local";
  const a = attempts.get(key);
  if (!a || now() - a.since > 60_000) {
    attempts.set(key, { count: 1, since: now() });
    return;
  }
  if (++a.count > 12) fail(429, "登录尝试过于频繁，请稍后重试");
}
export async function signUp(input: any, isSetup = false) {
  const data = parse(accountSchema, input);
  // scrypt 是同步 CPU 计算，放在事务外先算好，事务体内只剩数据库调用
  const password = hashPassword(data.password);
  const attempt = () =>
    transaction(async () => {
      // isSetup：COUNT 与下面的 INSERT 同在一个事务里（N17）。sqlite 下整个事务持锁
      // 串行，两个请求不可能都读到 0；pg/mysql 的默认隔离级别挡不住（两边都读到 0、
      // 各插各的邮箱，实测建出两个初始账户），所以这里开 SERIALIZABLE，由数据库把
      // 后到的一方判为序列化失败，重试时它就会读到 1。
      const count = await repo(Users).count();
      if (isSetup && count > 0) fail(409, "初始账户已经创建");
      if (!isSetup && process.env.ALLOW_SIGNUP !== "true")
        fail(403, "开放注册未启用，请由工作空间所有者添加成员");
      const uid = id("usr");
      try {
        // 不先 SELECT 再判断：并发下两个事务会同时读到"邮箱不存在"。直接 INSERT，
        // 让 users.email 的 UNIQUE 约束裁决，冲突翻译回原有的 409。这是本事务的
        // 最后一条语句，捕获后直接 fail 让事务回滚，不在 pg 已 aborted 的事务里
        // 继续发查询（25P02）。
        await repo(Users).insert({
          id: uid,
          email: data.email,
          name: data.name,
          password,
          createdAt: now(),
        });
      } catch (e) {
        if (isUniqueViolation(e)) fail(409, "此邮箱已注册");
        throw e;
      }
      return { id: uid, name: data.name, email: data.email };
    }, { serializable: isSetup });
  for (let i = 0; ; i++) {
    try {
      return await attempt();
    } catch (e) {
      if (!isSetup || i >= 4 || !isSerializationFailure(e)) throw e;
    }
  }
}
export async function signIn(input: any) {
  const x = parse(
    z.object({
      email: z
        .string()
        .email()
        .transform((x) => x.toLowerCase()),
      password: z.string().min(1).max(128),
    }),
    input,
  );
  const u = await repo(Users).findOneBy({ email: x.email });
  if (!u || !checkPassword(x.password, u.password))
    fail(401, "邮箱或密码不正确");
  return { id: u!.id, email: u!.email, name: u!.name };
}
