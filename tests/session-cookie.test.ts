/** 会话 Cookie（安全审查 C5）：生产（COOKIE_SECURE）用 __Host- 前缀 + Secure——同站子域（如发布的应用）无法写入或覆盖它（cookie tossing）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedUser } from "./helpers/db.ts";

await setupTestDb("session-cookie");
after(async () => {
  await teardownTestDb();
});
const auth = await import("../server/auth");
await seedUser("u_cookie");
const fakeRes = () => {
  const h: Record<string, string> = {};
  return { h, setHeader: (k: string, v: string) => (h[k.toLowerCase()] = v) } as any;
};

test("COOKIE_SECURE：写 __Host-kumi_session（Secure、Path=/、无 Domain）；只认这个名字，子域塞进来的普通 kumi_session 不算", async () => {
  process.env.COOKIE_SECURE = "true";
  const res = fakeRes();
  await auth.setLogin(res, "u_cookie");
  const c = res.h["set-cookie"];
  assert.match(c, /^__Host-kumi_session=/);
  assert.match(c, /; Secure/);
  assert.match(c, /Path=\//);
  assert.doesNotMatch(c, /Domain=/i);
  const token = c.split(";")[0].split("=")[1];
  assert.equal((await auth.getUser({ headers: { cookie: `__Host-kumi_session=${token}` } } as any))?.id, "u_cookie");
  assert.equal(await auth.getUser({ headers: { cookie: `kumi_session=${token}` } } as any), undefined, "生产模式不认无前缀的 Cookie");
  delete process.env.COOKIE_SECURE;
});

test("开发（http）：仍是 kumi_session（__Host- 前缀要求 Secure，http 下浏览器会拒收）", async () => {
  delete process.env.COOKIE_SECURE;
  const res = fakeRes();
  await auth.setLogin(res, "u_cookie");
  assert.match(res.h["set-cookie"], /^kumi_session=/);
  const token = res.h["set-cookie"].split(";")[0].split("=")[1];
  assert.equal((await auth.getUser({ headers: { cookie: `other=1; kumi_session=${token}` } } as any))?.id, "u_cookie");
});
