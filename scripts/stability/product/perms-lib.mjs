// perms 组公用：建测试资产、判状态、矩阵比较、改副本库（只改自己的副本）
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { Client, WS, PROOT } from "./plib.mjs";

export const FILE = `${PROOT}/runs-perms.jsonl`;
export const okS = (s) => s >= 200 && s < 300;
export const brief = (r) => `${r.status} ${typeof r.body === "string" ? r.body.slice(0, 160) : String(JSON.stringify(r.body ?? null)).slice(0, 160)}`;

/** 期望：allow（2xx）/ 404 / 403 / 具体数字 */
export function match(exp, status) {
  if (exp === "allow") return okS(status);
  if (exp === "deny") return status === 403 || status === 404;
  return status === exp;
}

/** 比较一组 [标签, 期望, 响应]，返回 { ok, detail } */
export function verdict(rows) {
  const bad = rows.filter(([, exp, r]) => !match(exp, r.status));
  return { ok: bad.length === 0, detail: bad.length ? bad.map(([l, exp, r]) => `${l}: 期望 ${exp} 实际 ${brief(r)}`).join(" | ") : `${rows.length} 项全部符合` };
}

let seq = 0;
export const uniq = (p = "t") => `${p}-${Date.now().toString(36)}-${(++seq).toString(36)}`;

/** owner/editor 建一个 HTML 页面（/resources 只接受编辑者以上），可设可见性 */
export async function newPage(c, name, visibility = "private", parentId) {
  const p = await c.ok("/resources", "POST", { kind: "artifact", name, data: { format: "html", content: `<p>${name}</p>` } });
  if (visibility !== "private") await c.ok(`/assets/${p.id}/sharing`, "PUT", { visibility });
  if (parentId) await c.ok(`/assets/${p.id}`, "PATCH", { parentId, sharing: "follow" });
  return p.id;
}

export const share = (c, id, body) => c.api(`/assets/${id}/sharing`, "PUT", body);

/** 四种操作 */
export const ops = {
  read: (c, id) => c.api(`/assets/${id}`),
  write: (c, id) => c.api(`/assets/${id}`, "PATCH", { description: "改 " + Date.now() }),
  share: (c, id, vis) => c.api(`/assets/${id}/sharing`, "PUT", { visibility: vis }),
  del: (c, id) => c.api(`/assets/${id}`, "DELETE"),
};

/** 权限级别 → 四种操作的期望 */
export function expectFor(level) {
  return {
    none: { read: 404, write: 404, share: 404, del: 404 },
    view: { read: "allow", write: 403, share: 403, del: 403 },
    edit: { read: "allow", write: "allow", share: 403, del: 403 },
    manage: { read: "allow", write: "allow", share: "allow", del: "allow" },
  }[level];
}

/** 直接写副本库（服务在跑：WAL + busy_timeout） */
export function dbRun(dir, sql, ...args) {
  const db = new DatabaseSync(join(dir, "data", "kumi.sqlite"));
  db.exec("PRAGMA busy_timeout = 5000");
  try { return db.prepare(sql).run(...args); } finally { db.close(); }
}
export function dbGet(dir, sql, ...args) {
  const db = new DatabaseSync(join(dir, "data", "kumi.sqlite"));
  db.exec("PRAGMA busy_timeout = 5000");
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}

/** Bearer 客户端 */
export function keyClient(base, key, ws = "") {
  const c = new Client(base);
  c.workspace = ws;
  c.headers = (extra = {}) => ({ "content-type": "application/json", authorization: `Bearer ${key}`, ...(ws ? { "x-workspace-id": ws } : {}), ...extra });
  return c;
}

/** 匿名客户端（无 cookie、无工作空间） */
export function anon(base) {
  const c = new Client(base);
  c.headers = (extra = {}) => ({ "content-type": "application/json", origin: base, ...extra });
  return c;
}

/** 用邀请链接新建账号并登录：返回 Client（cookie 由接受接口设置） */
export async function acceptAsNew(base, token, name, password, ws) {
  const c = new Client(base);
  const r = await c.api(`/invites/${token}/accept`, "POST", { name, password });
  if (r.status >= 300) throw new Error("接受邀请失败 " + brief(r));
  c.workspace = ws ?? r.body.workspaceId;
  return c;
}
export const tokenOf = (inviteUrl) => inviteUrl.split("/").at(-1);
export { WS };
