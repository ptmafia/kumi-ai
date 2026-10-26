// 大屏版式走查（docs/ARCHITECTURE.md「前端版式」、docs/design-system.md「页面内容列」）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 门槛种子（DTC 公共本体、场景、资产、成员）+ 发布好的应用 + 自动化 + 脚本模型。
// 每个路由在若干宽度下截图（默认 1440 / 1920 / 2560 / 3440 / 390，高 1000），并量页头与正文的几何：
//   - 页头（PageHeader 的大标题 + 工具条、StickyPageBar、固定页头 page-bar）内容区的左右边，正文（页头后面的块）的左右边；
//   - 内容列相对主区域是否居中；页头的操作按钮右边是否和正文右边对齐。
// 有数据的工作空间（林夏的门槛空间）与一个刚建的空工作空间（空状态）各走一遍。
// 用法：npm run build && node --import tsx scripts/wide-layout-walkthrough.mjs
// 环境变量：WIDE_OUT（默认 ~/Downloads/kumi-research/wide-shots/<WIDE_LABEL>）、WIDE_LABEL（默认 run）、WIDE_WIDTHS（逗号分隔）、WIDE_ONLY（只跑名字含这个词的页面）、CHROME_PATH
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先 npm run build`);
const LABEL = process.env.WIDE_LABEL || "run";
const out = process.env.WIDE_OUT || join(homedir(), "Downloads/kumi-research/wide-shots", LABEL);
mkdirSync(out, { recursive: true });
const WIDTHS = (process.env.WIDE_WIDTHS || "1440,1920,2560,3440,390").split(",").map(Number);
const ONLY = process.env.WIDE_ONLY || "";
const HEIGHT = 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[wide] ${s}\n`);
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const runChild = (args, env) =>
  new Promise((res) => {
    const c = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => res({ status, stdout, stderr }));
  });
const lastJson = (r, what) => {
  const last = (r.stdout || "").trim().split("\n").at(-1) ?? "";
  if (r.status !== 0 || !last.startsWith("{")) throw new Error(`${what}失败：` + (r.stderr || r.stdout).slice(-2000));
  return JSON.parse(last);
};

// ---- 环境：脚本模型、门槛假平台、假 Cloudflare（发布应用用）
const model = await startScriptedModel();
const platforms = await startGateFakePlatforms();
const CF = { token: "cf-wide-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-wide" };
const fakeCf = await startFakeCloudflare(CF);
const cfEnv = { CF_API_BASE: fakeCf.base, CF_ACCOUNT_ID: CF.accountId, CF_API_TOKEN: CF.token, CF_PUBLISH_NAMESPACE: CF.namespace, CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/", CF_DISPATCH_SECRET: "wide-walk-secret" };
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "wide-walk-pass-1";
const dataDir = mkdtempSync(join(tmpdir(), "kumi-wide-data-"));
const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false", ...cfEnv });
const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "门槛准备（gate-walk-setup）");
lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: platforms.url }), "门槛种子数据（gate/seed）");
const appSetup = lastJson(await runChild(["--import", "tsx", "scripts/app-settings-walk-setup.ts"], { ...baseEnv, WALK_WORKSPACE: prep.workspaceId, WALK_OWNER: prep.userId, WALK_MEMBER_PASSWORD: "wide-member-pass-1" }), "应用准备");
const autoSetup = lastJson(await runChild(["--import", "tsx", "scripts/wide-layout-walk-setup.ts"], { ...baseEnv, WALK_WORKSPACE: prep.workspaceId, WALK_OWNER: prep.userId }), "自动化准备");
log(`数据就绪：${dataDir}`);

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", PLATFORM_ADMIN_USER_IDS: prep.userId, ...cfEnv });
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-40000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-40000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务 ${base}`);

const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const apiIn = (ws) => async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
};
const api = apiIn(prep.workspaceId);
const waitRun = async (runId) => {
  for (let i = 0; i < 300; i++) {
    const r = await api("GET", `/runs/${runId}`).catch(() => null);
    if (r && r.status !== "running" && r.status !== "queued") return r;
    await sleep(200);
  }
  return null;
};
const runIn = async (sid, input) => waitRun((await api("POST", `/sessions/${sid}/runs`, { input })).runId);

// ---- 脚本模型：会话里一段带表格的回答；评审卡片与发起评审
const REPORT = "**结论**：上周整体 ROAS（平台口径）1.62，比前一周低 0.21；Meta 花费占 68%，拉低了整体。\n\n| 渠道 | 花费 | ROAS（平台口径） |\n| --- | --- | --- |\n| Meta | ¥28,400 | 1.31 |\n| Google Ads | ¥13,200 | 2.29 |\n\n**下周建议**：Meta 预算下调 15%，转给「搜索 · 品牌词」。";
const REVIEW_CARD = {
  type: "compare",
  title: "双十一主标题 · 三版",
  data: { items: [{ id: "v1", title: "版本 1 · 主打折扣", body: "全场满 300 减 80，新客首单再减 50。" }, { id: "v2", title: "版本 2 · 主打品质", body: "官方旗舰店正品保障，七天无理由退换。" }, { id: "v3", title: "版本 3 · 紧迫感", body: "最后 72 小时！错过再等一年。" }], select: "single", score: "stars" },
  actions: [{ id: "rv", label: "请同事评审", kind: "review" }],
};
const pick = (suffix) => (tools) => tools.find((t) => t.endsWith(suffix)) ?? suffix;
model.setScript("kumi-walk", (i) => {
  if (/标题|title/i.test(i.system.slice(0, 200)) && !i.tools.length) return { text: "会话" };
  const n = i.toolResults.length;
  if (i.lastUser.includes("[评审卡片]")) return n === 0 ? { calls: [{ id: "call_rv", name: pick("show_card"), args: REVIEW_CARD }] } : { text: "三版标题如上。" };
  if (i.lastUser.includes("[发起评审]")) return n === 0 ? { calls: [{ id: "call_sr", name: pick("start_review"), args: { stepId: "call_rv", reviewerIds: [appSetup.members[0].email], instructions: "重点看有没有绝对化用语" } }] } : { text: "评审已发出。" };
  return { text: REPORT };
});

// ---- 准备：会话、评估、评审、空工作空间
const boot = await api("GET", "/bootstrap");
const session = await api("POST", "/sessions", {});
await runIn(session.id, "上周投放怎么样？");
await runIn(session.id, "按渠道再拆一下");
let reviewId = null;
try {
  const rs = await api("POST", "/sessions", {});
  const r1 = await runIn(rs.id, "[评审卡片] 双十一主标题给三版");
  const r2 = await runIn(rs.id, "[发起评审] 请张伟评审");
  if (r2?.status === "awaiting_approval" && r2.actions?.[0]?.id) {
    await api("POST", `/actions/${r2.actions[0].id}/decision`, { approved: true });
    await waitRun(r2.id);
  }
  log(`评审运行：${r1?.status} ${r2?.status} ${r2?.error ?? ""}`);
  reviewId = (await api("GET", `/sessions/${rs.id}/reviews`)).reviews?.[0]?.id ?? null;
} catch (e) {
  log(`评审没建成：${e.message}`);
}
const cases = Array.from({ length: 12 }, (_, i) => ({ input: `走查用例 ${i + 1}：上周哪个渠道的转化率最高？`, expectedOutput: "按渠道列出转化率并指出最高的一个。" }));
const evalSet = await api("POST", "/evals/sets", { name: "投放问答 · 基准", cases });
let evalRunId = null;
try {
  const kumiId = boot.assistant?.agentId;
  const r = await api("POST", "/evals/runs", { kind: "dataset", agentId: kumiId, setId: evalSet.id });
  evalRunId = r.id ?? r.run?.id ?? null;
  for (let i = 0; i < 150 && evalRunId; i++) {
    const s = await api("GET", `/evals/runs/${evalRunId}`).catch(() => null);
    if (s && (s.status ?? s.run?.status) !== "running") break;
    await sleep(400);
  }
} catch (e) {
  log(`评估任务没建成：${e.message}`);
}
if (autoSetup.automations[0]) await api("POST", `/automations/${autoSetup.automations[0]}/run`, {}).catch((e) => log(`立刻运行失败：${e.message}`));
const ontologies = await api("GET", "/ontology");
const scene = (ontologies.scenarios ?? []).find((o) => o.slug === "double11" || o.name === "双 11 投放") ?? ontologies.scenarios?.[0];
const assetsList = await api("GET", "/assets?kind=" + encodeURIComponent("page,file,table,app,folder,message,ui_config,template,artifact"));
const items = assetsList.items ?? assetsList.assets ?? [];
const byName = (name) => items.find((a) => a.name === name)?.id;
const pageAsset = byName("双11复盘");
const tableAsset = byName("10 月投放表");
const fileAsset = byName("会员名单.csv");
const emptyWs = await api("POST", "/workspaces", { name: "空工作空间" });
const agents = boot.resources.filter((r) => r.kind === "agent" && r.id !== boot.assistant?.agentId);
log(`会话 ${session.id} 评审 ${reviewId} 评估集 ${evalSet.id} 任务 ${evalRunId} 场景 ${scene?.id} 页面 ${pageAsset} 表 ${tableAsset} 文件 ${fileAsset} 空间 ${emptyWs.id ?? emptyWs.workspace?.id}`);

// ---- 页面清单：[名字, hash, 工作空间（data / empty）]
const W = "data";
const E = "empty";
const PAGES = [
  ["首页", "#/", W],
  ["会话", `#/c/${session.id}`, W],
  ["全部会话", "#/sessions", W],
  ["全部会话-空", "#/sessions", E],
  ["本体总览", "#/ontology", W],
  ["本体总览-空", "#/ontology", E],
  ["公共本体-概览", "#/ontology/core", W],
  ["公共本体-类型", "#/ontology/core?tab=types", W],
  ["公共本体-关系图", "#/ontology/core?tab=links", W],
  ["公共本体-对象", "#/ontology/core?tab=objects", W],
  ["公共本体-指标", "#/ontology/core?tab=metrics", W],
  ...(scene ? [["场景本体", `#/ontology/${scene.id}`, W]] : []),
  ["资产库", "#/assets", W],
  ["资产库-空", "#/assets", E],
  ...(pageAsset ? [["资产-页面", `#/assets/${pageAsset}`, W]] : []),
  ...(tableAsset ? [["资产-数据表", `#/assets/${tableAsset}`, W]] : []),
  ...(fileAsset ? [["资产-文件", `#/assets/${fileAsset}`, W]] : []),
  ...(autoSetup.message ? [["资产-存下的回复", `#/assets/${autoSetup.message}`, W]] : []),
  ["自动化", "#/automations", W],
  ["自动化-空", "#/automations", E],
  ...(autoSetup.automations[0] ? [["自动化详情", `#/automations/${autoSetup.automations[0]}`, W]] : []),
  ["连接-集成", "#/connections/integrations", W],
  ["连接-集成-空", "#/connections/integrations", E],
  ["连接-技能", "#/connections/skills", W],
  ["连接-MCP", "#/connections/mcp", W],
  ["连接-Agent", "#/connections/agents", W],
  ...(agents[0] ? [["Agent编辑", `#/agents/${agents[0].id}`, W]] : []),
  ["应用-发现", "#/apps", W],
  ["应用-我的", "#/apps/mine", W],
  ["应用-我的-空", "#/apps/mine", E],
  ["应用", `#/apps/${appSetup.ref}`, W],
  ["应用设置", `#/apps/${appSetup.ref}/settings`, W],
  ["评估集", `#/evals/sets/${evalSet.id}`, W],
  ...(evalRunId ? [["评估任务", `#/evals/runs/${evalRunId}`, W]] : []),
  ...(reviewId ? [["评审单", `#/reviews/${reviewId}`, W]] : []),
  ["设置-Kumi助手", "#/settings/assistant", W],
  ["设置-质量", "#/settings/assistant/quality", W],
  ["设置-模型连接", "#/settings/models", W],
  ["设置-成员", "#/settings/members", W],
  ["设置-套餐", "#/settings/billing", W],
  ["设置-用量", "#/settings/usage", W],
  ["设置-APIKey", "#/settings/api-keys", W],
  ["设置-APIKey-空", "#/settings/api-keys", E],
  ["设置-外部应用", "#/settings/connected-apps", W],
  ["设置-应用发布", "#/settings/publish", W],
  ["设置-分享", "#/settings/sharing", W],
  ["设置-审计", "#/settings/audit", W],
  ["设置-数据", "#/settings/data", W],
  ["设置-个性化", "#/settings/personalization", W],
  ["商店管理", "#/store", W],
  ["订阅", "#/subscriptions", W],
  ["回答质量", "#/quality", W],
].filter(([name]) => !ONLY || ONLY.split("|").some((o) => name.includes(o)));

/** 页面里量几何：页头内容区与正文的左右边、内容列相对主区域的偏移 */
function measure() {
  const main = document.querySelector("#kumi-main");
  if (!main) return { note: "没有 main" };
  const m = main.getBoundingClientRect();
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && s.position !== "absolute" && s.position !== "fixed";
  };
  const head = document.querySelector('[data-slot="page-title"]') || document.querySelector('[data-slot="page-toolbar"]') || document.querySelector('[data-slot="page-bar"]');
  if (!head) return { note: "没有页头", main: [Math.round(m.left), Math.round(m.right)] };
  const inner = (e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return [r.left + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth), r.right - parseFloat(s.paddingRight) - parseFloat(s.borderRightWidth)];
  };
  const [hl, hr] = inner(head);
  const bar = document.querySelector('[data-slot="page-toolbar"]') || head;
  const btns = [...bar.querySelectorAll("button, a, input")].filter(visible).map((b) => b.getBoundingClientRect().right);
  const tb = document.querySelector('[data-slot="page-title"] button');
  const actionsR = Math.max(...btns, ...(tb ? [tb.getBoundingClientRect().right] : []), -1);
  // 正文：页头（大标题区、工具条、吸顶条）后面的兄弟块；固定页头时是后面滚动区里的内容
  const host = (document.querySelector('[data-slot="page-toolbar"]') || head).parentElement;
  let blocks = [...host.children].filter((c) => !c.matches('[data-slot="page-title"], [data-slot="page-toolbar"], [data-slot="page-bar"], [role="dialog"]') && visible(c));
  // 只有一个包住正文的块（页签内容、滚动区）：往里拿一层，量的是正文块自己的边
  const flatten = (list) => list.flatMap((c) => (getComputedStyle(c).overflowY === "auto" || c.getAttribute("role") === "tabpanel" || c.dataset.slot === "tabs-content" ? [...c.children].filter(visible) : [c]));
  blocks = flatten(flatten(blocks));
  // 有边框或底色的块量外框（卡片、表格），只是排版用的块量内容区（去掉内边距）
  const edges = (b) => {
    const s = getComputedStyle(b);
    const boxed = parseFloat(s.borderLeftWidth) > 0 || (s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent");
    if (boxed) {
      const r = b.getBoundingClientRect();
      return [r.left, r.right];
    }
    return inner(b);
  };
  const ls = blocks.map((b) => edges(b)[0]);
  const rs = blocks.map((b) => edges(b)[1]);
  const bl = ls.length ? Math.min(...ls) : null;
  const br = rs.length ? Math.max(...rs) : null;
  const round = (v) => (v === null ? null : Math.round(v));
  return {
    main: [round(m.left), round(m.right)],
    head: [round(hl), round(hr)],
    actionsR: actionsR > 0 ? round(actionsR) : null,
    body: [round(bl), round(br)],
    /** 页头内容区中线相对主区域中线的偏移：0 = 居中 */
    headCenter: round((hl + hr) / 2 - (m.left + m.right) / 2),
    leftGap: bl === null ? null : round(bl - hl),
    rightGap: br === null ? null : round(hr - br),
    actionsGap: actionsR > 0 && br !== null ? round(actionsR - br) : null,
  };
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const contexts = {};
const pageFor = async (which) => {
  if (contexts[which]) return contexts[which];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: HEIGHT }, locale: "zh-CN", deviceScaleFactor: 1 });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  const ws = which === E ? emptyWs.id ?? emptyWs.workspace?.id : prep.workspaceId;
  await ctx.addInitScript(([w]) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", "zh");
  }, [ws]);
  const page = await ctx.newPage();
  // 资产预览在无 allow-same-origin 的沙箱 iframe 里，里面的页面读 localStorage 会报 SecurityError：那是被预览的内容，不算 Kumi 的错
  page.on("pageerror", (e) => !/sandboxed|Access is denied for this document/.test(String(e)) && errors.push(`页面错误：${String(e).slice(0, 200)}`));
  contexts[which] = page;
  return page;
};
const errors = [];
const report = [];
try {
  for (const [name, hash, which] of PAGES) {
    const page = await pageFor(which);
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: HEIGHT });
      await page.goto(base + "/" + hash);
      await page.reload();
      await page.waitForTimeout(1600);
      const m = await page.evaluate(measure).catch((e) => ({ note: String(e) }));
      const file = join(out, `${name}-${w}.png`);
      await page.screenshot({ path: file });
      report.push({ name, w, ...m });
      log(`${name} ${w}: ${JSON.stringify(m)}`);
    }
  }
} catch (e) {
  errors.push(String(e.stack || e));
} finally {
  await browser.close();
  server.kill();
  model.close?.();
  platforms.close?.();
  fakeCf.close?.();
  rmSync(dataDir, { recursive: true, force: true });
}
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 1));
log(`截图与报告：${out}`);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
process.exit(0);
