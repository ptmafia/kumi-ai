// 学一下走查（设计 docs/superpowers/specs/2026-10-26-l-design.md）：生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1 + 假 Meta / Shopify + 脚本化假模型。
//   S1 首页「+」菜单里的「学一下」（排在上传附件、引用资产后面，带说明行）；选了以后输入框上方蓝色标签、提示语换成怎么交材料；
//   S2 Nathan（所有者）传「双11复盘会-纪要.docx」说「学一下，这是昨天双 11 复盘会的纪要」→ 确认卡「从「双 11 复盘会纪要」学到 5 条」：
//      每条类别、写进哪、现在 → 学完（替换的原则写哪天记的）、以后、第 N 段原话；口径「检查过再生效」；没读懂的一处；主按钮「记下这 5 条」、拒绝写「不用」；
//   S3 键盘：Tab 到第 5 条的勾选框、空格勾掉 → 主按钮变「记下这 4 条」；点主按钮 → 结果卡（每条写进了哪 · 已生效 / 等检查和发布 · 去看 · 撤回 · 全部撤回）；撤回一条；
//   S4 一周后问「双 11 这十天预算怎么分？」→ 回答上方「用到：学到的·双 11 期间 Meta 不超过 70%」，展开是写进哪、原文名、第 N 段原话、打开原文；
//   S5 小林（成员）学同一份：每条写「团队的 · 交给 Nathan」「记给你 · 马上生效」、口径「定下来之前仍按现在的口径算」，主按钮「记下：1 条给我，4 条交给 Nathan」；
//      确认后结果卡「… 条已对你生效。团队的 … 条在 Nathan 的「等你处理」里…」；
//   中英日、1440 / 390、浅色；减少动态效果；每张截图量几何（不横向滚动、不出正文列、按钮命中区 ≥ 32、文字不被裁）。
// 用法：npm run build && node --import tsx scripts/learn-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、L_WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/l）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { strToU8, zipSync } from "fflate";
import { walkthroughEnv, stripReminder } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.L_WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/l");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 纪要（docx）---------------------------------------------------------------------------------------
const MINUTES = [
  "双 11 复盘会纪要（10/25）",
  "参会：王总、Nathan、小林",
  "王总：双 11 这十天 Meta 放到七成，过了就收回来。",
  "大促看 ROAS 一律按我们自己的订单，定金也算进去。",
  "文案不写最低价，平台审核会拒。",
  "决定：11/1 起暂停 TikTok 拉新，预算给 Google 品牌词——TikTok 拉新 CPA 是 Google 品牌词的 2.3 倍。",
  "双 11 主推羊毛大衣，驼色、黑色、燕麦色三款。",
  "下周起按新口径看转化。",
  "小林：我的周报按周日开始算。",
  "其他：周会改到周二上午，渠道分工不变，素材排期照旧。",
];
const esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const docx = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8(`<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${MINUTES.map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`) });
const DOCX_B64 = Buffer.from(docx).toString("base64");

// ---- 脚本化模型 -------------------------------------------------------------------------------------
const fake = await startFakePlatforms();
const model = await startScriptedModel();
let OLD_OID = "";
const call = (id, name, args) => ({ calls: [{ id, name, args }] });
const ITEM = {
  strategy: () => ({ kind: "strategy", title: "双 11 期间 Meta 不超过 70%", after: "11/1–11/11 Meta 花费占比不超过 70%，11/12 起回到 60%", usage: "这 11 天给预算建议按 70% 算，过了自动回到 60%", quote: "双 11 这十天 Meta 放到七成，过了就收回来", replaces: OLD_OID, start: "2026-11-01", end: "2026-11-11" }),
  definition: { kind: "definition", title: "大促 ROAS", term: "大促 ROAS", after: "大促期间自有口径销售额（含定金）÷ 花费", usage: "问「大促 ROAS」按这个算；先拿基准问题检查，旧答案不受影响才生效", quote: "大促看 ROAS 一律按我们自己的订单，定金也算进去" },
  note: { kind: "note", title: "文案不写「最低价」", after: "广告和落地页文案不写「最低价」「全网最低」：平台审核会拒", usage: "Kumi 写文案时避开，看到别人写了会提醒", quote: "文案不写最低价，平台审核会拒" },
  decision: { kind: "decision", title: "11/1 起暂停 TikTok 拉新，预算给 Google 品牌词", after: "原因：TikTok 拉新 CPA 是 Google 品牌词的 2.3 倍", usage: "以后问「11 月 TikTok 花费为什么降了」会引用这条", quote: "11/1 起暂停 TikTok 拉新，预算给 Google 品牌词", start: "2026-11-01" },
  featured: { kind: "featured", title: "双 11 主推：羊毛大衣 驼色 / 黑色 / 燕麦色", products: ["羊毛大衣 驼色", "羊毛大衣 黑色", "羊毛大衣 燕麦色"], after: "双 11 主推这三款", usage: "首页「今天」开始盯这 3 款的库存", quote: "双 11 主推羊毛大衣，驼色、黑色、燕麦色三款", start: "2026-11-01", end: "2026-11-11" },
  preference: { kind: "preference", title: "周报按周日开始算", after: "我的周报按周日开始算", usage: "只影响你自己的周报", quote: "我的周报按周日开始算" },
};
model.setScript("learn-walk", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "学一下：双 11 复盘会" };
  const raw = String(i.lastUser);
  const q = stripReminder(raw);
  const n = i.toolResults.length;
  if (/复盘会的纪要/.test(q)) {
    const fileId = /<file id="(up_[a-f0-9]+)"/.exec(raw)?.[1];
    const member = /帮我学一下/.test(q);
    if (n === 0) return call("l_find", "find_context", { types: ["策略与原则", "决策记录", "本月主推"] });
    if (n === 1)
      return call("l_save", "save_learnings", {
        title: "双 11 复盘会纪要",
        source: { kind: "attachment", id: fileId },
        same: member ? 4 : 3,
        ...(member ? {} : { unclear: ["「下周起按新口径看转化」是哪个口径？"] }),
        items: member ? [ITEM.strategy(), ITEM.definition, ITEM.note, ITEM.featured, ITEM.preference] : [ITEM.strategy(), ITEM.definition, ITEM.note, ITEM.decision, ITEM.featured],
      });
    const last = String(i.toolResults[n - 1].content);
    if (/sentToOwner/.test(last)) return { text: "记好了：周报从周日算已经对你生效；团队的几条交给 Nathan 确认，他点头前你问预算时我先按 70% 算，并写明还没定。" };
    if (/definitions/.test(last)) return { text: "记好了。以后给预算建议，双 11 这 11 天按 70% 算、过了回到 60%；写文案会避开「最低价」。「大促 ROAS」这个口径还要经本体变更卡检查，我接着准备。" };
    return { text: "好的，这次先不记。" };
  }
  if (/预算怎么分/.test(q)) {
    if (n === 0) return call("b_find", "find_context", { period: { from: "2026-11-01", to: "2026-11-11" }, types: ["策略与原则", "决策记录"] });
    return { text: "按团队双 11 的原则，Meta 这 11 天最多放到 70%；TikTok 拉新 11/1 已经停了，那部分给 Google 品牌词。" };
  }
  return { text: "好的。" };
});

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-lwalk-"));
const EMAIL = "nathan@example.com";
const MEMBER_EMAIL = "xiaolin@example.com";
const PASSWORD = "l-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0", KUMI_MEMORY_CONSOLIDATION: "off", KUMI_FAST_ANSWER: "off" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/learn-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_MEMBER_EMAIL: MEMBER_EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const lastLine = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !lastLine.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-3000));
const setup = JSON.parse(lastLine);
OLD_OID = setup.oldOid;
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-80000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-80000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const loginAs = async (email) => {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password: PASSWORD }) });
  const [name, value] = r.headers.get("set-cookie").split(";")[0].split("=");
  return { name, value };
};
const owner = await loginAs(EMAIL);
const member = await loginAs(MEMBER_EMAIL);
const apiAs = (who) => async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: `${who.name}=${who.value}`, "x-workspace-id": setup.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};
const api = apiAs(owner);
const apiM = apiAs(member);
const waitRun = async (a, runId, until = (s) => !["queued", "running", "awaiting_approval"].includes(s), ms = 60000) => {
  for (let k = 0; k < ms / 250; k++) {
    const s = (await a("GET", `/runs/${runId}`)).status;
    if (until(s)) return s;
    await sleep(250);
  }
  throw new Error("运行没到预期状态：" + runId);
};
const learnRun = async (a, input) => {
  const sid = (await a("POST", "/sessions", {})).id;
  const r = await a("POST", `/sessions/${sid}/runs`, { input, files: [{ name: "双11复盘会-纪要.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", data: DOCX_B64 }] });
  const s = await waitRun(a, r.runId, (s) => s === "awaiting_approval" || !["queued", "running"].includes(s));
  if (s !== "awaiting_approval") throw new Error("学到的 N 条确认卡没出来：" + s + logs.slice(-1500));
  return { sid, runId: r.runId };
};

const errors = [];
const notes = [];
const shots = [];
let browser;
try {
  const O = await learnRun(api, "学一下，这是昨天双 11 复盘会的纪要");
  const M = await learnRun(apiM, "帮我学一下，这是昨天双 11 复盘会的纪要");

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const mkCtx = async (who, o = {}) => {
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", deviceScaleFactor: 2, colorScheme: "light", ...o });
    await c.addCookies([{ name: who.name, value: who.value, url: base }]);
    return c;
  };
  const ctx = await mkCtx(owner);
  const page = await ctx.newPage();
  let where = "";
  const watch = (p) => {
    p.on("pageerror", (e) => errors.push(`[页面错误 ${where}] ${e}`));
    p.on("console", (m) => m.type() === "error" && !/status of (401|404)/.test(m.text()) && errors.push(`[console ${where}] ${m.text().split("\n")[0]}`));
  };
  watch(page);
  await page.goto(base);
  await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
  const setLang = async (p, a, l) => {
    await p.evaluate((l) => localStorage.setItem("kumi-locale", l), l);
    await a("PATCH", "/auth/locale", { locale: l });
    await p.reload();
  };
  const open = async (p, sid, w, h = 900) => {
    await p.setViewportSize({ width: w, height: h });
    await p.goto(`${base}/#/c/${sid}`);
    await p.reload();
    await p.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await sleep(700);
  };
  const shot = async (p, name, el) => {
    const file = join(out, `${String(shots.length + 1).padStart(2, "0")}-${name}.png`);
    if (el) {
      const vp = p.viewportSize();
      const box = await el.boundingBox();
      const tall = box && box.height > vp.height - 260;
      if (tall) await p.setViewportSize({ width: vp.width, height: Math.ceil(box.height + 420) });
      await el.scrollIntoViewIfNeeded();
      await sleep(250);
      await el.screenshot({ path: file });
      if (tall) await p.setViewportSize(vp);
    } else await p.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  const geom = async (p, label) => {
    const bad = await p.evaluate(geometry).catch(() => []);
    const mine = await p.evaluate(() => {
      const out = [];
      const col = document.querySelector("[data-transcript]")?.getBoundingClientRect();
      const inCol = (el, what) => {
        if (!col) return;
        const r = el.getBoundingClientRect();
        if (r.width && (r.left < col.left - 1 || r.right > col.right + 1)) out.push(`${what}出了正文列（${Math.round(r.left)}–${Math.round(r.right)} / ${Math.round(col.left)}–${Math.round(col.right)}）`);
        if (el.scrollWidth > el.clientWidth + 1) out.push(`${what}横向溢出 ${el.scrollWidth}>${el.clientWidth}`);
      };
      for (const el of document.querySelectorAll("[data-learn-preview]")) inCol(el, "学到的 N 条");
      for (const el of document.querySelectorAll("[data-learned-card]")) inCol(el, "结果卡");
      for (const el of document.querySelectorAll("[data-sources-line]")) inCol(el, "来源行");
      for (const b of document.querySelectorAll("[data-approval] button, [data-learned-card] button, [data-sources-line] button, [data-composer-chip] button, [data-learn-item] [role=checkbox]")) {
        const r = b.getBoundingClientRect();
        if (!r.width) continue;
        const before = getComputedStyle(b, "::before");
        const hw = Math.max(r.width, parseFloat(before.width) || 0);
        const hh = Math.max(r.height, parseFloat(before.height) || 0);
        if (hw < 31.5 || hh < 31.5) out.push(`「${(b.textContent || b.getAttribute("aria-label") || "").trim().slice(0, 10)}」命中区 ${Math.round(hw)}×${Math.round(hh)}`);
        if (r.right > innerWidth + 1) out.push(`「${b.textContent.trim().slice(0, 10)}」出了窗口`);
        if (b.getAttribute("role") !== "checkbox" && b.scrollWidth > b.clientWidth + 1) out.push(`「${b.textContent.trim().slice(0, 10)}」文字被裁`);
      }
      return out;
    });
    for (const x of [...bad, ...mine]) errors.push(`[${label}] ${x}`);
  };
  const step = async (p, name, fn) => {
    where = name;
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${String(e.message ?? e).split("\n")[0]}`);
      await p.screenshot({ path: join(out, `fail-${name.replace(/[ /]/g, "_")}.png`) }).catch(() => {});
    }
  };
  const card = (p) => p.locator("[data-approval]").last();

  const L = {
    zh: { learn: "学一下", hint: "把讨论、文档或 Notion 页教给 Kumi，以后都按它来", ph: "贴一段讨论、上传文档，或说是哪份资料", head: "从「双 11 复盘会纪要」学到 5 条", save5: "记下这 5 条", no: "不用", revise: "不，改成…", target: "写进：策略与原则", check: "检查过再生效", plus: /添加附件/ },
    en: { learn: "Learn this", hint: "Teach Kumi a discussion, document or Notion page", ph: "Paste text, upload a doc, or name one", head: "5 things learned from", save5: "Save these 5", no: "No thanks", revise: "No, change it to…", target: "Goes to: Strategy & principles", check: "takes effect after the check", plus: /attach|Attach/ },
    ja: { learn: "覚えさせる", hint: "議論・資料・Notion のページを Kumi に覚えさせる", ph: "貼り付け・アップロード・資料名で", head: "から覚えた 5 件", save5: "この 5 件を記録", no: "記録しない", revise: "いいえ、こう変えて…", target: "記録先：戦略と原則", check: "チェック後に有効", plus: /添付|アセット/ },
  };

  // ---------------- 处理之前：三种语言、两种宽度 ----------------
  for (const lang of ["zh", "en", "ja"]) {
    await setLang(page, api, lang);
    const w = L[lang];
    for (const width of [1440, 390]) {
      await step(page, `S1 「+」学一下 ${lang} ${width}`, async () => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/#/`);
        await page.locator("textarea").first().waitFor({ timeout: 20000 });
        await sleep(500);
        await page.locator("button[aria-label]").filter({ has: page.locator("svg.lucide-plus") }).first().click();
        const item = page.locator("[data-learn-option]");
        await item.waitFor({ timeout: 8000 });
        await sleep(450); // 菜单淡入结束再拍
        const txt = await item.innerText();
        if (!txt.includes(w.learn) || !txt.includes(w.hint)) throw new Error("「学一下」一项不对：" + txt);
        const items = await page.locator('[role="menu"] [role^="menuitem"]').allInnerTexts();
        const idx = items.findIndex((x) => x.includes(w.learn));
        if (idx < 2) throw new Error("「学一下」没排在上传附件、引用资产后面：" + items.join(" | "));
        await shot(page, `S1-加号菜单里的学一下-${lang}-${width}`);
        await item.click();
        const chip = page.locator('[data-composer-chip="learn"]');
        await chip.waitFor({ timeout: 5000 });
        await sleep(450); // 菜单淡出结束再拍
        const ph = await page.locator("textarea").first().getAttribute("placeholder");
        if (!ph?.includes(w.ph)) throw new Error("提示语没换：" + ph);
        await shot(page, `S1-选了学一下的输入框-${lang}-${width}`);
        await chip.locator("button").click();
      });
      await step(page, `S2 学到的 N 条 ${lang} ${width}`, async () => {
        await open(page, O.sid, width);
        const ap = card(page);
        await ap.locator("[data-learn-preview]").waitFor({ timeout: 15000 });
        const text = (await ap.innerText()).replace(/\u00a0/g, " ");
        for (const k of [w.head, w.target, w.check, w.save5, w.no, w.revise]) if (!text.includes(k)) throw new Error(`确认卡缺「${k}」`);
        if ((await ap.locator("[data-learn-item]").count()) !== 5) throw new Error("不是 5 条");
        if (await ap.getByRole("button", { name: /直接改|Edit directly|直接編集/ }).count()) throw new Error("出现了「直接改」");
        await geom(page, `S2 ${lang} ${width}`);
        if (width === 390) {
          const collapsed = await ap.locator('[data-learn-collapsed="true"]').count();
          if (collapsed < 3) throw new Error("390 宽没把不冲突的条目收起：" + collapsed);
        }
        await shot(page, `S2-学到的5条确认卡-${lang}-${width}`, ap);
        if (lang === "zh") {
          await page.evaluate(() => document.querySelector("[data-learn-preview]")?.scrollIntoView({ block: "start" }));
          await sleep(300);
          await shot(page, `S2-会话里的确认卡整页-${lang}-${width}`);
          if (width === 390) {
            const tog = ap.locator('[data-learn-collapsed="true"] button[aria-expanded="false"]').first();
            await tog.click();
            await sleep(200);
            await shot(page, `S2-点开一条收起的-${lang}-${width}`, ap);
            await tog.click();
          }
        }
      });
    }
  }
  // 成员的卡（中文两宽 + 英文 1440）
  const mctx = await mkCtx(member);
  const mpage = await mctx.newPage();
  watch(mpage);
  await mpage.goto(base);
  await mpage.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
  for (const lang of ["zh", "en"]) {
    await setLang(mpage, apiM, lang);
    for (const width of lang === "zh" ? [1440, 390] : [1440]) {
      await step(mpage, `S5 成员的卡 ${lang} ${width}`, async () => {
        await open(mpage, M.sid, width);
        const ap = card(mpage);
        await ap.locator("[data-learn-preview]").waitFor({ timeout: 15000 });
        const text = await ap.innerText();
        const need = lang === "zh" ? ["团队的 · 交给 Nathan", "记给你 · 马上生效", "交给 Nathan · 定下来之前仍按现在的口径算", "对方点头前", "记下：1 条给我，4 条交给 Nathan"] : ["Team · goes to Nathan", "Just for you", "Save: 1 for me, 4 to Nathan"];
        for (const k of need) if (!text.includes(k)) throw new Error(`成员的卡缺「${k}」`);
        await geom(mpage, `S5 ${lang} ${width}`);
        await shot(mpage, `S5-成员的卡交给所有者-${lang}-${width}`, ap);
      });
    }
  }
  await setLang(mpage, apiM, "zh");
  await setLang(page, api, "zh");

  // ---------------- 键盘：勾掉一条 → 主按钮跟着变；确认 → 结果卡 ----------------
  await step(page, "S3 键盘勾选与确认", async () => {
    await open(page, O.sid, 1440);
    const ap = card(page);
    const boxes = ap.locator("[data-learn-item] [role=checkbox]");
    await boxes.nth(4).focus();
    await page.keyboard.press("Space");
    await sleep(200);
    if ((await boxes.nth(4).getAttribute("aria-checked")) !== "false") throw new Error("空格没勾掉");
    const allow = ap.locator("[data-approval-allow]");
    if ((await allow.innerText()).trim() !== "记下这 4 条") throw new Error("主按钮没跟着变：" + (await allow.innerText()));
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await sleep(150);
    await geom(page, "S3 勾掉 1440");
    await shot(page, "S3-键盘勾掉一条主按钮变成4条-1440", ap);
    // 全勾掉：主按钮不能点、写「一条都没勾」
    for (let i = 0; i < 4; i++) await boxes.nth(i).click();
    if (!(await allow.isDisabled())) throw new Error("全勾掉时主按钮还能点");
    if (!(await ap.innerText()).includes("一条都没勾")) throw new Error("全勾掉时没写原因");
    await shot(page, "S3-全勾掉不能确认-1440", ap);
    for (let i = 0; i < 4; i++) await boxes.nth(i).click();
    await allow.focus();
    await page.keyboard.press("Enter");
    await waitRun(api, O.runId);
    await open(page, O.sid, 1440);
    const res = page.locator("[data-learned-card]");
    await res.waitFor({ timeout: 15000 });
    const t = await res.innerText();
    for (const k of ["记下了 3 条，以后回答和执行都会用上；口径 1 条等检查和发布", "原文存进了资产库「双 11 复盘会纪要」", "等检查和发布", "2026-11-01 起生效", "撤回这 4 条"]) if (!t.includes(k)) throw new Error(`结果卡缺「${k}」：${t.slice(0, 200)}`);
    await geom(page, "S3 结果 1440");
    await shot(page, "S3-记下之后的结果卡-1440", res);
    await page.setViewportSize({ width: 390, height: 900 });
    await sleep(500);
    await geom(page, "S3 结果 390");
    await shot(page, "S3-记下之后的结果卡-390", res);
  });

  await step(page, "S3 撤回一条", async () => {
    await open(page, O.sid, 1440);
    const res = page.locator("[data-learned-card]");
    await res.waitFor({ timeout: 15000 });
    const row = res.locator("[data-learned-row]").filter({ hasText: "文案不写" });
    await row.locator("[data-learned-revert]").click();
    await res.locator('[data-learned-row="reverted"]').waitFor({ timeout: 8000 });
    await sleep(300);
    if ((await page.evaluate(() => document.activeElement?.hasAttribute("data-learned-card"))) !== true) throw new Error("撤回后焦点没回到结果卡");
    await shot(page, "S3-撤回一条-1440", res);
    await res.locator("[data-learned-revert-all]").click();
    await res.locator("[data-learned-revert-all-confirm]").waitFor({ timeout: 3000 });
    await shot(page, "S3-全部撤回先确认-1440", res);
    await res.getByRole("button", { name: "取消" }).click();
  });

  // ---------------- 来源行「学到的」 ----------------
  await step(page, "S4 学到的出处", async () => {
    const sid = (await api("POST", "/sessions", {})).id;
    const r = await api("POST", `/sessions/${sid}/runs`, { input: "双 11 这十天预算怎么分？" });
    await waitRun(api, r.runId);
    for (const width of [1440, 390]) {
      await open(page, sid, width);
      const line = page.locator("[data-sources-line]").last();
      await line.waitFor({ timeout: 15000 });
      const chip = line.locator('[data-source-chip="learned"]').first();
      await chip.waitFor({ timeout: 8000 });
      if (!(await chip.innerText()).includes("学到的")) throw new Error("没有「学到的」标签");
      await chip.click();
      await line.locator("[data-sources-panel]").waitFor({ timeout: 5000 });
      const panel = await line.locator("[data-sources-panel]").innerText();
      for (const k of ["策略与原则 · 来自「双 11 复盘会纪要」", "第 3 段", "打开原文"]) if (!panel.includes(k)) throw new Error(`来源面板缺「${k}」：${panel}`);
      await geom(page, `S4 ${width}`);
      await shot(page, `S4-回答来源行学到的-${width}`, line);
    }
  });

  // ---------------- 成员确认 ----------------
  await step(mpage, "S5 成员确认", async () => {
    await open(mpage, M.sid, 1440);
    await card(mpage).locator("[data-approval-allow]").click();
    await waitRun(apiM, M.runId);
    await open(mpage, M.sid, 1440);
    const res = mpage.locator("[data-learned-card]");
    await res.waitFor({ timeout: 15000 });
    const t = await res.innerText();
    if (!/交给 Nathan 4 条/.test(t)) throw new Error("成员结果卡没写交给 Nathan：" + t.slice(0, 200));
    await geom(mpage, "S5 结果 1440");
    await shot(mpage, "S5-成员确认后的结果卡-1440", res);
    await mpage.setViewportSize({ width: 390, height: 900 });
    await sleep(400);
    await geom(mpage, "S5 结果 390");
    await shot(mpage, "S5-成员确认后的结果卡-390", res);
    const desk = await api("GET", "/decisions");
    const item = desk.items.find((x) => x.kind === "learned");
    if (!item) throw new Error("Nathan 的等你处理里没有这一件");
    notes.push(`等你处理（Nathan）：${item.title.m.replace("learn::", "")} ${JSON.stringify(item.title.p)} · 推荐 ${JSON.stringify(item.recommendation.text.p)}`);
    const dec = await api("POST", "/decisions/decide", { itemId: item.id, actionId: "accept" });
    notes.push(`Nathan 记下：${JSON.stringify(dec.done)}`);
    await open(mpage, M.sid, 1440);
    await res.waitFor({ timeout: 15000 });
    if (!/Nathan 定了，全队都按这个来/.test(await res.innerText())) throw new Error("所有者点头后成员的结果卡没变");
    await shot(mpage, "S5-所有者点头后成员看到的结果卡-1440", res);
  });

  // ---------------- 成员个人记忆关着、所有者不用 ----------------
  await step(mpage, "S5 个人记忆关着 / 所有者不用", async () => {
    await apiM("PATCH", "/me/memory/settings", { memory: false });
    const M2 = await learnRun(apiM, "帮我学一下，这是昨天双 11 复盘会的纪要");
    for (const width of [1440, 390]) {
      await open(mpage, M2.sid, width);
      const ap = card(mpage);
      await ap.locator("[data-learn-preview]").waitFor({ timeout: 15000 });
      const text = await ap.innerText();
      for (const k of ["你的个人记忆关着，所以先不对你生效", "你的个人记忆关着（在「个性化」里打开）", "打开个性化"]) if (!text.includes(k)) throw new Error(`记忆关着的卡缺「${k}」`);
      // 390：把收起的都点开再拍（按钮可能被底部固定的操作栏挡住，直接触发点击）
      if (width === 390) await ap.evaluate((el) => el.querySelectorAll('[data-learn-collapsed="true"] button[aria-expanded="false"]').forEach((b) => b.click()));
      await sleep(200);
      await geom(mpage, `S5 记忆关着 ${width}`);
      await shot(mpage, `S5-成员个人记忆关着-${width}`, ap);
    }
    await card(mpage).locator("[data-approval-allow]").click();
    await waitRun(apiM, M2.runId);
    const desk = await api("GET", "/decisions");
    const item = desk.items.find((x) => x.kind === "learned");
    if (!item) throw new Error("所有者那边没有这一件");
    await api("POST", "/decisions/decide", { itemId: item.id, actionId: "dismiss" });
    await open(mpage, M2.sid, 1440);
    const res = mpage.locator("[data-learned-card]");
    await res.waitFor({ timeout: 15000 });
    if (!/Nathan 没采用，这次没有记下/.test(await res.innerText())) throw new Error("所有者不用之后成员的结果卡没写没采用");
    if (await res.locator("[data-learned-revert]").count()) throw new Error("什么都没记下时还给撤回");
    await shot(mpage, "S5-所有者没采用-1440", res);
    await apiM("PATCH", "/me/memory/settings", { memory: true });
  });

  // ---------------- 减少动态效果 ----------------
  await step(page, "减少动态效果", async () => {
    const rctx = await mkCtx(owner, { reducedMotion: "reduce" });
    const p2 = await rctx.newPage();
    watch(p2);
    await p2.goto(base);
    await p2.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
    await p2.goto(`${base}/#/c/${O.sid}`);
    await p2.reload();
    await p2.locator("[data-transcript]").waitFor({ timeout: 30000 }).catch(async (e) => {
      await p2.screenshot({ path: join(out, "fail-减少动态效果-p2-transcript.png") });
      throw e;
    });
    const res = p2.locator("[data-learned-card]").first();
    await res.waitFor({ timeout: 30000 }).catch(async (e) => {
      await p2.screenshot({ path: join(out, "fail-减少动态效果-p2.png") });
      throw e;
    });
    const anim = await p2.evaluate(() => [...document.querySelectorAll("[data-learned-card], [data-learned-card] *")].map((el) => getComputedStyle(el).animationName).filter((x) => x && x !== "none"));
    if (anim.length) throw new Error("减少动态效果时结果卡还有动画：" + anim.join(","));
    await res.scrollIntoViewIfNeeded();
    await p2.screenshot({ path: join(out, `${String(shots.length + 1).padStart(2, "0")}-减少动态效果-结果卡-1440.png`) });
    shots.push("减少动态效果");
    await rctx.close();
  });
} finally {
  await browser?.close();
  server.kill();
  await model.close();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
}
writeFileSync(join(out, "result.json"), JSON.stringify({ errors, notes, shots }, null, 2));
console.log(`截图 ${shots.length} 张：${out}`);
for (const n of notes) console.log("· " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  ✗ " + e);
  process.exit(1);
}
console.log("没有问题");
