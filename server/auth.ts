import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  db,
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
export function getUser(req: IncomingMessage) {
  const raw = req.headers.cookie
    ?.split(";")
    .find((x) => x.trim().startsWith("pi_session="))
    ?.trim()
    .slice("pi_session=".length);
  if (!raw) return null;
  return db
    .prepare(
      "SELECT u.id,u.email,u.name FROM auth_sessions s JOIN users u ON s.userId=u.id WHERE s.token=? AND s.expiresAt>?",
    )
    .get(sha(raw), now()) as
    | { id: string; email: string; name: string }
    | undefined;
}
export function requireUser(req: IncomingMessage) {
  const u = getUser(req);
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
export function requestContext(req: IncomingMessage): Context {
  const token = bearerToken(req);
  if (token) {
    const ctx = contextForApiKey(token);
    if (!ctx) fail(401, "API Key 无效、已过期或已吊销");
    if (!checkRateLimit(ctx.apiKeyId!))
      fail(
        429,
        `该 API Key 每分钟最多 ${RATE_LIMIT_PER_MINUTE} 次请求，请稍后重试`,
      );
    return ctx;
  }
  const u = requireUser(req);
  const ws = String(
    req.headers["x-workspace-id"] || workspaces(u.id)[0]?.id || "",
  );
  return authorize(u.id, ws);
}
export function setLogin(res: ServerResponse, userId: string) {
  const token = randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM auth_sessions WHERE expiresAt<?").run(now());
  db.prepare("INSERT INTO auth_sessions VALUES(?,?,?)").run(
    sha(token),
    userId,
    now() + 7 * 86400000,
  );
  res.setHeader(
    "Set-Cookie",
    `pi_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`,
  );
}
export function logout(req: IncomingMessage, res: ServerResponse) {
  const token = req.headers.cookie
    ?.split(";")
    .find((x) => x.trim().startsWith("pi_session="))
    ?.trim()
    .slice(11);
  if (token)
    db.prepare("DELETE FROM auth_sessions WHERE token=?").run(sha(token));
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
export function signUp(input: any, isSetup = false) {
  const data = parse(accountSchema, input);
  return transaction(() => {
    const count = (db.prepare("SELECT COUNT(*) n FROM users").get() as any).n;
    if (isSetup && count > 0) fail(409, "初始账户已经创建");
    if (!isSetup && process.env.ALLOW_SIGNUP !== "true")
      fail(403, "开放注册未启用，请由工作空间所有者添加成员");
    if (db.prepare("SELECT id FROM users WHERE email=?").get(data.email))
      fail(409, "此邮箱已注册");
    const uid = id("usr");
    db.prepare("INSERT INTO users VALUES(?,?,?,?,?)").run(
      uid,
      data.email,
      data.name,
      hashPassword(data.password),
      now(),
    );
    return { id: uid, name: data.name, email: data.email };
  });
}
export function signIn(input: any) {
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
  const u = db.prepare("SELECT * FROM users WHERE email=?").get(x.email) as any;
  if (!u || !checkPassword(x.password, u.password))
    fail(401, "邮箱或密码不正确");
  return { id: u.id, email: u.email, name: u.name };
}
