// 本体走查（scripts/ontology-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，用 Kumi 自己的接口
// 建好所有者、模型连接（指向走查里的假模型）、Agent「投放分析」（开交互卡片，还没绑定本体）。
// 集成、本体、营销活动、绑定都在走查里经界面完成（集成由走查用 POST /resources 代替集成构建助手的 save_integration）。
// 用法：node --import tsx scripts/ontology-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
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
const provider = await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "fake-ontology" }, secret: "sk-walk" });
const analyst = await request("/resources", "POST", {
  kind: "agent",
  name: "投放分析",
  data: { prompt: "你帮营销团队复盘广告投放：花费、ROAS、各渠道表现。", description: "按本体口径回答投放问题", providerId: provider.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, interactiveUi: true, toolIds: [] },
});
// 营销起步模板的旅程（M2-8）在另一个空工作空间里走：从空状态开始，部分平台接通后用模板起步、发布
const tplWs = await request("/workspaces", "POST", { name: "模板起步" });
app.close();
await closeDb();
process.stdout.write(JSON.stringify({ analystId: analyst.id, workspaceId: workspace, userId: boot.user.id, templateWorkspaceId: tplWs.id ?? tplWs.workspace?.id }) + "\n");
process.exit(0);
