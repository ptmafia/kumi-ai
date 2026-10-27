import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { LessThan, Not } from "typeorm";
import { repo, isUniqueViolation, isSerializationFailure } from "./db/data-source.ts";
import { ExpiringMap } from "./rate-window.ts";
import { normalizeThemePref, type ThemePref } from "../shared/theme.ts";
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
/**
 * 会话 Cookie 名：生产（COOKIE_SECURE，https）用 __Host- 前缀——浏览器只接受 Secure、Path=/、不带 Domain 的写入，
 * 同站的子域（例如发布出去的应用）既不能写入也不能覆盖它（安全审查 C5 的 cookie tossing）。开发（http）用普通名字。
 */
export const sessionCookieName = () => (process.env.COOKIE_SECURE === "true" ? "__Host-kumi_session" : "kumi_session");
function sessionToken(req: Pick<IncomingMessage, "headers">): string | undefined {
  const name = sessionCookieName() + "=";
  return req.headers.cookie
    ?.split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(name))
    ?.slice(name.length);
}
export async function getUser(
  req: IncomingMessage,
): Promise<{ id: string; email: string; name: string; locale: string | null; theme: ThemePref | null; emailVerified: boolean } | undefined> {
  const raw = sessionToken(req);
  if (!raw) return undefined;
  const row = await repo(AuthSessions)
    .createQueryBuilder("s")
    .innerJoin("users", "u", "s.userId = u.id")
    .select(["u.id AS id", "u.email AS email", "u.name AS name", "u.locale AS locale", "u.theme AS theme", "u.emailVerifiedAt AS verifiedat"])
    .where("s.token = :token", { token: sha(raw) })
    .andWhere("s.expiresAt > :t", { t: now() })
    .getRawOne();
  // 邮箱是否已验证（server/email-verify.ts）：账号设置里邮箱旁的「未验证 · 重新发送」据此显示
  return row ? { id: row.id, email: row.email, name: row.name, locale: row.locale ?? null, theme: normalizeThemePref(row.theme), emailVerified: row.verifiedat != null } : undefined;
}
export async function requireUser(req: IncomingMessage) {
  const u = await getUser(req);
  if (!u) fail(401, "请先登录");
  return u!;
}
export const RATE_LIMIT_PER_MINUTE = 60;
// 限流 / 失败计数表：过期项定期清扫、条数有上限（server/rate-window.ts，稳定性审查 M25）
const rateWindows = new ExpiringMap<{ count: number; resetAt: number }>((v) => v.resetAt);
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
  return token.startsWith("kumi_") ? token : "";
}
export async function requestContext(req: IncomingMessage): Promise<Context> {
  const token = bearerToken(req);
  if (token) {
    const ctx = await contextForApiKey(token);
    if (!ctx) fail(401, "API Key 无效、已过期或已吊销");
    if (!checkRateLimit(ctx.apiKeyId!))
      fail(
        429,
        "这个 API Key 每分钟最多 {n} 次请求，请稍后重试",
        { n: RATE_LIMIT_PER_MINUTE },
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
    `${sessionCookieName()}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`,
  );
}
export async function logout(req: IncomingMessage, res: ServerResponse) {
  const token = sessionToken(req);
  if (token)
    await repo(AuthSessions).delete({ token: sha(token) });
  res.setHeader(
    "Set-Cookie",
    `${sessionCookieName()}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`,
  );
}
/**
 * 真实客户端 IP（安全审查 C4）：在负载均衡 / 反向代理后面，socket 地址都是代理的。TRUST_PROXY=N 表示前面有 N 层可信代理，
 * 取 X-Forwarded-For 里倒数第 N 个（最后一层可信代理追加的那个，客户端自己塞进去的前缀不算）。默认 0：不信任该头。
 */
export function clientIp(req: Pick<IncomingMessage, "headers" | "socket">): string {
  const remote = req.socket?.remoteAddress || "local";
  const trust = Math.max(0, Math.floor(Number(process.env.TRUST_PROXY) || 0));
  if (!trust) return remote;
  const hops = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  hops.push(remote);
  return hops[Math.max(0, hops.length - 1 - trust)];
}

const LOGIN_PER_IP_PER_MINUTE = 30;
const EMAIL_FAILURES_MAX = 10;
const EMAIL_WINDOW_MS = 15 * 60_000;
const attempts = new ExpiringMap<{ count: number; since: number }>((v) => v.since + 60_000 + 1);
const emailFailures = new ExpiringMap<{ count: number; since: number }>((v) => v.since + EMAIL_WINDOW_MS + 1);
export function _resetLoginLimitsForTests() {
  attempts.clear();
  emailFailures.clear();
}
/** 测试用：各限流表现在的条数 */
export function _rateLimitTableSizesForTests() {
  return { apiKeys: rateWindows.size, loginIps: attempts.size, emails: emailFailures.size, passwords: passwordFailures.size };
}

/** 登录 / 注册 / 接受邀请的入口限流：按真实客户端 IP，每分钟 30 次。 */
export function limitLogin(req: Pick<IncomingMessage, "headers" | "socket">) {
  const key = clientIp(req);
  const a = attempts.get(key);
  if (!a || now() - a.since > 60_000) {
    attempts.set(key, { count: 1, since: now() });
    return;
  }
  if (++a.count > LOGIN_PER_IP_PER_MINUTE) fail(429, "登录尝试过于频繁，请稍后重试");
}
/** 按邮箱限制失败次数：分布式撞库换 IP 也绕不过去 */
function emailLocked(email: string): boolean {
  const f = emailFailures.get(email);
  return !!f && now() - f.since <= EMAIL_WINDOW_MS && f.count >= EMAIL_FAILURES_MAX;
}
function noteEmailFailure(email: string) {
  const f = emailFailures.get(email);
  if (!f || now() - f.since > EMAIL_WINDOW_MS) emailFailures.set(email, { count: 1, since: now() });
  else f.count++;
}
/** 账号不存在时用来比对的固定哈希：让「邮箱没注册」和「密码不对」耗时一样，不能靠响应时间探测邮箱 */
const DUMMY_HASH = hashPassword("kumi-dummy-password");
export async function signUp(input: any, isSetup = false) {
  const data = parse(accountSchema, input);
  // scrypt 是同步 CPU 计算，放在事务外先算好，事务体内只剩数据库调用
  const password = hashPassword(data.password);
  const attempt = () =>
    transaction(async () => {
      // isSetup：COUNT 与下面的 INSERT 同在一个事务里（N17）。sqlite 下整个事务持锁
      // 串行，两个请求不可能都读到 0；pg 的默认隔离级别挡不住（两边都读到 0、
      // 各插各的邮箱，实测建出两个初始账户），所以这里开 SERIALIZABLE，由数据库把
      // 后到的一方判为序列化失败，重试时它就会读到 1。
      const count = await repo(Users).count();
      if (isSetup && count > 0) fail(409, "初始账号已经创建");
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
        if (isUniqueViolation(e)) fail(409, "这个邮箱已注册");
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
  if (emailLocked(x.email)) fail(429, "这个账号的密码错误次数过多，请 15 分钟后再试");
  const u = await repo(Users).findOneBy({ email: x.email });
  const ok = checkPassword(x.password, u ? u.password : DUMMY_HASH);
  if (!u || !ok) {
    noteEmailFailure(x.email);
    fail(401, "邮箱或密码不正确");
  }
  emailFailures.delete(x.email);
  return { id: u!.id, email: u!.email, name: u!.name };
}

/** 修改显示名（个人菜单「账号设置」）。名字规则与注册一致：去掉首尾空格后 1–60 个字 */
export async function updateProfile(userId: string, input: unknown): Promise<{ name: string }> {
  const b = parse(z.object({ name: z.string().trim().min(1).max(60) }), input);
  await repo(Users).update({ id: userId }, { name: b.name });
  return { name: b.name };
}

/**
 * 修改密码：先核对当前密码（与登录同一个哈希比对），新密码与注册同一长度要求；
 * 成功后这个账号的其他登录会话全部失效，只保留发起修改的这一个（别处登录着的设备要重新登录）。
 * 当前密码不对返回 400 而不是 401：401 会让前端当成登录过期、弹出重新登录。
 */
const PASSWORD_WINDOW_MS = 15 * 60_000;
const PASSWORD_MAX_FAILURES = 10;
const passwordFailures = new ExpiringMap<{ count: number; since: number }>((v) => v.since + PASSWORD_WINDOW_MS);

/**
 * 核对当前密码（改密码、改邮箱共用）。按账号计失败次数（会话被盗时换 IP 猜当前密码也会被挡住）：15 分钟内 10 次失败就暂停。
 * 不对返回 400 而不是 401：401 会让前端当成登录过期、弹出重新登录。
 */
export async function checkCurrentPassword(userId: string, current: string): Promise<void> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, password: true } });
  if (!u) fail(401, "请先登录");
  const t = now();
  const f = passwordFailures.get(userId);
  if (f && t - f.since < PASSWORD_WINDOW_MS && f.count >= PASSWORD_MAX_FAILURES) fail(429, "当前密码输错次数过多，请 15 分钟后再试");
  if (!checkPassword(current, u!.password)) {
    const cur = f && t - f.since < PASSWORD_WINDOW_MS ? f : { count: 0, since: t };
    passwordFailures.set(userId, { count: cur.count + 1, since: cur.since });
    fail(400, "当前密码不正确");
  }
  passwordFailures.delete(userId);
}

export async function changePassword(
  req: Pick<IncomingMessage, "headers">,
  userId: string,
  input: unknown,
): Promise<{ signedOutSessions: number }> {
  const b = parse(z.object({ current: z.string().min(1).max(128), next: accountSchema.shape.password }), input);
  await checkCurrentPassword(userId, b.current);
  if (b.current === b.next) fail(400, "新密码不能与当前密码相同");
  // scrypt 是同步计算，放在数据库调用之外
  const password = hashPassword(b.next);
  const keep = sessionToken(req);
  return transaction(async () => {
    await repo(Users).update({ id: userId }, { password });
    const r = await repo(AuthSessions).delete(keep ? { userId, token: Not(sha(keep)) } : { userId });
    return { signedOutSessions: Number(r.affected ?? 0) };
  });
}
