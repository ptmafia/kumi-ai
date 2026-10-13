// 会话里 @ 点名 Agent 走查（docs/superpowers/specs/2026-10-08-at-agent-design.md §10.3，2026-10-09 方案 A）：在临时数据目录上启动生产构建，
// 模型是脚本里的假 OpenAI 兼容服务（按系统提示词里有没有「被点名回答」一节分辨是谁在答）。只用键盘走：
//   首页问 Kumi（单一主助手 S1-3）：@ 分「交给 Agent 回答」「资产」两组、选 X 后输入框开头「↪ X ×」、发出的第一条由 X 回答、会话属于 Kumi →
//   X 的会话：页头「与 X」（无 ⌄，点开小卡片）、底栏没有 Agent →
//   打 @ 分「交给 Agent 回答」「资产」两组 → 选 Y：输入框开头「↪ Y ×」、上方一行、读屏播报 → 光标在开头退格改回 → 发送（请求带 agentId=Y）→
//   气泡里「↪ Y」、署名后「点名」→ 发送后改回 X → ↑ 连同点名取回 → 重新生成仍由 Y → Shift+Tab 到 × 改回 → 上方一行的「改回」→
//   「+」菜单「请其他 Agent 回答」插入同样的标记（不列主 Agent、当前的标「当前」）→ 编辑重发换成 Z → 运行中不能点名。
// 几何：1280×800、1280×640、420×800、390×844，会话与首页：弹出层不出窗口、点名标记在输入框开头且名字看得到、× 命中区 ≥ 24px、
// 上方一行与「改回」按钮不溢出不重叠、页头不溢出且名字看得到、底栏不重叠、气泡标记与署名不溢出、没有横向滚动。中英日各截一套图。
// 用法：npm run build && node scripts/at-agent-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.AT_AGENT_WALK_OUT || join("/tmp/kumi-at-agent-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 假模型：系统提示词里有「被点名回答」= 被点名的 Agent；「调用工具」先调确认类工具（等人确认）
const bodies = [];
// 去掉请求末尾的回复语言提醒（只在请求里，不是用户说的话）
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const isTitle = (j) => (j.messages ?? []).some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOf(m)));
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", async () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const msgs = j.messages ?? [];
    const system = textOf(msgs.find((m) => m.role === "system"));
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    let step = { text: system.includes("## 被点名回答") ? `[被点名] ${j.model} 看过了。` : "主 Agent 写好了一版。" };
    if (isTitle(j)) step = { text: "点名走查" };
    else if (msgs.at(-1)?.role === "tool") step = { text: "工具已经执行。" };
    else if (textOf(lastUser).includes("调用工具")) {
      const tool = (j.tools ?? []).map((t) => t.function?.name).find((n) => n?.startsWith("tool_"));
      if (tool) step = { tool };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.tool) {
      chunk({ tool_calls: [{ index: 0, id: `call_${bodies.length}`, type: "function", function: { name: step.tool, arguments: "{}" } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: step.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelPort = model.address().port;
const modelBase = `http://127.0.0.1:${modelPort}/v1`;

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-atagentwalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", ALLOW_PRIVATE_NETWORK: "true" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
const passed = [];
let browser;
let n = 0;
const LONG = "品牌审核员（只看语气、禁用词与品牌调性）";
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  p.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[控制台] ${m.text()}`));
  const shot = async (name) => {
    await p.waitForTimeout(350);
    await p.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  const step = async (name, fn) => {
    try {
      await fn();
      passed.push(name);
      await shot(name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };
  const check = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };
  const api = (method, path, body) =>
    p.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const until = async (cond, ms = 15000) => {
    const end = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error("等待超时");
      await new Promise((r) => setTimeout(r, 80));
    }
  };
  /**
   * 几何（方案 A）：弹出层完整落在窗口里、不被盖住；页面与正文列没有横向滚动；输入框底栏没有元素超出输入框、两两不重叠；
   * 点名标记在输入框里、在文字前面、名字看得到、× 命中区 ≥ 24px；上方一行不超出输入框、「改回」按钮完整可见、不压住说明；
   * 页头「与 X」不溢出、名字看得到；气泡里的「↪ Y」不溢出气泡、署名不溢出正文列；回复下面的操作行不换行。
   */
  const geometry = async (label, popupSel) => {
    const g = await p.evaluate((sel) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const r = (el) => el && el.getBoundingClientRect();
      const visible = (el) => {
        const x = el && r(el);
        return !!x && x.width > 0 && x.height > 0 && getComputedStyle(el).visibility !== "hidden";
      };
      const inside = (a, b) => a.left >= b.left - 1 && a.right <= b.right + 1;
      const overlap = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      const pop = sel ? document.querySelector(sel) : null;
      const pr = r(pop);
      const root = document.querySelector("[data-composer-root]");
      const rr = r(root);
      const hit = pr ? document.elementFromPoint(pr.left + pr.width / 2, pr.top + Math.min(20, pr.height / 2)) : null;
      const overflowing = root ? [...root.querySelectorAll("button, [data-mention-token]")].filter((b) => visible(b) && !inside(r(b), rr)).map((b) => b.getAttribute("aria-label") || b.textContent.trim().slice(0, 20)) : [];
      const bar = [document.querySelector("[data-reasoning]"), document.querySelector("[data-approval-mode]"), root?.querySelector('[aria-label="发送"], [aria-label="停止运行"], [aria-label="发送中…"], [aria-label="Send"], [aria-label="送信"]')].filter(visible);
      const overlaps = [];
      for (let i = 0; i < bar.length; i++) for (let j = i + 1; j < bar.length; j++) if (overlap(r(bar[i]), r(bar[j]))) overlaps.push(`${bar[i].getAttribute("aria-label")} × ${bar[j].getAttribute("aria-label")}`);
      // 点名标记
      const tok = document.querySelector("[data-mention-token]");
      const area = document.querySelector("textarea[data-composer]");
      const tokBox = visible(tok) ? r(tok) : null;
      const tokName = tok?.querySelector("[data-mention-name]");
      const tokX = tok?.querySelector("button");
      const token = tokBox && {
        inRoot: inside(tokBox, rr),
        // 文字前面：同一行在左边，或放不下时在上一行
        beforeText: tokBox.right <= r(area).left + 1 || tokBox.bottom <= r(area).top + 1,
        // 文字没被挤成一条缝
        areaW: r(area).width,
        name: visible(tokName) ? r(tokName).width : 0,
        x: visible(tokX) ? { w: r(tokX).width, h: r(tokX).height } : null,
      };
      // 上方一行
      const note = document.querySelector("[data-mention-note]");
      const noteBtn = note?.querySelector("button");
      const noteText = note?.querySelector("span.truncate");
      const noteLine = visible(note) && {
        inRoot: inside(r(note), rr),
        btnVisible: visible(noteBtn) && r(noteBtn).right <= rr.right + 1 && r(noteBtn).width >= 24,
        btnOverText: visible(noteText) && visible(noteBtn) ? overlap(r(noteText), r(noteBtn)) : false,
        textW: visible(noteText) ? r(noteText).width : 0,
      };
      // 页头
      const header = document.querySelector("header");
      const ident = document.querySelector("[data-session-agent]");
      const identName = ident?.querySelector("span.truncate");
      const head = visible(ident) && {
        overflow: header.scrollWidth - header.clientWidth,
        inHeader: inside(r(ident), r(header)),
        name: visible(identName) ? r(identName).width : 0,
        chevron: !!ident.querySelector(".lucide-chevron-down"),
      };
      // 转录
      const column = document.querySelector("[data-transcript]");
      const cr = r(column);
      const marks = [...document.querySelectorAll("[data-user-mention], [data-agent-byline]")].filter(visible).filter((el) => cr && !inside(r(el), cr)).map((el) => el.textContent.trim().slice(0, 20));
      const bubbles = [...document.querySelectorAll("[data-user-mention]")].filter(visible).filter((el) => !inside(r(el), r(el.closest("[data-content]")))).length;
      const scroller = column?.closest("[data-scroll-root], main, .overflow-y-auto");
      const rows = [...document.querySelectorAll("[data-message-actions]")].filter(visible);
      const wrapped = rows.filter((row) => {
        const mids = [...row.children].filter(visible).map((c) => r(c).top + r(c).height / 2);
        return mids.length && Math.max(...mids) - Math.min(...mids) > 2;
      }).length;
      return {
        oldBadge: document.querySelectorAll("[data-agent-badge], [data-responder]").length,
        token,
        noteLine,
        head,
        vw,
        vh,
        scrollW: document.documentElement.scrollWidth,
        columnScroll: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
        pop: pr && { top: pr.top, bottom: pr.bottom, left: pr.left, right: pr.right, height: pr.height },
        popCovered: !!pop && !!hit && !pop.contains(hit),
        overflowing,
        overlaps,
        marks,
        bubbles,
        wrapped,
      };
    }, popupSel ?? null);
    check(g.scrollW <= g.vw, `${label}：页面有横向滚动（${g.scrollW} > ${g.vw}）`);
    check(g.columnScroll <= 1, `${label}：正文列有横向滚动（${g.columnScroll}px）`);
    check(!g.oldBadge, `${label}：底栏还有 Agent`);
    check(!g.overflowing.length, `${label}：输入框里有元素超出：${g.overflowing.join("、")}`);
    check(!g.overlaps.length, `${label}：底栏元素重叠：${g.overlaps.join("、")}`);
    if (g.token) {
      check(g.token.inRoot && g.token.beforeText, `${label}：点名标记不在输入框开头：${JSON.stringify(g.token)}`);
      check(g.token.name >= 24, `${label}：点名标记看不到名字（${g.token.name}px）`);
      check(g.token.areaW >= 150, `${label}：点名后输入框被挤窄了（${g.token.areaW}px）`);
      check(!g.token.x || (g.token.x.w >= 24 && g.token.x.h >= 24), `${label}：× 命中区太小 ${JSON.stringify(g.token.x)}`);
    }
    if (g.noteLine) {
      check(g.noteLine.inRoot, `${label}：输入框上方一行超出输入框`);
      check(g.noteLine.btnVisible && !g.noteLine.btnOverText, `${label}：「改回」按钮看不全或压住说明 ${JSON.stringify(g.noteLine)}`);
      check(g.noteLine.textW >= 40, `${label}：上方一行的说明被挤没了（${g.noteLine.textW}px）`);
    }
    if (g.head) {
      check(g.head.overflow <= 1 && g.head.inHeader, `${label}：页头溢出 ${JSON.stringify(g.head)}`);
      check(g.head.name >= 24, `${label}：页头看不到 Agent 名字（${g.head.name}px）`);
      check(!g.head.chevron, `${label}：页头的 Agent 还有 ⌄`);
    }
    check(!g.marks.length, `${label}：「↪ Y」或署名溢出正文列：${g.marks.join("、")}`);
    check(!g.bubbles, `${label}：「↪ Y」溢出气泡`);
    check(!g.wrapped, `${label}：回复下面的操作行换行了（${g.wrapped} 行）`);
    if (popupSel) {
      check(g.pop, `${label}：没有找到弹出层 ${popupSel}`);
      check(g.pop.top >= 0 && g.pop.bottom <= g.vh && g.pop.left >= 0 && g.pop.right <= g.vw, `${label}：弹出层被窗口裁掉 ${JSON.stringify(g.pop)}（窗口 ${g.vw}×${g.vh}）`);
      check(!g.popCovered, `${label}：弹出层被别的元素盖住`);
      check(g.pop.height >= 120, `${label}：弹出层太矮（${g.pop.height}px）`);
    }
    return g;
  };
  const box = () => p.locator("textarea[data-composer]");
  const settled = async (sid, ms = 20000) => {
    await until(async () => !(await api("GET", `/sessions/${sid}`)).body?.session?.activeRun, ms);
    await until(async () => !(await p.locator('[aria-label="停止运行"], [data-run-status]').count()), ms);
  };
  const lastBody = () => bodies.filter((b) => !isTitle(b)).at(-1) ?? {};
  const lastSystem = () => textOf((lastBody().messages ?? []).find((m) => m.role === "system"));
  const runs = async (sid) => (await api("GET", `/sessions/${sid}`)).body.runs;
  const lastByline = async () => {
    const b = p.locator("[data-agent-byline]").last();
    // 头像里有名称首字（aria-hidden），只取名字那一段
    return { kind: await b.getAttribute("data-agent-byline"), text: (await b.locator("span.min-w-0").innerText()).trim(), tag: (await b.locator("[data-mention-tag]").count()) ? (await b.locator("[data-mention-tag]").innerText()).trim() : null };
  };
  const live = () => p.evaluate(() => document.querySelector("[data-composer-wrap] [aria-live]")?.textContent ?? "");
  /** 输入框里打 @ + 查询词，Enter 点名 */
  const atMention = async (q) => {
    await box().focus();
    await p.keyboard.type("@" + q);
    await p.locator("[data-reference-picker]").waitFor();
    await p.waitForTimeout(400);
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-token]").waitFor();
  };
  /** 「+」菜单 →「请其他 Agent 回答」（只用键盘）：搜索、Enter 点名 */
  const plusMention = async (q, { keep = false } = {}) => {
    await p.locator("[data-composer-root] button[aria-haspopup=menu]").first().focus();
    await p.keyboard.press("Enter");
    await p.getByRole("menuitem", { name: /请其他 Agent 回答|Ask another agent|ほかのエージェントに聞く/ }).focus();
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-picker]").waitFor();
    await until(() => p.evaluate(() => !!document.activeElement?.closest("[data-mention-picker]")), 2000).catch(() => {
      throw new Error("「请其他 Agent 回答」打开后焦点不在它的搜索框");
    });
    if (keep) return;
    await p.keyboard.type(q);
    await p.waitForTimeout(200);
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-picker]").waitFor({ state: "detached" });
    await p.locator("[data-mention-token]").waitFor();
  };
  /** 发一条，拿到发给运行接口的请求体 */
  const sendAndCapture = async (text) => {
    const req = p.waitForRequest((r) => r.method() === "POST" && /\/api\/sessions\/[^/]+\/runs$/.test(r.url()));
    if (text !== null) await p.keyboard.type(text);
    await p.keyboard.press("Enter");
    return (await req).postDataJSON();
  };

  // ---- 注册、模型连接、三个 Agent（X 主 Agent 带要确认的工具；Y 名字很长；Z）、一份页面资产
  await p.goto(base);
  await p.locator("input").first().fill("所有者");
  await p.locator('input[type="email"]').fill("owner@example.com");
  await p.locator('input[type="password"]').fill("at-agent-pass-1");
  await p.locator('button[type="submit"]').click();
  await p.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });
  const prov = await api("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-x", supportsReasoning: true }, secret: "sk-walk" });
  check(prov.status === 201, "建模型连接失败：" + JSON.stringify(prov.body));
  const tool = await api("POST", "/resources", { kind: "tool", name: "发布到渠道", data: { description: "把内容发布到外部渠道（需要确认）", type: "http", url: `http://127.0.0.1:${modelPort}/tool`, method: "POST", schema: { type: "object", properties: {} }, approval: true } });
  const mk = async (name, model, extra = {}) => {
    const r = await api("POST", "/resources", { kind: "agent", name, data: { description: `${name}：负责这一块`, prompt: `你是${name}。`, providerId: prov.body.id, model, sandboxTools: false, reasoningLevel: "off", ...extra } });
    check(r.body?.id, "建 Agent 失败：" + JSON.stringify(r.body));
    await api("POST", `/agents/${r.body.id}/publish`, {});
    return r.body;
  };
  const X = await mk("营销助手", "fake-x", { toolIds: [tool.body?.id].filter(Boolean) });
  const Y = await mk(LONG, "fake-review", { color: "teal", soloMode: true });
  const Z = await mk("数据分析", "fake-data", { color: "violet" });
  await api("POST", "/resources", { kind: "artifact", name: "Q3 投放复盘", data: { format: "html", content: "<h1>Q3</h1>", description: "第三季度复盘", agentId: "", sessionId: "" } });
  const LONG_DESC = "最近 7 天 vs 前 7 天 · 转化概览 示例数据（DEMO_ONLY）· 转化事件 purchase · 时区 Asia/Tokyo · 无币种信息 · 渠道 Meta / Google / LINE / TikTok 全部汇总后的结论与下一步建议";
  await api("POST", "/resources", { kind: "artifact", name: "转化概览 KPI", data: { format: "html", content: "<h1>KPI</h1>", description: LONG_DESC, agentId: "", sessionId: "" } });


  // ---- 首页问 Kumi（单一主助手 S1-3，效果图 11）：没有 Agent 选择；@ 分「交给 Agent 回答」「资产」两组，选了 Agent 这一条由它回答
  let sid = "";
  await step("首页-@分两组", async () => {
    await p.goto(base + "/#/");
    await p.reload();
    await box().waitFor();
    check((await box().getAttribute("placeholder")) === "问 Kumi…", "首页占位不是「问 Kumi…」");
    check(!(await p.getByRole("button", { name: "选择 Agent" }).count()), "首页还有 Agent 选择");
    await box().focus();
    await p.keyboard.type("@");
    await p.locator("[data-reference-picker]").waitFor();
    await until(async () => (await p.locator("[data-reference-picker]").innerText()).includes("Q3 投放复盘"), 5000);
    const text = await p.locator("[data-reference-picker]").innerText();
    check(text.includes("交给 Agent 回答") && text.includes("资产") && text.includes("Enter 提及 / 引用"), "首页 @ 选择器没有分两组 / 页脚：" + text.slice(0, 200));
    check(text.includes("营销助手") && !/(^|\n)Kumi(\n|$)/.test(text), "「交给 Agent 回答」应列营销助手、不列 Kumi：" + text.slice(0, 200));
    const tabs = await p.locator("[data-reference-picker] [aria-pressed]").allInnerTexts();
    check(tabs.includes("Agent"), "首页 @ 的类型筛选应有 Agent");
    await geometry("首页 @ 选择 1280×800", "[data-reference-picker]");
    await shot("首页-@分两组-展开");
    await p.keyboard.press("Escape");
    await box().fill("");
  });
  await step("首页-@营销助手后输入框开头是标记", async () => {
    await box().focus();
    await p.keyboard.type("@营销");
    await p.locator("[data-reference-picker]").waitFor();
    await until(async () => (await p.locator('[data-reference-picker] [data-picker-action="mention"]').count()) >= 1, 5000);
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-token]").waitFor();
    check((await box().getAttribute("placeholder")) === "给 营销助手 发消息", "提示语没有换成营销助手：" + (await box().getAttribute("placeholder")));
    const note = (await p.locator("[data-mention-note]").innerText()).replace(/\s+/g, " ");
    check(note.includes("这条由 营销助手 回答") && note.includes("改回Kumi"), "上方一行不对：" + note);
    await geometry("首页 @营销助手 1280×800");
  });
  await step("首页-第一条由营销助手回答、会话属于Kumi", async () => {
    const before = bodies.length;
    await p.waitForTimeout(300);
    await box().fill("写一版十一月的投放文案");
    await box().press("Enter");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    const homeSid = p.url().split("#/c/")[1].split(/[/?]/)[0];
    await until(() => bodies.length > before);
    await settled(homeSid);
    check((await lastByline()).text === "营销助手", "首页 @ 的第一条署名不是营销助手：" + (await lastByline()).text);
    const boot = (await api("GET", "/bootstrap")).body;
    const detail = (await api("GET", `/sessions/${homeSid}`)).body;
    check(detail.session.agentId === boot.assistant.agentId, "首页建的会话应属于 Kumi");
    // Kumi 会话页头只有会话名 + Kumi 标志（一致性审查附录 A-2），名字在 title 里
    check(((await p.locator("[data-session-agent]").getAttribute("title")) ?? "").includes("Kumi"), "页头应有 Kumi 标志");
  });
  // 下面走会话里的点名：用营销助手自己的会话（会话的主 Agent 是 X）
  await step("X的会话-第一轮", async () => {
    const r = await api("POST", "/sessions", { agentId: X.id });
    check(r.status === 201, "建营销助手的会话失败：" + JSON.stringify(r.body));
    sid = r.body.id;
    await p.goto(base + `/#/c/${sid}`);
    await box().waitFor();
    const before = bodies.length;
    await box().fill("写一版十一月的投放文案");
    await box().press("Enter");
    await until(() => bodies.length > before);
    await settled(sid);
    check((await lastByline()).text === "营销助手", "第一轮署名不是主 Agent");
  });

  // ---- 会话：页头是身份（与 X，无 ⌄，点开小卡片）；底栏没有 Agent
  await step("会话-页头与X点开小卡片", async () => {
    const ident = p.locator("[data-session-agent]");
    check((await ident.innerText()).replace(/\s+/g, " ").includes("与 营销助手") || (await ident.innerText()).includes("营销助手"), "页头没有「与 营销助手」");
    check((await ident.getAttribute("title")) === "营销助手\n这个会话的 Agent · 建好后不能更换", "页头悬停说明不对：" + (await ident.getAttribute("title")));
    check(!(await ident.locator(".lucide-chevron-down").count()), "页头的 Agent 还有 ⌄");
    await ident.focus();
    await p.keyboard.press("Enter");
    await p.getByRole("button", { name: "编辑 Agent" }).waitFor();
    await shot("会话-页头小卡片");
    await p.keyboard.press("Escape");
    check(!(await p.locator("[data-agent-badge], [data-responder]").count()), "底栏还有 Agent");
    await geometry("会话 默认 1280×800");
  });

  // ---- 打 @ → 两组 → 选 Y：输入框开头「↪ Y ×」、上方一行；退格改回
  await step("会话-打@分两组", async () => {
    await box().focus();
    await p.keyboard.type("@pinpai");
    await p.locator("[data-reference-picker]").waitFor();
    await until(async () => (await p.locator("[data-reference-picker]").innerText()).includes(LONG), 5000);
    const text = await p.locator("[data-reference-picker]").innerText();
    check(text.includes("交给 Agent 回答") && text.includes("提及或引用") && text.includes("Enter 提及 / 引用"), "@ 选择器没有分两组 / 标题 / 页脚：" + text.slice(0, 200));
    check((await p.locator('[data-reference-picker] [data-picker-action="mention"]').count()) >= 1, "Agent 行尾没有「提及」");
    await geometry("会话 @ 选择 1280×800", "[data-reference-picker]");
  });
  await step("会话-选中Y后输入框开头是标记", async () => {
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-token]").waitFor();
    check((await box().inputValue()) === "", "「@查询词」没有删掉");
    check((await box().getAttribute("placeholder")) === `给 ${LONG} 发消息`, "提示语没有换成 Y：" + (await box().getAttribute("placeholder")));
    const note = (await p.locator("[data-mention-note]").innerText()).replace(/\s+/g, " ");
    check(note.includes(`这条由 ${LONG} 回答`) && note.includes("改回营销助手"), "上方一行不对：" + note);
    check(note.includes("思考等级与确认方式按它的设置"), "宽屏上方一行没有写按 Y 的设置：" + note);
    check((await p.locator("[data-mention-token] button").getAttribute("aria-label")) === "改回由「营销助手」回答", "× 的读屏名不对");
    check((await p.locator("[data-mention-token]").locator(".lucide-chevron-down").count()) === 0, "点名标记不该有 ⌄");
    check((await p.locator("[data-approval-mode]").getAttribute("title"))?.startsWith(`这条按「${LONG}」的设置`), "确认方式没有说明按 Y 的设置");
    check((await live()) === `这条由「${LONG}」回答`, "读屏没有播「这条由 Y 回答」：" + (await live()));
    await geometry("会话 点名 Y 1280×800");
  });
  await step("会话-光标在开头按退格改回", async () => {
    await box().focus();
    await p.keyboard.press("Backspace");
    await p.locator("[data-mention-token]").waitFor({ state: "detached" });
    check(!(await p.locator("[data-mention-note]").count()), "退格后上方一行还在");
    check((await live()) === "已改回由「营销助手」回答", "读屏没有播改回：" + (await live()));
    // 有字时光标不在开头：退格删字，不改回
    await atMention("pinpai");
    await p.keyboard.type("ab");
    await p.keyboard.press("Backspace");
    check((await box().inputValue()) === "a" && (await p.locator("[data-mention-token]").count()), "光标不在开头时退格不该改回");
    await box().fill("");
  });
  await step("会话-Y回答这一条（请求带agentId）", async () => {
    const before = bodies.length;
    const body = await sendAndCapture("上面这版文案看看语气");
    check(body.agentId === Y.id, "发给运行接口的请求没有带 agentId=Y：" + JSON.stringify(body));
    await until(() => bodies.length > before);
    await settled(sid);
    check(lastBody().model === "fake-review", "这一条不是 Y 的模型：" + lastBody().model);
    check(lastSystem().includes("## 被点名回答"), "Y 的系统提示词没有「被点名回答」一节");
    const mark = p.locator("[data-content] [data-user-mention]").last();
    check((await mark.innerText()).includes(LONG), "用户气泡里没有「↪ Y」");
    check(await mark.locator(".lucide-corner-down-right").count(), "气泡里的标记没有 ↪");
    const by = await lastByline();
    check(by.kind === "mentioned" && by.text === LONG && by.tag === "提及", "署名不是 Y 或没有「提及」：" + JSON.stringify(by));
    check((await runs(sid)).at(-1).agentId === Y.id, "runs.agentId 不是 Y");
    await geometry("会话 Y 答完 1280×800");
  });
  await step("会话-发送后改回主Agent", async () => {
    check(!(await p.locator("[data-mention-token]").count()), "发送后输入框开头还有点名");
    check(!(await p.locator("[data-mention-note]").count()), "发送后上方一行还在");
    check((await box().getAttribute("placeholder")).startsWith("给 营销助手 发消息，@ 提及其他 Agent 或引用资产"), "提示语没有回到主 Agent：" + (await box().getAttribute("placeholder")));
    check((await live()) === "已改回由「营销助手」回答", "读屏没有播改回：" + (await live()));
  });
  await step("会话-↑取回上一条连同点名", async () => {
    await box().focus();
    await p.keyboard.press("ArrowUp");
    await p.locator("[data-mention-token]").waitFor();
    check((await box().inputValue()) === "上面这版文案看看语气", "↑ 没有取回上一条：" + (await box().inputValue()));
    check((await p.locator("[data-mention-token]").innerText()).includes(LONG), "↑ 没有取回点名");
    await box().fill("");
    await p.keyboard.type("再给两条替代说法");
    const before = bodies.length;
    const body = await sendAndCapture(null);
    check(body.agentId === Y.id, "取回的点名没有随请求发出");
    await until(() => bodies.length > before);
    await settled(sid);
    check(lastBody().model === "fake-review", "取回点名后的这一条不是 Y 答的");
  });
  await step("会话-重新生成Y的回答仍由Y答", async () => {
    const before = (await runs(sid)).length;
    await p.getByRole("button", { name: "重新生成" }).last().focus();
    await p.keyboard.press("Enter");
    await until(async () => (await runs(sid)).length > before);
    await settled(sid);
    check((await runs(sid)).at(-1).agentId === Y.id, "重新生成没有沿用 Y");
  });
  await step("会话-×键盘可达改回再问", async () => {
    await box().focus();
    await p.keyboard.press("ArrowUp");
    await p.locator("[data-mention-token]").waitFor();
    await box().fill("");
    await box().focus();
    await p.keyboard.press("Shift+Tab");
    check((await p.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "改回由「营销助手」回答", "Shift+Tab 没有到 ×");
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-token]").waitFor({ state: "detached" });
    await until(() => p.evaluate(() => !!document.activeElement?.hasAttribute("data-composer")), 1500).catch(() => {
      throw new Error("× 之后焦点没回到输入框");
    });
    const before = bodies.length;
    const body = await sendAndCapture("按审核意见改一版");
    check(!("agentId" in body), "没点名时请求不该带 agentId");
    await until(() => bodies.length > before);
    await settled(sid);
    check(lastBody().model === "fake-x", "改回后不是 X 答的");
    check(lastSystem().includes("## 会话里的其他 Agent"), "主 Agent 的系统提示词没有「会话里的其他 Agent」一节");
    check((await lastByline()).kind === "main", "署名没有回到主 Agent");
  });
  await step("会话-上方一行的改回按钮", async () => {
    await atMention("pinpai");
    await p.locator("[data-mention-note] button").focus();
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-token]").waitFor({ state: "detached" });
  });
  await step("会话-+菜单请其他Agent回答插入同样的标记", async () => {
    await plusMention("pinpai", { keep: true });
    const text = await p.locator("[data-mention-picker]").innerText();
    check(text.includes("交给 Agent 回答") && !text.includes("营销助手"), "「请其他 Agent 回答」不该列主 Agent：" + text.slice(0, 200));
    await geometry("会话 +菜单点名 1280×800", "[data-mention-picker]");
    await p.keyboard.type("品牌审核员");
    await p.waitForTimeout(200);
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-token]").waitFor();
    check((await p.locator("[data-mention-token]").innerText()).includes(LONG), "「+」菜单选的没有放进输入框开头");
    // 已点名时再打开：它标「当前」
    await plusMention("", { keep: true });
    check((await p.locator("[data-mention-picker]").innerText()).includes("当前"), "当前点名的 Agent 没有标「当前」");
    await p.keyboard.press("Escape");
    await box().focus();
    await p.keyboard.press("Backspace");
    await p.locator("[data-mention-token]").waitFor({ state: "detached" });
  });
  await step("会话-编辑重发换成Z", async () => {
    await p.getByRole("button", { name: "编辑重发" }).last().focus();
    await p.keyboard.press("Enter");
    await p.getByText("原消息：", { exact: false }).waitFor();
    await plusMention("数据");
    check((await p.locator("[data-mention-token]").innerText()).includes("数据分析"), "编辑框开头没有换成 Z");
    const before = (await runs(sid)).length;
    await box().focus();
    await p.keyboard.press("Enter");
    await until(async () => (await runs(sid)).length > before);
    await settled(sid);
    check((await runs(sid)).at(-1).agentId === Z.id, "编辑重发没有换成 Z");
    check((await lastByline()).text === "数据分析", "署名不是 Z");
    check(!(await p.locator("[data-mention-token]").count()), "编辑重发后没有改回主 Agent");
  });
  await step("会话-运行中不能点名", async () => {
    await box().fill("调用工具");
    await box().press("Enter");
    await p.locator("[data-approval]").first().waitFor({ timeout: 20000 });
    await box().focus();
    await p.keyboard.type("@");
    await p.waitForTimeout(300);
    check(!(await p.locator("[data-reference-picker]").count()), "运行中打 @ 还会打开选择器");
    // 运行中「+」菜单能打开（走查 11 S7：附件随插话发出），但「请其他 Agent 回答」不能点
    await p.locator("[data-composer-root] button[aria-haspopup=menu]").first().click();
    const askOther = p.getByRole("menuitem", { name: /请其他 Agent 回答/ });
    await askOther.waitFor({ timeout: 5000 });
    check((await askOther.getAttribute("aria-disabled")) === "true", "运行中「+」菜单里「请其他 Agent 回答」还能点");
    check((await p.getByRole("menuitem", { name: /上传附件/ }).getAttribute("aria-disabled")) !== "true", "运行中「+」菜单里「上传附件」不能点");
    await p.keyboard.press("Escape");
    await box().fill("");
    await geometry("会话 运行中 1280×800");
    await p.getByRole("button", { name: "拒绝" }).first().click();
    await settled(sid);
  });
  await step("会话-@选择的Agent筛选只列Agent", async () => {
    await box().focus();
    await p.keyboard.type("@");
    const picker = p.locator("[data-reference-picker]");
    await picker.waitFor();
    const tabs = await picker.locator("[aria-pressed]").allInnerTexts();
    check(JSON.stringify(tabs) === JSON.stringify(["全部", "Agent", "页面", "文件", "消息", "数据表", "目录"]), "类型筛选不对：" + tabs.join(" / "));
    await picker.locator("[aria-pressed]", { hasText: /^Agent$/ }).click();
    await until(async () => (await picker.locator("[aria-pressed=true]").innerText()) === "Agent", 3000);
    const text = await picker.innerText();
    check(text.includes(LONG) && text.includes("数据分析"), "Agent 筛选下没有列出 Agent");
    check(!text.includes("Q3 投放复盘"), "Agent 筛选下还列着资产");
    await shot("会话-@选择-Agent筛选");
    await picker.locator("[aria-pressed]", { hasText: /^全部$/ }).click();
    await until(async () => (await picker.innerText()).includes("转化概览 KPI"), 5000);
    const meta = picker.locator('[role="option"]', { hasText: "转化概览 KPI" }).locator("span.truncate").last();
    check(await meta.evaluate((el) => el.scrollWidth > el.clientWidth + 1), "说明行没有被截断，换更长的说明再测");
    const title = await meta.evaluate((el) => el.closest("[title]")?.getAttribute("title") ?? "");
    check(title.includes(LONG_DESC), "截断的说明悬停看不到全文：" + title.slice(0, 80));
    await p.keyboard.press("Escape");
    await box().fill("");
  });

  // ---- 尺寸：1280×800、1280×640、420×800、390×844
  for (const [w, h] of [[1280, 800], [1280, 640], [420, 800], [390, 844]]) {
    await step(`尺寸 ${w}×${h}-会话 @选择`, async () => {
      await p.setViewportSize({ width: w, height: h });
      await p.waitForTimeout(200);
      await p.goto(base + `/#/c/${sid}`);
      await box().waitFor();
      await geometry(`会话 默认 ${w}×${h}`);
      await box().focus();
      await p.keyboard.type("@");
      await p.locator("[data-reference-picker]").waitFor();
      await geometry(`会话 @ 选择 ${w}×${h}`, "[data-reference-picker]");
      await shot(`尺寸 ${w}×${h}-会话 @选择-展开`);
      await p.keyboard.press("Escape");
      await box().fill("");
    });
    await step(`尺寸 ${w}×${h}-会话 +菜单点名`, async () => {
      await plusMention("", { keep: true });
      await geometry(`会话 +菜单点名 ${w}×${h}`, "[data-mention-picker]");
      await p.keyboard.type("品牌审核员");
      await p.waitForTimeout(300);
      await p.keyboard.press("Enter");
      await p.locator("[data-mention-token]").waitFor();
      check((await p.locator("[data-mention-token]").innerText()).includes(LONG), "点名的不是长名字的 Y");
      await geometry(`会话 点名长名字 ${w}×${h}`);
      await p.keyboard.type("看一下这版的品牌调性有没有问题，顺便检查一下禁用词");
      await geometry(`会话 点名长名字 + 长文字 ${w}×${h}`);
      await shot(`尺寸 ${w}×${h}-会话 点名`);
      await box().fill("");
      await box().press("Backspace");
      await p.locator("[data-mention-token]").waitFor({ state: "detached" });
    });
    await step(`尺寸 ${w}×${h}-会话 页头小卡片`, async () => {
      await p.locator("[data-session-agent]").focus();
      await p.keyboard.press("Enter");
      await p.getByRole("button", { name: "编辑 Agent" }).waitFor();
      await geometry(`会话 页头 ${w}×${h}`, "[data-slot=popover-content]");
      await shot(`尺寸 ${w}×${h}-会话 页头小卡片`);
      await p.keyboard.press("Escape");
    });
    await step(`尺寸 ${w}×${h}-首页`, async () => {
      await p.goto(base + `/#/?agent=${X.id}`);
      await box().waitFor();
      await p.locator("[data-mention-token]").waitFor();
      await geometry(`首页 ${w}×${h}`);
      await shot(`尺寸 ${w}×${h}-首页`);
      await box().focus();
      await p.keyboard.type("@");
      await p.locator("[data-reference-picker]").waitFor();
      await geometry(`首页 @ 选择 ${w}×${h}`, "[data-reference-picker]");
      await shot(`尺寸 ${w}×${h}-首页 @选择-展开`);
      await p.keyboard.press("Escape");
      await box().fill("");
    });
  }
  await p.setViewportSize({ width: 1280, height: 800 });

  // ---- 中英日截图：页头、点名后的输入框与转录、@ 选择、「+」菜单点名、首页
  for (const lang of ["en", "ja", "zh"]) {
    await step(`截图-${lang}-会话 点名与转录`, async () => {
      await api("PATCH", "/auth/locale", { locale: lang });
      await p.evaluate((l) => localStorage.setItem("kumi-locale", l), lang);
      await p.goto(base + `/#/c/${sid}`);
      await p.reload();
      await box().waitFor();
      check((await p.evaluate(() => document.documentElement.lang)).startsWith(lang), "界面语言没有切到 " + lang);
      await p.locator("[data-user-mention]").first().scrollIntoViewIfNeeded();
      await plusMention("品牌审核员");
      await geometry(`${lang} 会话 点名`);
      for (const [vw, vh] of [[420, 800], [390, 844]]) {
        await p.setViewportSize({ width: vw, height: vh });
        await p.waitForTimeout(300);
        await geometry(`${lang} 会话 点名 ${vw}`);
        await shot(`${lang}-会话 点名-${vw}`);
      }
      await p.setViewportSize({ width: 1280, height: 800 });
    });
    await step(`截图-${lang}-会话 @选择`, async () => {
      await box().focus();
      await p.keyboard.press("Backspace");
      await p.keyboard.type("@");
      await p.locator("[data-reference-picker]").waitFor();
      await geometry(`${lang} 会话 @ 选择`, "[data-reference-picker]");
      await shot(`${lang}-会话 @选择-展开`);
      await p.keyboard.press("Escape");
      await box().fill("");
    });
    await step(`截图-${lang}-会话 页头小卡片`, async () => {
      await p.locator("[data-session-agent]").focus();
      await p.keyboard.press("Enter");
      await p.locator("[data-slot=popover-content]").waitFor();
      await geometry(`${lang} 会话 页头`, "[data-slot=popover-content]");
      await shot(`${lang}-会话 页头小卡片`);
      await p.keyboard.press("Escape");
    });
    await step(`截图-${lang}-首页`, async () => {
      await p.goto(base + `/#/?agent=${X.id}`);
      await box().waitFor();
      await geometry(`${lang} 首页`);
      await shot(`${lang}-首页`);
    });
  }
} catch (e) {
  errors.push(`[走查中断] ${e.stack ?? e}`);
} finally {
  await browser?.close();
  server.kill();
  model.close();
}
console.log(`截图：${out}`);
console.log(`通过 ${passed.length} 步`);
if (errors.length) {
  console.error(`有 ${errors.length} 处问题：\n` + errors.join("\n"));
  process.exitCode = 1;
} else console.log("@ Agent 走查全部通过");
