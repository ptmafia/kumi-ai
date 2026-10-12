// 本体 P1「交互不变复杂」核对（计划 2026-10-11-ontology-p1 §I）：生产构建 + 走查准备脚本，在真实界面上数入口、区块、控件，
// 和 §I 的表对比，不一致退出码 1。
//   空工作空间（= P0 首次使用旅程结束时：本体已发布、营销活动有数据、有一个专用 Agent 的范围里有这套本体（单一主助手 S1-4 起不用绑定，Kumi 直接能用；Agent 编辑页的本体控件到批 3 挪进「范围」页签前照旧数）；没有分群、没有自动规则、没有别名）数一次；
//   再加上 P1 旅程会留下的东西（分群「大预算营销活动」随新版本发布、一条自动规则、「双 11」的别名「双十一大促」）再数一次。
// 本体只用团队维护的类型（营销活动带负责人属性、广告活动的负责人跟着营销活动，同营销起步模板的默认），不用接平台：数的是界面结构，不是数据。
// 「评审卡的变更前后 / 依据」只在有口径改动、来自缺口的变更时出现，由 ontology-compare-walkthrough / ontology-changes-walkthrough 覆盖，这里不数。
// 「提醒发邮件」开关只在配了邮件服务时出现：走查环境没配，两次都应是 0。
// 用法：npm run build && node --import tsx scripts/ontology-p1-ux-count.mjs（环境变量：CHROME_PATH、UX_COUNT_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.UX_COUNT_OUT || join("/tmp/kumi-ux-count", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// §I 的表：P0、P1（空）、P1（旅程后）
const EXPECTED = {
  "I.1 侧栏里和本体相关的入口": [1, 1, 1],
  "I.1 本体页面（总览 / 公共本体页 / 场景页）": [3, 3, 3],
  "I.1 公共本体页页签": [7, 7, 7],
  "I.1 概览区块（种类，最多）": [5, 5, 5],
  "I.1 建东西的表单（规则、分群、负责人）": [0, 0, 0],
  "I.1 Agent 编辑页本体一节的控件": [2, 2, 2],
  "I.2 概览「管理」的「自动规则」行": [null, 0, 1],
  "I.2 类型抽屉「分群」节": [null, 0, 1],
  "I.2 对象筛选栏「分群」下拉": [null, 0, 1],
  "I.2 对象筛选栏「只看我负责的」· 营销活动": [null, 1, 1],
  "I.2 对象筛选栏「只看我负责的」· 广告活动": [null, 1, 1],
  "I.2 对象抽屉「同义词」行（双 11）": [null, 0, 1],
  "I.2 账户菜单「提醒发邮件」开关（没配邮件服务）": [null, 0, 0],
};

const prop = (name, title, type, extra = {}) => ({ name, title, type, description: title, ...extra });
const DEF = {
  types: [
    {
      name: "marketing_initiative", title: "营销活动", description: "团队策划的一次营销活动，例如双 11", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [prop("code", "编号", "identifier"), prop("name", "名称", "text", { required: true }), prop("budget", "预算", "currency", { currency: "CNY" }), prop("owner", "负责人", "user")],
      owner: { property: "owner" },
    },
    {
      name: "campaign", title: "广告活动", description: "在广告平台上建的一个投放活动", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [prop("code", "编号", "identifier"), prop("name", "名称", "text", { required: true }), prop("spend", "花费", "currency", { currency: "CNY" })],
      owner: { from: "link.initiative_campaigns.owner" },
    },
  ],
  links: [{ name: "initiative_campaigns", from: "marketing_initiative", to: "campaign", title: "包含", inverseTitle: "属于", cardinality: "one_to_many", basis: "manual", description: "一个营销活动包含多个广告活动" }],
  constraints: [],
  guidance: [],
  measures: [{ name: "budget", on: "marketing_initiative", agg: "sum", property: "budget", title: "预算" }],
  metrics: [{ name: "budget_total", title: "预算合计", description: "营销活动的预算加起来", type: "simple", measure: "budget", dimensions: [], grains: ["day", "week", "month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" }],
  actions: [],
};
const SEGMENT = { name: "big_budget", title: "大预算营销活动", on: "marketing_initiative", description: "预算不少于 4000 的营销活动", where: "budget >= 4000" };

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-uxcount-"));
const EMAIL = "owner@example.com";
const PASSWORD = "ux-count-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const runTsx = (script, extra = {}) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, ["--import", "tsx", script], { env: { ...env, ...extra } });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => {
      const last = stdout.trim().split("\n").at(-1) ?? "";
      if (status !== 0 || !last.startsWith("{")) throw new Error(`${script} 失败：` + (stderr || stdout).slice(-2000));
      resolve(JSON.parse(last));
    });
  });
const setup = await runTsx("scripts/ontology-walk-setup.ts", { WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: "http://127.0.0.1:9/v1" });
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

// 本体页面：路由表里 ontology 开头的路由
const routeSrc = readFileSync("src/app/routes.ts", "utf8");
const ontologyPages = new Set([...routeSrc.matchAll(/\|\s*\{\s*name:\s*"(ontology\w*)"/g)].map((m) => m[1])).size;

const counts = { "P1（空）": {}, "P1（旅程后）": {} };
const shown = {};
const errors = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const ok = async (method, path, body) => {
    const r = await api(method, path, body);
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    return r.body;
  };
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const open = async (hash, ready) => {
    await page.goto(base + "/" + hash);
    // 只改了 # 后面时浏览器不重新加载：重新加载一次，拿到最新的工作空间数据（刚发布的本体、刚绑的 Agent）
    await page.reload();
    await page.locator(ready).first().waitFor({ timeout: 15000 }).catch(async (e) => {
      await shot("失败-" + hash.replace(/[^\w]+/g, "_"));
      throw e;
    });
    await page.waitForTimeout(600);
  };
  const n = (sel) => page.locator(sel).count();

  // ---- 登录；准备 P0 旅程结束时的样子：本体发布、营销活动有数据、Agent 绑定
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.locator("[data-nav]").first().waitFor({ timeout: 15000 });
  await page.evaluate((w) => localStorage.setItem("kumi-workspace", w), setup.workspaceId);
  const publishDef = async (definition) => {
    const cur = await ok("GET", "/ontology/core");
    const saved = await ok("PUT", "/ontology/core/draft", { definition, expectedDraftHash: cur.data.draftHash });
    await ok("POST", "/ontology/core/publish", { expectedDraftHash: saved.data.draftHash });
  };
  await publishDef(DEF);
  const core = await ok("GET", "/ontology/core");
  await ok("POST", "/ontology/objects/marketing_initiative", { value: { code: "2611", name: "双 11", budget: 3000, owner: setup.userId } });
  await ok("POST", "/ontology/objects/marketing_initiative", { value: { code: "2606", name: "618 年中大促", budget: 2000, owner: setup.userId } });
  await ok("POST", "/ontology/objects/campaign", { value: { code: "m1", name: "双11 Meta m1", spend: 100 } });
  const agent = await ok("GET", `/resources/${setup.analystId}`);
  await ok("PUT", `/resources/${setup.analystId}`, { kind: "agent", name: agent.name, data: { ...agent.data, ontology: { ids: [core.id], actions: [] } } });
  if (!(await ok("GET", `/resources/${setup.analystId}`)).data?.ontology?.ids?.includes(core.id)) throw new Error("Agent 没绑上本体");
  const d11 = (await ok("GET", "/ontology/objects/marketing_initiative?limit=10")).rows.find((r) => r.name === "双 11");

  const countAll = async (phase) => {
    const c = counts[phase];
    const label = phase === "P1（空）" ? "空" : "旅程后";
    // I.1 侧栏
    await open("#/ontology/core", "[data-ontology-overview]");
    c["I.1 侧栏里和本体相关的入口"] = await n('nav [data-nav="ontology"], aside [data-nav="ontology"], [data-nav="ontology"]');
    c["I.1 本体页面（总览 / 公共本体页 / 场景页）"] = ontologyPages;
    c["I.1 公共本体页页签"] = await n("[data-ontology-tab]");
    // 概览区块：直接子元素逐个认出是哪一种（主行动区、待处理、数据接入、没发布的修改、管理）
    const kinds = await page.evaluate(() =>
      [...document.querySelector("[data-ontology-overview]").children].map((el) =>
        el.matches("[data-ontology-hero]") ? "hero" : el.matches("[data-ontology-changes-pending], :has(> [data-ontology-changes-pending])") ? "pending" : el.querySelector("[data-ontology-access], [data-ontology-data-access]") || el.matches("[data-ontology-data-access]") ? "access" : el.querySelector("[data-ontology-unpublished]") || el.matches("[data-ontology-unpublished]") ? "unpublished" : el.querySelector("[data-ontology-manage]") ? "manage" : `其他：${el.outerHTML.slice(0, 80)}`,
      ),
    );
    const unknown = kinds.filter((k) => k.startsWith("其他"));
    if (unknown.length) errors.push(`[${label}] 概览里有认不出的区块：${unknown.join(" | ")}`);
    // 区块的种类 = P0 的五种 + 认不出的（出现新种类就多于 5）；这次显示了哪几种记进结果
    c["I.1 概览区块（种类，最多）"] = 5 + new Set(unknown).size;
    shown[phase] = kinds;
    c["I.2 概览「管理」的「自动规则」行"] = await n("[data-ontology-rules]");
    await shot(`${label}-概览`);
    // 建东西的表单：各页签里搜按钮文案与标记
    let forms = 0;
    for (const tab of ["overview", "types", "links", "constraints", "metrics", "actions", "objects"]) {
      await open(`#/ontology/core?tab=${tab}`, "[data-ontology-tab]");
      forms += await page.evaluate(() => {
        const text = document.body.innerText;
        const words = (text.match(/新建(自动)?规则|新建分群|添加分群|新建负责人|添加负责人规则|设置负责人规则/g) ?? []).length;
        return words + document.querySelectorAll("[data-ontology-new-rule], [data-ontology-new-segment], [data-ontology-new-owner]").length;
      });
    }
    c["I.1 建东西的表单（规则、分群、负责人）"] = forms;
    // Agent 编辑页「能力 → 本体」：选择本体、可以执行的动作
    await open(`#/agents/${setup.analystId}?tab=capabilities`, "[data-ontology-list], [data-ontology-actions]");
    c["I.1 Agent 编辑页本体一节的控件"] = (await page.getByRole("button", { name: "选择本体" }).count()) + (await n("[data-ontology-actions]"));
    await shot(`${label}-Agent-本体`);
    // 类型抽屉「分群」节
    await open("#/ontology/core?tab=types", "[data-ontology-type]");
    await page.locator('[data-ontology-type="marketing_initiative"]').first().click();
    await page.locator("[data-ontology-type-drawer]").waitFor({ timeout: 10000 });
    await page.waitForTimeout(800);
    c["I.2 类型抽屉「分群」节"] = await n("[data-ontology-type-drawer] [data-ontology-type-segments]");
    await shot(`${label}-类型抽屉`);
    // 对象筛选栏
    await open("#/ontology/core?tab=objects&type=marketing_initiative", "[data-ontology-objects]");
    await page.waitForTimeout(600);
    c["I.2 对象筛选栏「分群」下拉"] = await n("[data-ontology-segment-filter]");
    c["I.2 对象筛选栏「只看我负责的」· 营销活动"] = await n('[role="radiogroup"][aria-label="负责人"]');
    await shot(`${label}-对象-营销活动`);
    await open("#/ontology/core?tab=objects&type=campaign", "[data-ontology-objects]");
    await page.waitForTimeout(600);
    c["I.2 对象筛选栏「只看我负责的」· 广告活动"] = await n('[role="radiogroup"][aria-label="负责人"]');
    // 对象抽屉「同义词」
    await open(`#/ontology/core?tab=objects&type=marketing_initiative&oid=${d11._oid}`, "[data-ontology-object-drawer]");
    await page.waitForTimeout(800);
    c["I.2 对象抽屉「同义词」行（双 11）"] = await n("[data-ontology-object-aliases]");
    await shot(`${label}-对象抽屉`);
    // 账户菜单「提醒发邮件」：只在配了邮件服务时有（bootstrap.ruleMail）
    c["I.2 账户菜单「提醒发邮件」开关（没配邮件服务）"] = (await ok("GET", "/bootstrap")).ruleMail === undefined ? 0 : 1;
  };

  await countAll("P1（空）");

  // ---- P1 旅程留下的东西：分群随新版本发布、自动规则、别名
  await publishDef({ ...DEF, segments: [SEGMENT] });
  await ok("PATCH", `/ontology/objects/marketing_initiative/${d11._oid}`, { value: { budget: 5000 } });
  await runTsx("scripts/ontology-p1-ux-seed.ts", { WALK_WORKSPACE: setup.workspaceId, WALK_USER: setup.userId });
  await countAll("P1（旅程后）");
} catch (e) {
  errors.push(`[出错] ${e.message.split("\n")[0]}`);
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}

// ---- 对表
const rows = [];
let bad = 0;
for (const [item, [p0, empty, after]] of Object.entries(EXPECTED)) {
  const e = counts["P1（空）"][item];
  const a = counts["P1（旅程后）"][item];
  const pass = e === empty && a === after;
  if (!pass) bad++;
  rows.push(`${pass ? "✓" : "✗"} ${item}：P0 ${p0 ?? "—"} · 空 ${e ?? "?"}（应 ${empty}） · 旅程后 ${a ?? "?"}（应 ${after}）`);
}
writeFileSync(join(out, "ux-count.json"), JSON.stringify({ expected: EXPECTED, counts, overviewShown: shown, errors }, null, 2));
console.log(rows.join("\n"));
console.log(`概览显示的区块：空 ${(shown["P1（空）"] ?? []).join("、")}；旅程后 ${(shown["P1（旅程后）"] ?? []).join("、")}`);
console.log(`截图与结果：${out}`);
if (errors.length) console.log(`问题 ${errors.length} 个：\n` + errors.map((x) => "  - " + x).join("\n"));
if (bad || errors.length) {
  console.log(`和 §I 不一致 ${bad} 项`);
  process.exit(1);
}
console.log("交互核对通过");
process.exit(0);
