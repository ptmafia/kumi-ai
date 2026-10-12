// 计费「交互不变复杂」核对（计划 docs/superpowers/plans/2026-10-11-billing.md §I）：在 main（计费前）与本分支（计费后）各数一次，
// 和 §I 的表对比，任何一项超出就退出码 1。
//   静态（两边同一个解析器读源码）：工作空间设置分区（所有者 / 成员）、平台管理分区、对话框组件的种类（含 DialogContent 的组件文件）、
//     侧栏文件有没有改动；
//   界面（本分支的生产构建，scripts/billing-walk-server.ts 起服务，新工作空间是专业版试用）：侧栏入口数（data-nav）、
//     各功能页与设置分区里的「升级 / Upgrade / アップグレード」按钮（只允许在「套餐与账单」、升级对话框、积分用完的提示条里）、
//     「套餐与账单」的区块数（data-billing-section）。main 没有计费，侧栏入口按「侧栏文件与 main 相同」认定为同一个数。
// 另外列出两处后加的东西，核对有没有让入口数超出：B12 的「允许执行」前的 402 检查（不加按钮，402 时弹同一个升级对话框）；
//   B7 在「套餐与账单 → 积分」里加的「查看用量」（区块里多一个跳到已有分区的按钮，不是新入口）。
// 用法：npm run build && node --import tsx scripts/billing-ux-count.mjs（环境变量：CHROME_PATH、BASE_REF（默认 main））
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE_REF = process.env.BASE_REF || "main";
if (!existsSync("dist/client/index.html")) throw new Error("先运行 npm run build");

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
/** ref = null 读工作区，否则读那个提交里的文件 */
const read = (ref, path) => (ref ? git("show", `${ref}:${path}`) : execFileSync("cat", [path], { encoding: "utf8" }));
const files = (ref) => (ref ? git("ls-tree", "-r", "--name-only", ref, "src") : git("ls-files", "src")).split("\n").filter((f) => /\.tsx$/.test(f));

function staticCounts(ref) {
  const routes = read(ref, "src/app/routes.ts");
  const nav = read(ref, "src/features/settings/nav.ts");
  const tabs = JSON.parse(/export const SETTINGS_TABS = (\[[^\]]*\])/.exec(routes)[1]);
  const nonOwner = JSON.parse(/return isOwner\(role\) \? \[\.\.\.SETTINGS_TABS\] : (\[[^\]]*\])/.exec(nav)[1]);
  const platform = JSON.parse(/title: PLATFORM_SECTION, items: (\[[^\]]*\])/.exec(nav)[1]);
  // 对话框组件：自己渲染 DialogContent 的组件文件（ConfirmDialog 外观的不算新种类）
  const dialogs = files(ref).filter((f) => !/components\/ui\//.test(f) && /<DialogContent\b/.test(read(ref, f)));
  return { owner: tabs.length, member: nonOwner.length, platform: platform.length, dialogs };
}

const before = staticCounts(BASE_REF);
const after = staticCounts(null);
const sidebarSame = ["src/app/Sidebar.tsx", "src/app/SidebarRail.tsx", "src/app/Shell.tsx"].every((f) => {
  try {
    git("diff", "--quiet", BASE_REF, "--", f);
    return true;
  } catch {
    return false;
  }
});
const newDialogs = after.dialogs.filter((f) => !before.dialogs.includes(f));
// 侧栏入口的新基线（2026-10-12，单一主助手计划 S1-6）：侧栏「团队」从 5 个入口（Agent、连接与能力、本体、资产库、评估）改为 4 个
// （本体、资产库、连接与能力、评估），Agent 列表并进「连接与能力 → Agent」页签（设计 §4.5）。侧栏文件因此和 main 不同，
// 「侧栏文件与 main 相同」不再成立；本分支改为对比这条新基线：入口（data-nav）不能多于 4 个。合进 main 之后两边相同，回到原来的认定。
const SIDEBAR_BASELINE = { entries: 4, date: "2026-10-12" };

// ---------------------------------------------------------------- 界面（本分支）
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--import", "tsx", "scripts/billing-walk-server.ts", "--production"], {
  env: walkthroughEnv({
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-billux-")),
    COOKIE_SECURE: "false",
    KUMI_PUBLIC_TUNNEL: "0",
    KUMI_PUBLIC_URL: base,
    KUMI_CLIENT_DIR: resolve("dist/client"),
    KUMI_BILLING_DEFAULT_PLAN: "trial",
    WALK_UPSTREAM_BASE: "http://127.0.0.1:9/v1",
    WALK_CTL_PORT: String(await freePort()),
  }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 600 && !logs.includes("Kumi 已就绪"); i++) await new Promise((r) => setTimeout(r, 100));

const ui = { sidebar: 0, billingSections: 0, upgradeButtons: [], visited: [] };
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" })).newPage();
  await page.goto(base);
  await page.locator('input[type="email"]').waitFor({ timeout: 15000 });
  await page.locator("input").first().fill("林晓");
  await page.locator('input[type="email"]').fill("lin@acme-dtc.example");
  await page.locator('input[type="password"]').fill("ux-count-pass-1");
  await page.locator('button[type="submit"]').click();
  await page.locator("textarea[data-composer]").waitFor({ timeout: 20000 });
  ui.sidebar = await page.locator("[data-nav]").count();
  const routes = ["/", "/connections/agents", "/connections", "/ontology", "/library", "/evals", "/apps", "/apps/mine", ...after.owner ? read(null, "src/app/routes.ts").match(/SETTINGS_TABS = \[([^\]]*)\]/)[1].split(",").map((x) => `/settings/${x.trim().replace(/"/g, "")}`) : []];
  for (const r of routes) {
    await page.goto(base + "/#" + r);
    await page.waitForTimeout(1200);
    ui.visited.push(r);
    const found = await page.evaluate(() =>
      [...document.querySelectorAll("button, a, [role=button], [role=menuitem]")]
        .filter((e) => e.getClientRects().length && /^(升级|Upgrade|アップグレード)/.test((e.textContent || "").trim()))
        .filter((e) => !e.closest("[data-billing-section], [data-upgrade-dialog], [data-credits-bar]"))
        .map((e) => (e.textContent || "").trim().slice(0, 30)),
    );
    for (const f of found) ui.upgradeButtons.push(`${r}：${f}`);
    if (r === "/settings/billing") {
      await page.locator("[data-billing-section]").first().waitFor({ timeout: 10000 });
      ui.billingSections = await page.locator("[data-billing-section]").count();
      ui.creditsActions = await page.locator('[data-billing-section="credits"] button').allInnerTexts();
    }
  }
} finally {
  await browser.close();
  server.kill();
}

// ---------------------------------------------------------------- 对表
const rows = [
  ["侧栏入口", sidebarSame ? ui.sidebar : `${SIDEBAR_BASELINE.entries}（${SIDEBAR_BASELINE.date} 新基线）`, ui.sidebar, (b, a) => (sidebarSame ? a === b : a <= SIDEBAR_BASELINE.entries)],
  ["工作空间设置分区（所有者）", before.owner, after.owner, (b, a) => a <= b + 2],
  ["工作空间设置分区（成员）", before.member, after.member, (b, a) => a <= b + 1],
  ["平台管理分区", before.platform, after.platform, (b, a) => a <= b + 1],
  ["新对话框组件", "—", newDialogs.map((f) => f.split("/").pop()).join("、") || "0", () => newDialogs.length <= 1 && newDialogs.every((f) => /UpgradeDialog\.tsx$/.test(f))],
  ["功能页里的「升级」按钮", 0, ui.upgradeButtons.length, (b, a) => a === 0],
  // 量的是新工作空间（专业版试用）：五块都有。不计费的（内部套餐）只有前三块（没有「付款方式与开票信息」，没有账单时也没有「账单」，
  // 走查 12 R12-B），只会更少，上限仍是 5，这里不用改
  ["「套餐与账单」页的区块", "—", ui.billingSections, (b, a) => a === 5],
];
let bad = 0;
console.log(`计费「交互不变复杂」核对（${BASE_REF} → 工作区）：`);
for (const [name, b, a, ok] of rows) {
  const pass = ok(b, a);
  if (!pass) bad++;
  console.log(`  ${pass ? "✓" : "✗"} ${name}：计费前 ${b}，计费后 ${a}`);
}
console.log(`  · 侧栏文件与 ${BASE_REF} ${sidebarSame ? "相同" : "不同"}；看过的页面 ${ui.visited.length} 个`);
if (ui.upgradeButtons.length) console.log("  · 区外的「升级」按钮：\n" + ui.upgradeButtons.map((x) => "      " + x).join("\n"));
console.log(`  · 「套餐与账单 → 积分」区块里的按钮：${(ui.creditsActions ?? []).join("、")}（B7 的「查看用量」跳到已有的「用量」分区，不是新入口）`);
const approval = read(null, "src/features/conversation/ApprovalCard.tsx").match(/升级/g)?.length ?? 0;
console.log(`  · B12「允许执行」前的 402 检查：确认卡源码里「升级」出现 ${approval} 次（402 时交给同一个升级对话框，不加按钮）`);
if (approval) bad++;
process.exit(bad ? 1 : 0);
