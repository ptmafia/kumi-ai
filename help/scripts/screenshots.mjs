// 帮助站截图（中 / 英 / 日各一套，可重复运行）。
//
// 做法同仓库的走查脚本（scripts/onboarding-walkthrough.mjs）：主项目的生产构建 + 随机端口 + /tmp 下全新的数据目录 +
// KUMI_SKIP_DOTENV=1（不读 .env、不继承 shell 里的凭据）+ 脚本化的假模型 + 假 Meta（tests/helpers/fake-ad-platforms.ts）。
// 不碰 3008，不用任何真实凭据。每种语言一个演示工作空间（名字、广告活动名按语言），走一遍真实界面再截图。
//
// 用法（在仓库根目录，主项目依赖已装好）：
//   npm run build
//   node --import tsx help/scripts/screenshots.mjs            # 三种语言
//   SHOTS_LANGS=zh node --import tsx help/scripts/screenshots.mjs
// 浏览器：CHROME_PATH，默认用 Playwright 自带的 chrome-headless-shell。输出 help/public/screenshots/<语言>/<名字>.webp。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "../../scripts/walkthrough-env.mjs";
import { startScriptedModel } from "../../tests/helpers/scripted-model.ts";
import { startFakePlatforms } from "../../tests/helpers/fake-ad-platforms.ts";
import { translate } from "../../shared/i18n/index.ts";

const HELP = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ROOT = resolve(HELP, "..");
const sharp = createRequire(join(HELP, "package.json"))("sharp");
const CHROME =
  process.env.CHROME_PATH || join(homedir(), "Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell");
const SERVER_JS = join(ROOT, "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error("找不到 dist/server.js：先在仓库根目录 npm run build");
if (!existsSync(CHROME)) throw new Error(`找不到浏览器：${CHROME}（用 CHROME_PATH 指定）`);
const LANGS = (process.env.SHOTS_LANGS || "zh,en,ja").split(",").map((s) => s.trim()).filter(Boolean);
const OUT = join(HELP, "public/screenshots");
const VIEW = { width: 1280, height: 800 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[shots] ${s}\n`);
const failures = [];

// ---------------------------------------------------------------- 按语言的演示数据
const DEMO = {
  zh: { owner: "林晓", workspace: "Kumi 演示", tag: "zh-CN", campaigns: ["春季上新", "秋季清仓", "品牌词"], invite: "yuki@example.test" },
  en: { owner: "Alex Chen", workspace: "Kumi Demo", tag: "en-US", campaigns: ["Spring launch", "Fall clearance", "Brand search"], invite: "sam@example.test" },
  ja: { owner: "佐藤 陽菜", workspace: "Kumi デモ", tag: "ja-JP", campaigns: ["春の新作", "秋のクリアランス", "指名検索"], invite: "kenta@example.test" },
};
const tr = (lang, s) => translate(lang, s);

/** 假 Meta：三个活动、近 21 天每天都有花费（固定的小波动）；最近 7 天「清仓」那个 ROAS 掉到 1.2，昨天花费明显变多（首页「今天」的指标异常） */
async function startFakeMeta(names) {
  const fake = await startFakePlatforms();
  const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  fake.meta.campaigns.splice(0, Infinity, ...names.map((name, i) => ({ id: `c${i + 1}`, name, status: "ACTIVE" })));
  const base = [4200, 3100, 2300];
  const roas = [3.1, 2.4, 3.4];
  for (let d = -21; d <= -1; d++) {
    const wobble = 1 + ((d * 7) % 5) / 100; // ±几个百分点，让前 7 天有方差
    const spike = d === -1 ? 1.7 : 1;
    names.forEach((name, i) => {
      const spend = base[i] * wobble * spike;
      const r = i === 1 && d >= -7 ? 1.2 : roas[i];
      fake.meta.insights.push({
        campaign_id: `c${i + 1}`,
        campaign_name: name,
        date_start: day(d),
        date_stop: day(d),
        spend: spend.toFixed(2),
        account_currency: "USD",
        action_values: [{ action_type: "omni_purchase", value: (spend * r).toFixed(2) }],
      });
    });
  }
  return fake;
}

// ---------------------------------------------------------------- 假模型：上手里中途的普通提问与会话标题
const model = await startScriptedModel();
model.setScript("kumi-help-shots", (i) => {
  if (!/Kumi/.test(i.system)) return { text: "Kumi" };
  return { text: "OK." };
});

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
if (port === 3008) throw new Error("随机端口撞上了 3008，重跑一次");
const base = `http://127.0.0.1:${port}`;
// 数据目录只放在 /tmp 下自己新建的目录里，结束后删掉
const dataDir = mkdtempSync(join(process.env.SHOTS_TMP || "/tmp", "kumi-help-shots-"));
const env = walkthroughEnv({
  KUMI_ANSWER_FIRST: "on",
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  KUMI_PUBLIC_URL: base,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
  KUMI_MEMORY_CONSOLIDATION: "off",
  TZ: "Asia/Shanghai",
});
const server = spawn(process.execPath, [SERVER_JS, "--production"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务 ${base}，数据目录 ${dataDir}`);

const api = async (cookie, path, method = "GET", body, headers = {}) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { "content-type": "application/json", origin: base, cookie, ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 不是 JSON */
  }
  return { status: r.status, body: json, text, headers: r.headers };
};

const PASSWORD = "help-shots-pass-1";
const setup = await api("", "/auth/setup", "POST", { name: DEMO[LANGS[0]].owner, email: "owner@example.test", password: PASSWORD });
if (setup.status !== 200) throw new Error("注册失败：" + setup.text);
const cookie = setup.headers.get("set-cookie").split(";")[0];

/** 存一张截图：PNG → WebP（帮助站只放 WebP，体积小） */
async function save(lang, name, png) {
  const dir = join(OUT, lang);
  mkdirSync(dir, { recursive: true });
  await sharp(png).webp({ quality: 82 }).toFile(join(dir, `${name}.webp`));
  log(`  ✔ ${lang}/${name}.webp`);
}
async function shot(page, lang, name, o = {}) {
  try {
    if (o.scroll) await page.locator(o.scroll).last().scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    // top：把这一块滚到窗口顶上（页面靠下的那一节）
    if (o.top) await page.locator(o.top).first().evaluate((el) => el.scrollIntoView({ block: "start" }), undefined, { timeout: 5000 }).catch(() => {});
    await sleep(o.settle ?? 600);
    const png = o.element ? await page.locator(o.element).first().screenshot({ timeout: 10000 }) : await page.screenshot();
    await save(lang, name, png);
  } catch (e) {
    failures.push(`${lang}/${name}：${e instanceof Error ? e.message.split("\n")[0] : e}`);
    log(`  ✖ ${lang}/${name}`);
  }
}
/** 一步没做成：记下原因，现场截一张放进 SHOTS_DEBUG 目录（设了才截），接着做下一步 */
let currentPage = null;
async function step(lang, what, fn) {
  try {
    await fn();
  } catch (e) {
    failures.push(`${lang} · ${what}：${e instanceof Error ? e.message.split("\n")[0] : e}`);
    log(`  ✖ ${what}`);
    if (process.env.SHOTS_DEBUG && currentPage) {
      mkdirSync(process.env.SHOTS_DEBUG, { recursive: true });
      await currentPage.screenshot({ path: join(process.env.SHOTS_DEBUG, `${lang}-${what}.png`) }).catch(() => {});
    }
  }
}

/** 快速开始里的示例技能（显示名取正文第一个一级标题，按语言写） */
const SKILL = {
  zh: { title: "汇率换算", description: "把不同币种的金额（广告花费、销售额）按最新汇率换算成目标币种。用户要跨市场汇总、比较日元/美元/人民币金额时使用。" },
  en: { title: "Currency conversion", description: "Converts amounts in different currencies (ad spend, sales) to a target currency at the latest rate. Use when the user wants to combine or compare JPY / USD / CNY amounts across markets." },
  ja: { title: "為替換算", description: "通貨の異なる金額（広告費・売上）を最新レートで目的の通貨に換算します。市場をまたいで円・ドル・人民元の金額を合計・比較したいときに使います。" },
};
const skillMd = (lang) => `---
name: fx-convert
description: ${SKILL[lang].description}
metadata:
  env: "FX_API_KEY"
  version: "1.0"
---

# ${SKILL[lang].title}

Run scripts/convert.py <amount> <from> <to>. State the rate and when it was fetched.
`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  for (const lang of LANGS) {
    const demo = DEMO[lang];
    log(`== ${lang}`);
    // 演示账号的名字按语言换（侧栏账号行、问候语里看得到）
    await api(cookie, "/auth/profile", "PATCH", { name: demo.owner });
    const fake = await startFakeMeta(demo.campaigns);
    const META = fake.integrations().meta;
    // 演示工作空间（按语言建，Kumi 写进去的话按这个语言）
    const w = await api(cookie, "/workspaces", "POST", { name: demo.workspace }, { "x-locale": lang });
    const ws = w.body?.id ?? w.body?.workspace?.id;
    if (!ws) throw new Error("建工作空间失败：" + w.text);
    const call = (path, method, body) => api(cookie, path, method, body, { "x-workspace-id": ws, "x-locale": lang });
    const prov = await call("/resources", "POST", { kind: "provider", name: "Kumi", data: { protocol: "openai", baseUrl: model.base, model: "kumi-help-shots", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
    if (prov.status !== 201) throw new Error("建模型连接失败：" + prov.text);

    const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1.5, locale: demo.tag, timezoneId: "Asia/Shanghai" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(
      ([w, l]) => {
        localStorage.setItem("kumi-workspace", w);
        localStorage.setItem("kumi-locale", l);
        localStorage.setItem("kumi-locale-explicit", "1");
      },
      [ws, lang],
    );
    const page = await ctx.newPage();
    currentPage = page;

    // ---- 1. 开始使用 Kumi：认识你
    await page.goto(base + "/#/");
    await page.waitForURL(/#\/c\//, { timeout: 20000 });
    const role = page.locator('[data-onboarding-step="role"][data-onboarding-active]');
    await role.waitFor({ timeout: 20000 });
    await shot(page, lang, "onboarding-role");

    // ---- 2. 接上数据：选广告投放 → 点 Meta → 填令牌的连接页
    await role.getByRole("button", { name: tr(lang, "广告投放") }).click();
    const connect = page.locator('[data-onboarding-step="connect"][data-onboarding-active]');
    await connect.waitFor({ timeout: 20000 });
    await connect.getByRole("button", { name: /Meta/ }).click();
    await page.waitForURL(/#\/connections/, { timeout: 20000 });
    await sleep(800);
    await shot(page, lang, "meta-credentials");
    const view = (await call("/onboarding")).body;
    const integId = view?.state?.await?.integrationId;
    if (!integId) throw new Error("点 Meta 后没有建好集成");
    // 等同在连接页里填好令牌（假 Meta 的地址与令牌）
    const full = (await call(`/resources/${integId}`)).body;
    await call(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: META.data.baseUrl } });
    await call(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(META.secret) });
    await page.goBack();
    await page.waitForURL(/#\/c\//, { timeout: 20000 });

    // ---- 3. 第一个答案
    const today = page.locator('[data-onboarding-step="today"][data-onboarding-active]');
    await today.waitFor({ timeout: 45000 });
    await shot(page, lang, "onboarding-answer", { scroll: '[data-onboarding-step="answer"]' });

    // ---- 4. 「今天」提醒 → 建规则的确认卡 → 允许
    await step(lang, "规则确认卡", async () => {
      await today.locator("[data-onboarding-controls] button").first().click();
      const approval = page.locator("[data-approval]").last();
      await approval.waitFor({ timeout: 30000 });
      await shot(page, lang, "rule-confirm", { scroll: "[data-approval]" });
      await approval.locator("[data-approval-allow]").first().click();
      await page.locator('[data-onboarding-step="invite"][data-onboarding-active]').waitFor({ timeout: 30000 });
      // 叫上同事：这里先跳过（邀请在成员页截）
      await page.locator('[data-onboarding-step="invite"][data-onboarding-active]').getByRole("button", { name: tr(lang, "以后再说") }).click();
      await sleep(800);
    });

    // ---- 5. 首页：先打开一次让「今天」开始检测，等它算好再截
    await step(lang, "首页", async () => {
      await page.goto(base + "/#/");
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      for (let i = 0; i < 20; i++) {
        const t = (await call("/home/today")).body;
        if (t?.status === "ready") break;
        await sleep(1500);
      }
      await page.reload();
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      await sleep(2500);
      await shot(page, lang, "home");
      if (await page.locator("[data-answer-first]").count()) await shot(page, lang, "answer-first", { element: "[data-answer-first]" });
      else await shot(page, lang, "answer-first");
    });

    // ---- 6. 连接与能力 → 系统集成
    await step(lang, "系统集成", async () => {
      await page.goto(base + "/#/connections/integrations");
      await sleep(1500);
      await shot(page, lang, "connections");
    });

    // ---- 7. 本体 → 公共本体 → 指标
    await step(lang, "本体", async () => {
      await page.goto(base + "/#/ontology/core?tab=metrics");
      await sleep(2500);
      await shot(page, lang, "ontology");
    });

    // ---- 8. 自动化
    await step(lang, "自动化", async () => {
      await page.goto(base + "/#/automations");
      await sleep(1500);
      await shot(page, lang, "automations");
    });

    // ---- 9. 资产库
    await step(lang, "资产库", async () => {
      await page.goto(base + "/#/assets");
      await sleep(1500);
      await shot(page, lang, "library");
    });

    // ---- 10. 成员 → 邀请成员
    await step(lang, "邀请成员", async () => {
      await page.goto(base + "/#/settings/members");
      await page.getByRole("button", { name: tr(lang, "邀请成员") }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ timeout: 10000 });
      await dialog.locator('input[type="email"]').fill(demo.invite);
      await shot(page, lang, "members-invite");
      // 关掉抽屉：填过邮箱会先问要不要放弃，选放弃
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: tr(lang, "放弃更改") }).click({ timeout: 5000 }).catch(() => {});
      await sleep(500);
    });

    // ---- 11. 技能 → 环境变量
    await step(lang, "技能环境变量", async () => {
      const up = await call("/skills", "POST", { filename: "SKILL.md", base64: Buffer.from(skillMd(lang)).toString("base64") });
      if (up.status >= 300) throw new Error("上传技能失败：" + up.text);
      await page.goto(base + "/#/connections/skills");
      // 只改了地址里的 # 不会重新加载，经接口新上传的技能要刷新后才在列表里
      await page.reload();
      // 技能那一行的「查看」打开详情抽屉
      await page.locator("li", { hasText: SKILL[lang].title }).first().getByRole("button", { name: tr(lang, "查看") }).click();
      // 抽屉默认在「文件」页签，切到「环境变量」
      await page.getByRole("tab", { name: tr(lang, "环境变量") }).click({ timeout: 10000 });
      await sleep(800);
      await shot(page, lang, "skill-env");
    });

    // ---- 12. 已连接的外部应用
    await step(lang, "已连接的外部应用", async () => {
      await page.goto(base + "/#/settings/connected-apps");
      await sleep(1500);
      // 「怎么连接」一节：MCP 地址与各客户端的步骤
      await shot(page, lang, "connected-apps", { top: `text="${tr(lang, "怎么连接")}"` });
    });

    await ctx.close();
    await fake.close();
  }
} finally {
  await browser.close();
  server.kill();
  await model.close?.();
  rmSync(dataDir, { recursive: true, force: true });
}

writeFileSync(join(OUT, "README.txt"), "由 help/scripts/screenshots.mjs 生成（假平台 + 演示工作空间），不要手改。重新生成见 help/README.md「更新截图」。\n");
if (failures.length) {
  log(`有 ${failures.length} 项没截成：\n  ${failures.join("\n  ")}`);
  process.exitCode = 1;
} else log("全部截好");
