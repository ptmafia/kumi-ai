// 数字一致走查（scripts/ux-number-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，
// 建所有者、模型连接（指向走查里的假模型）、假 Ptengine 的 MCP 连接（连接测试拿到工具清单）、用这个 MCP 的 Agent（开交互卡片）。
// 用法：node --import tsx scripts/ux-number-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";

const env = process.env;
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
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

const provider = await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "ux-number-walk" }, secret: "sk-walk" });
const mcp = await request("/resources", "POST", { kind: "mcp", name: "Ptengine", data: { url: env.WALK_PT_URL, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: false, description: "网站访问、来源、落地页、转化目标" } });
await request(`/mcp/${mcp.id}/discover`, "POST");
// 连接测试拿到的工具全部启用（读类工具）
const found = await request(`/resources/${mcp.id}`);
const tools = ((found.data?.tools ?? []) as { name: string }[]).map((t) => t.name);
await request(`/resources/${mcp.id}`, "PUT", { kind: "mcp", name: "Ptengine", data: { ...found.data, enabledTools: tools } });
const agent = await request("/resources", "POST", {
  kind: "agent",
  name: "网站分析助手",
  data: { prompt: "你帮营销团队看网站表现。", description: "看网站访问和转化", providerId: provider.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, interactiveUi: true, toolIds: [], mcpIds: [mcp.id] },
});
app.close();
await closeDb();
process.stdout.write(JSON.stringify({ agentId: agent.id, workspaceId: workspace }) + "\n");
process.exit(0);
