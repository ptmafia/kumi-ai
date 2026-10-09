// 数据表走查（scripts/app-tables-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，用 Kumi 自己的接口
// 建好所有者、模型连接、两个 Agent（应用构建：开「能做应用」（含沙箱）；分析助手：开交互卡片），把工作空间的执行服务指向本机的
// sandbox/local-executor、打开应用发布。之后的一切（做应用、发布、安装、写数据、@ 表）都在走查里经界面与假模型完成。
// 用法：node --import tsx scripts/app-tables-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";

const env = process.env;
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
const { handleApi } = await import("../server/api");
const { encrypt } = await import("../server/store");
const { repo } = await import("../server/db/data-source.ts");
const { Workspaces } = await import("../server/db/entities.ts");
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
const provider = await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "fake-tables" }, secret: "sk-walk" });
const builder = await request("/resources", "POST", {
  kind: "agent",
  name: "应用构建",
  data: { prompt: "你帮团队做应用", providerId: provider.id, model: "", status: "draft", sandboxTools: true, appCreator: true, memoryEnabled: false, interactiveUi: false, toolIds: [] },
});
const analyst = await request("/resources", "POST", {
  kind: "agent",
  name: "分析助手",
  data: { prompt: "你帮团队分析数据", providerId: provider.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, interactiveUi: true, toolIds: [] },
});
// 执行服务：本机的 local-executor（外部模式，带令牌）；应用发布：平台配置在环境变量里，工作空间打开
const ws = await repo(Workspaces).findOneBy({ id: workspace });
const settings = JSON.parse(ws?.settings || "{}");
await repo(Workspaces).update({ id: workspace }, { settings: JSON.stringify({ ...settings, sandboxMode: "external", sandboxUrl: env.WALK_EXECUTOR_URL, publish: { ...(settings.publish ?? {}), enabled: true } }), secret: encrypt(env.WALK_EXECUTOR_TOKEN!) });
app.close();
await closeDb();
process.stdout.write(JSON.stringify({ builderId: builder.id, analystId: analyst.id, workspaceId: workspace, userId: boot.user.id }) + "\n");
process.exit(0);
