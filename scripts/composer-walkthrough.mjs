// 输入框改版走查（docs/superpowers/specs/2026-10-08-composer-design.md §1、§2）：在临时数据目录上启动生产构建，模型是脚本里的假
// OpenAI 兼容服务。只用键盘走一遍：首页 / 选「本次临时使用」的技能 + @ 资产一起发 → 会话里改确认方式、推理深度 → / 选带参数的模板
// 弹出表单（缺必填时标出来）→ 运行状态条（运行中、待确认）。每一步量几何：1280×800、1280×640、窄屏 390×844，首页居中与会话底部，
// 弹出的列表与表单不被裁掉、不被盖住、页面没有横向滚动；中英日各截一套图。
// 2026-10-09：首页 / 里有按开关提供的内置技能、没开启的灰着在最后；直接输入没开启的 /app-creator 不发出去、输入框里说明；
//   直接输入可用的 /kumi-cards 与从菜单选一样；会话页的 / 与首页同一份。
// 附件：首页选文件 / 粘贴图片 / 拖入文件、移除、离开再回来还在、发送后在会话里；会话里粘贴、拖入多个、超过 8 个与 20 MB、XLSX + PDF。
// 用法：npm run build && node scripts/composer-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { bannedCopyOn } from "./walkthrough-copy-guard.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.COMPOSER_WALK_OUT || join("/tmp/kumi-composer-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
// 「+ → 让 Kumi 搭」的 1280 / 420 截图（chip-0N-*.png）另存一份的目录，默认同 out
const shotsDir = process.env.COMPOSER_WALK_SHOTS || out;
mkdirSync(shotsDir, { recursive: true });

// ---- 假模型：「慢慢来」先等 4 秒再回答；「调用工具」先调确认类工具（等人确认）；其余直接回答
const bodies = [];
let approvalTool = "";
// 去掉请求末尾的回复语言提醒（只在请求里，不是用户说的话）
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", async () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const msgs = j.messages ?? [];
    const last = msgs.at(-1);
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const userText = textOf(lastUser);
    let step = { text: "收到。" };
    if (msgs.some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOf(m)))) step = { text: "输入框走查" };
    else if (last?.role === "tool") step = { text: "工具已经执行。" };
    else if (userText.includes("慢慢来")) {
      await new Promise((r) => setTimeout(r, 4000));
      step = { text: "想好了。" };
    } else if (userText.includes("调用工具")) {
      approvalTool = (j.tools ?? []).map((t) => t.function?.name).find((n) => n?.startsWith("tool_")) ?? "";
      step = approvalTool ? { tool: approvalTool, args: { q: "x" } } : { text: "没有工具。" };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.tool) {
      chunk({ tool_calls: [{ index: 0, id: `call_${bodies.length}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }] });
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-composerwalk-"));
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
const SKILL = (name, desc, body) => `---\nname: ${name}\ndescription: ${desc}\n---\n\n${body}\n`;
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
      const banned = await bannedCopyOn(p);
      if (banned.length) throw new Error("界面上出现了不该有的说法：" + banned.join("、"));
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
   * 几何：弹出的选择列表 / 表单完整落在窗口里、不被输入框或页头盖住（中心点能点到它自己）；页面没有横向滚动；
   * 输入框底栏一行放得下（没有元素超出输入框）。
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
      const overflowing = root ? [...root.querySelectorAll("button, [data-mention-token]")].filter((b) => { const x = r(b); return x.width && (x.right > rr.right + 1 || x.left < rr.left - 1); }).map((b) => b.getAttribute("aria-label") || b.textContent.trim().slice(0, 20)) : [];
      return {
        vw,
        vh,
        scrollW: document.documentElement.scrollWidth,
        pop: pr && { top: pr.top, bottom: pr.bottom, left: pr.left, right: pr.right, height: pr.height },
        popCovered: !!pop && !!hit && !pop.contains(hit),
        overflowing,
      };
    }, popupSel ?? null);
    check(g.scrollW <= g.vw, `${label}：页面有横向滚动（${g.scrollW} > ${g.vw}）`);
    check(!g.overflowing.length, `${label}：底栏有元素超出输入框：${g.overflowing.join("、")}`);
    if (popupSel) {
      check(g.pop, `${label}：没有找到弹出层 ${popupSel}`);
      check(g.pop.top >= 0 && g.pop.bottom <= g.vh && g.pop.left >= 0 && g.pop.right <= g.vw, `${label}：弹出层被窗口裁掉 ${JSON.stringify(g.pop)}（窗口 ${g.vw}×${g.vh}）`);
      check(!g.popCovered, `${label}：弹出层被别的元素盖住`);
      check(g.pop.height >= 120, `${label}：弹出层太矮（${g.pop.height}px）`);
    }
    return g;
  };
  const box = () => p.locator("textarea[data-composer]");
  /** 等这个会话的运行结束：服务端没有在途运行、界面也回到空闲（输入框里没有「停止」按钮、没有运行状态条） */
  const settled = async (sid, ms = 20000) => {
    await until(async () => !(await api("GET", `/sessions/${sid}`)).body?.session?.activeRun, ms);
    await until(async () => !(await p.locator('[aria-label="停止运行"], [data-run-status]').count()), ms);
  };
  /** 清空输入框：文字清掉，再按退格去掉选定的 / 标签 */
  const clear = async () => {
    await box().fill("");
    if (await p.locator('[data-composer-chip="command"]').count()) {
      await box().focus();
      await p.keyboard.press("Backspace");
    }
  };
  const lastBody = () => JSON.stringify(bodies.filter((b) => !(b.messages ?? []).some((m) => /起标题|write titles|タイトル/.test(textOf(m)))).at(-1) ?? {});

  // ---- 注册、模型连接（支持推理）、技能（一个绑定、一个不绑定）、带模板的 Agent、要确认的工具、一份页面资产
  await p.goto(base);
  await p.locator("input").first().fill("所有者");
  await p.locator('input[type="email"]').fill("owner@example.com");
  await p.locator('input[type="password"]').fill("composer-pass-1");
  await p.locator('button[type="submit"]').click();
  await p.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });
  const prov = await api("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-1", supportsReasoning: true }, secret: "sk-walk" });
  check(prov.status === 201 || prov.status === 200, "建模型连接失败：" + JSON.stringify(prov.body));
  const up = async (name, desc, body) => (await api("POST", "/skills", { filename: "SKILL.md", base64: Buffer.from(SKILL(name, desc, body)).toString("base64") })).body;
  const bound = await up("campaign-analysis", "分析营销活动表现", "分析活动的正文");
  await up("ad-copy", "写广告文案（标题、正文、行动号召）", "写文案的正文：ADCOPY-BODY");
  const tool = await api("POST", "/resources", { kind: "tool", name: "发布到渠道", data: { description: "把内容发布到外部渠道（需要确认）", type: "http", url: `http://127.0.0.1:${modelPort}/tool`, method: "POST", schema: { type: "object", properties: { q: { type: "string" } } }, approval: true } });
  check(tool.status === 201, "建工具失败：" + JSON.stringify(tool.body));
  check(bound?.id, "上传技能失败：" + JSON.stringify(bound));
  const agentRes = (
    await api("POST", "/resources", {
      kind: "agent",
      name: "营销助手",
      data: {
        description: "写文案、做周报",
        prompt: "你是营销助手。",
        providerId: prov.body.id,
        model: "",
        status: "draft",
        sandboxTools: false,
        reasoningLevel: "off",
        skillIds: [bound?.id].filter(Boolean),
        toolIds: [tool.body?.id].filter(Boolean),
        promptTemplates: [
          { name: "weekly", description: "部门周报", content: "写一份 $1 的周报，重点是 $2", params: [{ name: "部门", description: "例如 销售部" }, { name: "重点", required: false, options: ["转化", "留存"] }] },
          { name: "hello", description: "打个招呼", content: "向团队打个招呼" },
        ],
      },
    })
  );
  const agent = agentRes.body;
  check(agent?.id, "建 Agent 失败：" + JSON.stringify(agentRes.body));
  await api("POST", "/resources", { kind: "artifact", name: "Q3 投放复盘", data: { format: "html", content: "<h1>Q3</h1><p>REF-MARK</p>", description: "第三季度复盘", agentId: "", sessionId: "" } });

  // ---- 首页：提示语、/ 选择（分组、临时使用）、键盘选中、@ 资产、一起发
  let sid = "";
  await step("首页-提示语与底栏", async () => {
    await p.goto(base + `/#/?agent=${agent.id}`);
    await p.reload();
    await box().waitFor();
    // 单一主助手 S1-3：首页没有 Agent 选择；?agent= 是能 @ 的 Agent 时预先 @ 它（输入框开头「↪ 营销助手 ×」），这一条由它回答
    check((await box().getAttribute("placeholder")) === "给 营销助手 发消息", "提示语不对：" + (await box().getAttribute("placeholder")));
    check((await p.locator("[data-mention-token]").innerText()).includes("营销助手"), "输入框开头没有预先 @ 营销助手");
    for (const sel of ['[aria-label="添加附件、引用资产、使用技能或模板"]', "[data-reasoning]", "[data-approval-mode]"]) check(await p.locator(sel).count(), "底栏缺 " + sel);
    check(!(await p.locator('[aria-label="选择 Agent"]').count()), "首页还有 Agent 选择");
    await geometry("首页 1280×800");
  });
  await step("首页-输入斜杠打开技能与模板选择", async () => {
    await box().focus();
    await p.keyboard.type("/");
    await p.locator("[data-slash-picker]").waitFor();
    const text = await p.locator("[data-slash-picker]").innerText();
    for (const s of ["模板", "其他技能 · 本次临时使用", "/ad-copy", "/weekly", "/campaign-analysis"]) check(text.includes(s), "选择列表里缺：" + s);
    // 单一主助手批 2：分组名「已绑定的技能」改为「技能」（单独一行的分组标题，别和「其他技能 · …」混淆）
    check(/(^|\n)\s*技能\s*(\n|$)/.test(text), "选择列表里缺分组：技能");
    check(!text.includes("已绑定的技能"), "选择列表还写着旧分组名「已绑定的技能」");
    await geometry("首页 / 选择 1280×800", "[data-slash-picker]");
  });
  await step("首页-键盘选中临时技能", async () => {
    await p.keyboard.type("ad");
    await p.keyboard.press("Enter");
    await p.locator('[data-composer-chip="command"]').waitFor();
    check((await p.locator('[data-composer-chip="command"]').innerText()).includes("本次临时使用"), "标签没有标出临时使用");
    check(!(await p.locator("[data-slash-picker]").count()), "选中后选择列表没有收起");
    await p.keyboard.type("写三条标题 ");
  });
  await step("首页-@引用资产与技能同用", async () => {
    await p.keyboard.type("@Q3");
    await p.locator("[data-reference-picker]").waitFor();
    await geometry("首页 @ 选择 1280×800", "[data-reference-picker]");
    await p.locator('[data-reference-picker] [role="option"]').first().waitFor();
    await p.keyboard.press("Enter");
    await p.locator('[data-composer-chip="reference"]').waitFor();
    const h = await p.evaluate(() => [...document.querySelectorAll("[data-composer-chip]")].map((e) => e.getBoundingClientRect().height));
    check(new Set(h.map(Math.round)).size === 1, "标签高度不一致：" + h.join(","));
  });
  await step("首页-发送后会话里模型收到技能正文与引用", async () => {
    const before = bodies.length;
    await box().press("Enter");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    sid = p.url().split("#/c/")[1].split(/[/?]/)[0];
    await until(() => bodies.length > before);
    await settled(sid);
    const b = lastBody();
    check(b.includes("ADCOPY-BODY"), "模型请求里没有临时技能的正文");
    check(b.includes("写三条标题"), "模型请求里没有补充要求");
    check(b.includes("REF-MARK") || b.includes("Q3 投放复盘"), "模型请求里没有引用的资产");
    const ag = (await api("GET", "/bootstrap")).body.resources.find((r) => r.id === agent.id);
    check(ag.data.skillIds.length === 1, "临时使用改了 Agent 的技能绑定");
  });

  // ---- 内置技能（2026-10-09）：首页 / 与会话页同一份；没开启的灰着放最后、写明原因；直接输入「/app-creator 做一个报名表」
  //      与从菜单选一样——没开启时输入框里说明、不发出去（回归：首页曾当普通消息发 / 报「没有这个模板或技能」）
  const slashNames = () =>
    p.evaluate(() => ({
      usable: [...document.querySelectorAll('[data-slash-picker] [role="option"]:not([aria-disabled="true"])')].map((e) => (e.textContent.match(/\/[a-z0-9_-]+/i) ?? [""])[0]),
      locked: [...document.querySelectorAll("[data-slash-picker] [data-slash-locked]")].map((e) => e.getAttribute("data-slash-locked")),
    }));
  let homeList = null;
  await step("首页-斜杠里有按开关提供的内置技能，没开启的灰着在最后", async () => {
    await p.goto(base + `/#/?agent=${agent.id}`);
    await box().waitFor();
    await clear();
    await box().focus();
    await p.keyboard.type("/");
    await p.locator("[data-slash-picker]").waitFor();
    homeList = await slashNames();
    check(homeList.usable.includes("/kumi-cards"), "交互卡片开着，首页 / 里应有 /kumi-cards：" + homeList.usable.join(","));
    check(homeList.locked.includes("skill-creator") && homeList.locked.includes("app-creator"), "没开启的内置技能应灰着列出：" + homeList.locked.join(","));
    const text = await p.locator("[data-slash-picker]").innerText();
    check(text.includes("未开启的内置技能"), "缺「未开启的内置技能」一组");
    check(text.includes("在 Agent 设置里开启「技能构建」后可用"), "缺技能构建的开启说明");
    check(text.indexOf("未开启的内置技能") > text.indexOf("/ad-copy"), "没开启的应在最后");
    await p.locator('[data-slash-locked="skill-creator"]').getByRole("button", { name: "去开启" }).waitFor();
    await p.locator('[data-slash-locked="skill-creator"]').scrollIntoViewIfNeeded();
    await shot("首页-斜杠-未开启的内置技能");
    await p.keyboard.press("Escape");
    await clear();
  });
  await step("首页-直接输入没开启的 /app-creator：输入框里说明、不发出去", async () => {
    const before = bodies.length;
    await box().fill("/app-creator 做一个报名表");
    await p.locator("[data-composer-locked]").waitFor();
    check((await p.locator("[data-composer-locked]").innerText()).includes("这个 Agent 还不能做应用"), "说明不对：" + (await p.locator("[data-composer-locked]").innerText()));
    check(await p.locator('[data-composer-root] button[aria-label="发送"]').isDisabled(), "发送键应不可用");
    await box().press("Enter");
    await p.waitForTimeout(800);
    check(!/#\/c\//.test(p.url()), "不应建会话、发出去");
    check(bodies.length === before, "不应请求模型");
    await geometry("首页 内置技能未开启 1280×800");
    await shot("首页-直接输入未开启的内置技能");
    await clear();
  });
  await step("首页-直接输入可用的 /kumi-cards 与从菜单选一样运行技能；会话页的 / 与首页同一份", async () => {
    const before = bodies.length;
    await box().fill("/kumi-cards 做一张投放看板");
    await p.locator('[data-composer-chip="command"]').waitFor();
    await box().press("Enter");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    const sid2 = p.url().split("#/c/")[1].split(/[/?]/)[0];
    await until(() => bodies.length > before);
    await settled(sid2);
    const run = (await api("GET", `/sessions/${sid2}`)).body;
    check(JSON.stringify(run).includes("kumi-cards") || lastBody().includes("kumi-cards"), "应以 kumi-cards 技能运行");
    await box().focus();
    await p.keyboard.type("/");
    await p.locator("[data-slash-picker]").waitFor();
    // 会话属于 Kumi，首页 @ 的营销助手只答了第一条（发送后改回 Kumi）：会话页的 / 是 Kumi 的——看得到的技能都可用、没有「去开启」
    const convList = await slashNames();
    check(convList.usable.includes("/kumi-cards") && convList.usable.includes("/ad-copy") && !convList.locked.length, "会话页 / 不对（Kumi）：" + JSON.stringify(convList));
    await p.keyboard.press("Escape");
    await clear();
    await p.goto(base + `/#/c/${sid}`);
    await box().waitFor();
  });

  // ---- 会话：底栏、确认方式、推理深度
  await step("会话-底栏与确认方式（键盘）", async () => {
    await box().waitFor();
    // 会话的 Agent 在页头（「与 X」，点开小卡片），底栏不放（2026-10-09 @ Agent 方案 A）
    check(await p.locator("[data-session-agent]").count(), "页头没有会话的 Agent");
    check(!(await p.locator("[data-agent-badge], [data-responder]").count()), "会话底栏还有 Agent");
    await geometry("会话 1280×800");
    // 首页建的会话属于 Kumi（单一主助手 S1-3）：默认「始终询问」；2026-10-13 更正后 Kumi 会话也能选「自动运行」（选时二次确认）
    await p.locator("[data-approval-mode]").focus();
    await p.keyboard.press("Enter");
    await p.getByRole("menuitemradio", { name: /始终询问/ }).waitFor();
    const hasSolo = !!(await p.getByRole("menuitemradio", { name: /自动运行/ }).count());
    await shot("会话-确认方式菜单");
    await p.keyboard.press("Escape");
    check(hasSolo, "Kumi 会话的确认方式应有「自动运行」（2026-10-13 更正）");
    check((await p.locator("[data-approval-mode]").getAttribute("data-approval-mode")) === "ask", "Kumi 会话默认应是始终询问");
  });
  await step("会话-推理深度只对这一条生效", async () => {
    await p.locator("[data-reasoning]").focus();
    await p.keyboard.press("Enter");
    await p.getByRole("menuitemradio", { name: "高", exact: true }).waitFor();
    await p.getByRole("menuitemradio", { name: "高", exact: true }).focus();
    await p.keyboard.press("Enter");
    check((await p.locator("[data-reasoning]").getAttribute("data-reasoning")) === "override", "改了推理深度没有高亮");
    const before = bodies.length;
    await box().fill("这一条想深一点");
    await box().press("Enter");
    await until(() => bodies.length > before);
    check(/reasoning/i.test(lastBody()), "模型请求里没有推理参数");
    await until(async () => (await p.locator("[data-reasoning]").getAttribute("data-reasoning")) === "agent");
    await settled(sid);
    const before2 = bodies.length;
    await box().fill("下一条回到默认");
    await box().press("Enter");
    await until(() => bodies.length > before2);
    check(!/"reasoning(_effort)?":\s*"(high|medium|low|minimal|xhigh|max)"/.test(lastBody()), "下一条仍带着推理参数");
    await settled(sid);
  });

  // ---- 模板参数表单
  await step("会话-选带参数的模板弹出表单", async () => {
    // 模板是营销助手的：会话属于 Kumi，先 @ 营销助手（这一条由它回答），/ 里才有它的模板
    await box().focus();
    await p.keyboard.type("@营销助手");
    await p.locator("[data-reference-picker]").waitFor();
    await p.keyboard.press("Enter");
    await p.locator("[data-mention-token]").waitFor();
    // 选中后输入框下一帧才把「@营销助手」拿掉、放回光标：等它放完再打字
    await p.waitForTimeout(300);
    await box().fill("");
    await box().focus();
    await p.keyboard.type("/week");
    await p.locator("[data-slash-picker]").waitFor();
    await p.keyboard.press("Enter");
    await p.locator("[data-template-form]").waitFor();
    check(await p.evaluate(() => !!document.activeElement?.closest("[data-template-form]")), "表单打开后焦点不在表单里");
    await geometry("会话 模板表单 1280×800", "[data-template-form]");
  });
  await step("会话-缺必填时标出来", async () => {
    await p.keyboard.press("Enter");
    await p.locator('[data-template-form] [role="alert"]').waitFor();
    check((await p.locator('[data-template-form] [role="alert"]').innerText()).includes("请填写部门"), "没有说明缺什么");
  });
  await step("会话-填好后发送模板", async () => {
    await p.keyboard.type("销售部");
    await p.keyboard.press("Enter");
    await p.locator("[data-template-form]").waitFor({ state: "detached" });
    check((await box().inputValue()) === "销售部", "参数没有写回输入框：" + (await box().inputValue()));
    const before = bodies.length;
    await box().press("Enter");
    await until(() => bodies.length > before);
    check(lastBody().includes("写一份 销售部 的周报"), "模型没收到展开后的模板");
    await settled(sid);
  });

  // ---- 运行状态条
  await step("会话-运行状态条（运行中）", async () => {
    await box().fill("慢慢来");
    await box().press("Enter");
    await p.locator("[data-run-status]").waitFor();
    check((await p.locator("[data-run-status]").innerText()).includes("运行中"), "状态条没有写运行中");
    await geometry("会话 运行中 1280×800");
    await settled(sid);
  });
  await step("会话-运行状态条（待确认，点了跳过去）", async () => {
    await box().fill("调用工具");
    await box().press("Enter");
    await p.locator("[data-run-status]").getByText(/项等你处理/).waitFor({ timeout: 20000 });
    await p.locator("[data-run-status]").getByText(/项等你处理/).click();
    await p.waitForTimeout(600);
    check(await p.locator("[data-approval]").first().isVisible(), "点了没有跳到确认卡片");
    await p.getByRole("button", { name: "拒绝" }).first().click().catch(() => {});
  });

  // 模板表单的尺寸 / 语言截图用一个营销助手自己的会话（首页建的会话属于 Kumi，模板要先 @ 它，上面已走过）
  let tplSid = "";
  {
    const r = await api("POST", "/sessions", { agentId: agent.id });
    check(r.status === 201, "建营销助手的会话失败：" + JSON.stringify(r.body));
    tplSid = r.body?.id ?? "";
  }

  // ---- 其他尺寸：1280×640、窄屏；首页居中、会话底部
  for (const [w, h] of [[1280, 640], [390, 844]]) {
    await step(`尺寸 ${w}×${h}-会话 斜杠选择`, async () => {
      await p.setViewportSize({ width: w, height: h });
      await settled(sid).catch(() => {});
      await clear();
      await box().focus();
      await p.keyboard.type("/");
      await p.locator("[data-slash-picker]").waitFor();
      await geometry(`会话 / 选择 ${w}×${h}`, "[data-slash-picker]");
      await shot(`尺寸 ${w}×${h}-会话 斜杠选择-展开`);
      await p.keyboard.press("Escape");
      await clear();
    });
    await step(`尺寸 ${w}×${h}-会话 模板表单`, async () => {
      await p.goto(base + `/#/c/${tplSid}`);
      await box().waitFor();
      await box().focus();
      await p.keyboard.type("/week");
      // 等选择列表出来再按 Enter（会话页刚载入时会把焦点放回输入框，偶尔吞掉打字）
      await p.locator("[data-slash-picker]").waitFor();
      await p.keyboard.press("Enter");
      await p.locator("[data-template-form]").waitFor();
      await geometry(`会话 模板表单 ${w}×${h}`, "[data-template-form]");
      await shot(`尺寸 ${w}×${h}-会话 模板表单-展开`);
      await p.keyboard.press("Escape");
      await clear();
    });
    await step(`尺寸 ${w}×${h}-首页 斜杠与@选择`, async () => {
      await p.goto(base + `/#/?agent=${agent.id}`);
      await box().waitFor();
      await box().focus();
      await p.keyboard.type("/");
      await p.locator("[data-slash-picker]").waitFor();
      await geometry(`首页 / 选择 ${w}×${h}`, "[data-slash-picker]");
      await shot(`尺寸 ${w}×${h}-首页 斜杠选择-展开`);
      await p.keyboard.press("Escape");
      await clear();
      await p.keyboard.type("@");
      await p.locator("[data-reference-picker]").waitFor();
      await geometry(`首页 @ 选择 ${w}×${h}`, "[data-reference-picker]");
      await shot(`尺寸 ${w}×${h}-首页 @选择-展开`);
      await p.keyboard.press("Escape");
      await clear();
      await p.goto(base + `/#/c/${sid}`);
      await box().waitFor();
    });
  }
  await p.setViewportSize({ width: 1280, height: 800 });

  // ---- 「+」菜单（键盘）：引用资产打开带搜索框的选择
  await step("会话-加号菜单键盘打开引用资产", async () => {
    // 会话页加载完会把焦点放进输入框，等它放完再开菜单（焦点被抢走菜单会关）
    await p.waitForTimeout(1000);
    await p.locator('[aria-label="添加附件、引用资产、使用技能或模板"]').focus();
    await p.keyboard.press("Enter");
    await p.getByRole("menuitem", { name: /引用资产/ }).waitFor();
    await shot("会话-加号菜单");
    await p.getByRole("menuitem", { name: /引用资产/ }).focus();
    await p.keyboard.press("Enter");
    await p.locator("[data-reference-picker] input[role=combobox]").waitFor();
    await until(async () => p.evaluate(() => document.activeElement?.getAttribute("role") === "combobox"), 3000);
    await geometry("会话 @ 选择（按钮打开）", "[data-reference-picker]");
    await shot("会话-加号菜单打开的引用资产-展开");
    await p.keyboard.press("Escape");
  });

  // ---- 附件：首页选文件 / 粘贴图片 / 拖入文件 → 移除一个 → 离开再回来还在 → 发送后附件在会话里（模型收到附件块）；
  //      会话里：粘贴图片、拖入多个、超过 20 MB、超过 8 个、XLSX + PDF
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  /** 在页面里造文件，派发粘贴（到输入框）或拖入（到输入框外框）；返回浏览器默认行为有没有被拦下 */
  const inject = (kind, files) =>
    p.evaluate(
      ({ kind, files }) => {
        const dt = new DataTransfer();
        for (const f of files) dt.items.add(new File([f.size ? new Uint8Array(f.size) : Uint8Array.from(atob(f.b64 ?? btoa(f.text ?? "x")), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
        const ta = document.querySelector("textarea[data-composer]");
        if (kind === "paste") {
          ta.focus();
          const e = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
          ta.dispatchEvent(e);
          return e.defaultPrevented;
        }
        const root = document.querySelector("[data-composer-root]");
        const over = new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true });
        root.dispatchEvent(over);
        const drop = new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true });
        root.dispatchEvent(drop);
        return over.defaultPrevented && drop.defaultPrevented;
      },
      { kind, files },
    );
  const chipNames = () => p.locator('[data-composer-chip="attachment"]').evaluateAll((els) => els.map((e) => `${e.getAttribute("title")}:${e.getAttribute("data-attachment-status")}`));
  const allDone = (n) => until(async () => { const c = await chipNames(); return c.length === n && c.every((x) => x.endsWith(":done")); });
  // ---- 「+」菜单的「让 Kumi 搭」（2026-10-13 二）：只放有权限的项（所有者：五项都有，接入 MCP 只给所有者）；选了是输入框里可移除的标签，
  //      占位写这种搭建怎么开口；会话页选了再发送 = 先 POST /sessions/:id/build/start，页头变成搭建标签
  const BUILD_OPTIONS = ["ontology", "integration", "app", "skill", "mcp"];
  const BUILD_LABELS = ["搭本体", "接数据", "做应用", "存成技能", "接入 MCP"];
  /** 1280×800 与 420×800 各截一张到 shotsDir（prepare 在每个尺寸下把界面摆好） */
  const pairShots = async (name, prepare) => {
    for (const [w, h] of [
      [1280, 800],
      [420, 800],
    ]) {
      await p.setViewportSize({ width: w, height: h });
      await p.waitForTimeout(300);
      await prepare(w);
      await p.waitForTimeout(300);
      await p.screenshot({ path: join(shotsDir, `${name}-${w}.png`) });
    }
    await p.setViewportSize({ width: 1280, height: 800 });
    await p.waitForTimeout(300);
  };
  const plus = () => p.locator('[aria-label="添加附件、引用资产、使用技能或模板"]');
  const openBuildMenu = async () => {
    if (!(await p.locator("[data-build-option]").count())) await plus().click();
    await p.locator("[data-build-option]").first().waitFor();
  };
  const buildChip = (kind) => p.locator(`[data-composer-chip="build"][data-build-capability="${kind}"]`);
  await step("首页-加号菜单有「让 Kumi 搭」（有权限的搭建都在）", async () => {
    await p.goto(base + "/#/");
    await p.reload();
    await box().waitFor();
    await p.waitForTimeout(800);
    await openBuildMenu();
    const menu = p.getByRole("menu");
    check((await menu.innerText()).includes("让 Kumi 搭"), "「+」菜单里没有「让 Kumi 搭」分组");
    const ids = await p.locator("[data-build-option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-build-option")));
    check(JSON.stringify(ids) === JSON.stringify(BUILD_OPTIONS), "「让 Kumi 搭」的项不对（所有者应有五项）：" + JSON.stringify(ids));
    const labels = (await p.locator("[data-build-option]").allInnerTexts()).map((x) => x.trim());
    check(JSON.stringify(labels) === JSON.stringify(BUILD_LABELS), "「让 Kumi 搭」的名字不对：" + JSON.stringify(labels));
    await geometry("首页 + 菜单 1280×800", '[role="menu"]');
    await pairShots("chip-01-首页加号菜单-让Kumi搭", async (w) => {
      await openBuildMenu();
      if (w === 420) await geometry("首页 + 菜单 420×800", '[role="menu"]');
    });
    await p.keyboard.press("Escape");
  });
  await step("首页-选「搭本体」出现标签、占位写怎么开口，× 去掉", async () => {
    await openBuildMenu();
    await p.locator('[data-build-option="ontology"]').click();
    await buildChip("ontology").waitFor();
    check((await buildChip("ontology").innerText()).trim() === "搭本体", "标签文字不对：" + (await buildChip("ontology").innerText()));
    check((await box().getAttribute("placeholder")) === "告诉 Kumi 你要分析什么，它会一步步问你", "选了搭本体时占位不对：" + (await box().getAttribute("placeholder")));
    await pairShots("chip-02-首页选中搭本体标签", async () => {
      await buildChip("ontology").waitFor();
    });
    await buildChip("ontology").getByRole("button", { name: "取消「搭本体」" }).click();
    await buildChip("ontology").waitFor({ state: "detached", timeout: 5000 });
    check((await box().getAttribute("placeholder")) === "问 Kumi…", "去掉标签后占位没回到「问 Kumi…」：" + (await box().getAttribute("placeholder")));
  });
  await step("会话页-「+ → 搭本体」后发送：先进入搭建，页头「正在搭建本体 · 第 1/5 步」", async () => {
    await box().fill("先随便聊聊 CHIP-WALK");
    await box().press("Enter");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    const kumiSid = p.url().split("#/c/")[1].split(/[/?]/)[0];
    await settled(kumiSid);
    check(!(await p.locator("[data-build-badge]").count()), "普通提问的会话不该有搭建标签");
    await p.waitForTimeout(800);
    await openBuildMenu();
    await p.locator('[data-build-option="ontology"]').click();
    await buildChip("ontology").waitFor();
    await box().fill("帮我搭一个投放分析的本体");
    const started = p.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === `/api/sessions/${kumiSid}/build/start`, { timeout: 15000 });
    const before = bodies.length;
    await box().press("Enter");
    const req = await started;
    check(JSON.parse(req.postData() || "{}").kind === "ontology", "build/start 没带 kind: ontology：" + req.postData());
    await p.locator("[data-build-badge]").filter({ hasText: "正在搭建本体 · 第 1/5 步" }).waitFor({ timeout: 15000 });
    await p.locator("[data-build-end]").waitFor();
    await until(() => bodies.length > before);
    await settled(kumiSid);
    check(!(await buildChip("ontology").count()), "发出后输入框里还留着搭建标签");
    await pairShots("chip-03-会话页选中后发送-页头搭建", async () => {
      await p.locator("[data-build-badge]").waitFor();
      const r = await p.locator("[data-build-header]").boundingBox();
      check(r && r.x >= 0 && r.x + r.width <= p.viewportSize().width + 1, "页头搭建标签超出窗口：" + JSON.stringify(r));
    });
  });

  let homeSid = "";
  await step("附件-首页加号菜单有上传附件", async () => {
    await p.goto(base + `/#/?agent=${agent.id}`);
    await p.reload();
    await box().waitFor();
    check((await p.locator('input[type="file"]').count()) === 1, "首页没有文件选择框");
    await p.locator('[aria-label="添加附件、引用资产、使用技能或模板"]').click();
    await p.getByRole("menuitem", { name: /上传附件/ }).waitFor();
    check(!(await p.getByRole("menuitem", { name: /上传附件/ }).isDisabled()), "首页「上传附件」不可用");
    await shot("附件-首页加号菜单-展开");
    await p.keyboard.press("Escape");
  });
  await step("附件-首页选文件上传", async () => {
    await p.locator('input[type="file"]').setInputFiles({ name: "数据.csv", mimeType: "text/csv", buffer: Buffer.from("city,sales\nSH,42\n") });
    await allDone(1);
  });
  await step("附件-首页粘贴图片", async () => {
    check(await inject("paste", [{ name: "截图.png", type: "image/png", b64: PNG }]), "首页粘贴图片没有当成附件");
    await allDone(2);
    check(await p.locator('[data-composer-chip="attachment"][title="截图.png"] img').count(), "图片附件没有预览");
  });
  await step("附件-首页拖入文件", async () => {
    check(await inject("drop", [{ name: "说明.pdf", type: "application/pdf", text: "%PDF-1.4 walk" }, { name: "多余.txt", type: "text/plain", text: "x" }]), "首页拖入没有拦下浏览器默认行为");
    await allDone(4);
  });
  await step("附件-首页移除一个、超过 20 MB 有提示", async () => {
    await p.getByRole("button", { name: "移除附件 多余.txt" }).click();
    await allDone(3);
    await until(async () => (await api("GET", "/uploads")).body?.length === 3);
    await inject("drop", [{ name: "大文件.bin", type: "application/octet-stream", size: 21 * 1024 * 1024 }]);
    await p.locator("[data-sonner-toast]").filter({ hasText: "超过 20 MB" }).last().waitFor();
    await allDone(3);
  });
  await step("附件-首页离开再回来附件还在", async () => {
    await p.goto(base + "/#/assets");
    await p.waitForTimeout(500);
    await p.goto(base + `/#/?agent=${agent.id}`);
    await box().waitFor();
    await allDone(3);
    const names = (await chipNames()).map((x) => x.split(":")[0]).sort();
    check(JSON.stringify(names) === JSON.stringify(["数据.csv", "截图.png", "说明.pdf"].sort()), "恢复的附件不对：" + names.join("、"));
    await until(async () => (await p.locator('[data-composer-chip="attachment"][title="截图.png"] img').count()) === 1, 5000);
  });
  await step("附件-首页发送后附件在会话里", async () => {
    await box().fill("看下这几个附件 ATTACH-WALK");
    const before = bodies.length;
    await box().press("Enter");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    homeSid = p.url().split("#/c/")[1].split(/[/?]/)[0];
    await until(() => bodies.length > before);
    await settled(homeSid);
    const sentBody = JSON.stringify(bodies.slice(before));
    for (const n of ["数据.csv", "截图.png", "说明.pdf", "city,sales", "read_attachment"]) check(sentBody.includes(n), "模型请求里缺：" + n);
    check(!(await p.locator('[data-composer-chip="attachment"]').count()), "发出后输入框里还有附件");
    await p.getByRole("button", { name: "下载附件 数据.csv" }).waitFor();
    await p.getByRole("button", { name: "下载附件 说明.pdf" }).waitFor();
    await p.getByRole("button", { name: "查看大图 截图.png" }).waitFor();
    check((await api("GET", "/uploads")).body.length === 0, "发出后首页附件没有清空");
    const msgs = (await api("GET", `/sessions/${homeSid}`)).body.messages;
    check(msgs.filter((m) => m.role === "user").length === 1 && /<attachments>[\s\S]*数据\.csv/.test(msgs.find((m) => m.role === "user").content), "会话里的第一条消息没带附件");
  });
  await step("附件-会话里粘贴图片、拖入多个", async () => {
    check(await inject("paste", [{ name: "图2.png", type: "image/png", b64: PNG }]), "会话里粘贴图片没有当成附件");
    check(await inject("drop", [{ name: "a.txt", type: "text/plain", text: "a" }, { name: "b.json", type: "application/json", text: "{}" }]), "会话里拖入没有拦下");
    await allDone(3);
  });
  await step("附件-会话里超过 8 个与 20 MB 有提示", async () => {
    await inject("drop", Array.from({ length: 7 }, (_, i) => ({ name: `f${i}.txt`, type: "text/plain", text: "x" })));
    await p.locator("[data-sonner-toast]").filter({ hasText: "最多带 8 个附件" }).last().waitFor();
    await allDone(8);
    await inject("drop", [{ name: "大.bin", type: "application/octet-stream", size: 21 * 1024 * 1024 }]);
    await p.locator("[data-sonner-toast]").filter({ hasText: "超过 20 MB" }).last().waitFor();
    check((await chipNames()).length === 8, "超限后附件数不对");
  });
  await step("附件-会话里 XLSX 与 PDF 发出", async () => {
    while (await p.locator('[data-composer-chip="attachment"]').count()) await p.locator('[data-composer-chip="attachment"] [aria-label^="移除附件"]').first().click();
    await p.locator('input[type="file"]').setInputFiles([
      { name: "销售.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("UEsDBBQAAAAIAA==", "base64") },
      { name: "合同.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 c") },
    ]);
    await allDone(2);
    await box().fill("再看这两个");
    const before = bodies.length;
    await box().press("Enter");
    await until(() => bodies.length > before);
    await settled(homeSid);
    const sentBody = JSON.stringify(bodies.slice(before));
    check(sentBody.includes("销售.xlsx") && sentBody.includes("合同.pdf"), "模型请求里没有 XLSX / PDF 附件");
    await p.getByRole("button", { name: "下载附件 销售.xlsx" }).waitFor();
  });

  // ---- 中英日截图
  for (const lang of ["en", "ja", "zh"]) {
    await step(`截图-${lang}-首页 斜杠选择`, async () => {
      await api("PATCH", "/auth/locale", { locale: lang });
      await p.evaluate((l) => localStorage.setItem("kumi-locale", l), lang);
      await p.goto(base + `/#/?agent=${agent.id}`);
      await p.reload();
      await box().waitFor();
      check((await p.evaluate(() => document.documentElement.lang)).startsWith(lang), "界面语言没有切到 " + lang);
      await box().focus();
      await p.keyboard.type("/");
      await p.locator("[data-slash-picker]").waitFor();
      await geometry(`${lang} 首页 / 选择`, "[data-slash-picker]");
      await shot(`${lang}-首页 斜杠选择-展开`);
      await p.keyboard.press("Escape");
      await clear();
    });
    await step(`截图-${lang}-会话 模板表单`, async () => {
      await p.goto(base + `/#/c/${tplSid}`);
      await box().waitFor();
      // 会话页刚打开时技能与模板还没到，这时打的「/week」以前不会弹出选择（第二轮走查 en 这一步超时的根因，Composer 已改成
      // 列表到了再补开）：这里照常一打开就打字，正好覆盖这种情况
      await box().focus();
      await p.keyboard.type("/week");
      await p.locator("[data-slash-picker]").waitFor();
      await p.keyboard.press("Enter");
      await p.locator("[data-template-form]").waitFor();
      await geometry(`${lang} 会话 模板表单`, "[data-template-form]");
      await shot(`${lang}-会话 模板表单-展开`);
      await p.keyboard.press("Escape");
      await clear();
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
} else console.log("输入框走查全部通过");
