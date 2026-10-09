// 会话里 @ 点名 Agent 走查（docs/superpowers/specs/2026-10-08-at-agent-design.md §10.3）：在临时数据目录上启动生产构建，模型是脚本里的
// 假 OpenAI 兼容服务（按系统提示词里有没有「被点名回答」一节分辨是谁在答）。只用键盘走：
//   首页 @ 出 Agent 组（选了 = 换开始用的 Agent）→ 会话里打 @ → 选 Y → 发送 → 用户气泡「@ Y」、署名是 Y →
//   不清选择再问一句（保持选中）→ 重新生成 Y 的回答（仍由 Y 答）→ × 回到 X 再问 → 编辑重发换成 Z → 运行中不能换回答者。
// 几何：1280×800、1280×640、420×800、390×844，首页居中与会话底部：@ 选择器（Agent 组 + 资产）、「谁来回答」选择器、底栏选中态（长名字截断、
// × 命中区 ≥ 24px、窄屏也看得到名字开头，与推理深度 / 确认方式 / 发送键不重叠）、气泡「@ Y」与署名不溢出正文列、回复下面的操作行不换行、
// 没有横向滚动。第三轮真实模型走查的修正：选择器里当前回答者标「当前」、@ 选择器的「Agent」筛选、截断的资产说明悬停看全文。
// 中英日各截一套图。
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
   * 几何：弹出层完整落在窗口里、不被盖住；页面与正文列没有横向滚动；输入框底栏没有元素超出输入框，
   * 底栏的「谁来回答」与推理深度、确认方式、发送键两两不重叠；× 命中区 ≥ 24px；气泡「@ Y」与署名不溢出正文列。
   */
  const geometry = async (label, popupSel) => {
    const g = await p.evaluate((sel) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const r = (el) => el && el.getBoundingClientRect();
      const pop = sel ? document.querySelector(sel) : null;
      const pr = r(pop);
      const root = document.querySelector("[data-composer-root]");
      const rr = r(root);
      const hit = pr ? document.elementFromPoint(pr.left + pr.width / 2, pr.top + Math.min(20, pr.height / 2)) : null;
      const visible = (el) => {
        const x = r(el);
        return x && x.width > 0 && x.height > 0 && getComputedStyle(el).visibility !== "hidden";
      };
      const overflowing = root ? [...root.querySelectorAll("button, [data-agent-badge]")].filter((b) => visible(b) && (r(b).right > rr.right + 1 || r(b).left < rr.left - 1)).map((b) => b.getAttribute("aria-label") || b.textContent.trim().slice(0, 20)) : [];
      const bar = [document.querySelector("[data-responder]"), document.querySelector("[data-reasoning]"), document.querySelector("[data-approval-mode]"), root?.querySelector('[aria-label="发送"], [aria-label="停止运行"], [aria-label="发送中…"]')].filter((el) => el && visible(el));
      const overlaps = [];
      for (let i = 0; i < bar.length; i++)
        for (let j = i + 1; j < bar.length; j++) {
          const a = r(bar[i]);
          const b = r(bar[j]);
          if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlaps.push(`${bar[i].getAttribute("data-responder") ? "谁来回答" : bar[i].getAttribute("aria-label")} × ${bar[j].getAttribute("aria-label") ?? "?"}`);
        }
      const x = document.querySelector("[data-responder] button + button");
      const xr = x && visible(x) ? r(x) : null;
      const column = document.querySelector("[data-transcript]");
      const cr = r(column);
      const marks = [...document.querySelectorAll("[data-user-mention], [data-agent-byline]")].filter(visible).filter((el) => cr && (r(el).right > cr.right + 1 || r(el).left < cr.left - 1)).map((el) => el.textContent.trim().slice(0, 20));
      const scroller = column?.closest("[data-scroll-root], main, .overflow-y-auto");
      // 底栏「谁来回答」的名字：窄屏也要看得到（截断也行）
      const nameEl = document.querySelector("[data-responder-name]");
      const nameBox = nameEl && visible(nameEl) ? r(nameEl) : null;
      // 回复下面的操作行：一行（所有按钮同一行），放不下时横向滑动
      const rows = [...document.querySelectorAll("[data-message-actions]")].filter(visible);
      const wrapped = rows.filter((row) => {
        // 同一行 = 垂直中线一致（时间是文字、按钮高 24px，上边不齐但中线齐）
        const mids = [...row.children].filter(visible).map((c) => r(c).top + r(c).height / 2);
        return mids.length && Math.max(...mids) - Math.min(...mids) > 2;
      }).length;
      return {
        hasResponder: !!document.querySelector("[data-responder]"),
        name: nameBox ? { w: nameBox.width, text: nameEl.textContent } : null,
        actionRows: rows.length,
        wrapped,
        vw,
        vh,
        scrollW: document.documentElement.scrollWidth,
        columnScroll: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
        pop: pr && { top: pr.top, bottom: pr.bottom, left: pr.left, right: pr.right, height: pr.height },
        popCovered: !!pop && !!hit && !pop.contains(hit),
        overflowing,
        overlaps,
        x: xr && { w: xr.width, h: xr.height },
        marks,
      };
    }, popupSel ?? null);
    check(g.scrollW <= g.vw, `${label}：页面有横向滚动（${g.scrollW} > ${g.vw}）`);
    check(g.columnScroll <= 1, `${label}：正文列有横向滚动（${g.columnScroll}px）`);
    check(!g.overflowing.length, `${label}：底栏有元素超出输入框：${g.overflowing.join("、")}`);
    check(!g.overlaps.length, `${label}：底栏元素重叠：${g.overlaps.join("、")}`);
    if (g.x) check(g.x.w >= 24 && g.x.h >= 24, `${label}：× 命中区太小（${g.x.w}×${g.x.h}）`);
    check(!g.marks.length, `${label}：「@ Y」或署名溢出正文列：${g.marks.join("、")}`);
    check(!g.hasResponder || (g.name && g.name.w >= 24), `${label}：底栏「谁来回答」看不到名字（${JSON.stringify(g.name)}）`);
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
    return { kind: await b.getAttribute("data-agent-byline"), text: (await b.locator("span.min-w-0").innerText()).trim(), title: await b.getAttribute("title") };
  };
  /** 底栏「谁来回答」：按键盘打开只列 Agent 的选择器，搜索、Enter 选中 */
  const pickResponder = async (q) => {
    await p.locator("[data-responder] button").first().focus();
    await p.keyboard.press("Enter");
    await p.locator("[data-responder-picker]").waitFor();
    await p.keyboard.type(q);
    await p.waitForTimeout(150);
    await p.keyboard.press("Enter");
    await p.locator("[data-responder-picker]").waitFor({ state: "detached" });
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

  // ---- 首页：@ 出 Agent 组；选了 = 换开始用的 Agent，不产生点名
  let sid = "";
  await step("首页-@出Agent组与资产", async () => {
    await p.goto(base + `/#/?agent=${X.id}`);
    await p.reload();
    await box().waitFor();
    await box().focus();
    await p.keyboard.type("@");
    await p.locator("[data-reference-picker]").waitFor();
    const text = await p.locator("[data-reference-picker]").innerText();
    for (const s of ["Agent", "数据分析", "资产库"]) check(text.includes(s), "首页 @ 选择里缺：" + s);
    await geometry("首页 @ 选择 1280×800", "[data-reference-picker]");
  });
  await step("首页-@选Agent等于换开始用的Agent", async () => {
    await p.keyboard.type("shuju");
    await p.waitForTimeout(400);
    await p.keyboard.press("Enter");
    await p.locator("[data-reference-picker]").waitFor({ state: "detached" });
    check((await box().inputValue()) === "", "选中后「@查询词」没有删掉：" + (await box().inputValue()));
    check((await p.locator('[aria-label="选择 Agent"]').innerText()).includes("数据分析"), "首页底栏没有换成数据分析");
    await p.goto(base + `/#/?agent=${X.id}`);
    await p.reload();
    await box().waitFor();
  });
  await step("首页-和主Agent开始会话", async () => {
    const before = bodies.length;
    await box().fill("写一版十一月的投放文案");
    await box().press("Enter");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    sid = p.url().split("#/c/")[1].split(/[/?]/)[0];
    await until(() => bodies.length > before);
    await settled(sid);
    check((await lastByline()).text === "营销助手", "第一轮署名不是主 Agent");
  });

  // ---- 会话：打 @ → 选 Y → 发送
  await step("会话-打@出Agent组", async () => {
    await box().focus();
    await p.keyboard.type("@pinpai");
    await p.locator("[data-reference-picker]").waitFor();
    await until(async () => (await p.locator("[data-reference-picker]").innerText()).includes(LONG), 5000);
    await geometry("会话 @ 选择 1280×800", "[data-reference-picker]");
  });
  await step("会话-选中Y后底栏换成Y", async () => {
    await p.keyboard.press("Enter");
    await p.locator('[data-responder="mentioned"]').waitFor();
    check((await box().inputValue()) === "", "「@查询词」没有删掉");
    check((await box().getAttribute("placeholder")) === `给 ${LONG} 发消息，@ 引用资产，/ 使用技能或模板`, "提示语没有换成 Y");
    check((await p.locator("[data-responder] button").first().getAttribute("title")) === `这条消息由「${LONG}」回答`, "底栏悬停说明不对");
    check((await p.locator("[data-responder] button").nth(1).getAttribute("aria-label")) === "改回由「营销助手」回答", "× 的读屏名不对");
    check((await p.locator("[data-approval-mode]").getAttribute("title"))?.startsWith(`这条按「${LONG}」的设置`), "确认方式没有说明按 Y 的设置");
    await geometry("会话 选中 Y 1280×800");
  });
  await step("会话-Y回答这一条并署名", async () => {
    const before = bodies.length;
    await p.keyboard.type("上面这版文案看看语气");
    await p.keyboard.press("Enter");
    await until(() => bodies.length > before);
    await settled(sid);
    check(lastBody().model === "fake-review", "这一条不是 Y 的模型：" + lastBody().model);
    check(lastSystem().includes("## 被点名回答"), "Y 的系统提示词没有「被点名回答」一节");
    const mark = p.locator("[data-user-mention]").last();
    check((await mark.innerText()).includes(`@ ${LONG}`), "用户气泡上没有「@ Y」");
    const by = await lastByline();
    check(by.kind === "mentioned" && by.text === LONG && by.title === "由你点名回答", "署名不是 Y：" + JSON.stringify(by));
    check((await runs(sid)).at(-1).agentId === Y.id, "runs.agentId 不是 Y");
    await geometry("会话 Y 答完 1280×800");
  });
  await step("会话-保持选中再问一句", async () => {
    check(await p.locator('[data-responder="mentioned"]').count(), "发送后底栏没有保持 Y");
    const before = bodies.length;
    await box().fill("再给两条替代说法");
    await box().press("Enter");
    await until(() => bodies.length > before);
    await settled(sid);
    check(lastBody().model === "fake-review", "保持选中的第二条不是 Y 答的");
  });
  await step("会话-重新生成Y的回答仍由Y答", async () => {
    const before = (await runs(sid)).length;
    await p.getByRole("button", { name: "重新生成" }).last().focus();
    await p.keyboard.press("Enter");
    await until(async () => (await runs(sid)).length > before);
    await settled(sid);
    check((await runs(sid)).at(-1).agentId === Y.id, "重新生成没有沿用 Y");
  });
  await step("会话-×回到主Agent再问", async () => {
    await p.locator("[data-responder] button").nth(1).focus();
    await p.keyboard.press("Enter");
    await p.locator('[data-responder="main"]').waitFor();
    await until(() => p.evaluate(() => !!document.activeElement?.hasAttribute("data-composer")), 1500).catch(() => {
      throw new Error("× 之后焦点没回到输入框");
    });
    const before = bodies.length;
    await p.keyboard.type("按审核意见改一版");
    await p.keyboard.press("Enter");
    await until(() => bodies.length > before);
    await settled(sid);
    check(lastBody().model === "fake-x", "回到主 Agent 后不是 X 答的");
    check(lastSystem().includes("## 会话里的其他 Agent"), "主 Agent 的系统提示词没有「会话里的其他 Agent」一节");
    check((await lastByline()).kind === "main", "署名没有回到主 Agent");
  });
  await step("会话-编辑重发换成Z", async () => {
    await p.getByRole("button", { name: "编辑重发" }).last().focus();
    await p.keyboard.press("Enter");
    await p.getByText("原消息：", { exact: false }).waitFor();
    await pickResponder("数据");
    check((await p.locator('[data-responder="mentioned"]').innerText()).includes("数据分析"), "编辑框底栏没有换成 Z");
    const before = (await runs(sid)).length;
    await box().focus();
    await p.keyboard.press("Enter");
    await until(async () => (await runs(sid)).length > before);
    await settled(sid);
    check((await runs(sid)).at(-1).agentId === Z.id, "编辑重发没有换成 Z");
    check((await lastByline()).text === "数据分析", "署名不是 Z");
  });
  await step("会话-运行中不能换回答者", async () => {
    await p.locator("[data-responder] button").nth(1).focus();
    await p.keyboard.press("Enter");
    await p.locator('[data-responder="main"]').waitFor();
    await box().fill("调用工具");
    await box().press("Enter");
    await p.locator("[data-approval]").first().waitFor({ timeout: 20000 });
    const btn = p.locator("[data-responder] button").first();
    check(await btn.isDisabled(), "运行中「谁来回答」还能点");
    check((await btn.getAttribute("title")) === "当前运行结束后再请其他 Agent 回答", "运行中没有说明");
    await geometry("会话 运行中 1280×800");
    await p.getByRole("button", { name: "拒绝" }).first().click();
    await settled(sid);
  });

  // ---- 第三轮走查：选择器里当前回答者标「当前」；@ 选择器的「Agent」筛选；截断的资产说明悬停看全文
  await step("会话-谁来回答选择器标「当前」", async () => {
    await p.locator("[data-responder] button").first().focus();
    await p.keyboard.press("Enter");
    await p.locator("[data-responder-picker]").waitFor();
    const text = await p.locator("[data-responder-picker]").innerText();
    check(text.includes("当前") && !text.includes("回答中"), "当前回答者的标签不是「当前」：" + text.slice(0, 200));
    await p.keyboard.press("Escape");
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
    check(!text.includes("Q3 投放复盘") && !text.includes("资产库"), "Agent 筛选下还列着资产");
    await shot("会话-@选择-Agent筛选");
    await picker.locator("[aria-pressed]", { hasText: /^全部$/ }).click();
    await until(async () => (await picker.innerText()).includes("转化概览 KPI"), 5000);
    // 资产的说明行被截断：悬停时（自己或上层）有全文
    const meta = picker.locator('[role="option"]', { hasText: "转化概览 KPI" }).locator("span.truncate").last();
    check(await meta.evaluate((el) => el.scrollWidth > el.clientWidth + 1), "说明行没有被截断，换更长的说明再测");
    await meta.hover();
    await p.waitForTimeout(150);
    const title = await meta.evaluate((el) => el.closest("[title]")?.getAttribute("title") ?? "");
    check(title.includes(LONG_DESC), "截断的说明悬停看不到全文：" + title.slice(0, 80));
    await p.keyboard.press("Escape");
    await box().fill("");
  });

  // ---- 尺寸：1280×640、420×800、390×844；会话底部（@ 选择、谁来回答选择、选中态）与首页居中（@ 选择）
  for (const [w, h] of [[1280, 800], [1280, 640], [420, 800], [390, 844]]) {
    await step(`尺寸 ${w}×${h}-会话 @选择`, async () => {
      await p.setViewportSize({ width: w, height: h });
      await p.goto(base + `/#/c/${sid}`);
      await box().waitFor();
      await box().focus();
      await p.keyboard.type("@");
      await p.locator("[data-reference-picker]").waitFor();
      await geometry(`会话 @ 选择 ${w}×${h}`, "[data-reference-picker]");
      await shot(`尺寸 ${w}×${h}-会话 @选择-展开`);
      await p.keyboard.press("Escape");
      await box().fill("");
    });
    await step(`尺寸 ${w}×${h}-会话 谁来回答选择`, async () => {
      await p.locator("[data-responder] button").first().focus();
      await p.keyboard.press("Enter");
      await p.locator("[data-responder-picker]").waitFor();
      await geometry(`会话 谁来回答 ${w}×${h}`, "[data-responder-picker]");
      await shot(`尺寸 ${w}×${h}-会话 谁来回答-展开`);
      await p.keyboard.type("pinpai");
      await p.waitForTimeout(300);
      await p.keyboard.press("Enter");
      await p.locator('[data-responder="mentioned"]').waitFor();
      await geometry(`会话 选中长名字 ${w}×${h}`);
    });
    await step(`尺寸 ${w}×${h}-首页 @选择`, async () => {
      await p.goto(base + `/#/?agent=${X.id}`);
      await box().waitFor();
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

  // ---- 中英日截图：会话里选中 Y、转录里的「@ Y」与署名、@ 选择、谁来回答选择
  for (const lang of ["en", "ja", "zh"]) {
    await step(`截图-${lang}-会话 选中Y与署名`, async () => {
      await api("PATCH", "/auth/locale", { locale: lang });
      await p.evaluate((l) => localStorage.setItem("kumi-locale", l), lang);
      await p.goto(base + `/#/c/${sid}`);
      await p.reload();
      await box().waitFor();
      check((await p.evaluate(() => document.documentElement.lang)).startsWith(lang), "界面语言没有切到 " + lang);
      await p.locator("[data-user-mention]").first().scrollIntoViewIfNeeded();
      await pickResponder("pinpai");
      await geometry(`${lang} 会话 选中 Y`);
    });
    await step(`截图-${lang}-会话 @选择`, async () => {
      await box().focus();
      await p.keyboard.type("@");
      await p.locator("[data-reference-picker]").waitFor();
      await geometry(`${lang} 会话 @ 选择`, "[data-reference-picker]");
      await shot(`${lang}-会话 @选择-展开`);
      await p.keyboard.press("Escape");
      await box().fill("");
    });
    await step(`截图-${lang}-会话 谁来回答`, async () => {
      await p.locator("[data-responder] button").first().focus();
      await p.keyboard.press("Enter");
      await p.locator("[data-responder-picker]").waitFor();
      await geometry(`${lang} 会话 谁来回答`, "[data-responder-picker]");
      await shot(`${lang}-会话 谁来回答-展开`);
      await p.keyboard.press("Escape");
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
