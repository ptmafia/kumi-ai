// 演示主线走查（scripts/demo-path-walkthrough.mjs）的准备：服务**没启动**时、在走查的临时数据目录上建好演示的起点——
// 所有者、一个用浏览器时区（DEMO_TZ，默认 Asia/Shanghai）新建的空工作空间「演示 · Meta 投放盯盘 <时间>」、
// 指向脚本模型的模型连接（Kumi 用它，相当于从 Martech 复制来的 deepseek 连接）、
// 一个标识不标准的 Meta 集成（meta-ads-walkthrough8，名字「Meta」，相当于从 Martech 复制来的集成；定义与凭据由走查传入 DEMO_META）。
// 用法：node --import tsx scripts/demo-path-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";

const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
env.ALLOW_PRIVATE_INTEGRATIONS ??= "true";
env.PRIVATE_INTEGRATION_HOSTS ??= "127.0.0.1";
env.COOKIE_SECURE ??= "false";
const TZ = env.DEMO_TZ || "Asia/Shanghai";
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api");
const app = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
let cookie = "";
const request = async (path: string, method = "GET", body?: unknown, ws = "") => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { "content-type": "application/json", origin: base, cookie, "x-time-zone": TZ, ...(ws ? { "x-workspace-id": ws } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 800)}`);
  return text ? JSON.parse(text) : null;
};
const setup = await fetch(base + "/api/auth/setup", {
  method: "POST",
  headers: { "content-type": "application/json", origin: base, "x-time-zone": TZ },
  body: JSON.stringify({ name: "林夏", email: env.WALK_EMAIL, password: env.WALK_PASSWORD }),
});
if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
cookie = setup.headers.get("set-cookie")!.split(";")[0];
const stamp = new Intl.DateTimeFormat("zh-CN", { timeZone: TZ, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()).replace(/\//g, "-");
const w = await request("/workspaces", "POST", { name: `演示 · Meta 投放盯盘 ${stamp}` });
const ws: string = w.id ?? w.workspace?.id;
const boot = await request("/bootstrap", "GET", undefined, ws);
const provider = await request("/resources", "POST", { kind: "provider", name: "deepseek", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "kumi-demo", contextWindow: 64000, maxRetries: 0 }, secret: "k" }, ws);
const cur = (await request("/settings/assistant", "GET", undefined, ws)).settings;
await request("/settings/assistant", "PUT", { providerId: provider.id, model: "kumi-demo", baseVersion: cur.version }, ws);
const meta = JSON.parse(env.DEMO_META || "{}") as { data: Record<string, unknown>; secret: string };
const integ = await request("/resources", "POST", { kind: "integration", name: "Meta", data: { ...meta.data, slug: "meta-ads-walkthrough8" }, secret: meta.secret }, ws);
const tz = await request("/settings/timezone", "GET", undefined, ws);
app.close();
await closeDb();
console.log(JSON.stringify({ workspaceId: ws, userId: boot.user.id, metaId: integ.id, providerId: provider.id, timezone: tz.timezone }));
process.exit(0);
