// 帮助站截图 · W4 本体与口径（help/PLAN-v2.md §7）。由 help/scripts/screenshots.mjs 载入，每种语言调一次 run(c)。
//
// 起点：核心上手流程走完后，公共本体是「先答后建」自动建好的 v1（只有 Meta 的四个类型）。本包先把它补成 DTC 跑鞋品牌的样子：
//   接上假 Shopify（商品「银灰跑鞋」等、款式、近两周的订单与客户）→ 用营销起步模板「DTC 电商」补进草稿 → 等前后对比做完 → 发布（v2）。
// 之后按顺序截：对象类型、关系图、指标抽屉（试算 ROAS（平台口径））、动作、上传营销活动表格的字段映射 → 导入后的对象列表、
//   概览、发布前的改动对比（草稿里加一类背景信息「代言人」）→ 发布（v3，不留草稿）、检查变化（Meta 广告活动新增字段被自动应用 → v4）、
//   版本历史、在新对话里记一条代言人档期（截 record_context 的确认卡，然后允许）。
// 留下的东西（之后的包看得到）：Shopify 集成、公共本体 v4（模板 + 代言人 + 自动应用的「营销目标」字段）、场景「大促复盘」、
//   四个营销活动、一条代言人背景信息、一个会话；假 Meta 的广告活动多了 objective 字段。没有未发布的草稿、没有待处理项。
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const NAMES = [
  "ontology-overview",
  "ontology-types",
  "ontology-links-graph",
  "ontology-metric-drawer",
  "ontology-actions",
  "ontology-objects",
  "ontology-import-mapping",
  "ontology-publish-diff",
  "ontology-versions",
  "ontology-drift",
  "context-record",
];

const YEAR = new Date().getFullYear();

/** 按语言的演示内容 */
const T = {
  zh: {
    products: [
      ["silver-grey-runner", "银灰跑鞋", 899],
      ["cloud-trail", "云径越野跑鞋", 1099],
      ["tempo-racer", "竞速碳板跑鞋", 1399],
    ],
    csvName: "营销活动清单.csv",
    csv: `编号,活动名称,开始日期,结束日期,预算\n${YEAR % 100}11,双 11,${YEAR}-11-01,${YEAR}-11-11,80000\n${YEAR % 100}10,银灰跑鞋秋季首发,${YEAR}-10-08,${YEAR}-10-31,30000\n${YEAR % 100}06,618 年中大促,${YEAR}-06-01,${YEAR}-06-18,50000\n${YEAR % 100}03,春季上新,${YEAR}-03-01,${YEAR}-03-15,20000\n`,
    say: "记一下：银灰跑鞋 11 月请了苏芮代言，档期 11 月 1 日到 11 月 30 日，在 Meta 广告和线下门店露出。",
    entry: { name: "苏芮", products: "银灰跑鞋", channels: "Meta、线下门店", note: "11 月新品推广期的代言" },
    title: "银灰跑鞋代言人档期",
    done: "记好了：苏芮代言银灰跑鞋，档期 11 月 1 日至 11 月 30 日，在 Meta 广告和线下门店露出。之后分析 11 月银灰跑鞋的花费和 ROAS 时，我会把这段档期考虑进去，并注明是你在对话里告诉我的。",
  },
  en: {
    products: [
      ["silver-grey-runner", "Silver Grey Runner", 129],
      ["cloud-trail", "Cloud Trail", 149],
      ["tempo-racer", "Tempo Carbon Racer", 199],
    ],
    csvName: "marketing-initiatives.csv",
    csv: `Campaign ID,Campaign name,Start date,End date,Budget\n${YEAR % 100}11,Singles' Day,${YEAR}-11-01,${YEAR}-11-11,12000\n${YEAR % 100}10,Silver Grey Runner fall launch,${YEAR}-10-08,${YEAR}-10-31,4500\n${YEAR % 100}07,Summer sale,${YEAR}-07-01,${YEAR}-07-14,7000\n${YEAR % 100}03,Spring drop,${YEAR}-03-01,${YEAR}-03-15,3000\n`,
    say: "Note this down: Mia Torres is the face of the Silver Grey Runner in November — Nov 1 to Nov 30, in Meta ads and in our stores.",
    entry: { name: "Mia Torres", products: "Silver Grey Runner", channels: "Meta, retail stores", note: "Ambassador for the November launch push" },
    title: "Silver Grey Runner ambassador dates",
    done: "Got it: Mia Torres fronts the Silver Grey Runner from Nov 1 to Nov 30, in Meta ads and in our stores. When we look at the Runner's spend and ROAS in November, I'll factor in these dates and note that you told me in chat.",
  },
  ja: {
    products: [
      ["silver-grey-runner", "シルバーグレー ランナー", 13900],
      ["cloud-trail", "クラウドトレイル", 16500],
      ["tempo-racer", "テンポ カーボンレーサー", 21000],
    ],
    csvName: "施策一覧.csv",
    csv: `キャンペーン ID,キャンペーン名,開始日,終了日,予算\n${YEAR % 100}11,ブラックフライデー,${YEAR}-11-20,${YEAR}-11-30,1200000\n${YEAR % 100}10,シルバーグレー ランナー 秋の発売,${YEAR}-10-08,${YEAR}-10-31,450000\n${YEAR % 100}07,夏のセール,${YEAR}-07-01,${YEAR}-07-14,700000\n${YEAR % 100}03,春の新作,${YEAR}-03-01,${YEAR}-03-15,300000\n`,
    say: "メモしておいて：シルバーグレー ランナーの 11 月のアンバサダーは水野 玲奈さん。期間は 11 月 1 日〜30 日、Meta 広告と店頭で露出します。",
    entry: { name: "水野 玲奈", products: "シルバーグレー ランナー", channels: "Meta、店頭", note: "11 月の新作プロモーション期間のアンバサダー" },
    title: "シルバーグレー ランナーのアンバサダー期間",
    done: "記録しました：水野 玲奈さんがシルバーグレー ランナーのアンバサダー、期間は 11 月 1 日〜30 日、Meta 広告と店頭で露出。11 月のランナーの広告費や ROAS を分析するときは、この期間を考慮し、チャットで伺った情報だと明記します。",
  },
};

export async function run(c) {
  const t = T[c.lang];
  const ok = async (path, method, body) => {
    const r = await c.call(path, method, body);
    if (r.status >= 300) throw new Error(`${method ?? "GET"} ${path} → ${r.status} ${r.text.slice(0, 600)}`);
    return r.body;
  };
  const core = () => ok("/ontology/core");
  /** 口径 / 动作有改动时，发布要等「变更前后」对比做完：现在就开始比，等发布检查不再报 compare_pending（最多约 6 分钟） */
  const comparedReady = async () => {
    let started = false;
    for (let i = 0; i < 180; i++) {
      const chk = (await c.call("/ontology/core/publish-check")).body;
      const problems = chk?.problems ?? chk?.check?.problems ?? [];
      if (!problems.some((p) => p.code === "compare_pending")) return chk;
      if (!started) {
        await ok("/ontology/core/compare", "POST", {});
        started = true;
      }
      await c.sleep(2000);
    }
    throw new Error("等前后对比超时");
  };
  const publish = async () => {
    await comparedReady();
    const d = await core();
    return ok("/ontology/core/publish", "POST", { expectedDraftHash: d.data.draftHash });
  };

  // 本包自己的浏览器上下文：藏掉右下角的提示（「已发布 v2」之类会盖住画面）
  const ctx = await c.newContext();
  await ctx.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "[data-sonner-toaster]{display:none!important}" }))),
  );
  const page = await ctx.newPage();
  const open = async (hash, wait) => {
    await page.goto(c.base + "/#" + hash);
    await page.reload();
    if (wait) await page.locator(wait).first().waitFor({ timeout: 20000 });
    await c.sleep(1200);
  };

  // ---- 准备：DTC 跑鞋品牌的公共本体（Shopify 商品 + 营销起步模板），发布成 v2
  let ready = false;
  await c.step("W4 准备：接 Shopify、用 DTC 模板补全公共本体并发布", async () => {
    const now = new Date().toISOString();
    c.fake.shopify.products.splice(
      0,
      Infinity,
      ...t.products.map(([handle, title], i) => ({ id: `gid://shopify/Product/80${i + 1}`, legacyResourceId: `80${i + 1}`, handle, title, status: "ACTIVE", vendor: "Kumi Run", productType: "Running shoes", createdAt: now, updatedAt: now, totalInventory: [4, 120, 36][i] })),
    );
    // 款式、近两周的订单与客户（检查变化要看到这几类有数据，不然会提醒「这次没有返回数据」）
    const qty = [[2, 1, 1], [40, 46, 34], [12, 14, 10]];
    c.fake.shopify.variants.splice(
      0,
      Infinity,
      ...t.products.flatMap(([handle, title, price], i) =>
        qty[i].map((q, j) => ({ id: `gid://shopify/ProductVariant/80${i + 1}${j}`, legacyResourceId: `80${i + 1}${j}`, title: `${40 + j}`, displayName: `${title} - ${40 + j}`, sku: `${handle}-${40 + j}`, price: `${price}.00`, availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/80${i + 1}`, legacyResourceId: `80${i + 1}`, title, handle, status: "ACTIVE", productType: "Running shoes", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } })),
      ),
    );
    const cur = c.lang === "en" ? "USD" : c.lang === "ja" ? "JPY" : "CNY";
    const at = (d, h) => new Date(Date.now() - d * 86_400_000 - h * 3_600_000).toISOString();
    c.fake.shopify.customers.splice(0, Infinity, ...Array.from({ length: 6 }, (_, k) => ({ id: `gid://shopify/Customer/${k + 1}`, legacyResourceId: String(k + 1), createdAt: at(k * 2 + 1, 3), numberOfOrders: String((k % 3) + 1), amountSpent: { amount: String(((k % 3) + 1) * t.products[0][2]), currencyCode: cur } })));
    c.fake.shopify.orders.splice(0, Infinity, ...Array.from({ length: 12 }, (_, k) => ({ id: `gid://shopify/Order/${k + 1}`, legacyResourceId: String(k + 1), name: `#${1001 + k}`, createdAt: at(k + 1, 5), test: false, currencyCode: cur, totalPriceSet: { shopMoney: { amount: `${t.products[k % 3][2]}.00`, currencyCode: cur } }, customer: { id: `gid://shopify/Customer/${(k % 6) + 1}` } })));
    const shop = c.fake.integrations().shopify;
    // 前面的包（W2「大促备货」）可能已经接上了 Shopify：已有同一标识的集成就沿用
    const added = await c.call("/resources", "POST", { kind: "integration", name: shop.name, data: shop.data, secret: shop.secret });
    if (added.status >= 300 && added.status !== 409) throw new Error(`POST /resources → ${added.status} ${added.text.slice(0, 600)}`);
    const d = await core();
    // 币种按语言（营销活动的预算按它显示）：zh 人民币、en 美元、ja 日元
    const r = await ok("/ontology/templates/dtc/apply", "POST", { currency: cur, expectedDraftHash: d.data.draftHash });
    c.log(`  W4 模板：加进 ${r.changes} 处，接上 ${r.included.join("/")}，缺 ${r.missing.map((m) => m.platform).join("/") || "无"}`);
    await publish();
    ready = true;
  });
  if (!ready) return;

  // ---- 对象类型
  if (c.want("ontology-types"))
    await c.step("ontology-types", async () => {
      await open("/ontology/core?tab=types", "[data-ontology-type]");
      await c.shot(page, "ontology-types");
    });

  // ---- 关系图
  if (c.want("ontology-links-graph"))
    await c.step("ontology-links-graph", async () => {
      await open("/ontology/core?tab=links", "[data-ontology-graph], [data-ontology-map-overview]");
      await page.evaluate(() => document.querySelector("[data-ontology-graph], [data-ontology-map-overview]")?.scrollIntoView({ block: "center" }));
      await c.shot(page, "ontology-links-graph");
    });

  // ---- 指标抽屉：试算 ROAS（平台口径）
  if (c.want("ontology-metric-drawer"))
    await c.step("ontology-metric-drawer", async () => {
      await open("/ontology/core?tab=metrics", "[data-ontology-metric]");
      await page.locator('[data-ontology-metric="platform_roas"]').first().click();
      await page.locator("[data-ontology-metric-drawer]").waitFor({ timeout: 10000 });
      await page.locator("[data-ontology-try-run]").click();
      await page.locator("[data-ontology-try-result]").waitFor({ timeout: 60000 });
      await page.locator("[data-ontology-try]").evaluate((el) => el.scrollIntoView({ block: "start" }));
      await c.shot(page, "ontology-metric-drawer");
      await page.keyboard.press("Escape");
    });

  // ---- 动作
  if (c.want("ontology-actions"))
    await c.step("ontology-actions", async () => {
      await open("/ontology/core?tab=actions", "[data-ontology-action]");
      await c.shot(page, "ontology-actions");
    });

  // ---- 上传营销活动表格：字段映射 → 导入 → 对象列表
  if (c.wantAny(["ontology-import-mapping", "ontology-objects"]))
    await c.step("ontology-import-mapping", async () => {
      const dir = mkdtempSync(join(tmpdir(), "kumi-help-w4-"));
      const file = join(dir, t.csvName);
      writeFileSync(file, t.csv);
      await open("/ontology/core?tab=objects&type=marketing_initiative", "[data-ontology-objects]");
      await page.locator("[data-ontology-object-import]").first().click();
      await page.locator("[data-ontology-import-data]").waitFor({ timeout: 10000 });
      await page.locator("[data-ontology-import-input]").setInputFiles(file);
      await page.locator("[data-ontology-import-counts]").waitFor({ timeout: 20000 });
      await c.shot(page, "ontology-import-mapping");
      await page.locator("[data-ontology-import-submit]").click();
      await page.locator('[data-ontology-import-result="done"]').waitFor({ timeout: 30000 });
      await page.getByRole("button", { name: c.tr("完成") }).click();
      await c.sleep(800);
    });
  if (c.want("ontology-objects"))
    await c.step("ontology-objects", async () => {
      await open("/ontology/core?tab=objects&type=marketing_initiative", "[data-ontology-object-row]");
      await page.mouse.move(5, 795);
      await c.shot(page, "ontology-objects");
    });

  // ---- 概览（营销活动导入之后：数据接入里不再列「上传营销活动」）
  if (c.want("ontology-overview"))
    await c.step("ontology-overview", async () => {
      await open("/ontology/core", "[data-ontology-hero]");
      await c.shot(page, "ontology-overview");
    });

  // ---- 发布前的改动对比：草稿里加一类背景信息「代言人」→ 发布（不留草稿）
  await c.step("ontology-publish-diff", async () => {
    const d = await core();
    const types = (d.data.published ?? d.data.draft).types.map((x) => x.name);
    if (types.includes("spokesperson")) return;
    const type = await c.runTs(join(c.ROOT, "scripts/help-shots-w4-context-type.ts"), { W4_LOCALE: c.lang, W4_TYPES: JSON.stringify(types) });
    await ok("/ontology/core/draft", "PUT", { changes: [{ op: "add", kind: "type", name: type.name, value: type }], expectedDraftHash: d.data.draftHash });
    if (c.want("ontology-publish-diff")) {
      await open("/ontology/core?tab=types", "[data-ontology-type]");
      await page.locator("[data-ontology-publish]").click();
      const dlg = page.getByRole("dialog");
      await dlg.locator("[data-ontology-publish-confirm]").waitFor({ timeout: 20000 });
      await c.sleep(1000);
      await c.shot(page, "ontology-publish-diff");
      await dlg.locator("[data-ontology-publish-confirm]").click();
      await dlg.waitFor({ state: "detached", timeout: 30000 });
    } else await publish();
    const after = await core();
    if (after.data.draftHash !== after.data.publishedHash && after.data.v && JSON.stringify(after.data.draft) !== JSON.stringify(after.data.published)) c.log("  W4 注意：发布后草稿和已发布不一样");
  });

  // ---- 检查变化：第一次只记基线；Meta 的广告活动多了「营销目标」字段 → 再检查，自动应用（版本 +1）
  if (c.want("ontology-drift"))
    await c.step("ontology-drift", async () => {
      await open("/ontology/core", "[data-ontology-drift]");
      const check = async () => {
        await page.locator("[data-ontology-drift-check]").click();
        await page.locator("[data-ontology-drift-check]:not([disabled])").waitFor({ timeout: 90000 });
        await c.sleep(1500);
      };
      await check();
      for (const camp of c.fake.meta.campaigns) camp.objective = "OUTCOME_SALES";
      await check();
      await page.locator('[data-ontology-drift-group="applied"]').waitFor({ timeout: 10000 });
      await c.shot(page, "ontology-drift", { top: "[data-ontology-drift]" });
    });

  // ---- 版本历史
  if (c.want("ontology-versions"))
    await c.step("ontology-versions", async () => {
      await open("/ontology/core", "[data-ontology-hero]");
      await page.locator("[data-ontology-menu]").click();
      await page.getByRole("menuitem", { name: c.tr("版本历史") }).click();
      await page.locator("[data-ontology-version]").first().waitFor({ timeout: 10000 });
      await c.shot(page, "ontology-versions");
      await page.keyboard.press("Escape");
    });

  // ---- 在对话里记一条背景信息：代言人档期
  if (c.want("context-record"))
    await c.step("context-record", async () => {
      const start = `${YEAR}-11-01`;
      const end = `${YEAR}-11-30`;
      c.setTitle?.(t.say, t.title);
      c.onModel((i) => {
        const said = [i.lastUser, ...(i.messages ?? []).filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))].some((s) => s && s.includes(t.say));
        if (!said) return undefined;
        if (!/Kumi/.test(i.system)) return undefined;
        const n = i.toolResults.length;
        if (n === 0) return { calls: [{ id: "w4rec1", name: "record_context", args: { type: "spokesperson", entries: [{ ...t.entry, start_date: start, end_date: end }] } }] };
        return { text: t.done };
      });
      await open("/", "[data-composer-root]");
      await page.locator("[data-composer-root] textarea").first().fill(t.say);
      await page.keyboard.press("Enter");
      await page.waitForURL(/#\/c\//, { timeout: 20000 });
      const card = page.locator("[data-approval]").last();
      await card.waitFor({ timeout: 30000 });
      // 截确认卡这一刻：卡上逐项列出要记的内容（允许之后它收进工作卡片，只剩一行「记进背景信息」，看不出记了什么）
      await page.mouse.move(5, 795);
      await c.sleep(1200);
      await c.shot(page, "context-record");
      await card.locator("[data-approval-allow]").first().click();
      await page.getByText(t.done.slice(0, 12)).first().waitFor({ timeout: 30000 });
    });

  await ctx.close();
}
