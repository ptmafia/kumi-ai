// 端到端走查：在临时数据目录上启动生产构建，用本机 Chrome 走一遍主要页面并逐屏截图。
// 用法：npm run build && npm run walkthrough
// 环境变量：CHROME_PATH（默认 macOS Chrome）、WALKTHROUGH_OUT（默认 /tmp/kumi-ui-walkthrough/<时间戳>）
// M3 起兼做原 ui-audit-legacy 的几条回归检查：抽屉关闭按钮的名称、抽屉里的下拉在最上层、资产预览的高度、失败提示的底色。
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { bannedCopyOn } from "./walkthrough-copy-guard.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
if (!existsSync(CHROME)) throw new Error(`找不到浏览器：${CHROME}（用 CHROME_PATH 指定）`);

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-walkthrough-"));
const out = process.env.WALKTHROUGH_OUT || join("/tmp/kumi-ui-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 100 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

let browser;
const errors = [];
try {
  if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  // 走查按中文界面写（断言里是中文文案）；其他语言另有 scripts/i18n-walkthrough.mjs
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  page.on("pageerror", (e) => errors.push(String(e)));
  // M3：只有"设置-失败提示"一步故意触发 400（原 ui-audit-legacy 的 allowHttp400 做法），这一步里的 400 不算页面错误
  let allowHttp400 = false;
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (allowHttp400 && /status of 400/.test(m.text())) return;
    errors.push(m.text());
  });
  let n = 0;
  const shot = async (name) => {
    await page.waitForTimeout(600);
    const file = join(out, `${String(++n).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file });
    console.log("截图", file);
  };
  const step = async (name, fn) => {
    try {
      await fn();
      const banned = await bannedCopyOn(page);
      if (banned.length) throw new Error("界面上出现了不该有的说法：" + banned.join("、"));
      await shot(name);
    } catch (e) {
      errors.push(`[${name}] ${e.message}`);
      await shot(name + "-失败");
    }
  };
  /** 页面里用 fetch 调后端 API：带上会话 cookie 与工作空间头，不经过 UI。 */
  const apiCall = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, {
          method,
          credentials: "same-origin",
          headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return r.json();
      },
      { method, path, body },
    );

  await page.goto(base);
  await step("初始化账户", async () => {
    await page.locator("input").first().waitFor();
  });
  await page.locator("input").first().fill("走查员");
  await page.locator('input[type="email"]').fill("walk@example.com");
  await page.locator('input[type="password"]').fill("walkthrough-pass-1");
  await page.locator('button[type="submit"]').click();

  // 对话式上手：注册后第一次进来是「开始使用 Kumi」那段对话（Kumi 先问负责什么），首页之后照常
  await step("开始使用 Kumi", async () => {
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    await page.locator('[data-onboarding-step="role"]').getByText("你平时主要负责什么", { exact: false }).waitFor({ timeout: 15000 });
  });
  await step("首页", async () => {
    await page.goto(base + "/#/");
    await page.getByText("好，走查员", { exact: false }).first().waitFor({ timeout: 15000 });
  });

  const composer = () => page.getByLabel("发送给 Agent 的消息");

  // 单一主助手 S1-3：首页直接问 Kumi——没有 Agent 选择器；新用户「试试」四条（每条写来源）+「先让 Kumi 认识你的业务」卡
  await step("试试", async () => {
    if ((await composer().getAttribute("placeholder")) !== "问 Kumi…") throw new Error("输入框占位不是「问 Kumi…」：" + (await composer().getAttribute("placeholder")));
    const body = await page.locator("main").innerText();
    for (const s of ["选一个 Agent", "开始新会话 · 和", "先创建一个 Agent", "新建 Agent"]) if (body.includes(s)) throw new Error("首页不该再有：" + s);
    const cards = page.locator("[data-home-suggestions] button");
    await cards.first().waitFor({ timeout: 10000 });
    const texts = await cards.allInnerTexts();
    for (const src of ["上传文件", "常见问题"]) if (!texts.some((x) => x.includes(src))) throw new Error(`「试试」缺来源「${src}」：${texts.join(" | ")}`);
    // 新人上手在对话里（「开始使用 Kumi」）：首页不再有新用户卡
    if (await page.locator("[data-home-onboarding]").count()) throw new Error("首页不该再有新用户卡");
    await page.getByRole("button", { name: /上个月各渠道花了多少钱/ }).click();
    const val = await composer().inputValue();
    if (val !== "上个月各渠道花了多少钱、带来多少订单？") throw new Error(`点「试试」后输入框内容应为"上个月各渠道花了多少钱、带来多少订单？"，实测"${val}"`);
  });

  await step("会话-完成", async () => {
    await composer().press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    await page.getByText("这是演示模式", { exact: false }).first().waitFor({ timeout: 20000 });
  });

  await step("步骤折叠", async () => {
    await page.reload();
    await page.getByText("完成 2 个步骤", { exact: false }).first().waitFor({ timeout: 15000 });
  });

  // F1（补充说明 A）：折叠状态下的摘要行已经写着「完成 2 个步骤 · 技能 … · 工具 … · 0.0s」，
  // 断言「展开后出现 landing-page-diagnosis」在不展开的情况下也会通过，验证不了任何东西。
  // 改成断言只在展开之后才成立的两件事：①「收起步骤」按钮此前不在 DOM 里（StepGroup 折叠分支
  // 直接不渲染它，见 src/features/conversation/Steps.tsx 第 98 行），点开才出现；②点开前摘要
  // 按钮的 aria-expanded 是 "false"（折叠分支硬编码 aria-expanded={false}，见同文件第 84 行）。
  await step("步骤展开", async () => {
    const summary = page.getByRole("button", { name: /完成 2 个步骤/ });
    const before = await summary.getAttribute("aria-expanded");
    if (before !== "false") throw new Error(`展开前摘要按钮 aria-expanded 应为 "false"，实测 ${before}`);
    await summary.click();
    await page.getByRole("button", { name: "收起步骤" }).waitFor({ timeout: 5000 });
  });

  let sessionId = "";
  await step("审批", async () => {
    // 补充说明 B：先打印 /bootstrap 里这个工具资源的 data，核对审批字段的实际名称，不凭 brief 假设。
    const boot = await apiCall("GET", "/bootstrap");
    const tool = boot.resources.find((r) => r.kind === "tool" && r.name === "示例营销指标");
    if (!tool) throw new Error("/bootstrap 里找不到工具资源「示例营销指标」");
    console.log("  工具资源「示例营销指标」data：", JSON.stringify(tool.data));
    if (typeof tool.data.approval !== "boolean")
      throw new Error(`工具资源 data 里没有布尔型的 approval 字段，实测键：${Object.keys(tool.data).join("、")}`);
    const updated = await apiCall("PUT", "/resources/" + tool.id, {
      kind: "tool",
      name: tool.name,
      data: { ...tool.data, approval: true },
    });
    if (updated.error) throw new Error("更新工具审批属性失败：" + updated.error);

    await page.getByRole("button", { name: "新会话" }).click();
    // 等首页真正渲染出来再填输入框：点击后路由切换是异步的（hashchange），
    // 不等待的话 composer() 可能还命中上一个会话页的输入框，把这句话发进第一个会话里。
    await page.getByText("好，走查员", { exact: false }).first().waitFor({ timeout: 15000 });
    await composer().fill("再诊断一次");
    await composer().press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    sessionId = new URL(page.url()).hash.split("/").pop();
    await page.getByText("需要你确认", { exact: false }).first().waitFor({ timeout: 20000 });
  });

  await step("审批中刷新", async () => {
    await page.reload();
    await page.getByText("需要你确认", { exact: false }).first().waitFor({ timeout: 15000 });
  });

  await step("允许执行", async () => {
    // 「第二次」指整个走查时间线上第二次出现这句话（第一次在步骤 3 的会话里）；
    // 这是另一个会话，页面上只会有一份，等它出现即可，不必是 nth(1)。
    await page.getByRole("button", { name: "允许执行" }).click();
    await page.getByText("这是演示模式", { exact: false }).first().waitFor({ timeout: 20000 });
    // 光等文字出现只保证流式输出已经开始（这句话在回复最前面），不保证这一轮已经跑完；
    // 输入框主按钮回到「发送」（而不是「停止运行」）才是这一轮真正结束的标志。
    await page.getByRole("button", { name: "发送", exact: true }).waitFor({ timeout: 10000 });
  });

  await step("资产分栏", async () => {
    const detail = await apiCall("GET", "/sessions/" + sessionId);
    if (detail.error) throw new Error("读取会话详情失败：" + detail.error);
    const created = await apiCall("POST", "/resources", {
      kind: "artifact",
      name: "走查资产",
      data: {
        format: "html",
        content: "<!doctype html><html><head><title>走查资产</title></head><body><h1>走查资产</h1></body></html>",
        description: "",
        agentId: detail.session.agentId,
        sessionId: detail.session.id,
      },
    });
    if (created.error) throw new Error("创建走查资产失败：" + created.error);
    await page.reload();
    await page.getByRole("button", { name: "打开" }).first().click();
    await page.locator('iframe[sandbox="allow-scripts"]').waitFor({ timeout: 10000 });
  });

  await step("全部会话", async () => {
    await page.goto(base + "/#/sessions");
    await page.getByText("全部会话").first().waitFor({ timeout: 15000 });
  });

  for (const [hash, name] of [
    ["#/connections/agents", "连接-Agent"],
    ["#/connections/mcp", "连接-MCP"],
    ["#/connections/skills", "连接-Skills"],
    ["#/assets", "资产库"],
    ["#/settings/models", "设置-模型"],
    ["#agents", "旧链接重定向"],
  ])
    await step(name, async () => {
      await page.goto(base + "/" + hash);
      await page.waitForLoadState("networkidle");
    });
  await step("旧链接已规范化", async () => {
    // Agent 列表并进「连接与能力 → Agent」页签（单一主助手 S1-6）：旧链接直接规范到页签
    if (!page.url().endsWith("#/connections/agents")) throw new Error("旧链接 #agents 没有被改写为 #/connections/agents：" + page.url());
  });

  // ---- M2：Agent 列表与编辑器（spec §18.3 第 6 步）
  // 单一主助手 S1-1：新工作空间不再带示例 Agent（只有 Kumi，不在列表里）。这里用 API 建一个专用 Agent 来走编辑器，
  // 配置照原示例 Agent：示例技能 + 两个示例工具，没有模型连接（调试发送走演示模式）
  const m2pre = await apiCall("GET", "/bootstrap");
  const m2skill = m2pre.resources.find((r) => r.kind === "skill" && /landing-page|落地页/.test(r.name));
  const m2tools = m2pre.resources.filter((r) => r.kind === "tool").map((r) => r.id);
  const m2created = await apiCall("POST", "/resources", {
    kind: "agent",
    name: "落地页诊断助手",
    data: { prompt: "你是营销分析助手。", description: "定位转化下降的页面和环节", skillIds: m2skill ? [m2skill.id] : [], toolIds: m2tools },
  });
  if (m2created.error) errors.push("建走查用的 Agent 失败：" + m2created.error);
  const m2boot = await apiCall("GET", "/bootstrap");
  const m2seed = m2boot.resources.find((r) => r.kind === "agent" && r.name === "落地页诊断助手");
  // 查看者成员先以 owner 身份建好，最后两步用它登录
  // 添加成员 = 一次性邀请链接（安全审查 C1）：退出登录后用这个链接建号加入
  const m2member = await apiCall("POST", "/members", { email: "viewer@example.com", role: "viewer" });
  if (m2member.error) errors.push("邀请查看者失败：" + m2member.error);
  const viewerInvite = new URL(m2member.inviteUrl ?? base).hash;
  // "审批"那一步把"示例营销指标"改成了调用前确认；下面的调试发送要一次跑完，这里改回来
  const m2metrics = m2boot.resources.find((r) => r.kind === "tool" && r.name === "示例营销指标");
  if (m2metrics?.data.approval) {
    const r = await apiCall("PUT", `/resources/${m2metrics.id}`, { kind: "tool", name: m2metrics.name, data: { ...m2metrics.data, approval: false } });
    if (r.error) errors.push("把「示例营销指标」改回无需确认失败：" + r.error);
  }
  const m2card = () => page.locator("[data-agent-row]").filter({ has: page.getByRole("heading", { name: "落地页诊断助手", exact: true }) });
  const m2header = () => page.locator('header[aria-label="编辑器页头"]');
  const m2bar = () => page.getByRole("status", { name: "未保存的更改" });
  await step("连接与能力 → Agent 的行", async () => {
    await page.goto(base + "/#/connections/agents");
    await page.reload(); // Agent 是用 API 建的：重新载入，前端的资源清单才有它
    await page.getByRole("heading", { name: "连接与能力", exact: true }).waitFor();
    await m2card().waitFor();
  });
  await step("Agent 编辑器", async () => {
    await m2card().getByRole("button", { name: "编辑", exact: true }).click();
    await page.waitForURL((u) => u.hash === `#/agents/${m2seed.id}`);
    await page.getByRole("tab", { name: "基本", selected: true }).waitFor();
  });
  await step("编辑器-未保存浮条", async () => {
    await page.getByLabel("一句话介绍", { exact: true }).fill("走查时改过的描述");
    await m2bar().waitFor();
  });
  await step("编辑器-离开确认", async () => {
    await page.getByRole("button", { name: "资产库", exact: true }).click();
    await page.getByRole("alertdialog").getByText("放弃未保存的更改？").waitFor();
  });
  await step("编辑器-取消离开", async () => {
    await page.getByRole("alertdialog").getByRole("button", { name: "取消", exact: true }).click();
    if (!page.url().endsWith(`#/agents/${m2seed.id}`)) throw new Error("取消后不应离开编辑器：" + page.url());
    await m2bar().waitFor();
  });
  await step("编辑器-保存", async () => {
    await m2header().getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("Agent 已保存").waitFor();
    await m2bar().waitFor({ state: "detached" });
  });
  await step("编辑器-历史版本", async () => {
    await m2header().getByRole("button", { name: "历史版本", exact: true }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByRole("button", { name: /^v1\D/ }).click();
    await drawer.getByRole("cell", { name: "一句话介绍", exact: true }).waitFor();
  });
  await page.keyboard.press("Escape");
  // 调试栏（Task 8）：表单是干净的，主按钮是图标按钮「发送」；跑完后栏头出现「在会话中打开」
  await step("编辑器-调试发送", async () => {
    const debug = page.getByRole("complementary", { name: "试用" });
    const box = debug.getByLabel("发送给 Agent 的消息");
    await box.fill("诊断一下本周的落地页");
    await box.press("Enter");
    await debug.getByText("这是演示模式").waitFor({ timeout: 20000 });
    // 与"允许执行"那一步同理：主按钮回到「发送」才算这一轮跑完
    await debug.getByRole("button", { name: "发送", exact: true }).waitFor({ timeout: 10000 });
    await debug.getByRole("button", { name: "在会话中打开", exact: true }).waitFor();
  });
  await step("编辑器-校验", async () => {
    await page.getByLabel("名称", { exact: true }).fill("");
    await m2header().getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("请输入 Agent 名称").waitFor();
  });
  await step("编辑器-放弃更改", async () => {
    await m2bar().getByRole("button", { name: "放弃", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "放弃更改", exact: true }).click();
    await m2bar().waitFor({ state: "detached" });
  });

  // ---- M3：新页面字阶（spec §4.2）。原 ui-audit-legacy 的"旧页面基准字号"比较 body 13px 与
  // 已删除的 .legacy-page 14px；旧页面全部下线后，改为核对新字阶的基准值（body 用 --text-ui）没有退回
  await step("新页面字阶", async () => {
    await page.goto(base + "/#/connections/skills");
    const size = await page.evaluate(() => getComputedStyle(document.body).fontSize);
    if (size !== "13px") throw new Error(`新页面字阶基准应为 13px（--text-ui），实测 ${size}`);
  });

  // ---- M3：连接页抽屉（spec §18.3 第 7 步）。关闭按钮的名字、抽屉里的下拉在最上层，原是 ui-audit-legacy 的 R1 检查（裁定 M3-1）
  const m3drawer = () => page.getByRole("dialog");
  /** 按 Esc 关掉抽屉（先关下拉再关抽屉时按两次，中间等一下），并确认它真的从 DOM 里消失；关不上记为页面错误，不中断走查 */
  const m3close = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
    }
    await page
      .locator('[data-slot="sheet-content"]')
      .waitFor({ state: "detached", timeout: 5000 })
      .catch((e) => errors.push("抽屉没有关上：" + e.message.slice(0, 120)));
  };
  // 工具并进技能（一致性审查附录 A-10）：内置工具在「技能」页签的「内置工具」组里
  await step("连接-工具抽屉", async () => {
    await page.goto(base + "/#/connections/skills");
    await page.getByRole("list", { name: "内置工具", exact: true }).getByRole("listitem").filter({ hasText: "指标计算器" }).getByRole("button", { name: "编辑", exact: true }).click();
    await m3drawer().getByRole("heading", { name: "指标计算器" }).waitFor();
    const close = await m3drawer().locator(':scope > button[aria-label]').last().getAttribute("aria-label");
    if (close !== "关闭") throw new Error(`抽屉关闭按钮的可访问名称应为「关闭」，实测 ${close}`);
    await m3drawer().getByRole("combobox", { name: "工具类型" }).click();
    await page.getByRole("listbox").waitFor();
  });
  await m3close(2);
  await step("连接-MCP 抽屉", async () => {
    await page.goto(base + "/#/connections/mcp");
    // 主按钮「接入 MCP」交给 Kumi 一步步接；手动填表收进「⋯ → 手动填写」（一致性审查附录 A-11）
    await page.locator("[data-mcp-connect]").filter({ hasText: "接入 MCP" }).first().waitFor();
    await page.locator("[data-mcp-more]").first().click();
    await page.getByRole("menuitem", { name: "手动填写", exact: true }).click();
    await m3drawer().getByLabel("服务地址").waitFor();
    await m3drawer().getByRole("combobox", { name: "认证方式" }).waitFor();
  });
  await m3close();
  await step("连接-Skills 抽屉", async () => {
    await page.goto(base + "/#/connections/skills");
    // 列表里还有 Agent 运行时装上的内置技能（交互卡片等），按名字找示例技能那一行
    await page.getByRole("list", { name: "技能", exact: true }).getByRole("listitem").filter({ hasText: "落地页诊断" }).getByRole("button", { name: "查看", exact: true }).first().click();
    await m3drawer().getByRole("combobox", { name: "选择文件" }).waitFor();
    await m3drawer().getByText("落地页诊断").first().waitFor();
  });
  await m3close();
  // 团队记忆在「Kumi 助手 → 团队说明」下面（一致性审查附录 A-7）；旧地址 #/connections/memory 转到这里
  await step("连接-记忆抽屉", async () => {
    await page.goto(base + "/#/connections/memory");
    await page.waitForURL(/#\/settings\/assistant$/, { timeout: 10000 });
    await page.locator("[data-team-memory]").getByRole("button", { name: "添加记忆", exact: true }).first().click();
    await m3drawer().getByLabel("标题", { exact: true }).waitFor();
  });
  await m3close();
  // ---- M3 终审 I2：抽屉里改了字段，后退、✕ 都先问"放弃未保存的更改？"（裁定 M3-9）；取消后草稿还在，放弃后再打开是已保存的版本
  const discardAsk = () => page.getByRole("alertdialog").filter({ hasText: "放弃未保存的更改？" });
  const confirmGone = () => page.locator('[data-slot="alert-dialog-content"]').waitFor({ state: "detached" });
  await step("连接-抽屉离开确认", async () => {
    // 先在应用里换一次地址：后退要落在同一个文档里的 hashchange 上（page.goto 之后的后退会整页加载，走不到路由守卫）
    await page.evaluate(() => (location.hash = "#/connections/skills"));
    const row = page.getByRole("list", { name: "内置工具", exact: true }).getByRole("listitem").filter({ hasText: "指标计算器" });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    const desc = m3drawer().getByLabel("描述", { exact: true });
    const saved = await desc.inputValue();
    await desc.fill(saved + "（走查改动）");
    await page.evaluate(() => history.back());
    await discardAsk().waitFor();
    await discardAsk().getByRole("button", { name: "取消", exact: true }).click();
    await confirmGone();
    if (!page.url().endsWith("#/connections/skills")) throw new Error("后退应被拦下，地址不变：" + page.url());
    if ((await desc.inputValue()) !== saved + "（走查改动）") throw new Error("取消后抽屉里的改动应当还在");
    await m3drawer().getByRole("button", { name: "关闭", exact: true }).click(); // 右上角 ✕
    await discardAsk().waitFor();
    await discardAsk().getByRole("button", { name: "放弃更改", exact: true }).click();
    await page.locator('[data-slot="sheet-content"]').waitFor({ state: "detached" });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    const again = await m3drawer().getByLabel("描述", { exact: true }).inputValue();
    if (again !== saved) throw new Error(`放弃后再打开应是已保存的描述，实测"${again}"`);
  });
  await m3close();
  // ---- 资产库（资产模型重构）：列表、新建目录、移动进目录、面包屑、分享对话框、回收站与恢复、详情（"资产分栏"那一步建过一份"走查资产"）
  const assetList = () => page.getByRole("list", { name: "资产" });
  const rowMenu = (name) => assetList().getByRole("listitem").filter({ hasText: name }).getByRole("button", { name: `${name} 的操作` });
  await step("资产库-列表", async () => {
    await page.goto(base + "/#/assets");
    await assetList().getByRole("link", { name: "走查资产" }).waitFor();
  });
  await step("资产库-新建目录", async () => {
    await page.getByRole("button", { name: "新建目录", exact: true }).click();
    await page.getByRole("dialog").getByLabel("名称").fill("走查目录");
    await page.getByRole("dialog").getByRole("button", { name: "新建", exact: true }).click();
    await assetList().getByRole("link", { name: "走查目录" }).waitFor();
  });
  await step("资产库-移动", async () => {
    await rowMenu("走查资产").click();
    await page.getByRole("menuitem", { name: "移动到…" }).click();
    // 目录候选是搜索下拉的选项（第二行是路径）
    await page.getByRole("dialog").getByRole("option", { name: /^走查目录/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "移动", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    if (await assetList().getByRole("link", { name: "走查资产" }).count()) throw new Error("移进目录后不应再出现在根目录");
  });
  await step("资产库-目录与面包屑", async () => {
    await assetList().getByRole("link", { name: "走查目录" }).click();
    await page.getByRole("navigation", { name: "当前位置" }).getByRole("link", { name: "走查目录" }).waitFor();
    await assetList().getByRole("link", { name: "走查资产" }).waitFor();
  });
  await step("资产库-分享对话框", async () => {
    await rowMenu("走查资产").click();
    await page.getByRole("menuitem", { name: "分享…" }).click();
    const dlg = page.getByRole("dialog").filter({ hasText: "分享设置" });
    await dlg.getByText("走查资产").first().waitFor();
    await dlg.getByRole("combobox", { name: "工作空间成员的权限" }).waitFor();
    // 「成员」「链接」两个页签（2026-10-09）：成员页签没改时「保存」不可点、左边是「关闭」；链接页签立即生效，没有「保存」
    if (!(await dlg.getByRole("button", { name: "保存", exact: true }).isDisabled())) throw new Error("没有改动时「保存」应不可点");
    await dlg.getByRole("tab", { name: "链接" }).click();
    await dlg.getByText("这里的改动立即生效", { exact: false }).waitFor();
    if (await dlg.getByRole("button", { name: "保存", exact: true }).count()) throw new Error("链接页签不应有「保存」");
    await dlg.getByRole("button", { name: "创建工作空间链接" }).waitFor();
    await dlg.getByRole("button", { name: "关闭", exact: true }).last().click();
    await dlg.waitFor({ state: "detached" });
  });
  await step("资产库-回收站与恢复", async () => {
    await rowMenu("走查资产").click();
    await page.getByRole("menuitem", { name: "移到回收站" }).click();
    // 能恢复的单个资产不再弹确认：直接移走，提示里带「撤销」
    await page.getByText("已移到回收站").first().waitFor({ timeout: 10000 });
    if (await page.getByRole("alertdialog").count()) throw new Error("移到回收站不应再弹确认");
    await page.getByRole("button", { name: "撤销", exact: true }).first().waitFor();
    await page.waitForTimeout(400);
    await page.getByRole("radiogroup", { name: "范围" }).getByRole("radio", { name: "回收站" }).click();
    // 回收站里「恢复」直接在行内（日文评审 #14）
    await assetList().getByRole("listitem").filter({ hasText: "走查资产" }).getByRole("button", { name: /^恢复/ }).click();
    await page.getByText("已恢复").first().waitFor();
    await page.getByRole("radiogroup", { name: "范围" }).getByRole("radio", { name: "全部" }).click();
  });
  await step("资产详情", async () => {
    await page.goto(base + "/#/assets");
    await assetList().getByRole("link", { name: "走查目录" }).click();
    await assetList().getByRole("link", { name: "走查资产" }).click();
    await page.locator('header[aria-label="资产页头"]').getByRole("heading", { name: "走查资产" }).waitFor();
    // 原 ui-audit-legacy 的 R3：预览要撑满剩余高度，不能只有内容那么高
    const frame = page.locator('iframe[sandbox="allow-scripts"]').first();
    await frame.waitFor();
    const h = (await frame.boundingBox())?.height ?? 0;
    if (h < 400) throw new Error(`资产预览只有 ${Math.round(h)}px 高`);
    // bootstrap 不带正文：详情页按需取回，iframe 里有内容
    const html = (await frame.first().getAttribute("srcdoc")) ?? "";
    if (!html.includes("&lt;h1&gt;走查资产")) throw new Error("资产预览没有正文");
  });
  // ---- M3：设置页逐个子页（spec §18.3 第 8 步）
  await page.goto(base + "/#/settings/models");
  for (const label of ["模型连接", "成员", "API Key", "应用发布", "操作审计", "数据与存储"])
    await step(`设置-${label}`, async () => {
      await page.getByRole("navigation", { name: "设置分区" }).getByRole("button", { name: label, exact: true }).click();
      await page.getByRole("heading", { name: label, exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
    });
  // ---- M3 终审 I2：API Key 明文只显示一次。Esc 先确认、取消后明文还在；「我已保存」直接关，列表多一条，页面上不再有明文
  await step("设置-API Key 明文", async () => {
    await page.getByRole("navigation", { name: "设置分区" }).getByRole("button", { name: "API Key", exact: true }).click();
    await page.getByRole("button", { name: "创建 API Key", exact: true }).first().click();
    await m3drawer().getByLabel("用途名称").fill("走查 Key");
    await m3drawer().getByRole("button", { name: "创建", exact: true }).click();
    const reveal = page.getByRole("dialog").filter({ hasText: "保存好这个 API Key" });
    await reveal.waitFor();
    const secret = await reveal.getByLabel("新的 API Key").inputValue();
    if (!secret.startsWith("kumi_")) throw new Error("明文弹窗里没有 Key：" + secret);
    await page.keyboard.press("Escape");
    const warn = page.getByRole("alertdialog").filter({ hasText: "关闭后无法再次查看这个 Key" });
    await warn.waitFor();
    await warn.getByRole("button", { name: "取消", exact: true }).click();
    await confirmGone();
    if ((await reveal.getByLabel("新的 API Key").inputValue()) !== secret) throw new Error("取消后明文应当还在");
    await reveal.getByRole("button", { name: "我已保存", exact: true }).click();
    await reveal.waitFor({ state: "detached" });
    if (await page.getByRole("alertdialog").count()) throw new Error("「我已保存」应直接关闭，不再确认");
    await page.getByRole("list", { name: "API Key", exact: true }).getByRole("listitem").filter({ hasText: "走查 Key" }).waitFor();
    if ((await page.content()).includes(secret)) throw new Error("关掉之后页面上不应再出现明文");
  });
  // 原 ui-audit-legacy 的 R4：失败提示不能是白底。执行服务没有可保存的设置了，改用「创建 API Key」并在浏览器里把请求改成 400
  await step("设置-失败提示", async () => {
    allowHttp400 = true;
    await page.route("**/api/api-keys", (r) =>
      r.request().method() === "POST" ? r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "走查：模拟失败" }) }) : r.continue(),
    );
    await page.getByRole("navigation", { name: "设置分区" }).getByRole("button", { name: "API Key", exact: true }).click();
    await page.getByRole("button", { name: "创建 API Key", exact: true }).first().click();
    await m3drawer().getByLabel("用途名称").fill("走查失败 Key");
    await m3drawer().getByRole("button", { name: "创建", exact: true }).click();
    const toast = page.locator('[data-sonner-toast][data-type="error"]').first();
    await toast.waitFor();
    await page.waitForTimeout(400);
    const bg = await toast.evaluate((el) => getComputedStyle(el).backgroundColor);
    if (/^rgba?\(255, 255, 255(, 1)?\)$/.test(bg) || bg === "rgba(0, 0, 0, 0)") throw new Error("失败提示是白底：" + bg);
  });
  await page.unroute("**/api/api-keys");
  allowHttp400 = false;
  // 没创建成功的抽屉还开着：关掉（有填写内容时会先问是否放弃）
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog").filter({ hasText: "放弃未保存的更改" });
  if (await discard.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    await discard.getByRole("button", { name: "放弃更改", exact: true }).click();
    await confirmGone();
  }

  // 执行服务：只读状态在「数据与存储」里，没有输入框和保存按钮
  await step("设置-执行服务状态", async () => {
    await page.getByRole("navigation", { name: "设置分区" }).getByRole("button", { name: "数据与存储", exact: true }).click();
    const sec = page.locator("section#sandbox");
    await sec.getByRole("heading", { name: "执行服务", exact: true }).waitFor();
    if (await sec.locator("input, select, textarea, button").count()) throw new Error("执行服务小节不应有可编辑的控件");
    if (/cloudflare|e2b/i.test(await sec.innerText())) throw new Error("执行服务小节不应出现供应商名");
  });

  await step("搜索弹窗", async () => {
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.getByPlaceholder("搜索会话、本体、资产与设置…").fill("落地页");
  });
  await page.keyboard.press("Escape");
  await step("⌘K 打开搜索", async () => {
    const search = page.getByPlaceholder("搜索会话、本体、资产与设置…");
    const keys = await page.getByRole("button", { name: "搜索", exact: true }).getAttribute("aria-keyshortcuts");
    if (!/^(Meta|Control)\+K$/.test(keys ?? "")) throw new Error(`侧栏「搜索」应写明快捷键（aria-keyshortcuts），实测 ${keys}`);
    // 焦点在输入框里时不抢（输入框里的 ⌘K 可能是别的用途）
    await page.goto(base + "/#/");
    await composer().click();
    await page.keyboard.press(`${keys.split("+")[0]}+k`);
    await page.waitForTimeout(300);
    if (await search.count()) throw new Error("焦点在输入框里时，⌘K 不应打开搜索");
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press(`${keys.split("+")[0]}+k`);
    await search.waitFor({ timeout: 3000 });
  });
  await page.keyboard.press("Escape");
  // 账号菜单（侧栏底部唯一一行）：工作空间子菜单（切换 / 新建）、工作空间设置、账号设置、语言、退出
  await step("账号菜单-工作空间", async () => {
    await page.getByRole("button", { name: /^个人菜单 · / }).click();
    const ws = page.getByRole("menuitem", { name: /走查员的工作空间/ });
    await ws.focus();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("menuitem", { name: "新建工作空间" }).waitFor({ timeout: 3000 });
  });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await step("账号菜单-工作空间设置", async () => {
    await page.getByRole("button", { name: /^个人菜单 · / }).click();
    await page.getByRole("menuitem", { name: "工作空间设置" }).click();
    await page.waitForURL(/#\/settings\//, { timeout: 5000 });
  });

  // 会话默认私有（资产模型）：先分享给空间成员查看，查看者那一步才看得到
  const shared = await apiCall("PUT", `/assets/${sessionId}/sharing`, { visibility: "view" });
  if (shared.error) errors.push("分享会话失败：" + shared.error);
  // ---- M3：退出登录（spec §18.3 第 9 步），之后用查看者登录
  await step("退出登录", async () => {
    await page.getByRole("button", { name: /^个人菜单 · / }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await page.getByRole("heading", { name: "欢迎回来" }).waitFor();
  });

  // ---- M2：查看者（spec §3、§9.7）
  await step("查看者-Agent 列表", async () => {
    await page.goto(base + "/" + viewerInvite);
    await page.getByPlaceholder("你的名字").fill("只读者");
    await page.locator('input[type="password"]').fill("viewer-pass-123");
    await page.locator('button[type="submit"]').click();
    // 门槛 M11：查看者不能发起会话——侧栏不显示「新会话」，首页写明能做什么
    await page.getByText("你是查看者，可以浏览会话和本体").first().waitFor({ timeout: 15000 });
    if (await page.getByRole("button", { name: "新会话", exact: true }).count()) throw new Error("查看者不应看到「新会话」");
    await page.goto(base + "/#/connections/agents");
    await page.getByText(/^你是查看者：可以查看 Agent 的配置/).waitFor();
    if (await page.getByRole("button", { name: "让 Kumi 新建" }).count()) throw new Error("查看者不应看到「让 Kumi 新建」");
    // 权限说明各页同一种写法（PermissionNote：纸色底 + 图标），不是一行灰字（M3 验收）
    const look = await page.getByRole("note").filter({ hasText: "你是查看者" }).evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, icon: !!el.querySelector("svg") }));
    if (look.bg === "rgba(0, 0, 0, 0)" || !look.icon) throw new Error("Agent 列表的权限说明应与其他页面同一写法：" + JSON.stringify(look));
  });
  await step("查看者-编辑器只读", async () => {
    await page.goto(base + `/#/agents/${m2seed.id}`);
    await page.getByText(/^你是查看者：可以查看全部配置/).waitFor();
    if (await page.getByRole("button", { name: "保存", exact: true }).count()) throw new Error("查看者不应看到「保存」");
    if (await page.getByRole("complementary", { name: "试用" }).count()) throw new Error("查看者不应看到试用区");
  });
  // ---- M3：查看者身份下真实点击 Switch / Select 不会生效（M2 终审 I2 指出的缺口：readOnlyGuard 只在捕获阶段
  // 拦事件，控件看起来正常、能聚焦，原 ui-audit-legacy 的"查看者点「状态」下拉不会打开""查看者点记忆开关不会
  // 切换"两条一直是真实点击断言，此前只剩 readOnlyGuard 的单测覆盖，这里补回浏览器里的真实点击）
  await step("查看者-控件点不动", async () => {
    // readOnlyGuard 不设原生 disabled（只读 ≠ 禁用，spec §14.1 规则 3），只在捕获阶段拦事件；
    // Playwright 的默认 click() 把 aria-disabled="true" 当成"未启用"而拒绝点击，那测的是 Playwright 自己的
    // 可操作性检查，不是应用逻辑——这里用 force 跳过该检查，才是真的把点击事件送到元素上再看有没有生效。
    // 4 个页签：开关在「能力」，模型连接在「基本」
    await page.getByRole("tab", { name: "能力" }).click();
    const sw = page.getByRole("switch", { name: "记忆", exact: true });
    const before = await sw.getAttribute("aria-checked");
    await sw.click({ force: true });
    await page.waitForTimeout(200);
    const after = await sw.getAttribute("aria-checked");
    if (after !== before) throw new Error(`查看者点「记忆」开关不应生效：${before} -> ${after}`);
    await page.getByRole("tab", { name: "基本" }).click();
    const combo = page.getByRole("combobox", { name: "模型连接" });
    await combo.click({ force: true });
    await page.waitForTimeout(200);
    if (await page.getByRole("listbox").count()) throw new Error("查看者点「模型连接」下拉不应打开");
  });
  // ---- M3：查看者看连接页、设置页、带步骤的已完成会话（M1 报告遗留：查看者会话页的渲染覆盖）
  await step("查看者-连接页", async () => {
    await page.goto(base + "/#/connections/mcp");
    await page.getByRole("note").filter({ hasText: "只有工作空间所有者可以修改连接" }).waitFor();
    if (await page.locator("[data-mcp-connect]").count()) throw new Error("查看者不应看到「接入 MCP」");
  });
  await step("查看者-设置页", async () => {
    await page.goto(base + "/#/settings/members");
    await page.waitForURL((u) => u.hash === "#/settings/models");
    const items = await page.getByRole("navigation", { name: "设置分区" }).getByRole("button").allInnerTexts();
    // 计费 B8：所有角色都有「用量」（成员、查看者只看自己的）
    // 个人记忆：所有角色都有「个性化」（自己的记忆）
    if (items.join("|") !== "模型连接|用量|数据与存储|个性化") throw new Error("查看者的设置子页不对：" + items.join("|"));
  });
  await step("查看者-会话页", async () => {
    await page.goto(base + `/#/c/${sessionId}`);
    await page.getByRole("button", { name: /完成 \d+ 个步骤/ }).first().waitFor({ timeout: 15000 });
    // 查看者的 composer 是禁用的，提示写在占位文字里（M1 composerMode 的 viewer 分支）
    if (!(await page.getByPlaceholder("你是查看者，无法发送消息").isDisabled())) throw new Error("查看者的输入框应当禁用");
  });
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n截图目录：${out}`);
if (errors.length) {
  console.log("\n页面错误：");
  for (const e of errors) console.log(" - " + e);
  process.exitCode = 1;
}
