// 门槛走查（scripts/gate-walkthrough.mjs）的准备：服务**没启动**时、在走查的临时数据目录上直接写好要用的东西。
// 用法：node --import tsx scripts/gate-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
//   GATE_WALK_MODE=main：建所有者（林夏）、模型连接（指向走查的脚本模型 WALK_MODEL_BASE）；
//     另建工作空间「规模 40」：公共本体导入 45 个类型的合成本体（tests/fixtures/ontology/map-fixtures.ts 的 mediumDef）+ 39 个场景本体（一共 40 个），
//     直接写库（与 scripts/ontology-p1-ux-seed.ts 同一种写法，绕过对话只为造规模）。门槛数据（假平台集成、DTC 公共本体、双 11 投放 v3…）随后由
//     scripts/gate/seed.ts 种进主工作空间。
//   GATE_WALK_MODE=f05：建所有者与一份静态站点项目包资产（zip），给「执行服务未开通时打开预览」用（服务不配执行服务）。
import http from "node:http";
import { strToU8, zipSync } from "fflate";

const env = process.env;
const MODE = env.GATE_WALK_MODE || "main";
env.KUMI_SKIP_DOTENV ??= "1";
env.ALLOW_PRIVATE_INTEGRATIONS ??= "true";
env.PRIVATE_INTEGRATION_HOSTS ??= "127.0.0.1";
env.COOKIE_SECURE ??= "false";
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api");
const app = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
let cookie = "";
let workspace = "";
const request = async (
  path: string,
  method = "GET",
  body?: unknown,
  ws = workspace,
) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "content-type": "application/json",
      origin: base,
      cookie,
      ...(ws ? { "x-workspace-id": ws } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (r.status >= 400)
    throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 800)}`);
  return text ? JSON.parse(text) : null;
};
const setup = await fetch(base + "/api/auth/setup", {
  method: "POST",
  headers: { "content-type": "application/json", origin: base },
  body: JSON.stringify({
    name: "林夏",
    email: env.WALK_EMAIL,
    password: env.WALK_PASSWORD,
  }),
});
if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
cookie = setup.headers.get("set-cookie")!.split(";")[0];
const boot = await request("/bootstrap");
workspace = boot.workspace.id;
const userId: string = boot.user.id;
const out: Record<string, unknown> = { workspaceId: workspace, userId, cookie };

if (MODE === "f05") {
  const { addResource } = await import("../server/store.ts");
  const { storeAssetBytes } = await import("../server/engine/assets.ts");
  const ctx = { workspaceId: workspace, userId, role: "owner" as const };
  const files = {
    "index.html": strToU8(
      "<!doctype html><meta charset=utf-8><title>周报看板</title><h1>周报看板</h1>",
    ),
  };
  const zip = zipSync(files);
  const sha = await storeAssetBytes(ctx as never, zip);
  const a = await addResource(ctx as never, "artifact", "周报看板.zip", {
    format: "file",
    content: "",
    fileName: "周报看板.zip",
    mimeType: "application/zip",
    size: zip.byteLength,
    sha,
    entries: [{ path: "index.html", size: files["index.html"].byteLength }],
    description: "静态站点项目包",
    agentId: "",
    sessionId: "",
  } as never);
  out.assetId = a.id;
} else {
  await request("/resources", "POST", {
    kind: "provider",
    name: "演示模型",
    data: {
      protocol: "openai",
      baseUrl: env.WALK_MODEL_BASE,
      model: "kumi-walk",
      contextWindow: 64000,
      maxRetries: 0,
    },
    secret: "k",
  });
  // ---- 规模工作空间：40 个本体
  const w = await request("/workspaces", "POST", { name: "规模 40" });
  const scaleWs: string = w.id ?? w.workspace?.id;
  const ctx = { workspaceId: scaleWs, userId, role: "owner" as const };
  const { getOntology, createScenario, saveDraft, ontologyData } = await import(
    "../server/ontology/defs.ts"
  );
  const { publish } = await import("../server/ontology/publish.ts");
  const { mediumDef } = await import(
    "../tests/fixtures/ontology/map-fixtures.ts"
  );
  await getOntology(ctx as never, "core");
  await request(
    "/ontology/core/import",
    "POST",
    { definition: mediumDef() },
    scaleWs,
  );
  const corePublished = await publish(ctx as never, "core", {
    kind: "auto_apply",
  }).then(
    (p) => p.v,
    (e) => `没发布：${(e as Error).message.slice(0, 120)}`,
  );
  for (let n = 1; n <= 39; n++) {
    const nn = String(n).padStart(2, "0");
    const slug = `ch${nn}`;
    const a = await createScenario(
      ctx as never,
      {
        name: `渠道场景 ${nn}`,
        slug,
        description: `第 ${n} 个渠道的投放分析，看花费与转化。`,
      } as never,
    );
    const def = {
      description: `第 ${n} 个渠道的投放分析。`,
      types: [
        {
          name: `${slug}.item`,
          title: `渠道 ${nn} 投放记录`,
          description: "这个渠道每天的投放记录。",
          kind: "entity",
          origin: "native",
          storage: "stored",
          primaryKey: ["code"],
          titleProperty: "name",
          properties: [
            {
              name: "code",
              title: "编号",
              type: "identifier",
              required: true,
              description: "记录编号。",
            },
            {
              name: "name",
              title: "名称",
              type: "text",
              required: true,
              description: "记录名称。",
            },
          ],
        },
      ],
      links: [],
      constraints: [],
      guidance: [],
      measures: [],
      metrics: [],
      actions: [],
    };
    const cur = await getOntology(ctx as never, a.id, { need: "edit" });
    await saveDraft(ctx as never, a.id, {
      definition: def as never,
      expectedDraftHash: ontologyData(cur).draftHash,
    });
    await publish(ctx as never, a.id, { kind: "auto_apply" });
  }
  out.scaleWorkspaceId = scaleWs;
  out.scaleCore = corePublished;
}
app.close();
await closeDb();
process.stdout.write(JSON.stringify(out) + "\n");
process.exit(0);
