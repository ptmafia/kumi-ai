// 帮助站第二版 · W3 会话、答案与资产库（help/PLAN-v2.md §7）的截图。由 help/scripts/screenshots.mjs 载入，每种语言调一次 run(c)。
// 状态全部在演示工作空间里真实造出来：脚本化假模型按用户原话调真实工具（compute_metric / query_objects / show_card / ask_user /
// onto_pause_campaign / create_artifact），数字来自假 Meta（核心里的三个活动、21 天数据）；评审人用邀请接口建号并接受邀请。
// 留在工作空间里的东西：6 个会话、1 个页面资产（周报）、1 张评审单、1 位成员（评审人，查看者）。公开链接开关用完改回关闭。
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";

export const NAMES = ["composer-plus", "composer-settings", "work-card-live", "queue-panel", "card-explain", "card-types", "approval-batch", "question-card", "review-page", "share-dialog", "public-link"];

// ---------------------------------------------------------------- 按语言的文字
const T = {
  zh: {
    draft: "看看银灰跑鞋上周在 Meta 和 Google 上的 ROAS",
    live: {
      ask: "看看银灰跑鞋这周在 Meta 上的投放，哪些活动值得加预算",
      title: { doing: "正在分析银灰跑鞋的 Meta 投放", done: "分析了银灰跑鞋的 Meta 投放" },
      steps: ["我先看看这周各个活动花了多少。", "再对一下各活动的 ROAS（平台口径）。", "看看有没有相关的提醒规则在盯着这几个活动。", "最后按 ROAS 从高到低排一下，挑出值得加预算的。"],
      queue: ["顺便把 Google Ads 的也一起看", "看完给我一个加预算的方案", "明天早上再帮我看一次"],
      answer: "这周银灰跑鞋在 Meta 上一共花了 **US$72,250**，整体 ROAS（平台口径）**2.56**。\n\n「品牌词」（3.4）和「春季上新」（3.1）回报最好，建议各加 15% 日预算；「秋季清仓」掉到 1.2，先换素材再决定要不要继续投。",
      sessionTitle: "银灰跑鞋 Meta 加预算",
    },
    cards: {
      ask: "银灰跑鞋这周在 Meta 上投得怎么样？给我总览和分活动明细，再写三版新广告标题对比一下",
      kpi: { title: "银灰跑鞋 · Meta 近 7 天", spend: "花费", roas: "ROAS（平台口径）", value: "转化价值（平台口径）" },
      table: { title: "分活动明细", name: "广告活动", spend: "花费", roas: "ROAS（平台口径）" },
      compare: {
        title: "新广告标题 · 三版对比",
        items: [
          { title: "版本 1 · 主打轻", body: "**轻到忘记穿着它。** 银灰跑鞋，单只 218 克，每天 5 公里更轻松。", meta: [["角度", "产品卖点"], ["字数", "28"]] },
          { title: "版本 2 · 代言人", body: "**11 月，和他一起跑。** 代言人同款银灰跑鞋，限量配色现已开售。", meta: [["角度", "代言人档期"], ["字数", "29"]] },
          { title: "版本 3 · 换季", body: "**换季第一双跑鞋。** 银灰配色百搭通勤与夜跑，新客首单立减 50 元。", meta: [["角度", "季节 + 促销"], ["字数", "31"]] },
        ],
        use: "用选中的版本",
      },
      answer: "银灰跑鞋这周在 Meta 上花了 **US$72,250**，整体 ROAS（平台口径）**2.56**，主要被「秋季清仓」拉低。\n\n三版标题里我更推荐**代言人**那一版：正好赶上代言人档期，和投放节奏对得上。",
      sessionTitle: "银灰跑鞋 Meta 周报与新标题",
    },
    batch: {
      ask: "先把「春季上新」和「秋季清仓」两个活动暂停，等银灰跑鞋的新素材上线再开",
      answer: "好的，这两个活动先不动。新素材准备好了告诉我，我再帮你一起处理。",
      sessionTitle: "暂停两个 Meta 活动",
    },
    question: {
      ask: "帮我规划银灰跑鞋 11 月代言人档期的投放预算",
      q: {
        title: "做 11 月代言人档期的预算前，先确认几件事",
        description: "这些决定预算怎么在渠道之间分、文案往哪个方向写。能推断的我已经预填了，只改不对的地方即可。",
        goal: "目标", goals: ["拉新", "转化", "品牌曝光"], budget: "总预算", start: "开始日期", channels: "渠道", ch: ["Meta", "Google Ads", "邮件"],
        audience: "目标人群", audienceDefault: "25–40 岁、一二线城市、近 90 天浏览过银灰跑鞋但没有下单的人", rush: "代言人官宣当天加投", banned: "禁用词 / 品牌要求（可选）", bannedHelp: "例如不能出现「最」「第一」；代言人照片只能用官方授权的那组",
      },
      answer: "收到，我按这些条件先排一版 11 月的预算分配。",
      sessionTitle: "11 月代言人档期预算",
    },
    review: {
      ask: "给银灰跑鞋 11 月代言人上线写三版主标题，我想请同事评审一下",
      card: {
        title: "代言人上线主标题 · 三版",
        items: [
          { title: "版本 1 · 一起跑", body: "11 月，和他一起跑。代言人同款银灰跑鞋，**限量配色**现已开售。" },
          { title: "版本 2 · 轻", body: "他穿着它跑完了半马。单只 218 克的银灰跑鞋，轻得刚刚好。" },
          { title: "版本 3 · 紧迫感", body: "代言人限定配色只做 3000 双，**售完不补**。" },
        ],
        review: "请同事评审", use: "用选中的版本",
      },
      answer: "三版主标题如上，可以点「请同事评审」发给同事看。",
      reviewer: { name: "陈雨", email: "chen.yu@example.test" },
      instructions: "重点看有没有绝对化用语，和代言人合同里的说法是否一致",
      sessionTitle: "代言人主标题三版",
    },
    page: {
      ask: "把这周银灰跑鞋的 Meta 投放整理成一页周报，我要发给老板",
      title: "银灰跑鞋 · Meta 投放周报",
      answer: "周报已经存进资产库了，可以直接分享给老板。",
      sessionTitle: "银灰跑鞋周报",
    },
  },
  en: {
    draft: "What was the ROAS for Silver Grey Runner on Meta and Google last week?",
    live: {
      ask: "Look at this week's Meta campaigns for Silver Grey Runner. Which ones deserve more budget?",
      title: { doing: "Analyzing Silver Grey Runner on Meta", done: "Analyzed Silver Grey Runner on Meta" },
      steps: ["First, let me see how much each campaign spent this week.", "Next, I'll check each campaign's ROAS (platform-reported).", "Checking whether any alert rules are watching these campaigns.", "Finally, ranking by ROAS to pick the ones worth more budget."],
      queue: ["Include Google Ads too", "After that, give me a budget increase plan", "Check again tomorrow morning"],
      answer: "Silver Grey Runner spent **US$72,250** on Meta this week, with an overall ROAS (platform-reported) of **2.56**.\n\n\"Brand search\" (3.4) and \"Spring launch\" (3.1) return the most; I'd raise each daily budget by 15%. \"Fall clearance\" dropped to 1.2, so refresh its creative before deciding whether to keep it running.",
      sessionTitle: "Silver Grey Runner Meta budget",
    },
    cards: {
      ask: "How is Silver Grey Runner doing on Meta this week? Give me an overview and a per-campaign breakdown, then compare three new ad headlines",
      kpi: { title: "Silver Grey Runner · Meta, last 7 days", spend: "Spend", roas: "ROAS (platform)", value: "Conversion value (platform)" },
      table: { title: "By campaign", name: "Campaign", spend: "Spend", roas: "ROAS (platform)" },
      compare: {
        title: "New ad headlines · three versions",
        items: [
          { title: "Version 1 · Lightness", body: "**So light you forget it's there.** Silver Grey Runner, 218 g per shoe — your daily 5K just got easier.", meta: [["Angle", "Product benefit"], ["Length", "96"]] },
          { title: "Version 2 · Ambassador", body: "**Run with him this November.** The ambassador's own Silver Grey Runner, limited colorway on sale now.", meta: [["Angle", "Ambassador launch"], ["Length", "98"]] },
          { title: "Version 3 · New season", body: "**Your first runner of the season.** Silver Grey goes from commute to night run — $10 off your first order.", meta: [["Angle", "Season + promo"], ["Length", "104"]] },
        ],
        use: "Use selected version",
      },
      answer: "Silver Grey Runner spent **US$72,250** on Meta this week with an overall ROAS (platform-reported) of **2.56**, pulled down mainly by \"Fall clearance\".\n\nOf the three headlines I'd go with the **ambassador** one: it lines up with the ambassador launch on the campaign calendar.",
      sessionTitle: "Silver Grey Runner weekly + headlines",
    },
    batch: {
      ask: "Pause both \"Spring launch\" and \"Fall clearance\" until the new Silver Grey Runner creative is live",
      answer: "OK, I'll leave both campaigns running for now. Tell me when the new creative is ready and I'll handle it then.",
      sessionTitle: "Pause two Meta campaigns",
    },
    question: {
      ask: "Help me plan the ad budget for the Silver Grey Runner ambassador launch in November",
      q: {
        title: "A few things to confirm before I plan the November ambassador budget",
        description: "These decide how the budget splits across channels and which way the copy goes. I've pre-filled what I could infer; just change anything that's wrong.",
        goal: "Goal", goals: ["New customers", "Conversions", "Brand awareness"], budget: "Total budget", start: "Start date", channels: "Channels", ch: ["Meta", "Google Ads", "Email"],
        audience: "Target audience", audienceDefault: "Ages 25–40 in major cities who viewed Silver Grey Runner in the last 90 days but didn't buy", rush: "Boost spend on announcement day", banned: "Banned words / brand rules (optional)", bannedHelp: "e.g. no \"best\" or \"#1\"; only use the officially licensed ambassador photos",
      },
      answer: "Got it. I'll draft a November budget split with these settings.",
      sessionTitle: "November ambassador budget",
    },
    review: {
      ask: "Write three headlines for the Silver Grey Runner ambassador launch in November. I want a colleague to review them",
      card: {
        title: "Ambassador launch headline · three versions",
        items: [
          { title: "Version 1 · Run together", body: "Run with him this November. The ambassador's own Silver Grey Runner, **limited colorway** on sale now." },
          { title: "Version 2 · Light", body: "He ran a half marathon in these. At 218 g per shoe, Silver Grey Runner is light in all the right ways." },
          { title: "Version 3 · Urgency", body: "Only 3,000 pairs of the ambassador colorway. **No restocks.**" },
        ],
        review: "Request review", use: "Use selected version",
      },
      answer: "Here are three headlines. Click \"Request review\" to send them to a colleague.",
      reviewer: { name: "Jordan Lee", email: "jordan@example.test" },
      instructions: "Check for absolute claims and that the wording matches the ambassador contract",
      sessionTitle: "Ambassador headlines",
    },
    page: {
      ask: "Turn this week's Silver Grey Runner Meta results into a one-page report for my boss",
      title: "Silver Grey Runner · Meta weekly report",
      answer: "The report is saved to the library and ready to share with your boss.",
      sessionTitle: "Silver Grey Runner weekly report",
    },
  },
  ja: {
    draft: "シルバーグレー ランナーの先週の Meta と Google の ROAS を見せて",
    live: {
      ask: "シルバーグレー ランナーの今週の Meta 配信を見て、予算を増やすべきキャンペーンを教えて",
      title: { doing: "シルバーグレー ランナーの Meta 配信を分析中", done: "シルバーグレー ランナーの Meta 配信を分析しました" },
      steps: ["まず今週の各キャンペーンの費用を確認します。", "次に各キャンペーンの ROAS（媒体報告値）を見ます。", "このキャンペーンを見張っているアラートルールがあるか確認します。", "最後に ROAS の高い順に並べて、予算を増やす候補を選びます。"],
      queue: ["Google 広告もあわせて見て", "そのあと増額プランも出して", "明日の朝もう一度見て"],
      answer: "今週のシルバーグレー ランナーの Meta 費用は合計 **US$72,250**、全体の ROAS（媒体報告値）は **2.56** です。\n\n「指名検索」（3.4）と「春の新作」（3.1）の効率が高いので、それぞれ日予算を 15% 増やすのがおすすめです。「秋のクリアランス」は 1.2 まで落ちているため、先にクリエイティブを差し替えてから続けるか判断しましょう。",
      sessionTitle: "シルバーグレー ランナー Meta 増額",
    },
    cards: {
      ask: "シルバーグレー ランナーの今週の Meta の成果は？全体とキャンペーン別の内訳を出して、新しい広告見出しを 3 案比べて",
      kpi: { title: "シルバーグレー ランナー · Meta 直近 7 日", spend: "費用", roas: "ROAS（媒体報告値）", value: "コンバージョン値（媒体報告値）" },
      table: { title: "キャンペーン別", name: "キャンペーン", spend: "費用", roas: "ROAS（媒体報告値）" },
      compare: {
        title: "新しい広告見出し · 3 案比較",
        items: [
          { title: "案 1 · 軽さ", body: "**履いていることを忘れる軽さ。** 片足 218 g のシルバーグレー ランナーで、毎日の 5 km をもっと軽やかに。", meta: [["切り口", "商品の強み"], ["文字数", "52"]] },
          { title: "案 2 · アンバサダー", body: "**この 11 月、彼と一緒に走ろう。** アンバサダー着用モデル、限定カラーを発売中。", meta: [["切り口", "アンバサダー起用"], ["文字数", "40"]] },
          { title: "案 3 · 季節", body: "**季節の変わり目の一足に。** 通勤にも夜ランにも合うシルバーグレー。初回購入 500 円オフ。", meta: [["切り口", "季節 + 販促"], ["文字数", "45"]] },
        ],
        use: "選んだ案を使う",
      },
      answer: "今週のシルバーグレー ランナーの Meta 費用は **US$72,250**、全体の ROAS（媒体報告値）は **2.56** で、主に「秋のクリアランス」が足を引っ張っています。\n\n見出しは**アンバサダー**の案がおすすめです。起用時期と配信スケジュールがちょうど合います。",
      sessionTitle: "シルバーグレー ランナー週次と見出し",
    },
    batch: {
      ask: "「春の新作」と「秋のクリアランス」の 2 つを一旦停止して。シルバーグレー ランナーの新しい素材が出たら再開する",
      answer: "承知しました。2 つのキャンペーンはそのままにしておきます。新しい素材の準備ができたら声をかけてください。",
      sessionTitle: "Meta キャンペーン 2 件の停止",
    },
    question: {
      ask: "シルバーグレー ランナーの 11 月アンバサダー起用期間の広告予算を計画して",
      q: {
        title: "11 月のアンバサダー期間の予算を組む前に、いくつか確認させてください",
        description: "チャネルごとの予算配分とコピーの方向性を決めるための項目です。推測できるものは入力済みなので、違うところだけ直してください。",
        goal: "目的", goals: ["新規獲得", "コンバージョン", "ブランド認知"], budget: "総予算", start: "開始日", channels: "チャネル", ch: ["Meta", "Google 広告", "メール"],
        audience: "ターゲット", audienceDefault: "25〜40 歳・都市部在住で、直近 90 日にシルバーグレー ランナーを見たが購入していない人", rush: "発表当日は配信を強化する", banned: "NG ワード / ブランドの決まり（任意）", bannedHelp: "例：「最高」「No.1」は使わない。アンバサダーの写真は公式に許諾されたものだけ",
      },
      answer: "承知しました。この条件で 11 月の予算配分をまず 1 案作ります。",
      sessionTitle: "11 月アンバサダー予算",
    },
    review: {
      ask: "シルバーグレー ランナーの 11 月アンバサダー起用のメイン見出しを 3 案書いて。同僚にレビューしてもらいたい",
      card: {
        title: "アンバサダー起用のメイン見出し · 3 案",
        items: [
          { title: "案 1 · 一緒に走ろう", body: "この 11 月、彼と一緒に走ろう。アンバサダー着用のシルバーグレー ランナー、**限定カラー**発売中。" },
          { title: "案 2 · 軽さ", body: "彼はこの一足でハーフを走りきった。片足 218 g、ちょうどいい軽さ。" },
          { title: "案 3 · 限定感", body: "アンバサダー限定カラーは 3,000 足のみ。**再販はありません。**" },
        ],
        review: "同僚にレビューを依頼", use: "選んだ案を使う",
      },
      answer: "3 案の見出しは上のとおりです。「同僚にレビューを依頼」から送れます。",
      reviewer: { name: "高橋 美咲", email: "misaki@example.test" },
      instructions: "断定的な表現がないか、アンバサダー契約の表現と合っているかを中心に見てください",
      sessionTitle: "アンバサダー見出し 3 案",
    },
    page: {
      ask: "今週のシルバーグレー ランナーの Meta 配信を 1 ページのレポートにまとめて。上司に送りたい",
      title: "シルバーグレー ランナー · Meta 週次レポート",
      answer: "レポートをアセットライブラリに保存しました。そのまま上司に共有できます。",
      sessionTitle: "シルバーグレー ランナー週次レポート",
    },
  },
};

/** 周报页面（create_artifact 的正文）：按语言写，数字与假 Meta 近 7 天一致 */
function reportHtml(lang, campaigns) {
  const L = {
    zh: { h: "银灰跑鞋 · Meta 投放周报", sub: "近 7 天 · 平台口径 · 美元", k: ["花费", "转化价值", "ROAS"], th: ["广告活动", "花费", "ROAS", "建议"], adv: ["加 15% 日预算", "先换素材", "加 15% 日预算"], note: "下周重点：11 月代言人档期上线前，把「秋季清仓」的素材换成代言人版本。" },
    en: { h: "Silver Grey Runner · Meta weekly report", sub: "Last 7 days · platform-reported · USD", k: ["Spend", "Conversion value", "ROAS"], th: ["Campaign", "Spend", "ROAS", "Next step"], adv: ["+15% daily budget", "Refresh creative first", "+15% daily budget"], note: "Next week: before the November ambassador launch, swap the \"Fall clearance\" creative for the ambassador version." },
    ja: { h: "シルバーグレー ランナー · Meta 週次レポート", sub: "直近 7 日 · 媒体報告値 · 米ドル", k: ["費用", "コンバージョン値", "ROAS"], th: ["キャンペーン", "費用", "ROAS", "次のアクション"], adv: ["日予算 +15%", "先に素材を差し替え", "日予算 +15%"], note: "来週の重点：11 月のアンバサダー起用の前に、「秋のクリアランス」の素材をアンバサダー版に差し替えます。" },
  }[lang];
  const rows = [
    [campaigns[0], "$31,609", "3.1", L.adv[0]],
    [campaigns[1], "$23,331", "1.2", L.adv[1]],
    [campaigns[2], "$17,310", "3.4", L.adv[2]],
  ];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:-apple-system,"Segoe UI","PingFang SC","Hiragino Sans",sans-serif;margin:0;background:#f6f7f9;color:#1f2329}
main{max-width:760px;margin:0 auto;padding:32px 24px}
h1{font-size:24px;margin:0 0 4px}.sub{color:#6b7280;font-size:13px;margin:0 0 20px}
.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:20px}
.kpi{background:#fff;border-radius:10px;padding:14px 16px;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.kpi span{display:block;color:#6b7280;font-size:12px}.kpi b{font-size:22px}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 1px 2px rgba(0,0,0,.06)}
th,td{padding:10px 14px;text-align:left;font-size:14px;border-bottom:1px solid #eef0f3}th{background:#fafbfc;color:#6b7280;font-weight:500}
td.low{color:#c2410c;font-weight:600}.note{margin-top:20px;background:#eef6ff;border-radius:10px;padding:12px 16px;font-size:14px}
</style></head><body><main><h1>${L.h}</h1><p class="sub">${L.sub}</p>
<div class="kpis"><div class="kpi"><span>${L.k[0]}</span><b>$72,250</b></div><div class="kpi"><span>${L.k[1]}</span><b>$184,839</b></div><div class="kpi"><span>${L.k[2]}</span><b>2.56</b></div></div>
<table><thead><tr>${L.th.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>
${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td${r[2] === "1.2" ? ' class="low"' : ""}>${r[2]}</td><td>${r[3]}</td></tr>`).join("\n")}
</tbody></table><p class="note">${L.note}</p></main></body></html>`;
}

const jsonOf = (s) => JSON.parse(String(s).slice(String(s).indexOf("{")));

export async function run(c) {
  const L = T[c.lang];
  const { page, tr } = c;
  const say = (i, text) => i.lastUser.includes(text);
  const titleReq = (i) => !/Kumi/.test(i.system);
  const mentions = (i, text) => JSON.stringify(i.messages).includes(text);
  // 会话标题：核心按 c.setTitle(用户原话, 标题) 回答
  for (const k of ["live", "cards", "batch", "question", "review", "page"]) c.setTitle?.(L[k].ask, L[k].sessionTitle);
  /** 提示条（toast）都消失了再截，免得上一步的提示盖在画面上 */
  const noToasts = async (p = page) => {
    for (let k = 0; k < 80 && (await p.locator("[data-sonner-toast]").count()); k++) await c.sleep(100);
  };
  const newSession = async () => {
    const s = await c.call("/sessions", "POST", {});
    if (!s.body?.id) throw new Error("建会话失败：" + s.text);
    return s.body.id;
  };
  /** 用接口发一条消息（等同在输入框里发），等到 done(run) 为真 */
  const runIn = async (sid, input, done = (r) => !["running", "queued"].includes(r.status)) => {
    const r = await c.call(`/sessions/${sid}/runs`, "POST", { input });
    if (r.status !== 201) throw new Error("发起运行失败：" + r.text);
    for (let k = 0; k < 600; k++) {
      const s = await c.call(`/runs/${r.body.runId}`);
      if (s.status === 200 && done(s.body)) return s.body;
      await c.sleep(100);
    }
    throw new Error("运行没有到达预期状态");
  };
  const openSession = async (sid) => {
    await page.goto(c.base + `/#/c/${sid}`);
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
  };

  // ---- 输入框：「+」菜单与设置（首页的输入框，先写好一句话）
  if (c.wantAny(["composer-plus", "composer-settings"])) {
    const home = async () => {
      await page.goto(c.base + "/#/");
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      await page.locator("textarea[data-composer]").first().fill(L.draft);
      await c.sleep(500);
    };
    if (c.want("composer-plus"))
      await c.step("composer-plus", async () => {
        await home();
        await page.locator("[data-composer-bar] button").first().click();
        await page.getByRole("menu").waitFor({ timeout: 5000 });
        await c.shot(page, "composer-plus");
        await page.keyboard.press("Escape");
      });
    if (c.want("composer-settings"))
      await c.step("composer-settings", async () => {
        await home();
        await page.locator("[data-composer-settings]").first().click();
        await page.locator('[data-settings-item="approval"]').waitFor({ timeout: 5000 });
        await c.shot(page, "composer-settings");
        await page.keyboard.press("Escape");
      });
    await page.locator("textarea[data-composer]").first().fill("").catch(() => {});
  }

  // ---- 运行中的工作卡片 + 排队面板（同一次运行：第 4 步写到一半停住，期间发三条消息）
  if (c.wantAny(["work-card-live", "queue-panel"])) {
    let release;
    const hold = new Promise((r) => (release = r));
    const S = L.live;
    c.onModel((i) => {
      if (titleReq(i)) return;
      // 运行保护的续轮（提醒文字被去掉后最后一条用户消息是空的）：照原样再给一次回答
      if (!say(i, S.ask)) return !i.lastUser.trim() && mentions(i, S.ask) ? { text: S.answer } : undefined;
      const n = i.toolResults.length;
      if (n === 0) return { text: S.steps[0], calls: [{ id: "w_title", name: "set_task_title", args: S.title }, { id: "w1", name: "compute_metric", args: { metric: "spend", period: "last_7_days", groupBy: ["campaign"] } }], delayMs: 300 };
      if (n === 2) return { text: S.steps[1], calls: [{ id: "w2", name: "compute_metric", args: { metric: "platform_roas", period: "last_7_days", groupBy: ["campaign"] } }], delayMs: 300 };
      if (n === 3) return { text: S.steps[2], calls: [{ id: "w3", name: "list_rules", args: {} }], delayMs: 300 };
      if (n === 4) return { text: S.steps[3], calls: [{ id: "w4", name: "compute_metric", args: { metric: "platform_roas", period: "last_7_days", groupBy: ["campaign"], order: "desc" }, argsChunks: 2, pause: { after: 1, until: hold } }], delayMs: 300 };
      return { text: S.answer, delayMs: 300 };
    });
    try {
      await c.step("work-card-live / queue-panel", async () => {
        const sid = await newSession();
        await page.goto(c.base + `/#/c/${sid}`);
        const box = page.locator("textarea[data-composer]").first();
        await box.waitFor({ timeout: 20000 });
        await box.fill(S.ask);
        await box.press("Enter");
        await page.waitForFunction((t) => [...document.querySelectorAll("[data-work-current]")].some((e) => e.textContent.includes(t)), S.steps[3].slice(0, 8), { timeout: 40000 });
        await c.sleep(1500);
        await c.shot(page, "work-card-live");
        if (c.want("queue-panel")) {
          // 插话（Enter）、排队、下一轮再问（发送键旁的「其他发送方式」）
          await box.fill(S.queue[0]);
          await box.press("Enter");
          await page.locator("[data-queue-panel] li").nth(0).waitFor({ timeout: 10000 });
          for (const [k, text] of [[1, S.queue[1]], [2, S.queue[2]]]) {
            await box.fill(text);
            await page.getByRole("button", { name: tr("其他发送方式") }).click();
            await page.getByRole("menu").getByRole("menuitem").nth(k - 1).click();
            await page.locator("[data-queue-panel] li").nth(k).waitFor({ timeout: 10000 });
          }
          await c.sleep(800);
          await c.shot(page, "queue-panel");
          // 收尾：三条都取消，放行第 4 步，等这次回答写完（会话里不留排队的消息）
          for (let k = 0; k < 10 && (await page.locator("[data-queue-panel] li").count()); k++) {
            await page.locator("[data-queue-panel] li button").first().click().catch(() => {});
            await c.sleep(600);
          }
        }
        release();
        await page.locator("[data-work-state='done']").waitFor({ timeout: 40000 });
        await noToasts();
      });
    } finally {
      release();
    }
  }

  // ---- 三种卡片 + 「怎么算的」：两次 compute_metric → kpi / 表格 / 对比三张卡
  if (c.wantAny(["card-types", "card-explain"])) {
    const S = L.cards;
    c.onModel((i) => {
      if (titleReq(i)) return;
      // 运行保护的续轮（提醒文字被去掉后最后一条用户消息是空的）：照原样再给一次回答
      if (!say(i, S.ask)) return !i.lastUser.trim() && mentions(i, S.ask) ? { text: S.answer } : undefined;
      const n = i.toolResults.length;
      if (n === 0) return { calls: [{ id: "k_spend", name: "compute_metric", args: { metric: "spend", period: "last_7_days", groupBy: ["campaign"] } }, { id: "k_roas", name: "compute_metric", args: { metric: "platform_roas", period: "last_7_days", groupBy: ["campaign"] } }] };
      if (n === 2) {
        const spend = jsonOf(i.toolResults.find((r) => r.id === "k_spend").content);
        const roas = jsonOf(i.toolResults.find((r) => r.id === "k_roas").content);
        const order = spend.rows.map((r, k) => ({ k, v: r.value })).sort((a, b) => b.v - a.v);
        const rows = order.map(({ k }) => {
          const id = spend.rows[k].group.campaign.id;
          const j = roas.rows.findIndex((r) => r.group.campaign.id === id);
          return { name: spend.rows[k].group.campaign.title, spend: { $ref: `k_spend#/rows/${k}/value` }, roas: { $ref: `k_roas#/rows/${j}/value` } };
        });
        return {
          calls: [
            { id: "k_kpi", name: "show_card", args: { type: "kpi", title: S.kpi.title, data: { items: [
              { label: S.kpi.spend, value: { $ref: "k_spend#/total/value" }, unit: "currency:USD" },
              { label: S.kpi.value, value: { $ref: "k_roas#/total/numerator" }, unit: "currency:USD" },
              { label: S.kpi.roas, value: { $ref: "k_roas#/total/value" } },
            ] }, sources: [{ stepId: "k_spend" }, { stepId: "k_roas" }] } },
            { id: "k_table", name: "show_card", args: { type: "table", title: S.table.title, data: { columns: [
              { key: "name", label: S.table.name, type: "text", priority: 1 },
              { key: "spend", label: S.table.spend, type: "currency", unit: "currency:USD", priority: 1 },
              { key: "roas", label: S.table.roas, type: "number", priority: 1 },
            ], rows }, sources: [{ stepId: "k_spend" }, { stepId: "k_roas" }] } },
            { id: "k_compare", name: "show_card", args: { type: "compare", title: S.compare.title, data: { select: "single", items: S.compare.items.map((x, k) => ({ id: `v${k + 1}`, title: x.title, body: x.body, meta: x.meta.map(([label, value]) => ({ label, value })) })) }, actions: [{ id: "use", label: S.compare.use, kind: "reply", style: "primary", requires: "selection" }] } },
          ],
        };
      }
      return { text: S.answer };
    });
    await c.step("card-types / card-explain", async () => {
      const sid = await newSession();
      const r = await runIn(sid, S.ask);
      if (r.status !== "completed") throw new Error("运行没完成：" + r.status);
      await openSession(sid);
      await page.locator('[data-card="compare"]').first().waitFor({ timeout: 20000 });
      await c.sleep(1200);
      // 三张卡同一屏：截从 kpi 卡到对比卡这一段（回答所在的那一节）
      const kpi = page.locator('[data-card="kpi"]').first();
      if (c.want("card-types")) {
        // 三张卡的最近共同祖先加一个截图用的标记（只在这个浏览器页里，不改产品）；卡片在会话的滚动容器里，高过一屏时临时加高视口
        const height = await page.evaluate(() => {
          const a = document.querySelector('[data-card="kpi"]');
          const b = document.querySelector('[data-card="compare"]');
          let p = a.parentElement;
          while (p && !p.contains(b)) p = p.parentElement;
          p.setAttribute("data-help-shot", "card-types");
          return Math.ceil(p.getBoundingClientRect().height);
        });
        const vp = page.viewportSize();
        if (height + 260 > vp.height) await page.setViewportSize({ width: vp.width, height: Math.min(3000, height + 260) });
        await kpi.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await c.sleep(600);
        await noToasts();
        await c.shot(page, "card-types", {
          // 三张卡所在的那一段，四周留 24px 白边
          clip: async (p) => {
            const b = await p.locator('[data-help-shot="card-types"]').boundingBox();
            const vw = p.viewportSize().width;
            const x = Math.max(0, b.x - 24);
            const y = Math.max(0, b.y - 24);
            return { x, y, width: Math.min(vw, b.x + b.width + 24) - x, height: b.height + 48 };
          },
        });
        await page.setViewportSize(vp);
        await c.sleep(300);
      }
      if (c.want("card-explain")) {
        await kpi.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await kpi.locator("[data-card-explain-toggle]").first().click();
        await kpi.locator("[data-card-explain]").first().waitFor({ timeout: 10000 });
        await c.sleep(600);
        await kpi.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await noToasts();
        await c.shot(page, "card-explain");
      }
    });
  }

  // ---- 批量确认卡：查活动 → 一次暂停两个（一张卡「暂停 2 个」）；截完点拒绝，不真的暂停
  if (c.want("approval-batch")) {
    const S = L.batch;
    c.onModel((i) => {
      if (titleReq(i)) return;
      // 运行保护的续轮（提醒文字被去掉后最后一条用户消息是空的）：照原样再给一次回答
      if (!say(i, S.ask)) return !i.lastUser.trim() && mentions(i, S.ask) ? { text: S.answer } : undefined;
      const n = i.toolResults.length;
      if (n === 0) return { calls: [{ id: "b_q", name: "query_objects", args: { type: "campaign" } }] };
      if (n === 1) {
        const rows = jsonOf(i.toolResults[0].content).rows;
        const pick = [c.demo.campaigns[0], c.demo.campaigns[1]].map((name) => rows.find((r) => r.name === name)?._oid).filter(Boolean);
        return { calls: [{ id: "b_pause", name: "onto_pause_campaign", args: { objects: pick } }] };
      }
      return { text: S.answer };
    });
    // Meta 集成默认只读（演示里没有开写权限）：临时加上标准写动作「改活动状态」，暂停才出确认卡；截完改回原样
    const integPath = `/resources/${c.metaIntegrationId}`;
    const original = (await c.call(integPath)).body;
    await c.step("approval-batch", async () => {
      if (!original?.data) throw new Error("取不到 Meta 集成：" + JSON.stringify(original).slice(0, 200));
      const write = STANDARD_WRITE_ACTIONS.find((a) => a.platform === "meta" && a.name === "update_campaign_status");
      const actions = [...(original.data.actions ?? []).filter((a) => a.name !== write.name), { name: write.name, title: write.name, description: "", method: write.method, path: write.path, input: write.input, effect: "write" }];
      const put = await c.call(integPath, "PUT", { kind: "integration", name: original.name, data: { ...original.data, actions } });
      if (put.status >= 300) throw new Error("给 Meta 集成加写动作失败：" + put.text);
      const sid = await newSession();
      await runIn(sid, S.ask, (r) => r.status !== "running" || (r.actions ?? []).length > 0);
      await openSession(sid);
      const card = page.locator("[data-approval]").last();
      await card.waitFor({ timeout: 30000 });
      await page.locator("[data-batch-objects]").first().waitFor({ timeout: 10000 });
      await c.sleep(800);
      await noToasts();
      await c.shot(page, "approval-batch", { scroll: "[data-approval]" });
      await card.locator("[data-approval-bar] button", { hasText: tr("拒绝") }).first().click();
      await page.locator("[data-approval]").first().waitFor({ state: "detached", timeout: 20000 }).catch(() => {});
      await c.sleep(1500);
    });
    if (original?.data) await c.call(integPath, "PUT", { kind: "integration", name: original.name, data: original.data });
  }

  // ---- 提问卡：ask_user 的表单；截完「全部按推荐」提交
  if (c.want("question-card")) {
    const S = L.question;
    const Q = S.q;
    c.onModel((i) => {
      if (titleReq(i)) return;
      // 运行保护的续轮（提醒文字被去掉后最后一条用户消息是空的）：照原样再给一次回答
      if (!say(i, S.ask)) return !i.lastUser.trim() && mentions(i, S.ask) ? { text: S.answer } : undefined;
      if (i.toolResults.length === 0)
        return {
          calls: [{ id: "q_ask", name: "ask_user", args: {
            title: Q.title,
            description: Q.description,
            form: {
              type: "object",
              // 开「全部按推荐」：每题的 default 就是推荐值（目标题再标出推荐项）
              "x-kumi-accept-recommended": true,
              properties: {
                goal: { type: "string", title: Q.goal, oneOf: Q.goals.map((t, k) => ({ const: ["acquire", "convert", "brand"][k], title: t, ...(k === 1 ? { "x-kumi-recommended": true } : {}) })), "x-kumi-widget": "choice", default: "convert" },
                budget: { type: "number", title: Q.budget, minimum: 1000, "x-kumi-unit": "currency:USD", default: 30000 },
                start: { type: "string", title: Q.start, format: "date", default: "2026-11-01" },
                channels: { type: "array", title: Q.channels, items: { oneOf: Q.ch.map((t, k) => ({ const: ["meta", "google", "email"][k], title: t })) }, minItems: 1, default: ["meta", "google"] },
                audience: { type: "string", title: Q.audience, "x-kumi-widget": "textarea", default: Q.audienceDefault },
                rush: { type: "boolean", title: Q.rush, default: true },
                banned: { type: "string", title: Q.banned, description: Q.bannedHelp, maxLength: 500 },
              },
              required: ["goal", "budget", "channels"],
            },
          } }],
        };
      return { text: S.answer };
    });
    await c.step("question-card", async () => {
      const sid = await newSession();
      await runIn(sid, S.ask, (r) => r.status !== "running" || (r.actions ?? []).length > 0);
      await openSession(sid);
      const q = page.locator("[data-question]").last();
      await q.waitFor({ timeout: 30000 });
      await c.sleep(800);
      await q.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await noToasts();
      await c.shot(page, "question-card");
      const rec = q.locator("[data-accept-recommended]");
      if (await rec.count()) await rec.click();
      else await q.locator("[data-sticky-actions] button").last().click();
      await page.locator("[data-question-done]").first().waitFor({ timeout: 20000 }).catch(() => {});
      await c.sleep(1500);
    });
  }

  // ---- 评审页：对比卡 → 邀请同事（查看者）并接受 → 发起评审 → 同事打开评审页
  if (c.want("review-page")) {
    const S = L.review;
    c.onModel((i) => {
      if (titleReq(i)) return;
      // 运行保护的续轮（提醒文字被去掉后最后一条用户消息是空的）：照原样再给一次回答
      if (!say(i, S.ask)) return !i.lastUser.trim() && mentions(i, S.ask) ? { text: S.answer } : undefined;
      if (i.toolResults.length === 0)
        return { calls: [{ id: "r_card", name: "show_card", args: { type: "compare", title: S.card.title, data: { select: "single", score: "stars", items: S.card.items.map((x, k) => ({ id: `v${k + 1}`, title: x.title, body: x.body })) }, actions: [{ id: "rv", label: S.card.review, kind: "review" }, { id: "use", label: S.card.use, kind: "reply", style: "primary", requires: "selection" }] } }] };
      return { text: S.answer };
    });
    let rctx;
    try {
      await c.step("review-page", async () => {
        const sid = await newSession();
        const r = await runIn(sid, S.ask);
        if (r.status !== "completed") throw new Error("运行没完成：" + r.status);
        // 评审人：邀请成查看者，用邀请链接建号
        const inv = await c.call("/members", "POST", { email: S.reviewer.email, role: "viewer" });
        if (!inv.body?.inviteUrl) throw new Error("邀请失败：" + inv.text);
        const token = String(inv.body.inviteUrl).split("#/invite/")[1];
        const acc = await c.api("", `/invites/${token}/accept`, "POST", { name: S.reviewer.name, password: c.PASSWORD + "-r" }, { "x-locale": c.lang });
        if (acc.status !== 200) throw new Error("接受邀请失败：" + acc.text);
        const rcookie = acc.headers.get("set-cookie").split(";")[0];
        const me = await c.api(rcookie, "/bootstrap", "GET", undefined, { "x-workspace-id": c.ws });
        const reviewerId = me.body?.user?.id;
        if (!reviewerId) throw new Error("取不到评审人：" + me.text.slice(0, 300));
        const rv = await c.call("/reviews", "POST", { sessionId: sid, stepId: "r_card", reviewers: [{ userId: reviewerId }], instructions: S.instructions, dueAt: Date.now() + 2 * 86_400_000, continueOnClose: false });
        if (rv.status !== 201) throw new Error("发起评审失败：" + rv.text);
        rctx = await c.newContext(rcookie);
        const rpage = await rctx.newPage();
        await rpage.goto(c.base + `/#/reviews/${rv.body.id}`);
        await rpage.locator("[data-review-page]").waitFor({ timeout: 20000 });
        await rpage.locator('[data-review-item="overall"]').waitFor({ timeout: 20000 });
        await c.sleep(1200);
        await c.shot(rpage, "review-page");
      });
    } finally {
      await rctx?.close();
    }
  }

  // ---- 分享对话框与公开链接：create_artifact 存一页周报 → 打开资产 → 分享；公开链接在无登录的浏览器里打开
  if (c.wantAny(["share-dialog", "public-link"])) {
    const S = L.page;
    c.onModel((i) => {
      if (titleReq(i)) return;
      // 运行保护的续轮（提醒文字被去掉后最后一条用户消息是空的）：照原样再给一次回答
      if (!say(i, S.ask)) return !i.lastUser.trim() && mentions(i, S.ask) ? { text: S.answer } : undefined;
      if (i.toolResults.length === 0) return { calls: [{ id: "p_art", name: "create_artifact", args: { title: S.title, content: reportHtml(c.lang, c.demo.campaigns) } }] };
      return { text: S.answer };
    });
    let pctx;
    const before = (await c.call("/settings/sharing")).body?.publicLinks === true;
    try {
      await c.step("share-dialog / public-link", async () => {
        const sid = await newSession();
        const r = await runIn(sid, S.ask);
        if (r.status !== "completed") throw new Error("运行没完成：" + r.status);
        const list = (await c.call("/assets?q=" + encodeURIComponent(S.title))).body;
        const asset = (list?.items ?? []).find((a) => a.name === S.title);
        if (!asset) throw new Error("资产库里找不到周报：" + JSON.stringify(list).slice(0, 300));
        await c.call("/settings/sharing", "PATCH", { publicLinks: true });
        const link = await c.call(`/assets/${asset.id}/links`, "POST", { audience: "public", expiresInDays: 30 });
        if (link.status !== 201) throw new Error("建公开链接失败：" + link.text);
        if (c.want("share-dialog")) {
          await page.goto(c.base + `/#/assets/${asset.id}`);
          await page.reload();
          await page.getByRole("button", { name: tr("分享") }).first().click({ timeout: 20000 });
          const dialog = page.getByRole("dialog");
          await dialog.waitFor({ timeout: 10000 });
          await dialog.getByRole("tab").first().waitFor({ timeout: 10000 });
          await c.sleep(800);
          await noToasts();
          await c.shot(page, "share-dialog");
          await page.keyboard.press("Escape");
          await c.sleep(400);
        }
        if (c.want("public-link")) {
          pctx = await c.newContext("");
          const ppage = await pctx.newPage();
          await ppage.goto(c.base + `/#/s/${link.body.token}`);
          await ppage.locator("iframe").first().waitFor({ timeout: 20000 });
          await c.sleep(2000);
          await c.shot(ppage, "public-link");
        }
      });
    } finally {
      await pctx?.close();
      if (!before) await c.call("/settings/sharing", "PATCH", { publicLinks: false });
    }
  }
}
