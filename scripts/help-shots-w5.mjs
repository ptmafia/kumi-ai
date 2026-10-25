// 帮助站截图 · W5 连接与主动（help/PLAN-v2.md §7）：系统集成详情抽屉、凭据方式、MCP 工具的确认方式、「只能读」提示条、
// 「今天」的提醒设置、自动规则抽屉、自动化详情、改别人的自动化时的运行身份提醒。
// 由 help/scripts/screenshots.mjs 载入，每种语言调一次 run(c)。平台、MCP 都是本地假服务（假 Meta 来自核心；Ptengine 用 tests/helpers/fake-ptengine-mcp.ts）。
import { objectId } from "../shared/ontology/ids.ts";
import { startFakePtengine } from "../tests/helpers/fake-ptengine-mcp.ts";

export const NAMES = ["integration-drawer", "integration-credentials-modes", "mcp-tools-approval", "write-gap-bar", "today-settings", "rules-drawer", "automation-detail", "automation-runas"];

const T = {
  zh: {
    ask: "每周一 10 点把上周投放复盘发给我",
    auto: { title: "周一投放复盘", instruction: "用公共本体算上周（周一到周日）各渠道的花费、ROAS（平台口径）与环比；列出表现最好和最差的 3 个活动；给出下周预算建议，重点看银灰跑鞋。" },
    askReply: "好，我建一个每周一 10:00 运行的自动化：每次算上周各渠道的花费、ROAS 和变化，给出下周预算建议，发给你。",
    done: "建好了：每周一 10:00 运行，结果发给你。在侧栏「自动化」里能看到、暂停、立刻运行一次。",
    edit: "把「周一投放复盘」也发给我，并加上 Google Ads 的数据",
    editInstruction: "用公共本体算上周（周一到周日）Meta 与 Google Ads 各渠道的花费、ROAS（平台口径）与环比；给出下周预算建议，重点看银灰跑鞋。",
    editor: "王磊",
    pause: "先把「秋季清仓」这个活动暂停",
    pauseReply: "「Meta 广告」现在只接了读数据的动作，还不能暂停广告活动。开启写权限后我就能替你暂停（执行前会让你确认）。",
    perUser: "Google Ads（每人连自己的账号）",
    perUserDesc: "Google Ads 的广告活动、花费与转化；每个人用自己的广告账号连接",
    mcpDesc: "网站访问、来源、落地页、转化目标",
  },
  en: {
    ask: "Every Monday at 10, send me last week's ad review",
    auto: { title: "Monday ad review", instruction: "Using the shared ontology, compute last week's (Mon–Sun) spend, ROAS (platform-reported) and week-over-week change by channel; list the 3 best and worst campaigns; recommend next week's budget, focusing on the Silver Grey Runner." },
    askReply: "OK — I'll set up an automation that runs every Monday at 10:00: last week's spend, ROAS and change by channel plus a budget recommendation, sent to you.",
    done: "Done: it runs every Monday at 10:00 and sends you the result. You can see it, pause it or run it now under Automations in the sidebar.",
    edit: "Also send “Monday ad review” to me, and include Google Ads data",
    editInstruction: "Using the shared ontology, compute last week's (Mon–Sun) Meta and Google Ads spend, ROAS (platform-reported) and week-over-week change; recommend next week's budget, focusing on the Silver Grey Runner.",
    editor: "Jordan Lee",
    pause: "Pause the “Fall clearance” campaign for now",
    pauseReply: "“Meta Ads” only has read actions connected right now, so I can't pause campaigns yet. Once write access is on I can pause it for you (you'll confirm first).",
    perUser: "Google Ads (each person connects their own account)",
    perUserDesc: "Google Ads campaigns, spend and conversions; each person connects with their own ad account",
    mcpDesc: "Site visits, traffic sources, landing pages, conversion goals",
  },
  ja: {
    ask: "毎週月曜 10 時に先週の広告レビューを送って",
    auto: { title: "月曜の広告レビュー", instruction: "共通オントロジーで先週（月〜日）のチャネル別の広告費・ROAS（媒体報告値）と前週比を出し、成績の良い／悪いキャンペーンを 3 つずつ挙げ、来週の予算案を出す。シルバーグレー ランナーを重点的に。" },
    askReply: "わかりました。毎週月曜 10:00 に動くオートメーションを作ります。先週のチャネル別の広告費・ROAS・変化と来週の予算案をお送りします。",
    done: "作成しました。毎週月曜 10:00 に実行し、結果をお送りします。サイドバーの「オートメーション」で確認・一時停止・今すぐ実行ができます。",
    edit: "「月曜の広告レビュー」を私にも送って、Google 広告のデータも入れて",
    editInstruction: "共通オントロジーで先週（月〜日）の Meta と Google 広告の広告費・ROAS（媒体報告値）と前週比を出し、来週の予算案を出す。シルバーグレー ランナーを重点的に。",
    editor: "田中 健太",
    pause: "「秋のクリアランス」のキャンペーンをいったん停止して",
    pauseReply: "「Meta 広告」には今は読み取りのアクションしかなく、キャンペーンを停止できません。書き込み権限を有効にすれば、確認のうえ停止できます。",
    perUser: "Google 広告（各自が自分のアカウントを接続）",
    perUserDesc: "Google 広告のキャンペーン・広告費・コンバージョン。各自が自分の広告アカウントで接続します",
    mcpDesc: "サイトの訪問・流入元・ランディングページ・コンバージョン目標",
  },
};

export async function run(c) {
  const t = T[c.lang];
  const page = c.page;
  const sessionReady = async (sid) => {
    for (let k = 0; k < 240; k++) {
      const s = (await c.call(`/sessions/${sid}`)).body;
      if (s && !s.activeRun) return s;
      await c.sleep(250);
    }
    throw new Error("运行没结束：" + sid);
  };
  const send = async (p, sid, text) => {
    await p.goto(c.base + `/#/c/${sid}`);
    await p.locator("[data-composer]").waitFor({ timeout: 20000 });
    await p.locator("[data-composer]").fill(text);
    await p.keyboard.press("Enter");
  };
  const findAuto = async () => (await c.call("/automations")).body?.items?.find((x) => x.trigger === "time" && x.title === t.auto.title);

  c.setTitle(t.pause, { zh: "暂停秋季清仓活动", en: "Pause Fall clearance", ja: "秋のクリアランスを停止" }[c.lang]);
  c.setTitle(t.ask, t.auto.title);
  // 模型脚本：按这一语言的原话
  c.onModel((i) => {
    const n = i.toolResults.length;
    if (i.lastUser.includes(t.ask)) return n === 0 ? { text: t.askReply, calls: [{ id: "w5a", name: "create_automation", args: { ...t.auto, schedule: { freq: "weekly", days: [1], time: "10:00" }, recipients: ["me"], save_to_library: true, writes: false } }] } : { text: t.done };
    if (i.lastUser.includes(t.edit)) return n === 0 ? { calls: [{ id: "w5e", name: "update_automation", args: { automation: t.auto.title, instruction: t.editInstruction, recipients: ["me"] } }] } : { text: "OK." };
    if (i.lastUser.includes(t.pause)) {
      const tool = i.tools.find((x) => x === "onto_pause_campaign");
      if (n === 0 && tool) return { calls: [{ id: "w5p", name: tool, args: { object: objectId(c.ws, "campaign", "meta|c2") } }] };
      return { text: t.pauseReply };
    }
    return undefined;
  });

  // ---- 系统集成详情抽屉：Meta 广告 →「试调用」调一次读动作
  if (c.want("integration-drawer"))
    await c.step("integration-drawer", async () => {
      await page.goto(c.base + `/#/connections/integrations?id=${c.metaIntegrationId}`);
      await page.reload();
      const dlg = page.getByRole("dialog");
      await dlg.waitFor({ timeout: 20000 });
      await dlg.getByRole("tab", { name: c.tr("试调用") }).click();
      await dlg.getByRole("button", { name: c.tr("调用"), exact: true }).click();
      await c.sleep(2500);
      await c.shot(page, "integration-drawer");
      await page.keyboard.press("Escape");
      await c.sleep(400);
    });

  // ---- 凭据方式：一个「每个人连自己的账号」的集成（Google Ads，假平台），抽屉概览里的「认证与连接」
  if (c.want("integration-credentials-modes"))
    await c.step("integration-credentials-modes", async () => {
      const gads = c.fake.integrations().google_ads;
      const list = (await c.call("/resources?kind=integration")).body;
      const items = Array.isArray(list) ? list : list?.items ?? list?.resources ?? [];
      let id = items.find((r) => r.name === t.perUser)?.id;
      if (!id) {
        const made = await c.call("/resources", "POST", { kind: "integration", name: t.perUser, data: { ...gads.data, description: t.perUserDesc, credentialScope: "user" } });
        if (made.status !== 201) throw new Error("建集成失败：" + made.text.slice(0, 400));
        id = made.body.id ?? made.body.resource?.id;
      }
      await page.goto(c.base + `/#/connections/integrations?id=${id}`);
      await page.reload();
      const dlg = page.getByRole("dialog");
      await dlg.waitFor({ timeout: 20000 });
      await c.sleep(1200);
      await c.shot(page, "integration-credentials-modes");
      await page.keyboard.press("Escape");
      await c.sleep(400);
      await page.getByRole("button", { name: c.tr("放弃更改") }).click({ timeout: 2000 }).catch(() => {});
    });

  // ---- MCP 工具的确认方式：接一个 Ptengine MCP（假服务，带一个写类工具），连接测试后勾选工具，打开「工具」页
  if (c.want("mcp-tools-approval"))
    await c.step("mcp-tools-approval", async () => {
      const pt = await startFakePtengine();
      pt.writeTools = true;
      try {
        const made = await c.call("/resources", "POST", { kind: "mcp", name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "none", headers: {}, description: t.mcpDesc } });
        if (made.status !== 201) throw new Error("建 MCP 失败：" + made.text.slice(0, 400));
        const id = made.body.id ?? made.body.resource?.id;
        const disc = await c.call(`/mcp/${id}/discover`, "POST");
        if (disc.status !== 200) throw new Error("连接测试失败：" + disc.text.slice(0, 400));
        const cur = disc.body.resource ?? disc.body;
        const tools = (cur.data?.tools ?? []).map((x) => x.name);
        await c.call(`/resources/${id}`, "PUT", { kind: "mcp", name: "Ptengine", data: { ...cur.data, enabledTools: tools.length ? tools : undefined } });
        await page.goto(c.base + "/#/connections/mcp");
        await page.reload();
        await c.sleep(1200);
        await page.getByRole("button", { name: c.tr("选择工具") }).first().click();
        await c.sleep(1200);
        await page.mouse.move(0, 0);
        await c.shot(page, "mcp-tools-approval");
        await page.keyboard.press("Escape");
        await c.sleep(400);
        await page.getByRole("button", { name: c.tr("放弃") }).click({ timeout: 2000 }).catch(() => {});
      } finally {
        await pt.close();
      }
    });

  // ---- 「只能读」提示条：让 Kumi 暂停一个活动，Meta 集成只有读动作 → 被拦下，回答下面一行「现在只能读…」+「开启写权限」
  if (c.want("write-gap-bar"))
    await c.step("write-gap-bar", async () => {
      const s = await c.call("/sessions", "POST", {});
      await send(page, s.body.id, t.pause);
      await sessionReady(s.body.id);
      await page.reload();
      const bar = page.locator("[data-write-gap]");
      await bar.waitFor({ timeout: 20000 });
      await c.shot(page, "write-gap-bar", { scroll: "[data-write-gap]" });
    });

  // ---- 「今天」的提醒设置：首页「今天」右上角的设置按钮 → 个性化里那一段
  if (c.want("today-settings"))
    await c.step("today-settings", async () => {
      await page.goto(c.base + "/#/");
      await page.reload();
      await page.getByRole("button", { name: c.tr("today::「今天」的提醒设置") }).click();
      await page.locator("[data-today-settings]").waitFor({ timeout: 20000 });
      await c.sleep(800);
      await c.shot(page, "today-settings", { top: "[data-today-settings]" });
    });

  // ---- 自动规则抽屉：公共本体概览 →「自动规则」的「查看」（上手时建的那条规则）
  if (c.want("rules-drawer"))
    await c.step("rules-drawer", async () => {
      await page.goto(c.base + "/#/ontology/core");
      await page.reload();
      await page.locator("[data-ontology-rules-open]").first().click({ timeout: 20000 });
      await page.getByRole("dialog").waitFor({ timeout: 10000 });
      await c.sleep(1000);
      await c.shot(page, "rules-drawer");
      await page.keyboard.press("Escape");
      await c.sleep(400);
    });

  // ---- 自动化：在对话里说一句 → 确认卡「创建」→ 自动化详情
  let auto = null;
  if (c.wantAny(["automation-detail", "automation-runas"]))
    await c.step("建自动化", async () => {
      auto = await findAuto();
      if (auto) return;
      const s = await c.call("/sessions", "POST", {});
      await send(page, s.body.id, t.ask);
      await page.locator("[data-automation-preview]").waitFor({ timeout: 30000 });
      await page.locator("[data-approval]").last().getByRole("button", { name: new RegExp("^" + c.tr("创建")) }).first().click();
      await sessionReady(s.body.id);
      auto = await findAuto();
      if (!auto) throw new Error("确认后没有建好自动化");
    });

  if (c.want("automation-detail") && auto)
    await c.step("automation-detail", async () => {
      await page.goto(c.base + `/#/automations/${auto.id}`);
      await page.reload();
      await page.locator("h1").waitFor({ timeout: 20000 });
      await c.sleep(1200);
      await c.shot(page, "automation-detail");
    });

  // ---- 运行身份：编辑者改所有者建的自动化 → 确认卡写明「保存后将改为以你的身份运行，原创建者会收到通知」（截完拒绝，不改）
  if (c.want("automation-runas") && auto)
    await c.step("automation-runas", async () => {
      const email = `editor-${c.lang}@example.test`;
      const inv = await c.call("/members", "POST", { email, role: "editor" });
      const token = String(inv.body?.inviteUrl ?? "").split("/#/invite/")[1];
      if (!token) throw new Error("邀请编辑者失败：" + inv.text.slice(0, 300));
      const acc = await c.api("", `/invites/${token}/accept`, "POST", { name: t.editor, password: c.PASSWORD });
      const edCookie = acc.headers.get("set-cookie")?.split(";")[0];
      if (!edCookie) throw new Error("接受邀请失败：" + acc.text.slice(0, 300));
      const edCall = (path, method, body) => c.api(edCookie, path, method, body, { "x-workspace-id": c.ws, "x-locale": c.lang });
      await edCall("/auth/locale", "PATCH", { locale: c.lang });
      const me = (await edCall("/bootstrap")).body?.user?.id;
      await c.call(`/assets/${auto.id}/sharing`, "PUT", { grants: [{ userId: me, permission: "edit" }] });
      const ectx = await c.newContext(edCookie);
      try {
        const ep = await ectx.newPage();
        const s = await edCall("/sessions", "POST", {});
        await send(ep, s.body.id, t.edit);
        await ep.locator("[data-run-as-notice]").waitFor({ timeout: 30000 });
        await c.shot(ep, "automation-runas", { scroll: "[data-approval]" });
        await ep.locator("[data-approval]").last().getByRole("button", { name: new RegExp("^" + c.tr("拒绝")) }).first().click();
        for (let k = 0; k < 120; k++) {
          if (!(await edCall(`/sessions/${s.body.id}`)).body?.activeRun) break;
          await c.sleep(250);
        }
      } finally {
        await ectx.close();
      }
    });
}
