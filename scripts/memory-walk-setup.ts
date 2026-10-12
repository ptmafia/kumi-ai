// 个人记忆走查（scripts/memory-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，用 Kumi 自己的接口
// 建好所有者、模型连接（指向走查里的假模型，也是工作空间默认模型 → 后台整理用它）、两个已发布的 Agent「投放分析」「周报助手」。
// 用法：node --import tsx scripts/memory-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";

const env = process.env;
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
const { handleApi } = await import("../server/api");
const app = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
let cookie = "";
let workspace = "";
const request = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, ...(workspace ? { "x-workspace-id": workspace } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "所有者", email: env.WALK_EMAIL, password: env.WALK_PASSWORD }) });
if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
cookie = setup.headers.get("set-cookie")!.split(";")[0];
const boot = await request("/bootstrap");
workspace = boot.workspace.id;
const provider = await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "fake-memory", contextWindow: 32000, maxRetries: 0 }, secret: "sk-walk" });
const agent = async (name: string, prompt: string) => {
  const a = await request("/resources", "POST", { kind: "agent", name, data: { prompt, description: prompt, providerId: provider.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: true, interactiveUi: false, toolIds: [] } });
  await request(`/agents/${a.id}/publish`, "POST", {});
  return a.id as string;
};
const analystId = await agent("投放分析", "你帮营销团队复盘广告投放。");
const writerId = await agent("周报助手", "你帮用户写周报。");
app.close();
await closeDb();
process.stdout.write(JSON.stringify({ analystId, writerId, workspaceId: workspace, userId: boot.user.id }) + "\n");
process.exit(0);
