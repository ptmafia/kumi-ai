// 帮助站截图 · W2 开始、角色与场景（help/PLAN-v2.md §7）。由 help/scripts/screenshots.mjs 载入，每种语言调一次 run(c)。
//
// 两处地方：
//   - 演示工作空间（核心建的那个）：sidebar-menus（侧栏「工作空间」菜单展开）、search-k（⌘K 搜索框里有结果）——只看不改。
//   - 「第二个林晓」：另建一个账号（同名同语言，W2_MODE=user 只在造数子进程里开放注册）和它自己的「Kumi 演示」工作空间、
//     自己的一套假平台（Meta 三个活动 + Shopify 三双跑鞋）。场景图都在这里做，演示工作空间里什么都不留（不加成员、不加集成、
//     不改本体、铃铛里没有新通知），也不和 W4 接 Shopify、发布本体冲突。顺序：
//       1. 第一次进来走上手：选「广告投放」→ 接 Meta → 第一个答案；在「今天」那一步直接打字问别的 → 照常回答 →
//          回首页 → 从侧栏点回「开始使用 Kumi」：输入框上方「上手还差 N 步 · 接着做」（onboarding-resume）；
//          再「接着做」→ 建每天 09:00 的自动规则（ROAS 低于 1.5）→ 叫上同事先跳过。
//       2. 「品牌词」昨天的 ROAS 掉到 1.1（建规则时没在名单里）。
//       3. 接 Shopify（银灰跑鞋两个尺码都是 0）→ 营销起步模板「DTC 电商」补进公共本体 → 加一类背景信息「本月主推」→ 发布。
//       4. 本月主推 → 上传「主推排期」表格：对字段（scenario-team-sheets）→ 导入。
//       5. 首页「今天」重新检测：主推的银灰跑鞋缺货那一条（scenario-stock）。
//       6. 对话：「每周一早上 9 点把上周投放复盘发给我」→ 新建自动化的确认卡（scenario-weekly）→ 创建。
//       7. 对话：银灰跑鞋上新的 Meta 广告预览卡（scenario-launch；主图是存进资产库的一张图片）。
//       8. 规则到点（scripts/ontology-rules-walk-due.ts）→ 定时任务真实检查 → 铃铛里的通知（scenario-daily）。
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakePlatforms } from "../tests/helpers/fake-ad-platforms.ts";

export const NAMES = ["sidebar-menus", "search-k", "onboarding-resume", "scenario-daily", "scenario-weekly", "scenario-stock", "scenario-launch", "scenario-team-sheets"];
const TWIN_NAMES = NAMES.slice(2);

const DAY = 86_400_000;
const ymd = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
/** 本月 1 日、下月最后一天、下月 1 日 / 11 日、上月 1 日 / 最后一天（主推排期表的日期按今天算，哪天跑都对） */
function months() {
  const [y, m] = ymd(Date.now()).split("-").map(Number);
  const iso = (yy, mm, dd) => new Date(Date.UTC(yy, mm - 1, dd)).toISOString().slice(0, 10);
  return { thisStart: iso(y, m, 1), nextEnd: iso(y, m + 2, 0), nextStart: iso(y, m + 1, 1), next11: iso(y, m + 1, 11), prevStart: iso(y, m - 1, 1), prevEnd: iso(y, m, 0) };
}

/** 按语言的演示内容 */
const T = {
  zh: {
    search: "ROAS",
    products: [
      ["silver-grey-runner", "银灰跑鞋"],
      ["cloud-trail", "云径越野跑鞋"],
      ["tempo-racer", "竞速碳板跑鞋"],
    ],
    ask: "最近 7 天哪个活动的 ROAS 最低？",
    answer: (c) => `最近 7 天 ROAS（平台口径）最低的是「${c[1]}」，只有 1.2；「${c[0]}」是 3.1，「${c[2]}」是 3.4。要不要我按天拆开，看看它是从哪天开始掉的？`,
    sheet: {
      file: "主推排期.csv",
      csv: (d, h) => `${h.product},推荐理由,${h.from},${h.to}\n银灰跑鞋,秋季主推新品，11 月有代言人档期,${d.thisStart},${d.nextEnd}\n竞速碳板跑鞋,双十一主打款,${d.nextStart},${d.next11}\n云径越野跑鞋,越野季清库存,${d.prevStart},${d.prevEnd}\n`,
    },
    weekly: {
      say: "每周一早上 9 点把上周的投放复盘发给我，也存一份到资产库。",
      title: "每周一投放复盘",
      instruction: "用公共本体算上周（周一到周日）各广告活动的花费和 ROAS（平台口径），和前一周比；列出表现最好和最差的活动并说明原因；重点看银灰跑鞋的主推情况；最后给出本周的预算建议。",
      before: "好，我建一个每周一 09:00 运行的自动化：每次算上周各活动的花费和 ROAS、和前一周比，给出本周预算建议，发给你并存到资产库。",
      after: "建好了：每周一 09:00 运行，结果发给你、同时存到资产库。在「自动化」里能暂停、改时间，或者立刻跑一次看看。",
      session: "每周投放复盘",
    },
    launch: {
      say: "银灰跑鞋下周上新，帮我写一条 Meta 广告，先给我看看预览。",
      asset: "银灰跑鞋主图.png",
      card: {
        title: "银灰跑鞋上新 · Meta 广告",
        pageName: "Kumi Run",
        primaryText: "银灰跑鞋，上新了。\n轻到忘记它在脚上——全新回弹中底，每一步都更省力；银灰配色，通勤和夜跑都好搭。\n首发两周，新客下单立减 100 元。",
        headline: "银灰跑鞋 · 新品首发",
        description: "首发期间全场包邮，30 天无忧退换",
      },
      done: "这是银灰跑鞋上新的一版 Meta 动态广告：主文案讲「轻」和「回弹」，标题点明新品首发，按钮用「立即购买」。觉得可以的话，告诉我投到哪个活动、预算多少，发布前我会再给你确认一次。",
      session: "银灰跑鞋上新广告",
    },
  },
  en: {
    search: "ROAS",
    products: [
      ["silver-grey-runner", "Silver Grey Runner"],
      ["cloud-trail", "Cloud Trail"],
      ["tempo-racer", "Tempo Carbon Racer"],
    ],
    ask: "Which campaign had the lowest ROAS in the last 7 days?",
    answer: (c) => `Over the last 7 days, "${c[1]}" had the lowest ROAS (platform-reported) at just 1.2 — "${c[0]}" was at 3.1 and "${c[2]}" at 3.4. Want me to break it down by day to see when it started slipping?`,
    sheet: {
      file: "featured-products.csv",
      csv: (d, h) => `${h.product},Reason we push it,${h.from},${h.to}\nSilver Grey Runner,Fall hero launch; ambassador campaign in November,${d.thisStart},${d.nextEnd}\nTempo Carbon Racer,Lead product for Black Friday,${d.nextStart},${d.next11}\nCloud Trail,Clear trail-season stock,${d.prevStart},${d.prevEnd}\n`,
    },
    weekly: {
      say: "Every Monday at 9am, send me a review of last week's ads and save a copy to the library.",
      title: "Monday ad review",
      instruction: "Using the shared ontology, work out last week's (Monday–Sunday) spend and ROAS (platform-reported) for each campaign and compare with the week before; call out the best and worst campaigns and why; check how the Silver Grey Runner push is doing; end with budget suggestions for this week.",
      before: "Sure — I'll set up an automation that runs every Monday at 09:00: it works out last week's spend and ROAS per campaign, compares with the week before, suggests this week's budget, sends it to you and saves a copy to the library.",
      after: "Done: it runs every Monday at 09:00, sends the results to you and saves them to the library. You can pause it, change the time or run it right now from Automations.",
      session: "Weekly ad review",
    },
    launch: {
      say: "The Silver Grey Runner launches next week — write me a Meta ad and show me a preview first.",
      asset: "silver-grey-runner-hero.png",
      card: {
        title: "Silver Grey Runner launch · Meta ad",
        pageName: "Kumi Run",
        primaryText: "Meet the Silver Grey Runner.\nSo light you forget it's there — new foam gives back energy with every stride.\n$15 off your first order.",
        headline: "Silver Grey Runner · Just dropped",
        description: "Free shipping at launch",
      },
      done: "Here's a first Meta feed ad for the Silver Grey Runner launch: the copy leads with lightness and bounce, the headline says it's new, and the button is Shop now. If it works for you, tell me which campaign and budget — I'll ask you to confirm again before anything goes live.",
      session: "Silver Grey Runner launch ad",
    },
  },
  ja: {
    search: "ROAS",
    products: [
      ["silver-grey-runner", "シルバーグレー ランナー"],
      ["cloud-trail", "クラウドトレイル"],
      ["tempo-racer", "テンポ カーボンレーサー"],
    ],
    ask: "直近 7 日間で ROAS がいちばん低いキャンペーンは？",
    answer: (c) => `直近 7 日間で ROAS（媒体報告値）がいちばん低いのは「${c[1]}」で 1.2 でした。「${c[0]}」は 3.1、「${c[2]}」は 3.4 です。いつから下がり始めたか、日別に分けて見てみますか？`,
    sheet: {
      file: "主力商品スケジュール.csv",
      csv: (d, h) => `${h.product},推す理由,${h.from},${h.to}\nシルバーグレー ランナー,秋の主力新作。11 月はアンバサダー起用,${d.thisStart},${d.nextEnd}\nテンポ カーボンレーサー,ブラックフライデーの目玉,${d.nextStart},${d.next11}\nクラウドトレイル,トレイルシーズンの在庫消化,${d.prevStart},${d.prevEnd}\n`,
    },
    weekly: {
      say: "毎週月曜の朝 9 時に、先週の広告の振り返りを送って。ライブラリにも保存しておいて。",
      title: "月曜の広告振り返り",
      instruction: "共通オントロジーで先週（月曜〜日曜）のキャンペーン別の広告費と ROAS（媒体報告値）を出し、前週と比べる。いちばん良い・悪いキャンペーンとその理由を挙げ、シルバーグレー ランナーの推し状況も確認し、最後に今週の予算案を出す。",
      before: "承知しました。毎週月曜 09:00 に動くオートメーションを作ります。毎回、先週のキャンペーン別の広告費と ROAS を前週と比べ、今週の予算案を添えてお送りし、ライブラリにも保存します。",
      after: "作成しました。毎週月曜 09:00 に実行し、結果をお送りしてライブラリにも保存します。「オートメーション」から一時停止・時刻の変更・今すぐ実行ができます。",
      session: "毎週の広告振り返り",
    },
    launch: {
      say: "シルバーグレー ランナーが来週発売。Meta 広告を 1 本書いて、まずプレビューを見せて。",
      asset: "シルバーグレーランナー_メイン.png",
      card: {
        title: "シルバーグレー ランナー発売 · Meta 広告",
        pageName: "Kumi Run",
        primaryText: "シルバーグレー ランナー、新登場。\n履いていることを忘れる軽さ。新開発の反発ミッドソールで、一歩ごとにラクに。\n発売から 2 週間、初回注文は 1,500 円オフ。",
        headline: "シルバーグレー ランナー 新発売",
        description: "発売期間中は送料無料、30 日間返品 OK",
      },
      done: "シルバーグレー ランナー発売用の Meta フィード広告の案です。本文は「軽さ」と「反発」を前に出し、見出しで新作であることを伝え、ボタンは「購入する」にしました。よければ、どのキャンペーンにいくらで出すか教えてください。公開前にもう一度確認をお願いします。",
      session: "シルバーグレー ランナー発売広告",
    },
  },
};

/** 广告主图：银灰跑鞋（侧面），1080×1080（动态广告预览按方图裁），不带文字，三种语言共用 */
const SHOE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f1f3f5"/><stop offset="1" stop-color="#cdd4dc"/></linearGradient><linearGradient id="upper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eef1f4"/><stop offset="0.5" stop-color="#bcc4cc"/><stop offset="1" stop-color="#8e98a3"/></linearGradient><linearGradient id="sole" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe3e8"/></linearGradient><radialGradient id="shadow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#4b5560" stop-opacity="0.35"/><stop offset="1" stop-color="#4b5560" stop-opacity="0"/></radialGradient></defs><rect width="1080" height="1080" fill="url(#bg)"/><circle cx="800" cy="290" r="230" fill="#ffffff" opacity="0.5"/><ellipse cx="540" cy="790" rx="430" ry="38" fill="url(#shadow)"/><path d="M190 660 C170 600 168 540 190 480 C200 452 230 440 262 448 C300 458 330 470 360 462 C392 452 410 420 430 400 C445 386 470 384 488 396 C560 440 640 490 740 530 C820 560 890 580 925 615 C940 630 940 650 930 660 Z" fill="url(#upper)" stroke="#76818c" stroke-width="4" stroke-linejoin="round"/><path d="M190 480 C200 452 230 440 262 448 C300 458 330 470 360 462 C330 500 280 500 240 492 C215 488 198 486 190 480 Z" fill="#7d8792"/><g stroke="#ffffff" stroke-width="11" stroke-linecap="round"><line x1="470" y1="425" x2="445" y2="470"/><line x1="520" y1="452" x2="497" y2="497"/><line x1="572" y1="480" x2="552" y2="524"/><line x1="624" y1="506" x2="606" y2="548"/></g><path d="M250 610 C380 560 520 540 700 580 C780 598 850 620 905 640" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="round" opacity="0.9"/><path d="M270 640 C400 600 540 590 720 618" fill="none" stroke="#5f6b77" stroke-width="6" stroke-linecap="round" opacity="0.55"/><path d="M168 652 L935 652 C955 652 968 668 962 684 C954 706 928 716 896 716 L210 728 C180 728 158 712 154 690 C151 670 156 652 168 652 Z" fill="url(#sole)" stroke="#c3c9d0" stroke-width="4"/><path d="M210 728 L896 716 C924 716 948 708 960 694 C954 726 926 744 888 744 L214 756 C182 756 160 744 152 722 C168 726 188 728 210 728 Z" fill="#3f4851"/></svg>`;

/** 第二个林晓自己的假平台：Meta 三个活动、21 天（同核心：最近 7 天「清仓」ROAS 1.2）；Shopify 三双跑鞋，银灰跑鞋两个尺码都是 0 */
async function twinPlatforms(names, products) {
  const fake = await startFakePlatforms();
  fake.meta.campaigns.splice(0, Infinity, ...names.map((name, i) => ({ id: `c${i + 1}`, name, status: "ACTIVE" })));
  const base = [4200, 3100, 2300];
  const roas = [3.1, 2.4, 3.4];
  for (let d = -21; d <= -1; d++) {
    const wobble = 1 + ((d * 7) % 5) / 100;
    names.forEach((name, i) => {
      const spend = base[i] * wobble;
      const r = i === 1 && d >= -7 ? 1.2 : roas[i];
      fake.meta.insights.push({ campaign_id: `c${i + 1}`, campaign_name: name, date_start: ymd(Date.now() + d * DAY), date_stop: ymd(Date.now() + d * DAY), spend: spend.toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (spend * r).toFixed(2) }] });
    });
  }
  const qty = [[0, 0], [24, 12], [8, 5]];
  const now = new Date().toISOString();
  const product = (p, i) => ({ id: `gid://shopify/Product/80${i + 1}`, legacyResourceId: `80${i + 1}`, title: p[1], handle: p[0], status: "ACTIVE", productType: "Running shoes", vendor: "Kumi Run", createdAt: now, updatedAt: now });
  fake.shopify.products.splice(0, Infinity, ...products.map((p, i) => ({ ...product(p, i), totalInventory: qty[i].reduce((a, b) => a + b, 0) })));
  fake.shopify.variants.splice(
    0,
    Infinity,
    ...products.flatMap((p, i) =>
      qty[i].map((q, k) => ({ id: `gid://shopify/ProductVariant/80${i + 1}${k}`, legacyResourceId: `80${i + 1}${k}`, title: `${41 + k}`, displayName: `${p[1]} - ${41 + k}`, sku: null, price: "129.00", availableForSale: q > 0, inventoryQuantity: q, product: { ...product(p, i), tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } })),
    ),
  );
  return fake;
}

/** 这一次请求里有没有出现过这句用户的话（标题请求、工具调用后的后续请求都算） */
const said = (i, text) => [i.lastUser, ...(i.messages ?? []).filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))].some((s) => s && s.includes(text));

export async function run(c) {
  const t = T[c.lang];
  const camps = c.demo.campaigns;
  const SETUP = join(c.ROOT, "scripts/help-shots-w2-setup.ts");

  // ================================================================ 演示工作空间：侧栏菜单、⌘K
  if (c.want("sidebar-menus"))
    await c.step("sidebar-menus", async () => {
      const { page } = c;
      await page.goto(c.base + "/#/");
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      await c.sleep(1500);
      // 偶尔有上一语言留下的浮层挡着：先按 Esc，点不开就刷新再点一次
      await page.keyboard.press("Escape");
      for (let i = 0; ; i++) {
        try {
          await page.locator("button[data-workspace-row]:visible").first().click({ timeout: 8000 });
          await page.getByRole("menu").waitFor({ timeout: 5000 });
          break;
        } catch (e) {
          if (i >= 2) throw e;
          await page.reload();
          await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
          await c.sleep(1500);
        }
      }
      await c.shot(page, "sidebar-menus");
      await page.keyboard.press("Escape");
    });

  if (c.want("search-k"))
    await c.step("search-k", async () => {
      const { page } = c;
      await page.goto(c.base + "/#/");
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      await c.sleep(1000);
      await page.mouse.click(5, 5);
      await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
      const input = page.getByRole("combobox");
      await input.waitFor({ timeout: 5000 });
      await input.fill(t.search);
      await page.getByRole("option").nth(2).waitFor({ timeout: 10000 });
      await c.sleep(800);
      await page.mouse.move(0, 0);
      await c.shot(page, "search-k");
      await page.keyboard.press("Escape");
    });

  if (!c.wantAny(TWIN_NAMES)) return;

  // ================================================================ 第二个林晓：账号、工作空间、模型、假平台
  const fake = await twinPlatforms(camps, t.products);
  const FI = fake.integrations();
  let ctx2 = null;
  try {
    const email = `w2-${c.lang}@example.test`;
    await c.runTs(SETUP, { W2_MODE: "user", W2_NAME: c.demo.owner, W2_EMAIL: email, W2_PASSWORD: c.PASSWORD });
    const login = await c.api("", "/auth/login", "POST", { email, password: c.PASSWORD });
    if (login.status !== 200) throw new Error("第二个账号登录失败：" + login.text);
    const cookie2 = login.headers.get("set-cookie").split(";")[0];
    await c.api(cookie2, "/auth/locale", "PATCH", { locale: c.lang });
    const w = await c.api(cookie2, "/workspaces", "POST", { name: c.demo.workspace }, { "x-locale": c.lang, "x-time-zone": "Asia/Shanghai" });
    const ws2 = w.body?.id ?? w.body?.workspace?.id;
    if (!ws2) throw new Error("建工作空间失败：" + w.text);
    const call2 = (path, method, body) => c.api(cookie2, path, method, body, { "x-workspace-id": ws2, "x-locale": c.lang, "x-time-zone": "Asia/Shanghai" });
    const ok2 = async (path, method, body) => {
      const r = await call2(path, method, body);
      if (r.status >= 300) throw new Error(`${method ?? "GET"} ${path} → ${r.status} ${r.text.slice(0, 600)}`);
      return r.body;
    };
    const me2 = (await ok2("/bootstrap")).user.id;
    await ok2("/resources", "POST", { kind: "provider", name: "Kumi", data: { protocol: "openai", baseUrl: c.model.base, model: "kumi-help-shots", contextWindow: 64000, maxRetries: 0 }, secret: "k" });

    ctx2 = await c.newContext(cookie2);
    await ctx2.addInitScript((w) => localStorage.setItem("kumi-workspace", w), ws2);
    // 右下角的提示（「已发布」「已创建」之类）会盖住画面
    await ctx2.addInitScript(() =>
      document.addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "[data-sonner-toaster]{display:none!important}" }))),
    );
    const page = await ctx2.newPage();
    const composer = page.locator("[data-composer-root] textarea").first();

    // 模型：上手中途的提问、周报自动化、广告预览
    c.onModel((i) => {
      if (said(i, t.ask)) {
        if (!/Kumi/.test(i.system)) return undefined;
        if (!i.toolResults.length && i.tools.includes("compute_metric")) return { calls: [{ id: "w2m1", name: "compute_metric", args: { metric: "platform_roas", period: "last_7_days", groupBy: ["campaign"] } }] };
        return { text: t.answer(camps) };
      }
      if (said(i, t.weekly.say)) {
        if (!/Kumi/.test(i.system)) return { text: t.weekly.session };
        if (!i.toolResults.length) return { text: t.weekly.before, calls: [{ id: "w2a1", name: "create_automation", args: { title: t.weekly.title, instruction: t.weekly.instruction, schedule: { freq: "weekly", days: [1], time: "09:00" }, recipients: ["me"], save_to_library: true, writes: false } }] };
        return { text: t.weekly.after };
      }
      if (said(i, t.launch.say) && launchAsset) {
        if (!/Kumi/.test(i.system)) return { text: t.launch.session };
        if (!i.toolResults.length) {
          const { title, ...card } = t.launch.card;
          return { calls: [{ id: "w2c1", name: "show_card", args: { type: "meta_ad", title, data: { ...card, placement: "feed", media: [{ assetId: launchAsset }], cta: "SHOP_NOW", linkUrl: "https://kumirun.example/products/silver-grey-runner", displayUrl: "kumirun.example" } } }] };
        }
        return { text: t.launch.done };
      }
      return undefined;
    });
    let launchAsset = null;
    c.setTitle?.(t.weekly.say.slice(0, 12), t.weekly.session);
    c.setTitle?.(t.launch.say.slice(0, 12), t.launch.session);

    // ---------------------------------------------------------------- 1. 上手：走到一半去问别的 → 离开 → 回来
    let ruleAt = 0;
    await c.step("onboarding-resume", async () => {
      await page.goto(c.base + "/#/");
      await page.waitForURL(/#\/c\//, { timeout: 20000 });
      const sessionUrl = page.url();
      const role = page.locator('[data-onboarding-step="role"][data-onboarding-active]');
      await role.waitFor({ timeout: 20000 });
      await role.getByRole("button", { name: c.tr("广告投放") }).click();
      const connect = page.locator('[data-onboarding-step="connect"][data-onboarding-active]');
      await connect.waitFor({ timeout: 20000 });
      await connect.getByRole("button", { name: /Meta/ }).click();
      await page.waitForURL(/#\/connections/, { timeout: 20000 });
      const integId = (await ok2("/onboarding")).state?.await?.integrationId;
      if (!integId) throw new Error("点 Meta 后没有建好集成");
      const full = await ok2(`/resources/${integId}`);
      await ok2(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: FI.meta.data.baseUrl } });
      await ok2(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(FI.meta.secret) });
      await page.goBack();
      await page.waitForURL(/#\/c\//, { timeout: 20000 });
      await page.locator('[data-onboarding-step="today"][data-onboarding-active]').waitFor({ timeout: 45000 });
      // 「今天」那一步不点，直接问自己想问的
      await composer.fill(t.ask);
      await composer.press("Enter");
      await page.getByText(t.answer(camps).slice(0, 12), { exact: false }).first().waitFor({ timeout: 30000 });
      await page.locator("[data-onboarding-resume]").waitFor({ timeout: 10000 });
      // 离开：回首页；再从侧栏点回「开始使用 Kumi」
      await page.goto(c.base + "/#/");
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      await c.sleep(1200);
      const sid = sessionUrl.split("#/c/")[1].split(/[?/]/)[0];
      const link = page.locator(`aside [data-roving-id="${sid}"], aside a[href*="${sid}"]`).first();
      if (await link.count()) await link.click();
      else await page.locator("aside").getByText(c.tr("开始使用 Kumi"), { exact: true }).first().click();
      await page.waitForURL(/#\/c\//, { timeout: 20000 });
      await page.locator("[data-onboarding-resume]").waitFor({ timeout: 15000 });
      // 输入框里不留草稿（发出去的那句偶尔会被当成草稿恢复回来）
      for (let i = 0; i < 5; i++) {
        await c.sleep(400);
        if (await composer.inputValue()) await composer.fill("");
      }
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
      await page.mouse.move(0, 0);
      await c.sleep(1200);
      await c.shot(page, "onboarding-resume");
    });
    await c.step("W2 上手接着做：建每天 09:00 的规则", async () => {
      const resume = page.locator("[data-onboarding-resume]");
      if (await resume.count()) await resume.getByRole("button", { name: c.tr("接着做") }).click();
      const today = page.locator('[data-onboarding-step="today"][data-onboarding-active]').last();
      await today.waitFor({ timeout: 20000 });
      await today.locator("[data-onboarding-controls] button").first().click();
      const approval = page.locator("[data-approval]").last();
      await approval.waitFor({ timeout: 30000 });
      await approval.locator("[data-approval-allow]").first().click();
      const invite = page.locator('[data-onboarding-step="invite"][data-onboarding-active]');
      await invite.waitFor({ timeout: 30000 });
      ruleAt = Date.now();
      await invite.getByRole("button", { name: c.tr("以后再说") }).click();
      await c.sleep(800);
    });

    // ---------------------------------------------------------------- 2. 「品牌词」昨天 ROAS 掉到 1.1（建规则之后才掉，到点检查时算新命中）
    for (const x of fake.meta.insights) {
      if (x.campaign_id === "c3" && x.date_start === ymd(Date.now() - DAY)) x.action_values = [{ action_type: "omni_purchase", value: (Number(x.spend) * 1.1).toFixed(2) }];
    }

    // ---------------------------------------------------------------- 3. Shopify + DTC 模板 + 「本月主推」
    let ontologyReady = false;
    if (c.wantAny(["scenario-stock", "scenario-team-sheets"]))
      await c.step("W2 准备：接 Shopify、DTC 模板、本月主推", async () => {
        await ok2("/resources", "POST", { kind: "integration", name: FI.shopify.name, data: FI.shopify.data, secret: FI.shopify.secret });
        let d = await ok2("/ontology/core");
        await ok2("/ontology/templates/dtc/apply", "POST", { expectedDraftHash: d.data.draftHash });
        d = await ok2("/ontology/core");
        const types = d.data.draft.types.map((x) => x.name);
        if (!types.includes("product")) throw new Error("模板没有把商品加进来：" + types.join(","));
        const type = await c.runTs(SETUP, { W2_MODE: "type", W2_LOCALE: c.lang, W2_TYPES: JSON.stringify(types) });
        await ok2("/ontology/core/draft", "PUT", { changes: [{ op: "add", kind: "type", name: type.name, value: type }], expectedDraftHash: d.data.draftHash });
        // 发布前要等「前后对比」算完（通常几十秒）
        for (let i = 0; ; i++) {
          d = await ok2("/ontology/core");
          const r = await call2("/ontology/core/publish", "POST", { expectedDraftHash: d.data.draftHash });
          if (r.status < 300) break;
          if (i >= 80 || !/compare_pending/.test(r.text)) throw new Error("发布失败：" + r.text.slice(0, 600));
          await c.sleep(3000);
        }
        ontologyReady = true;
      });

    // ---------------------------------------------------------------- 4. 上传「主推排期」：对字段
    let imported = false;
    if (ontologyReady)
      await c.step("scenario-team-sheets", async () => {
        const dir = mkdtempSync(join(tmpdir(), "kumi-help-w2-"));
        const file = join(dir, t.sheet.file);
        // 列名大多就是「本月主推」的属性名（团队表格常见的样子），「理由」那一列写得不一样，看 Kumi 怎么对
        const def = (await ok2("/ontology/core")).data.published.types.find((x) => x.name === "monthly_featured");
        const title = (n) => def.properties.find((p) => p.name === n)?.title ?? n;
        writeFileSync(file, t.sheet.csv(months(), { product: title("product"), from: title("start_date"), to: title("end_date") }));
        await page.goto(c.base + "/#/ontology/core?tab=objects&type=monthly_featured");
        await page.reload();
        await page.locator("[data-ontology-object-import]").first().waitFor({ timeout: 20000 });
        await c.sleep(800);
        await page.locator("[data-ontology-object-import]").first().click();
        await page.locator("[data-ontology-import-data]").waitFor({ timeout: 10000 });
        await page.locator("[data-ontology-import-input]").setInputFiles(file);
        await page.locator("[data-ontology-import-counts]").waitFor({ timeout: 20000 });
        await page.mouse.move(0, 0);
        await c.shot(page, "scenario-team-sheets");
        await page.locator("[data-ontology-import-submit]").click();
        await page.locator('[data-ontology-import-result="done"]').waitFor({ timeout: 30000 });
        await page.getByRole("button", { name: c.tr("完成") }).click();
        await c.sleep(800);
        imported = true;
      });

    // ---------------------------------------------------------------- 5. 首页「今天」：主推缺货
    if (c.want("scenario-stock") && imported)
      await c.step("scenario-stock", async () => {
        await c.runTs(SETUP, { W2_MODE: "today", W2_WORKSPACE: ws2, W2_USER: me2 });
        await ok2("/home/today");
        let today = null;
        for (let i = 0; i < 40; i++) {
          await c.sleep(1500);
          today = await ok2("/home/today");
          if (today?.status === "ready" && today.computedAt) break;
        }
        if (!(today?.items ?? []).some((x) => x.kind === "stock" || x.data?.kind === "stock")) throw new Error("「今天」里没有缺货那一条：" + JSON.stringify(today).slice(0, 800));
        await page.goto(c.base + "/#/");
        await page.reload();
        const row = page.locator('[data-today-item="stock"]').first();
        await row.waitFor({ timeout: 20000 });
        // 「今天」整块（标题行 + 几条）放在窗口中间
        await row.evaluate((el) => (el.closest("section") ?? el.parentElement ?? el).scrollIntoView({ block: "center" }));
        await page.mouse.move(0, 0);
        await c.shot(page, "scenario-stock", { settle: 1200 });
      });

    // ---------------------------------------------------------------- 6. 每周周报：对话里建自动化的确认卡
    const newChat = async (text) => {
      await page.goto(c.base + "/#/");
      await page.reload();
      await composer.waitFor({ timeout: 20000 });
      await composer.fill(text);
      await composer.press("Enter");
      await page.waitForURL(/#\/c\//, { timeout: 20000 });
    };
    if (c.want("scenario-weekly"))
      await c.step("scenario-weekly", async () => {
        await newChat(t.weekly.say);
        const card = page.locator("[data-approval]").last();
        await page.locator("[data-automation-preview]").waitFor({ timeout: 30000 });
        await c.sleep(1000);
        await page.mouse.move(0, 0);
        await c.shot(page, "scenario-weekly", { scroll: "[data-approval]" });
        await card.locator("[data-approval-allow]").first().click();
        await page.getByText(t.weekly.after.slice(0, 10), { exact: false }).first().waitFor({ timeout: 30000 });
      });

    // ---------------------------------------------------------------- 7. 上新：Meta 广告预览卡
    if (c.want("scenario-launch"))
      await c.step("scenario-launch", async () => {
        const sharp = createRequire(join(c.ROOT, "help/package.json"))("sharp");
        const dir = mkdtempSync(join(tmpdir(), "kumi-help-w2-"));
        const png = join(dir, t.launch.asset.replace(/[^\w.-]/g, "_") || "hero.png");
        await sharp(Buffer.from(SHOE_SVG)).png().toFile(png);
        launchAsset = (await c.runTs(SETUP, { W2_MODE: "image", W2_WORKSPACE: ws2, W2_USER: me2, W2_FILE: png, W2_ASSET_NAME: t.launch.asset })).assetId;
        await newChat(t.launch.say);
        await page.getByText(t.launch.done.slice(0, 12), { exact: false }).first().waitFor({ timeout: 30000 });
        await page.locator('[data-card="meta_ad"] img').first().waitFor({ timeout: 15000 });
        // 广告整张（文案、主图、标题与按钮）在一屏里：卡片底部贴着输入框上沿
        await page.locator('[data-card="meta_ad"]').first().evaluate((el) => {
          el.scrollIntoView({ block: "end" });
          let p = el.parentElement;
          while (p && !(p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
          const composerTop = document.querySelector("[data-composer-root]")?.getBoundingClientRect().top ?? window.innerHeight;
          p?.scrollBy(0, el.getBoundingClientRect().bottom - (composerTop - 16));
        });
        await c.sleep(1500);
        await page.mouse.move(0, 0);
        await c.shot(page, "scenario-launch", { settle: 1000 });
      });

    // ---------------------------------------------------------------- 8. 每日看数：规则到点 → 铃铛里的通知
    if (c.want("scenario-daily") && ruleAt)
      await c.step("scenario-daily", async () => {
        // 建规则时那次取数的实时缓存（默认 120 秒）过了再检查，才看得到「品牌词」掉下来
        const wait = ruleAt + 125_000 - Date.now();
        if (wait > 0) await c.sleep(wait);
        const rule = (await ok2("/automations")).items.find((x) => x.trigger === "condition");
        if (!rule) throw new Error("没有自动规则");
        await c.runTs(join(c.ROOT, "scripts/ontology-rules-walk-due.ts"), { WALK_WORKSPACE: ws2, WALK_RULE: rule.id });
        let notice = null;
        for (let i = 0; i < 60 && !notice; i++) {
          await c.sleep(1000);
          notice = ((await ok2("/notifications")).items ?? []).find((n) => n.kind === "ontology_rule") ?? null;
        }
        if (!notice) throw new Error("规则检查后没有通知：" + JSON.stringify((await ok2(`/automations/${rule.id}`)) ?? {}).slice(0, 800));
        await page.goto(c.base + "/#/");
        await page.reload();
        await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
        await c.sleep(1000);
        await page.locator(`button[aria-label^="${c.tr("通知")}"]:visible`).first().click();
        await page.locator("[data-rule-notice-actions]").first().waitFor({ timeout: 10000 });
        await c.sleep(800);
        await c.shot(page, "scenario-daily");
        await page.keyboard.press("Escape");
      });
  } finally {
    await ctx2?.close().catch(() => {});
    await fake.close();
  }
}
