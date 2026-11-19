/**
 * 落地页生成技能与 Figma 还原（docs/superpowers/specs/2026-11-18-official-modules-design.md §6.2、§8「新建」、§16）：
 * - figma_read：解析 Figma 链接 → 经工作空间的 Figma 集成（内置模板，个人访问令牌 X-Figma-Token）读节点树、裁剪成布局要点，
 *   图片经 images 接口导出 PNG 存进这份落地页的 module_media，返回 Kumi 同源地址；没连 Figma 时返回 figma_not_connected 与接入指引。
 * - lp_component_save：落地页搭建里把一段 html / css / js 存成组件资产，返回组件 id 与要插入的壳。
 * - 内置技能 lp-generation（带 v4 格式参考）与 lp-figma。
 * 假 Figma 服务：官方地址经 _setUrlRewriteForTests 改发到本机，绝不打真实平台。
 */
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("landing-pages-figma");
await import("../server/assets/hooks");
const { resource, resources, now } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const BM = await import("../server/engine/build-modes.ts");
const net = await import("../server/network.ts");
const { setCredential } = await import("../server/integrations/credentials.ts");
const { parseFigmaUrl, figmaIntegration, isFigmaTemplate } = await import("../shared/figma.ts");
const { trimFigmaNode, MAX_TREE_BYTES } = await import("../server/landing-pages/figma.ts");
const { templatePlatformOf, platformGuide } = await import("../shared/platform-guides.ts");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { checkedSource } = await import("../server/landing-pages/service.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { containerDepth, MAX_CONTAINER_DEPTH } = await import("@ptengine/lp-editor-core");
const { BUILTIN_SKILLS } = await import("../server/engine/builtin-skills.ts");
const { builtinNamesFor } = await import("../shared/builtin-skills.ts");
import type { Context } from "../server/store";
import type { SessionBuild } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const KEY = "AbCdEf1234567890";

// ── 假 Figma ───────────────────────────────────────────────────────────

const frameDoc = {
  id: "1:2",
  name: "LP / PC",
  type: "FRAME",
  absoluteBoundingBox: { x: 100, y: 200, width: 1440, height: 2000 },
  fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
  layoutMode: "VERTICAL",
  itemSpacing: 24,
  paddingTop: 40,
  paddingRight: 32,
  paddingBottom: 40,
  paddingLeft: 32,
  primaryAxisAlignItems: "MIN",
  counterAxisAlignItems: "CENTER",
  children: [
    {
      id: "1:3",
      name: "Title",
      type: "TEXT",
      characters: "春の新作コレクション",
      absoluteBoundingBox: { x: 132, y: 240, width: 600, height: 48 },
      fills: [{ type: "SOLID", color: { r: 0.12, g: 0.16, b: 0.22, a: 1 } }],
      style: { fontFamily: "Noto Sans JP", fontWeight: 700, fontSize: 40, lineHeightPx: 48, letterSpacing: 0, textAlignHorizontal: "CENTER" },
    },
    { id: "1:4", name: "Hidden", type: "TEXT", visible: false, characters: "隠し", absoluteBoundingBox: { x: 0, y: 0, width: 1, height: 1 } },
    {
      id: "1:5",
      name: "Hero photo",
      type: "RECTANGLE",
      absoluteBoundingBox: { x: 132, y: 312, width: 1376, height: 600 },
      fills: [{ type: "IMAGE", imageRef: "abc", scaleMode: "FILL" }],
      cornerRadius: 16,
    },
    {
      id: "1:6",
      name: "Icon / star",
      type: "GROUP",
      absoluteBoundingBox: { x: 132, y: 940, width: 24, height: 24 },
      children: [
        { id: "1:7", name: "Vector", type: "VECTOR", absoluteBoundingBox: { x: 132, y: 940, width: 24, height: 24 }, fills: [{ type: "SOLID", color: { r: 0.76, g: 0.25, b: 0.05, a: 1 } }] },
        { id: "1:8", name: "Vector 2", type: "BOOLEAN_OPERATION", absoluteBoundingBox: { x: 136, y: 944, width: 16, height: 16 } },
      ],
    },
    {
      id: "1:9",
      name: "CTA",
      type: "INSTANCE",
      absoluteBoundingBox: { x: 520, y: 1000, width: 400, height: 56 },
      fills: [{ type: "SOLID", color: { r: 0.76, g: 0.25, b: 0.05, a: 1 } }],
      cornerRadius: 8,
      layoutMode: "HORIZONTAL",
      primaryAxisAlignItems: "CENTER",
      counterAxisAlignItems: "CENTER",
      layoutSizingHorizontal: "FIXED",
      children: [
        {
          id: "1:10",
          name: "Label",
          type: "TEXT",
          characters: "今すぐ購入",
          absoluteBoundingBox: { x: 640, y: 1016, width: 160, height: 24 },
          fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
          style: { fontFamily: "Noto Sans JP", fontWeight: 700, fontSize: 18, lineHeightPx: 24 },
        },
      ],
    },
  ],
};

/** 45 张图：超过一次导出的上限（40） */
const manyImages = {
  id: "9:9",
  name: "Gallery",
  type: "FRAME",
  absoluteBoundingBox: { x: 0, y: 0, width: 1200, height: 4000 },
  layoutMode: "VERTICAL",
  children: Array.from({ length: 45 }, (_, i) => ({ id: `9:${100 + i}`, name: `Photo ${i}`, type: "RECTANGLE", absoluteBoundingBox: { x: 0, y: i * 80, width: 1200, height: 80 }, fills: [{ type: "IMAGE", imageRef: `r${i}` }] })),
};

const seen: { path: string; token?: string }[] = [];
const figma = createServer((req: IncomingMessage, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  seen.push({ path: u.pathname + u.search, token: req.headers["x-figma-token"] as string | undefined });
  const json = (v: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
  // 导出图片的临时地址（S3）不带令牌
  if (u.pathname.startsWith("/images/")) return res.writeHead(200, { "content-type": "image/png" }).end(PNG);
  if (req.headers["x-figma-token"] !== "figd_test") return json({ status: 403, err: "Invalid token" }, 403);
  if (u.pathname === `/v1/files/${KEY}`)
    return json({ name: "春キャンペーン", document: { id: "0:0", type: "DOCUMENT", children: [{ id: "0:1", name: "Page 1", type: "CANVAS", children: [{ id: "1:2", name: "LP / PC", type: "FRAME", absoluteBoundingBox: { x: 100, y: 200, width: 1440, height: 2000 } }, { id: "2:1", name: "LP / SP", type: "FRAME", absoluteBoundingBox: { x: 1700, y: 200, width: 375, height: 3000 } }] }] } });
  if (u.pathname === `/v1/files/${KEY}/nodes`) {
    const ids = (u.searchParams.get("ids") ?? "").split(",");
    return json({ name: "春キャンペーン", nodes: Object.fromEntries(ids.map((id) => [id, id === "1:2" ? { document: frameDoc } : id === "9:9" ? { document: manyImages } : null])) });
  }
  if (u.pathname === `/v1/images/${KEY}`) {
    const ids = (u.searchParams.get("ids") ?? "").split(",");
    assert.equal(u.searchParams.get("format"), "png");
    return json({ err: null, images: Object.fromEntries(ids.map((id) => [id, `https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/${encodeURIComponent(id)}`])) });
  }
  json({ status: 404, err: "Not found" }, 404);
});
await new Promise<void>((r) => figma.listen(0, "127.0.0.1", r));
const port = (figma.address() as { port: number }).port;
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
net._setUrlRewriteForTests((u) => u.replace("https://api.figma.com/", `http://127.0.0.1:${port}/`).replace("https://figma-alpha-api.s3.us-west-2.amazonaws.com/", `http://127.0.0.1:${port}/`));

after(async () => {
  net._setUrlRewriteForTests(undefined);
  delete process.env.ALLOW_PRIVATE_INTEGRATIONS;
  await new Promise<void>((r) => figma.close(() => r()));
  await teardownTestDb();
});

const ws = "ws_lp_figma";
await seedWorkspace({ workspaceId: ws, userId: "u_lpf_owner", name: "LPF" });
const owner: Context = { workspaceId: ws, userId: "u_lpf_owner", role: "owner" };

let n = 0;
async function buildRun(kind: "form" | "landing_page", target?: { id: string; name: string }) {
  const sid = `s_lpf_${++n}`;
  const aid = await kumiAgentId(owner);
  const build: SessionBuild = { kind, active: true, startedAt: Date.now(), ...(target ? { target } : {}) };
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "落地页", createdAt: now(), updatedAt: now(), build: JSON.stringify(build) });
  const runId = `run_${sid}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx: owner, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], build };
  tc.effectiveCfg = BM.withBuildFlags(await resolveKumiConfig(owner, await resource(owner, aid, "agent")), kind, owner.role);
  const tools = await compileTools(tc);
  const inv: ToolInvocation = { invocationId: "i", operationId: tc.runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const call = async (name: string, params: unknown) => {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, "应编译出 " + name);
    const r = await tool!.execute("c", params as never, () => {}, tc, inv, BACKGROUND_CONTEXT);
    const text = String((r.content as { text: string }[]).map((b) => b.text).join("\n"));
    return { isError: !!(r as { isError?: boolean }).isError, text, json: JSON.parse(text.slice(text.indexOf("{"))) };
  };
  return { tc, tools, call };
}

// ── 纯函数 ─────────────────────────────────────────────────────────────

test("parses file key and node id from url", () => {
  assert.deepEqual(parseFigmaUrl(`https://www.figma.com/design/${KEY}/Spring-LP?node-id=1-2&t=abc`), { key: KEY, nodeId: "1:2" });
  assert.deepEqual(parseFigmaUrl(`https://www.figma.com/file/${KEY}/Spring-LP?node-id=12%3A34`), { key: KEY, nodeId: "12:34" });
  assert.deepEqual(parseFigmaUrl(`https://figma.com/design/${KEY}`), { key: KEY, nodeId: null });
  assert.deepEqual(parseFigmaUrl(`https://www.figma.com/proto/${KEY}/x?node-id=3-4`), { key: KEY, nodeId: "3:4" });
  // 分支链接读分支的文件
  assert.deepEqual(parseFigmaUrl(`https://www.figma.com/design/${KEY}/branch/BrAnCh123456/x?node-id=5-6`), { key: "BrAnCh123456", nodeId: "5:6" });
  assert.equal(parseFigmaUrl("https://evil.example.com/design/AbCdEf1234567890/x"), null);
  assert.equal(parseFigmaUrl("https://www.figma.com/board/AbCdEf1234567890/x"), null);
  assert.equal(parseFigmaUrl("not a url"), null);
});

test("trims node tree", () => {
  const r = trimFigmaNode(frameDoc as never);
  assert.equal(r.root.type, "FRAME");
  assert.equal(r.root.w, 1440);
  assert.deepEqual(r.root.layout, { mode: "column", gap: 24, padding: [40, 32, 40, 32], justify: "start", align: "center" });
  assert.equal(r.root.fill, "#ffffff");
  const kids = r.root.children!;
  assert.ok(!kids.some((k) => k.name === "Hidden"), "隐藏的节点不要");
  const title = kids.find((k) => k.id === "1:3")!;
  assert.equal(title.text, "春の新作コレクション");
  assert.deepEqual(title.font, { family: "Noto Sans JP", size: 40, weight: 700, lineHeight: 48, align: "center" });
  assert.equal(title.color, "#1f2938");
  const photo = kids.find((k) => k.id === "1:5")!;
  assert.equal(photo.radius, 16);
  assert.equal(photo.export, true, "带图片填充的要导出");
  const icon = kids.find((k) => k.id === "1:6")!;
  assert.equal(icon.export, true, "全是矢量的一组当一张图导出");
  assert.equal(icon.children, undefined, "导出的不再往下展开");
  const cta = kids.find((k) => k.id === "1:9")!;
  assert.equal(cta.export, undefined);
  assert.equal(cta.children![0]!.text, "今すぐ購入");
  assert.deepEqual(r.exports.sort(), ["1:5", "1:6"]);
  // 自动布局里的子节点不带坐标；自由摆放的带相对坐标
  assert.equal(title.x, undefined);
  const free = trimFigmaNode({ ...frameDoc, layoutMode: undefined } as never).root.children!.find((k) => k.id === "1:3")!;
  assert.deepEqual([free.x, free.y], [32, 40]);
});

test("trims node tree：总体积有上限，超了不再展开并标 truncated", () => {
  const long = "とても長い説明文です。".repeat(200);
  const big = {
    id: "5:1",
    name: "Huge",
    type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 1200, height: 90000 },
    layoutMode: "VERTICAL",
    children: Array.from({ length: 500 }, (_, i) => ({ id: `5:${i + 2}`, name: `Text ${i}`, type: "TEXT", characters: long, absoluteBoundingBox: { x: 0, y: i * 100, width: 1200, height: 100 }, style: { fontFamily: "Noto Sans JP", fontSize: 16 } })),
  };
  const r = trimFigmaNode(big as never);
  assert.equal(r.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(r.root)) <= MAX_TREE_BYTES + 4096, `${Buffer.byteLength(JSON.stringify(r.root))} 字节`);
  assert.ok(r.root.children!.length < 500);
  assert.ok(r.root.children![0]!.text!.length <= 501, "文字截短");
});

test("Figma 平台模板：个人访问令牌（X-Figma-Token），按模板认得出并有接入步骤", () => {
  const def = figmaIntegration();
  assert.equal(def.baseUrl, "https://api.figma.com");
  assert.deepEqual(def.auth, { type: "api_key", in: "header", name: "X-Figma-Token" });
  const paths = def.actions.map((a) => `${a.method} ${a.path}`);
  assert.ok(paths.includes("GET /v1/files/{file_key}/nodes"));
  assert.ok(paths.includes("GET /v1/images/{file_key}"));
  assert.ok(def.actions.every((a) => a.effect === "read"));
  assert.equal(isFigmaTemplate(def), true);
  assert.equal(isFigmaTemplate({ ...def, baseUrl: "https://evil.example.com" }), false);
  assert.equal(templatePlatformOf(def as never), "figma");
  const g = platformGuide("figma");
  assert.ok(g && g.steps.length >= 2 && g.links.some((l) => l.url.startsWith("https://")));
});

// ── figma_read ─────────────────────────────────────────────────────────

let pageId = "";

test("not connected error", async () => {
  const r = await buildRun("landing_page");
  // 还没建页面：先确认连接，没连就引导去连（不要求先建页面）
  const first = await r.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x?node-id=1-2` });
  assert.equal(first.json.error, "figma_not_connected", first.text);
  assert.equal(await countRows("landing_pages", {}), 0, "没连上时不建页面");
  const c = await r.call("module_create", { module: "landing_page", name: "Figma 还原" });
  assert.equal(c.isError, false, c.text);
  pageId = c.json.id;
  const f = await r.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x?node-id=1-2` });
  assert.equal(f.isError, true);
  assert.equal(f.json.error, "figma_not_connected");
  assert.match(f.json.connectUrl, /^#\/connections\/integrations\?id=/);
  assert.equal(f.json.canConnect, true);
  assert.ok(Array.isArray(f.json.steps) && f.json.steps.length >= 2);
  // 按内置模板建好了一个 Figma 集成，等人填令牌；再调一次不重复建
  const again = await r.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x?node-id=1-2` });
  assert.equal(again.json.error, "figma_not_connected");
  const figs = (await resources(owner, "integration")).filter((i) => isFigmaTemplate(i.data as never));
  assert.equal(figs.length, 1);
  assert.equal(f.json.integration.id, figs[0]!.id);
  assert.equal(seen.length, 0, "没连上时不出站");
});

test("exports images as image assets referenced by the page", async () => {
  const fig = (await resources(owner, "integration")).find((i) => isFigmaTemplate(i.data as never))!;
  await setCredential(owner, fig.id, "workspace", { apiKey: "figd_test" });
  const r = await buildRun("landing_page", { id: pageId, name: "Figma 还原" });
  const f = await r.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x?node-id=1-2` });
  assert.equal(f.isError, false, f.text);
  assert.ok(seen.every((s) => s.path.startsWith("/images/") || s.token === "figd_test"), "Figma 接口带 X-Figma-Token");
  assert.deepEqual(f.json.file, { key: KEY, name: "春キャンペーン" });
  assert.equal(f.json.frames.length, 1);
  const frame = f.json.frames[0];
  assert.deepEqual([frame.id, frame.name, frame.width, frame.height], ["1:2", "LP / PC", 1440, 2000]);
  assert.equal(frame.layout.layout.mode, "column");
  assert.equal(f.json.images.length, 2);
  // Figma 导出的图存成图片资产（服务端转 WebP），地址与页面无关
  for (const img of f.json.images) assert.match(img.url, /^\/api\/files\/artifact_[a-f0-9]{32}\/[a-f0-9]{64}\.webp$/);
  // 节点树里导出的节点直接带上图片地址
  const photo = frame.layout.children.find((k: { id: string }) => k.id === "1:5");
  assert.equal(photo.image, f.json.images.find((i: { nodeId: string }) => i.nodeId === "1:5").url);
  assert.equal(await countRows("module_media", { ownerAssetId: pageId }), 1, "同一张图只登记一次");
  const exportCall = seen.find((s) => s.path.startsWith(`/v1/images/${KEY}`))!;
  assert.match(decodeURIComponent(exportCall.path), /ids=1:5,1:6|ids=1:6,1:5/);
  // 图片地址能直接放进页面（module_edit 收）
  const read = await r.call("module_read", { id: pageId });
  const container = read.json.content.sections[0].children[0].id;
  const e = await r.call("module_edit", { id: pageId, baseRev: read.json.rev, label: "放首图", change: [{ op: "insert", parentId: container, index: 0, html: `<img data-pt-type="media" src="${photo.image}" alt="" class="w-full">` }] });
  assert.equal(e.isError, false, e.text);
});

test("figma_read：不给节点时列出页面与顶层 Frame；坏链接、令牌失效说清楚", async () => {
  const r = await buildRun("landing_page", { id: pageId, name: "Figma 还原" });
  const o = await r.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x` });
  assert.equal(o.isError, false, o.text);
  assert.deepEqual(
    o.json.pages.map((p: { name: string; frames: { id: string }[] }) => [p.name, p.frames.map((x) => x.id)]),
    [["Page 1", ["1:2", "2:1"]]],
  );
  assert.equal(o.json.frames.length, 0);
  // 还没有页面：概览照样能读；读节点（要导出图片）时说先建页面
  const bare = await buildRun("landing_page");
  const ov = await bare.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x` });
  assert.equal(ov.isError, false, ov.text);
  assert.equal(ov.json.pages.length, 1);
  assert.equal(ov.json.pageId, undefined);
  const nodes = await bare.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x?node-id=1-2` });
  assert.equal(nodes.isError, true);
  assert.match(nodes.text, /module_create/);
  const bad = await r.call("figma_read", { url: "https://example.com/x" });
  assert.equal(bad.json.error, "figma_bad_url");
  const fig = (await resources(owner, "integration")).find((i) => isFigmaTemplate(i.data as never))!;
  await setCredential(owner, fig.id, "workspace", { apiKey: "figd_expired" });
  try {
    const denied = await r.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x?node-id=1-2` });
    assert.equal(denied.json.error, "figma_forbidden");
  } finally {
    await setCredential(owner, fig.id, "workspace", { apiKey: "figd_test" });
  }
});

test("figma_read：超过一次导出上限的列进 exportLater（再读一次会导出），和导出失败分开", async () => {
  const r = await buildRun("landing_page", { id: pageId, name: "Figma 还原" });
  const f = await r.call("figma_read", { url: `https://www.figma.com/design/${KEY}/x?node-id=9-9` });
  assert.equal(f.isError, false, f.text);
  assert.equal(f.json.images.length, 40);
  assert.equal(f.json.exportLater.length, 5);
  assert.equal(f.json.exportFailed, undefined);
  assert.match(f.json.next, /exportLater/);
});

test("module_edit：一笔改动新带进来超过两层的容器嵌套被拒（STRUCTURE），页面不变", async () => {
  const r = await buildRun("landing_page", { id: pageId, name: "Figma 还原" });
  const read = await r.call("module_read", { id: pageId });
  const e = await r.call("module_edit", { id: pageId, baseRev: read.json.rev, label: "太深", change: [{ op: "insert", parentId: "root", index: 0, html: '<section><div><div><div><p data-pt-type="text">x</p></div></div></div></section>' }] });
  assert.equal(e.isError, true);
  assert.equal(e.json.rule, "STRUCTURE");
  const again = await r.call("module_read", { id: pageId });
  assert.equal(again.json.rev, read.json.rev);
});

test("容器深度只拦新带进来的过深容器：深页面里加叶子、在已有容器子元素旁加同级容器照样能改", async () => {
  const { blankV4Html } = await import("../shared/landing-pages/source.ts");
  // 存量 / Figma 还原出来的深页面：c3 已经是第 3 层容器，只装叶子；c2b 下面已有一个容器子元素 c3b
  const deep = checkedSource(
    blankV4Html("ja").replace(
      /<body data-pt-id="root">[\s\S]*<\/body>/,
      '<body data-pt-id="root"><section data-pt-id="s1"><div data-pt-id="c1"><div data-pt-id="c2"><div data-pt-id="c3"><p data-pt-type="text" data-pt-id="t1">x</p></div></div><div data-pt-id="c2b"><div data-pt-id="c3b"><p data-pt-type="text" data-pt-id="t2">y</p></div></div></div></section></body>',
    ),
  );
  const leaf = applyOps(deep, [{ op: "insert", parentId: "c3", index: 1, html: '<img data-pt-type="media" src="" data-pt-placeholder class="aspect-square w-full" alt="">' }]);
  assert.ok(leaf.ok, JSON.stringify(leaf));
  const text = applyOps(deep, [{ op: "set", id: "t1", text: "新しい文字" }]);
  assert.ok(text.ok, JSON.stringify(text));
  const nested = applyOps(deep, [{ op: "insert", parentId: "c2", index: 0, html: '<div><div><p data-pt-type="text">z</p></div></div>' }]);
  assert.equal(nested.ok, false);
  assert.equal((nested as { code: string }).code, "STRUCTURE");
  const underLeafOnly = applyOps(deep, [{ op: "insert", parentId: "c3", index: 0, html: '<div><p data-pt-type="text">z</p></div>' }]);
  assert.equal(underLeafOnly.ok, false, "只装叶子的容器下面不能再加一层容器");
  const sibling = applyOps(deep, [{ op: "insert", parentId: "c2b", index: 1, html: '<div><p data-pt-type="text">z</p></div>' }]);
  assert.ok(sibling.ok, `已有容器子元素时同级容器放行：${JSON.stringify(sibling)}`);
});

// ── lp_component_save ──────────────────────────────────────────────────

test("lp_component_save：存成组件资产，返回壳，壳能用 module_edit 插进页面；只在落地页搭建里有", async () => {
  const r = await buildRun("landing_page", { id: pageId, name: "Figma 还原" });
  const s = await r.call("lp_component_save", {
    name: "评价轮播",
    html: '<div class="reviews"><p class="t"></p></div>',
    css: ".reviews{padding:16px}",
    js: "document.querySelectorAll('.reviews').forEach(function(el){el.querySelector('.t').textContent=el.getAttribute('title')})",
    settings: [{ id: "title", type: "text", default: "お客様の声" }],
  });
  assert.equal(s.isError, false, s.text);
  assert.match(s.json.id, /^lp_component_/);
  assert.match(s.json.shell, new RegExp(`data-pt-component="lib" data-pt-component-id="${s.json.id}"`));
  const asset = await resource(owner, s.json.id);
  assert.equal(asset.kind, "lp_component");
  const read = await r.call("module_read", { id: pageId });
  const container = read.json.content.sections[0].children[0].id;
  const e = await r.call("module_edit", { id: pageId, baseRev: read.json.rev, label: "插入评价轮播", change: [{ op: "insert", parentId: container, index: 0, html: s.json.shell }] });
  assert.equal(e.isError, false, e.text);
  // 改：同一个 id 存新版本
  const s2 = await r.call("lp_component_save", { id: s.json.id, name: "评价轮播", html: '<div class="reviews"></div>' });
  assert.equal(s2.isError, false, s2.text);
  assert.equal(s2.json.id, s.json.id);
  // 带脚本的 html 被拒（工具结果里说清楚）
  const bad = await r.call("lp_component_save", { name: "坏的", html: '<div onclick="x()"></div>' });
  assert.equal(bad.isError, true);
  assert.equal(bad.json.error, "invalid_component");
  // 传别的资产（落地页）的 id：拒绝，那份资产不被改动
  const before = await r.call("module_read", { id: pageId });
  const pageAsset = await resource(owner, pageId);
  const wrong = await r.call("lp_component_save", { id: pageId, name: "改名", html: "<div></div>" });
  assert.equal(wrong.isError, true);
  const pageAfter = await resource(owner, pageId);
  assert.equal(pageAfter.name, pageAsset.name);
  assert.equal(pageAfter.kind, "landing_page");
  assert.equal((await r.call("module_read", { id: pageId })).json.rev, before.json.rev);
  const form = await buildRun("form");
  assert.ok(!form.tools.some((t) => t.name === "lp_component_save" || t.name === "figma_read"), "表单搭建里没有");
});

// ── 技能 ───────────────────────────────────────────────────────────────

test("lp-generation skill references v4-format", () => {
  const files = BUILTIN_SKILLS["lp-generation"]!;
  assert.ok(files["references/v4-format.md"], "生成的技能清单里有 v4 格式参考");
  assert.match(files["SKILL.md"]!, /references\/v4-format\.md/);
  assert.match(files["SKILL.md"]!, /^name: lp-generation$/m);
  for (const p of ["blocks/catalog.yaml", "quantity/rules.yaml", "narrative/seven-beat-arc.md", "reference/output-language-policy.md", "regions/jp.md", "industries/beauty.md", "manifest.yaml"]) assert.ok(files[p], p);
  assert.ok(!Object.keys(files).some((p) => p.startsWith("scripts/")), "维护脚本不进运行时技能");
  // 每个文件都在 manifest 里
  for (const p of Object.keys(files)) if (p !== "SKILL.md" && p !== "manifest.yaml") assert.ok(files["manifest.yaml"]!.includes(`path: ${p}`), `manifest 缺 ${p}`);
  // 语言政策跟用户的目标语言，不再锁日语
  assert.doesNotMatch(files["reference/output-language-policy.md"]!, /デフォルトは ja-JP/);
  // v4 格式参考里的例子都过得了平台的校验：骨架能建页，区块能 insert
  const v4 = files["references/v4-format.md"]!;
  const blocks = [...v4.matchAll(/```html\n([\s\S]*?)```/g)].map((m) => m[1]!.trim());
  const skeleton = blocks.find((b) => b.startsWith("<!DOCTYPE html>"));
  assert.ok(skeleton, "有完整骨架");
  const source = checkedSource(skeleton);
  const sections = blocks.filter((b) => b.startsWith("<section"));
  assert.ok(sections.length >= 2, "至少 2 个完整区块示例");
  for (const html of sections) {
    const r = applyOps(source, [{ op: "insert", parentId: "root", index: 0, html }]);
    assert.ok(r.ok, `示例区块没过校验：${JSON.stringify(r)}\n${html.slice(0, 200)}`);
    const doc = core.parse((r as { source: string }).source);
    const issues = core.validate(doc).issues.filter((i) => i.severity === "error" && i.rule !== "PLACEHOLDER_UNRESOLVED");
    assert.deepEqual(issues, [], html.slice(0, 120));
    for (const el of Array.from(doc.body.querySelectorAll("*"))) assert.ok(containerDepth(el) <= MAX_CONTAINER_DEPTH, `容器嵌太深：${el.outerHTML.slice(0, 80)}`);
  }
  // lp-figma 跟落地页搭建一起来
  const lp = BUILTIN_SKILLS["lp-figma"]!;
  assert.match(lp["SKILL.md"]!, /figma_read/);
  const names = builtinNamesFor(BM.withBuildFlags({} as never, "landing_page", "owner"), { sandbox: false, publish: false });
  assert.ok(names.includes("lp-generation") && names.includes("lp-figma"));
});
