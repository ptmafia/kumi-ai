// 帮助站第二版截图 · W1 理念、首页与术语表（help/PLAN-v2.md §7 W1；闭环示意图是手绘 SVG，不在这里）。
// 由 help/scripts/screenshots.mjs 载入，每种语言调一次 run(c)（c 见核心脚本 ctxFor 上的注释）。
//   how-calculated：问「最近 7 天各个活动的 ROAS」→ Kumi 按公共本体算（compute_metric 按活动分组）并出图表卡片 → 展开卡片下的「怎么算的」（口径、范围、数据、结果行）；
//   assumptions：同一个回答上方的「我替你做了这些选择」→ 点「时间范围」的「改」，展开可换的选项；
//   today-full：接上假 Shopify（主推的银灰跑鞋两个尺码都缺货）→ 先答后建把公共本体重发成 Meta + Shopify →
//               scripts/help-shots-w1-today.ts 加「目标与 KPI」「本月主推」两类、写本月 ROAS 目标与主推记录、清掉「今天」缓存 →
//               后台全量检测出 3 条（指标异常、主推缺货、目标进度）→ 首页「今天」；
//   assets-types：把上面那张 ROAS 卡片存进资产库、再上传一个技能、建一个目录 → 资产库展开「类型」筛选。
// 留在演示工作空间里的：一个 ROAS 会话、Shopify 集成、公共本体多了 Shopify 数据与两类背景信息（目标、主推各一条记录）、
// 一条存下的消息、一个技能「周报生成」、一个目录。
import { fileURLToPath } from "node:url";

export const NAMES = ["how-calculated", "assumptions", "today-full", "assets-types"];

const SETUP_TS = fileURLToPath(new URL("./help-shots-w1-today.ts", import.meta.url));

const T = {
  zh: {
    question: "最近 7 天各个活动的 ROAS 怎么样？",
    title: "最近 7 天各活动的 ROAS",
    cardTitle: "ROAS（平台口径）· 最近 7 天 · 按活动",
    x: "广告活动",
    series: "ROAS（平台口径）",
    answer: (v) => `最近 7 天整体 ROAS（平台口径）是 **${v}**。「秋季清仓」只有 1.2 左右，把整体拉低了；「春季上新」和「品牌词」都在 3 以上。要的话，我可以看看「秋季清仓」是从哪天开始掉的。`,
    featured: { title: "银灰跑鞋", record: "银灰跑鞋（链接名 runner-grey）", reason: "秋季主推" },
    others: ["轻量训练鞋", "速干运动袜"],
    goal: "本月 ROAS 底线",
    source: "对话录入",
    skill: { name: "weekly-report", title: "周报生成", description: "按固定格式整理一周的投放与销售：花费、ROAS、表现最好和最差的活动、下周建议。用户要写周报、做周会材料时使用。" },
    folder: "秋季活动素材",
  },
  en: {
    question: "How is ROAS for each campaign over the last 7 days?",
    title: "ROAS by campaign, last 7 days",
    cardTitle: "ROAS (platform-reported) · Last 7 days · by campaign",
    x: "Campaign",
    series: "ROAS (platform-reported)",
    answer: (v) => `Overall ROAS (platform-reported) for the last 7 days is **${v}**. "Fall clearance" is only around 1.2 and is pulling the total down; "Spring launch" and "Brand search" are both above 3. Want me to check when "Fall clearance" started to drop?`,
    featured: { title: "Silver Grey Runner", record: "Silver Grey Runner (handle runner-grey)", reason: "Fall hero product" },
    others: ["Light Trainer", "Quick-dry Running Socks"],
    goal: "Monthly ROAS floor",
    source: "Entered in chat",
    skill: { name: "weekly-report", title: "Weekly report", description: "Puts a week of ads and sales into a fixed format: spend, ROAS, best and worst campaigns, and next week's suggestions. Use when the user wants a weekly report or weekly meeting notes." },
    folder: "Fall campaign assets",
  },
  ja: {
    question: "直近 7 日間のキャンペーン別 ROAS はどうですか？",
    title: "直近 7 日間のキャンペーン別 ROAS",
    cardTitle: "ROAS（媒体報告値）· 直近 7 日間 · キャンペーン別",
    x: "キャンペーン",
    series: "ROAS（媒体報告値）",
    answer: (v) => `直近 7 日間の ROAS（媒体報告値）は全体で **${v}** です。「秋のクリアランス」が 1.2 前後にとどまり、全体を押し下げています。「春の新作」と「指名検索」はどちらも 3 以上です。「秋のクリアランス」がいつから下がったか確認しましょうか？`,
    featured: { title: "シルバーグレー ランナー", record: "シルバーグレー ランナー（ハンドル runner-grey）", reason: "秋の主力商品" },
    others: ["ライトトレーナー", "速乾ランニングソックス"],
    goal: "今月の ROAS 下限",
    source: "会話で入力",
    skill: { name: "weekly-report", title: "週次レポート", description: "1 週間の広告と売上を決まった形式でまとめます：広告費、ROAS、成果の良い / 悪いキャンペーン、来週の提案。週報や週次ミーティングの資料を作りたいときに使います。" },
    folder: "秋キャンペーン素材",
  },
};

const jsonOf = (s) => {
  const t = String(s);
  return JSON.parse(t.slice(t.indexOf("{")));
};

/** 每个语言的 ROAS 会话 id（how-calculated / assumptions / assets-types 共用） */
const sessions = {};

export async function run(c) {
  const L = T[c.lang];
  const page = c.page;

  // ---- 模型脚本：这一语言的那句问题 → 按天算 ROAS → 图表卡片（出处指向这次计算）→ 一句结论
  // 会话标题由核心回答：指定这一句的标题
  // 核心比对前会去掉原话末尾的问号句号，键也去掉
  c.setTitle?.(L.question.replace(/[。．.!！?？]+$/, ""), L.title);

  c.onModel((i) => {
    const msgs = i.messages ?? [];
    const textOfMsg = (m) => (typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((b) => b?.text ?? "").join("") : "");
    const qi = msgs.map((m) => m.role === "user" && textOfMsg(m).includes(L.question)).lastIndexOf(true);
    if (qi < 0) return undefined;
    if (!/Kumi/.test(i.system) || !i.tools.includes("compute_metric")) return { text: L.title };
    // 这句问题之后的工具结果（中途会插进系统提醒的用户消息，lastUser 不一定是这句，按整段历史数）
    const results = msgs.slice(qi + 1).filter((m) => m.role === "tool");
    const n = results.length;
    if (n === 0) return { calls: [{ id: "w1_roas", name: "compute_metric", args: { metric: "platform_roas", period: "last_7_days", groupBy: ["campaign"] } }] };
    const ref = results[0].tool_call_id;
    if (n === 1) {
      if (process.env.W1_DEBUG) c.log("  w1 compute 结果：" + textOfMsg(results[0]).slice(0, 1500));
      return {
        calls: [
          {
            id: "w1_card",
            name: "show_card",
            args: {
              type: "chart",
              title: L.cardTitle,
              data: { kind: "bar", x: { key: "campaign", label: L.x, type: "category" }, series: [{ key: "roas", label: L.series }], rows: { $ref: `${ref}#/rows`, map: { campaign: "/group/campaign/title", roas: "/value" } } },
              sources: [{ stepId: ref }],
            },
          },
        ],
      };
    }
    let v = "—";
    try {
      v = Number(jsonOf(textOfMsg(results[0])).total.value).toFixed(2);
    } catch {
      /* 取不到总数时不写数 */
    }
    return { text: L.answer(v) };
  });

  /** 问一次（首页输入框里发出去），等这次运行结束、卡片出来；同一语言只问一次 */
  const ensureSession = async () => {
    if (sessions[c.lang]) {
      await page.goto(`${c.base}/#/c/${sessions[c.lang]}`);
      await page.reload();
    } else {
      await page.goto(c.base + "/#/");
      const box = page.locator("textarea[data-composer]");
      await box.waitFor({ timeout: 20000 });
      await box.fill(L.question);
      await box.press("Enter");
      await page.waitForURL(/#\/c\//, { timeout: 20000 });
      sessions[c.lang] = page.url().split("#/c/")[1].split(/[?/]/)[0];
      for (let k = 0; k < 240; k++) {
        const s = (await c.call(`/sessions/${sessions[c.lang]}`)).body;
        if (s && !s.activeRun && (s.messages ?? []).some((m) => m.role === "assistant")) break;
        await c.sleep(500);
      }
      await page.reload();
    }
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await page.locator("[data-card]").first().waitFor({ timeout: 30000 });
    await page.locator("[data-assumptions]").first().waitFor({ timeout: 10000 });
    await c.sleep(800);
  };

  // ---- 「怎么算的」展开
  if (c.want("how-calculated"))
    await c.step("how-calculated", async () => {
      await ensureSession();
      const card = page.locator("[data-card]").first();
      const toggle = card.locator("[data-card-explain-toggle]");
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await card.locator("[data-card-explain]").waitFor({ timeout: 10000 });
      // 卡片连同展开区比 800 高：截这张时把窗口拉高，免得底下的输入框压住展开区，截完改回来
      const view = page.viewportSize();
      await page.setViewportSize({ width: view.width, height: 1300 });
      try {
        await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await c.shot(page, "how-calculated", { element: "[data-card]", settle: 800 });
      } finally {
        await page.setViewportSize(view);
      }
    });

  // ---- 「我替你做了这些选择」：点「时间范围」那一条的「改」
  if (c.want("assumptions"))
    await c.step("assumptions", async () => {
      await ensureSession();
      const block = page.locator("[data-assumptions]").first();
      const items = block.locator("[data-assumption]");
      const count = await items.count();
      if (!count) throw new Error("回答上方没有「我替你做了这些选择」");
      // 「时间范围」那一条（按选项里有没有「最近 30 天」之类认不稳，直接取最后一条可改的：时间范围排在口径后面）
      let target = items.filter({ hasText: c.tr("时间范围") }).first();
      if (!(await target.count())) target = items.last();
      await target.locator("button[aria-expanded]").first().click();
      await block.locator("[data-assumption-edit]").waitFor({ timeout: 10000 });
      await c.sleep(500);
      // 问题、选择块（连同展开的选项）、卡片上半截一屏里都看得到：选择块放在页头下面一点
      await block.evaluate((el) => {
        el.scrollIntoView({ block: "start" });
        let p = el.parentElement;
        while (p && !(p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
        if (p) p.scrollTop = Math.max(0, p.scrollTop - 140);
      });
      await c.shot(page, "assumptions", { settle: 500 });
      await page.keyboard.press("Escape");
    });

  // ---- 首页「今天」满 3 条
  if (c.want("today-full"))
    await c.step("today-full", async () => {
      // 假 Shopify：主推款两个尺码都是 0，另外两件有货
      const products = [
        { id: "8001", handle: "runner-grey", title: L.featured.title, qty: [0, 0] },
        { id: "8002", handle: "light-trainer", title: L.others[0], qty: [36, 18] },
        { id: "8003", handle: "quick-dry-socks", title: L.others[1], qty: [120] },
      ];
      const sh = c.fake.shopify;
      sh.products.splice(0, Infinity, ...products.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: "Shoes", vendor: "Kumi", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
      sh.variants.splice(
        0,
        Infinity,
        ...products.flatMap((p) => p.qty.map((q, k) => ({ id: `gid://shopify/ProductVariant/${p.id}${k}`, legacyResourceId: `${p.id}${k}`, title: `${40 + k}`, displayName: `${p.title} - ${40 + k}`, sku: `${p.handle}-${40 + k}`, price: "89.00", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: "Shoes", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
      );
      // 接上 Shopify（同一语言跑第二次时已经有了就不再建）
      const list = (await c.call("/resources?kind=integration")).body;
      const items = Array.isArray(list) ? list : (list?.items ?? []);
      if (!items.some((r) => r?.data?.slug === "shopify" || r?.name === "Shopify")) {
        const S = c.fake.integrations().shopify;
        const r = await c.call("/resources", "POST", { kind: "integration", name: S.name, data: S.data, secret: S.secret });
        if (r.status >= 300) throw new Error("建 Shopify 集成失败：" + r.text);
        const id = r.body?.id;
        const cr = await c.call(`/integrations/${id}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(S.secret) });
        if (cr.status >= 300) throw new Error("填 Shopify 凭据失败：" + cr.text);
      }
      // 先答后建：按 Meta + Shopify 的数据包重发默认本体
      let af = null;
      for (let k = 0; k < 10; k++) {
        af = (await c.call("/ontology/answer-first", "POST", {})).body;
        if ((af?.platforms ?? []).some((p) => p.platform === "shopify")) break;
        await c.sleep(1000);
      }
      if (!(af?.platforms ?? []).some((p) => p.platform === "shopify")) throw new Error("默认本体没加上 Shopify：" + JSON.stringify(af).slice(0, 400));
      const me = (await c.call("/bootstrap")).body;
      const userId = me?.user?.id;
      if (!userId) throw new Error("取不到所有者 id");
      const r = await c.runTs(SETUP_TS, { W1_WS: c.ws, W1_USER: userId, W1_LANG: c.lang, W1_FEATURED: L.featured.record, W1_REASON: L.featured.reason, W1_GOAL: L.goal, W1_SOURCE: L.source });
      c.log(`  w1 造数：${JSON.stringify(r)}`);
      // 打开首页让检测排到现在，等后台全量算完（定时任务空闲时每 30 秒找一次到点的任务）
      await page.goto(c.base + "/#/");
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      let t = null;
      for (let k = 0; k < 80; k++) {
        t = (await c.call("/home/today")).body;
        if (t?.status === "ready" && (t.items ?? []).length >= 3) break;
        await c.sleep(1500);
      }
      if (!(t?.status === "ready" && (t.items ?? []).length >= 3)) throw new Error("「今天」没有算出 3 条：" + JSON.stringify(t).slice(0, 600));
      await page.reload();
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      await page.locator("[data-today-item]").nth(2).waitFor({ timeout: 20000 });
      // 只截「今天」这一块（整页首页核心已有 home；一屏里放不下上面的数卡，截整屏会切掉半张卡）
      await page.locator("[data-home-today]").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await c.shot(page, "today-full", { element: "[data-home-today]", settle: 1500 });
    });

  // ---- 资产库：类型筛选
  if (c.want("assets-types"))
    await c.step("assets-types", async () => {
      // 几样不同类型的资产：存下 ROAS 那张卡片（消息）、一个技能、一个目录；本体与系统集成上手时已有
      if (!sessions[c.lang]) await ensureSession();
      const s = (await c.call(`/sessions/${sessions[c.lang]}`)).body;
      const cardMsg = (s?.messages ?? []).find((m) => m.role === "toolResult" && m.data?.toolCallId === "w1_card");
      if (cardMsg) {
        const r = await c.call("/assets/messages", "POST", { sessionId: sessions[c.lang], entryId: cardMsg.id });
        if (r.status >= 300) throw new Error("存卡片失败：" + r.text);
      } else c.log("  w1：会话里没找到 ROAS 卡片，跳过存消息");
      const skillMd = `---\nname: ${L.skill.name}\ndescription: ${JSON.stringify(L.skill.description)}\n---\n\n# ${L.skill.title}\n\nSummarize the week with compute_metric and write it in the fixed format.\n`;
      const sk = await c.call("/skills", "POST", { filename: "SKILL.md", base64: Buffer.from(skillMd).toString("base64") });
      if (sk.status >= 300 && sk.status !== 409) throw new Error(`上传技能没成（${sk.status}）：${sk.text.slice(0, 200)}`);
      const lib = (await c.call("/assets?kind=folder")).body;
      const has = JSON.stringify(lib ?? "").includes(L.folder);
      if (!has) await c.call("/assets/folders", "POST", { name: L.folder });
      await page.goto(c.base + "/#/assets");
      await page.reload();
      await page.locator('ul[aria-label] li').first().waitFor({ timeout: 20000 });
      await c.sleep(800);
      await page.getByRole("combobox", { name: c.tr("类型") }).click();
      await page.getByRole("listbox").waitFor({ timeout: 10000 });
      await c.shot(page, "assets-types", { settle: 800 });
      await page.keyboard.press("Escape");
    });
}
