// 会话里 @ 资产端到端走查：在临时数据目录上启动生产构建，模型是脚本里起的假 OpenAI 兼容服务（流式 /chat/completions）。
// 首页 @ 一个页面并提问 → 模型请求里有页面内容 → 会话页引用标签与「本会话引用」→ 从「+」菜单点「引用资产」选一个目录再问 →
// 模型用 search_references / read_reference 读到目录里的页面 → 刷新后标签还在 → 没有权限的成员看不到、也读不到 → 日文界面。
// 这里走查的是「只读 @ 的内容」：Agent 关掉「读取工作空间资产」（打开时的走查见 scripts/assets-intent-walkthrough.mjs）。
// 用法：npm run build && node scripts/references-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.REF_WALK_OUT || join("/tmp/kumi-references-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 假模型：按对话内容决定下一步。带目录引用的问题先 search_references、再 read_reference 第一个结果、最后回答；
// 「再读一下」直接 read_reference 页面；其余直接回答（回答里写明请求里有没有看到页面正文）
const PAGE_MARK = "搜索渠道表现最好";
const TABLE_MARK = "信息流";
const bodies = [];
let pageId = "";
// 去掉请求末尾的回复语言提醒（只在请求里，不是用户说的话）
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const msgs = j.messages ?? [];
    const last = msgs.at(-1);
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const userText = textOf(lastUser);
    let step = { text: "" };
    // 自动起标题的请求：回一个短标题
    if (msgs.some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOf(m)))) step = { text: userText.includes("目录") ? "渠道转化率" : "Q3 复盘要点" };
    else if (last?.role === "tool") {
      let r = {};
      try {
        // 工具结果开头的步骤标记 [step:<id>]（交互卡片引用出处用）不是工具正文
        // 末尾的回复语言提醒（server/engine/language-reminder.ts，只在请求里）也不是工具正文：textOf 已经去掉
        r = JSON.parse(textOf(last).replace(/\[step:[^\]\s]+\]\n?/g, ""));
      } catch {
        r = { error: textOf(last) };
      }
      if (Array.isArray(r.results)) step = r.results[0] ? { tool: "read_reference", args: { id: r.results[0].id } } : { text: "引用范围里没有找到相关内容。" };
      else if (typeof r.content === "string") step = { text: `读到了「${r.name}」：${r.content.replace(/\s+/g, " ").slice(0, 60)}` };
      else step = { text: `没能读取：${textOf(last).slice(0, 80)}` };
    } else if (userText.includes("再读一下")) step = { tool: "read_reference", args: { id: pageId } };
    else if (/kind="folder"/.test(userText) && userText.includes("<references>")) step = { tool: "search_references", args: { query: "转化率" } };
    else step = { text: userText.includes(PAGE_MARK) ? `我看到了页面内容：「${PAGE_MARK}」。要点：搜索渠道转化率最高，信息流成本下降。` : "这条消息里没有引用内容。" };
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
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-refwalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
let browser;
let n = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const mk = async (label, locale = "zh-CN") => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${label}] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[${label}] ${m.text()}`));
    return page;
  };
  const shot = async (p, name) => {
    await p.waitForTimeout(500);
    await p.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  const step = async (p, name, fn) => {
    try {
      await fn();
      await shot(p, name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(p, name + "-失败");
    }
  };
  const api = (p, method, path, body) =>
    p.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  /** 等模型收到新请求（发送是异步的：会话刚建好时还没有运行） */
  const until = async (cond, ms = 15000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error("等待超时");
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const idle = async (p, sid) => {
    for (let i = 0; i < 300; i++) {
      const d = await api(p, "GET", `/sessions/${sid}`);
      if (!d.body?.session?.activeRun) return d.body;
      await p.waitForTimeout(100);
    }
    throw new Error("对话没有结束");
  };

  const owner = await mk("owner");
  await owner.goto(base);
  await owner.locator("input").first().fill("所有者");
  await owner.locator('input[type="email"]').fill("owner@example.com");
  await owner.locator('input[type="password"]').fill("references-pass-1");
  await owner.locator('button[type="submit"]').click();
  await owner.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });

  // ---- 模型连接、用它的 Agent、资产（都是所有者的私有内容）
  const prov = await api(owner, "POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-1" }, secret: "sk-walk" });
  if (prov.status !== 201 && prov.status !== 200) throw new Error("建模型连接失败：" + JSON.stringify(prov.body));
  const boot = await api(owner, "GET", "/bootstrap");
  void boot;
  // 单一主助手 S1-1：没有示例 Agent 可复制了（bootstrap 里唯一的 Agent 是 Kumi），直接给一份配置。
  // workspaceAssets 关着：只读 @ 范围里的内容（read_reference / search_references），这是这条走查要看的
  const agent = await api(owner, "POST", "/resources", { kind: "agent", name: "资料助手", data: { prompt: "你负责整理团队资料。", providerId: prov.body.id, model: "", status: "draft", sandboxTools: false, workspaceAssets: false } });
  if (agent.status !== 201) throw new Error("建 Agent 失败：" + JSON.stringify(agent.body));
  const mkPage = async (name, html, description = "") => {
    const r = await api(owner, "POST", "/resources", { kind: "artifact", name, data: { format: "html", content: html, description, agentId: "", sessionId: "" } });
    if (r.status !== 201) throw new Error("建页面失败：" + JSON.stringify(r.body));
    return r.body;
  };
  const page = await mkPage(
    "Q3 投放复盘",
    `<!doctype html><html><head><style>h1{color:red}</style><script>console.log(1)</script></head><body><h1>Q3 投放复盘</h1><ul><li>${PAGE_MARK}</li><li>信息流成本下降 12%</li></ul></body></html>`,
    "第三季度各渠道投放的复盘",
  );
  pageId = page.id;
  const folder = (await api(owner, "POST", "/assets/folders", { name: "市场资料" })).body;
  const detail = await mkPage("渠道转化率明细", `<h1>渠道转化率</h1><table><tr><th>渠道</th><th>转化率</th></tr><tr><td>搜索</td><td>3.2%</td></tr><tr><td>${TABLE_MARK}</td><td>1.1%</td></tr></table>`, "各渠道转化率");
  await api(owner, "PATCH", `/assets/${detail.id}`, { parentId: folder.id });
  await mkPage("预算草案", "<p>下季度预算</p>");

  // ---- 资料助手的会话里 @ 页面并提问。单一主助手 S1-3：首页 ?agent= 只是给第一条 @ 它，会话属于 Kumi（Kumi 能读整个资产库，
  // 用 search_assets 而不是 search_references）；这条走查看的是 Agent 只读 @ 范围的路径，所以会话直接建在资料助手名下
  const sid = (await api(owner, "POST", "/sessions", { agentId: agent.body.id })).body.id;
  await step(owner, "会话-输入@打开资产选择", async () => {
    await owner.goto(base + `/#/c/${sid}`);
    await owner.reload();
    const box = owner.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    await box.click();
    await box.pressSequentially("总结 @Q3");
    await owner.getByRole("listbox", { name: "可以引用的资产" }).getByText("Q3 投放复盘").waitFor({ timeout: 10000 });
  });
  await step(owner, "会话-选中后显示引用标签", async () => {
    await owner.keyboard.press("Enter");
    await owner.getByRole("list", { name: "引用的资产" }).getByText("Q3 投放复盘").waitFor({ timeout: 5000 });
    const v = await owner.locator("textarea[data-composer]").inputValue();
    if (v.includes("@")) throw new Error("选中后 @查询词 应从输入框里去掉：" + v);
    await owner.locator("textarea[data-composer]").pressSequentially("这份复盘的要点");
    await owner.getByText("引用的内容会写进这次会话，能看到会话的人也能看到").waitFor();
  });
  await step(owner, "会话-模型拿到页面内容", async () => {
    const before = bodies.length;
    await owner.keyboard.press("Enter");
    await until(() => bodies.length > before);
    await idle(owner, sid);
    const req = bodies.slice(before).find((b) => b.messages?.some((m) => m.role === "user" && textOf(m).includes("<references>")));
    if (!req) throw new Error(`模型请求里没有引用块（${bodies.length - before} 次请求：${bodies.slice(before).map((b) => (b.messages ?? []).map((m) => m.role + ":" + textOf(m).slice(0, 40)).join(" | ")).join(" ;; ")}）`);
    const u = textOf([...req.messages].reverse().find((m) => m.role === "user"));
    if (!u.includes(PAGE_MARK) || !u.includes("# Q3 投放复盘")) throw new Error("模型请求里没有页面内容");
    if (u.includes("console.log") || u.includes("color:red")) throw new Error("页面的脚本 / 样式不应进模型请求");
    await owner.getByText(`我看到了页面内容`, { exact: false }).first().waitFor({ timeout: 10000 });
    await owner.getByRole("button", { name: "打开 Q3 投放复盘" }).waitFor();
    await owner.getByRole("button", { name: "本会话引用（1）" }).waitFor();
  });

  // ---- 「+」菜单的「引用资产」 → 只看目录 → 选「市场资料」再问
  await step(owner, "会话-引用资产按钮-按目录筛选", async () => {
    await owner.getByRole("button", { name: "添加附件、引用资产、使用技能或模板" }).click();
    await owner.getByRole("menuitem", { name: /引用资产/ }).click();
    await owner.getByRole("group", { name: "按类型筛选" }).getByRole("button", { name: "目录" }).click();
    await owner.getByRole("listbox", { name: "可以引用的资产" }).getByText("市场资料").waitFor({ timeout: 10000 });
  });
  await step(owner, "会话-进入目录浏览", async () => {
    await owner.getByRole("group", { name: "按类型筛选" }).getByRole("button", { name: "全部" }).click();
    await owner.getByRole("button", { name: "进入目录 市场资料" }).click();
    await owner.getByRole("listbox", { name: "可以引用的资产" }).getByText("渠道转化率明细").waitFor({ timeout: 10000 });
    await owner.getByRole("button", { name: "返回上一级" }).click();
    await owner.getByRole("listbox", { name: "可以引用的资产" }).getByText("市场资料").waitFor({ timeout: 10000 });
  });
  await step(owner, "会话-目录引用后模型在范围里搜索并读取", async () => {
    await owner.getByRole("listbox", { name: "可以引用的资产" }).getByText("市场资料").click();
    await owner.getByRole("list", { name: "引用的资产" }).getByText("市场资料").waitFor();
    await owner.locator("textarea[data-composer]").fill("目录里各渠道的转化率是多少？");
    const before = bodies.length;
    await owner.keyboard.press("Enter");
    await until(() => bodies.length > before);
    await idle(owner, sid);
    const used = bodies.slice(before);
    const tools = used.flatMap((b) => (b.messages ?? []).filter((m) => m.role === "tool").map(textOf));
    if (!tools.some((x) => x.includes('"results"'))) throw new Error("模型没有调用 search_references");
    if (!tools.some((x) => x.includes(TABLE_MARK) && x.includes("3.2%"))) throw new Error("read_reference 没有读到目录里的页面");
    if (!used[0].tools?.some((t) => t.function?.name === "read_reference")) throw new Error("工具列表里没有 read_reference");
    await owner.getByText("读到了「渠道转化率明细」", { exact: false }).first().waitFor({ timeout: 10000 });
    // 展开步骤看人话名
    const group = owner.getByRole("button", { name: /个步骤|步骤/ }).last();
    if (await group.count()) await group.click().catch(() => {});
    await owner.getByText("在引用范围里搜索「转化率」：1 个结果").first().waitFor({ timeout: 5000 });
    await owner.getByText("读取「渠道转化率明细」").first().waitFor({ timeout: 5000 });
  });
  await step(owner, "会话-本会话引用", async () => {
    await owner.getByRole("button", { name: "本会话引用（2）" }).click();
    await owner.getByRole("dialog", { name: "本会话引用" }).getByText("市场资料").waitFor();
  });
  await step(owner, "会话-刷新后引用标签还在", async () => {
    await owner.keyboard.press("Escape");
    await owner.reload();
    await owner.getByRole("button", { name: "打开 Q3 投放复盘" }).waitFor({ timeout: 15000 });
    await owner.getByRole("button", { name: "打开 市场资料" }).waitFor({ timeout: 15000 });
  });

  // ---- 没有权限的成员：看不到、也读不到
  const invite = await api(owner, "POST", "/members", { email: "bob@example.com", role: "editor" });
  const bob = await mk("bob");
  await bob.goto(base + "/" + new URL(invite.body.inviteUrl).hash);
  await bob.getByPlaceholder("你的名字").fill("Bob");
  await bob.locator('input[type="password"]').fill("references-pass-2");
  await bob.locator('button[type="submit"]').click();
  await bob.getByText("新会话").first().waitFor({ timeout: 15000 });
  const bobId = (await api(owner, "GET", "/members")).body.find((m) => m.email === "bob@example.com").id;
  await step(bob, "成员-看不到别人的私有资产", async () => {
    await bob.goto(base + `/#/?agent=${agent.body.id}`);
    await bob.reload();
    const box = bob.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    await box.click();
    await box.pressSequentially("@Q3");
    await bob.getByText("没有找到能引用的内容", { exact: false }).waitFor({ timeout: 10000 });
    const s = await api(bob, "POST", "/sessions", { agentId: agent.body.id });
    const r = await api(bob, "POST", `/sessions/${s.body.id}/runs`, { input: "看看", references: [pageId] });
    if (r.status !== 404 || r.body?.code !== "reference_unavailable") throw new Error("Bob 引用看不到的页面应被拒绝：" + JSON.stringify(r));
    if (String(r.body.error).includes("Q3")) throw new Error("错误里不应透露资产名");
  });
  // 所有者把会话分享给 Bob 一起继续：会话的引用范围里有所有者的私有页面，Bob 运行时用 Bob 的权限读——读不到
  await api(owner, "PUT", `/assets/${sid}/sharing`, { grants: [{ userId: bobId, permission: "edit" }] });
  await step(bob, "成员-共享会话里读不到无权的引用", async () => {
    await bob.goto(base + `/#/c/${sid}`);
    await bob.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
    await bob.locator("textarea[data-composer]").fill("再读一下复盘");
    const before = bodies.length;
    await bob.keyboard.press("Enter");
    await until(() => bodies.length > before);
    await idle(bob, sid);
    const last = bodies.at(-1);
    const tool = textOf([...(last.messages ?? [])].reverse().find((m) => m.role === "tool"));
    if (!tool.includes("没有查看权限")) throw new Error("Bob 的 read_reference 应被权限拒绝：" + tool.slice(0, 200));
    if (tool.includes(PAGE_MARK)) throw new Error("Bob 不应读到页面内容");
    await bob.getByText("没能读取", { exact: false }).last().waitFor({ timeout: 10000 });
    // 历史里的引用标签：Bob 看不到的显示为不可打开的灰色
    const gone = bob.locator('[data-reference-unavailable="true"]').filter({ hasText: "Q3 投放复盘" }).first();
    await gone.waitFor({ timeout: 10000 });
    if (!(await gone.isDisabled())) throw new Error("无权的引用标签应不可打开");
    await gone.scrollIntoViewIfNeeded();
  });

  // ---- 日文界面
  await step(owner, "日文-会话与资产选择", async () => {
    await api(owner, "PATCH", "/auth/locale", { locale: "ja" });
    await owner.goto(base + `/#/c/${sid}`);
    await owner.reload();
    await owner.getByRole("button", { name: "添付・アセットの参照・スキルやテンプレートの利用" }).click({ timeout: 15000 });
    await owner.getByRole("menuitem", { name: /アセットを参照/ }).click();
    await owner.getByRole("listbox", { name: "参照できるアセット" }).getByText("Q3 投放复盘").first().waitFor({ timeout: 10000 });
  });
  await step(owner, "日文-本会话引用", async () => {
    await owner.keyboard.press("Escape");
    await owner.getByRole("button", { name: "この会話の参照（2）" }).click();
    await owner.getByRole("dialog", { name: "この会話の参照" }).waitFor();
    await api(owner, "PATCH", "/auth/locale", { locale: "zh" });
  });
} catch (e) {
  errors.push("走查中断：" + e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  model.close();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(`截图：${out}（模型请求 ${bodies.length} 次）`);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  process.exitCode = 1;
} else console.log("引用走查通过");
