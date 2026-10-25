// 帮助站截图 · W6 应用、能力（技能、Agent、记忆、界面）与通知（help/PLAN-v2.md §7）：探索应用、新建应用对话框、应用授权页、应用设置、
// 上传技能、Agent 编辑器、Agent 质量（评估）、个性化里的记忆、对话里改界面的确认卡、通知弹层。
// 由 help/scripts/screenshots.mjs 载入，每种语言调一次 run(c)。
// 应用发布与执行服务只用仓库里的假服务：假 Cloudflare API（tests/helpers/fake-cloudflare.ts）+ 测试用执行服务替身（tests/helpers/fake-sandbox.ts），
// 在载入本模块时起好（地址进 ENV），不让它们拖住截图进程退出（unref）。应用的页面本身不在截图里打开（授权页、设置页、探索页都不加载应用内容）。
// 注意：ENV 让截图服务「开通了」应用发布与执行服务——别的包里「执行服务未开通」一类提示会变成已开通的样子。
import { Server } from "node:net";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeSandbox } from "../tests/helpers/fake-sandbox.ts";

export const NAMES = ["apps-explore", "app-create-dialog", "app-consent", "app-settings", "skill-upload", "agent-editor", "agent-quality", "personalization-memory", "ui-config-card", "notifications"];

// ---------------------------------------------------------------- 假服务（载入时起，进程结束时不等它们）
const CF = { token: "help-shots-fake-cf-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-help-shots" };
const fakeCf = await startFakeCloudflare(CF);
const sandbox = await startFakeSandbox({ token: "help-shots-fake-sandbox", setEnv: false });
const portOf = (u) => Number(new URL(u).port);
const ours = new Set([portOf(fakeCf.base), portOf(sandbox.url)]);
for (const h of process._getActiveHandles?.() ?? []) if (h instanceof Server && ours.has(h.address()?.port)) h.unref();
process.on("exit", () => {
  for (const root of sandbox.roots.values()) rmSync(root, { recursive: true, force: true });
});
export const ENV = {
  CF_API_BASE: fakeCf.base,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
  CF_DISPATCH_SECRET: "help-shots-dispatch-secret",
  CF_SANDBOX_URL: sandbox.url,
  CF_SANDBOX_TOKEN: sandbox.token,
};

// ---------------------------------------------------------------- 按语言的文字
const T = {
  zh: {
    member: "王磊",
    ownerApp: { name: "ad-daily-board", title: "投放日报看板", description: "每天早上汇总 Meta 与 Google Ads 的花费、ROAS（平台口径），标出异常的活动。", heading: "今天的投放", body: "数据每天 8:00 更新。", versions: ["第一版：花费与 ROAS 总览", "加上净 ROAS 与异常标记"] },
    memberApps: [
      { name: "kol-schedule", title: "达人合作排期", description: "排好代言人与达人 11 月的内容档期，和投放节奏对齐。", heading: "11 月档期", body: "按周排期，冲突会标红。", glyph: "calendar", color: "#be185d" },
      { name: "creative-board", title: "素材灵感板", description: "收集银灰跑鞋的广告素材和表现，按点击率挑出值得复用的创意。", heading: "素材", body: "按点击率排序。", glyph: "sparkles", color: "#7c3aed" },
      { name: "budget-planner", title: "双十一预算分配", description: "按各渠道的 ROAS（平台口径）推荐双十一预算分配，可以手动调整后导出。", heading: "预算分配", body: "调整后点导出。", glyph: "chart-pie", color: "#0f766e" },
    ],
    skill: { file: "SKILL.md", title: "竞品素材拆解", description: "拆解竞品广告素材的卖点、钩子和行动号召，给出银灰跑鞋可借鉴的写法。用户发来竞品截图或链接、想做素材对标时使用。" },
    agent: {
      name: "投放复盘助手",
      description: "每周复盘 Meta 与 Google Ads 投放，给出下周预算建议",
      prompt: "你帮 DTC 跑鞋品牌的投放团队做每周复盘。\n先看各渠道的花费与 ROAS（平台口径），再看主推款银灰跑鞋的表现。\n结论先行，每条结论写明依据的数字与日期；给出下周预算建议时说明理由。",
      starters: ["复盘上周 Meta 的投放", "银灰跑鞋这周 ROAS 为什么掉了", "给下周的预算分配提个建议"],
    },
    chats: [
      ["复盘上周 Meta 的投放", "上周 Meta 花费 6.6 万，ROAS（平台口径）2.9，环比持平。「春季上新」最好（3.1），「秋季清仓」最近 7 天掉到 1.2，建议先降预算。"],
      ["银灰跑鞋这周 ROAS 为什么掉了", "主要是「秋季清仓」的花费昨天明显变多、转化没跟上，拉低了整体 ROAS；「春季上新」与「品牌词」稳定。"],
      ["给下周的预算分配提个建议", "建议把「秋季清仓」的预算减 30%，挪给「春季上新」；代言人档期在 11 月，届时再加品牌词预算。"],
    ],
    memories: [
      { content: "负责 DTC 跑鞋品牌的广告投放，主要看 Meta 和 Google Ads", category: "role" },
      { content: "看效果以 ROAS（平台口径）为准", category: "preference" },
      { content: "周报喜欢先给结论，再用表格列各渠道数据", category: "preference" },
      { content: "这个季度主推银灰跑鞋，代言人档期在 11 月", category: "project" },
      { content: "每周一上午复盘上周投放", category: "routine" },
    ],
    memoryChat: "以后周报先给结论，再用表格列各渠道数据",
    ui: { say: "自动化我天天看，帮我放回侧栏；首页先放等我处理的，指标异常那块不要了", pre: "好的，改动有 3 处，先看一下：" },
  },
  en: {
    member: "Jordan Lee",
    ownerApp: { name: "ad-daily-board", title: "Ad Daily Board", description: "Every morning, sums up Meta and Google Ads spend, and ROAS (platform-reported), and flags campaigns that look off.", heading: "Today's ads", body: "Data refreshes daily at 8:00.", versions: ["First version: spend and ROAS overview", "Added net ROAS and anomaly flags"] },
    memberApps: [
      { name: "kol-schedule", title: "Creator Collab Schedule", description: "Plans the ambassador's and creators' November content slots and lines them up with the ad calendar.", heading: "November slots", body: "Weekly view; clashes are flagged in red.", glyph: "calendar", color: "#be185d" },
      { name: "creative-board", title: "Creative Inspiration Board", description: "Collects Silver Grey Runner ad creatives and their results, and picks the ideas worth reusing by click-through rate.", heading: "Creatives", body: "Sorted by click-through rate.", glyph: "sparkles", color: "#7c3aed" },
      { name: "budget-planner", title: "Singles' Day Budget Planner", description: "Recommends a Singles' Day budget split by each channel's ROAS (platform-reported); adjust it and export.", heading: "Budget split", body: "Adjust, then export.", glyph: "chart-pie", color: "#0f766e" },
    ],
    skill: { file: "SKILL.md", title: "Competitor creative teardown", description: "Breaks down competitor ad creatives — selling points, hooks and calls to action — and suggests angles the Silver Grey Runner can borrow. Use when the user shares competitor screenshots or links and wants to benchmark creatives." },
    agent: {
      name: "Ad Review Assistant",
      description: "Reviews Meta and Google Ads every week and recommends next week's budget",
      prompt: "You help a DTC running-shoe brand's ads team with their weekly review.\nStart with spend, and ROAS (platform-reported) by channel, then look at the Silver Grey Runner, our hero product.\nLead with the takeaway; back every point with the numbers and dates; explain any budget recommendation.",
      starters: ["Review last week's Meta ads", "Why did the Silver Grey Runner's ROAS drop this week?", "Suggest next week's budget split"],
    },
    chats: [
      ["Review last week's Meta ads", "Last week Meta spend was $66K with a ROAS (platform-reported) of 2.9, flat week over week. Spring launch led (3.1); Fall clearance fell to 1.2 over the last 7 days — cut its budget first."],
      ["Why did the Silver Grey Runner's ROAS drop this week?", "Mostly Fall clearance: spend jumped yesterday while conversions didn't keep up, pulling overall ROAS down. Spring launch and Brand search are steady."],
      ["Suggest next week's budget split", "Cut Fall clearance by 30% and move it to Spring launch; add Brand search budget in November when the ambassador campaign starts."],
    ],
    memories: [
      { content: "Runs paid ads for a DTC running-shoe brand, mainly on Meta and Google Ads", category: "role" },
      { content: "Judges results by ROAS (platform-reported)", category: "preference" },
      { content: "Likes weekly reports to lead with the takeaway, then a table by channel", category: "preference" },
      { content: "Hero product this quarter is the Silver Grey Runner; the ambassador campaign runs in November", category: "project" },
      { content: "Reviews last week's ads every Monday morning", category: "routine" },
    ],
    memoryChat: "From now on, start weekly reports with the takeaway, then a table by channel",
    ui: { say: "I check automations every day, put them back in the sidebar. On Home show what's waiting for me first, and drop metric changes", pre: "Sure — 3 changes, take a look:" },
  },
  ja: {
    member: "田中 健太",
    ownerApp: { name: "ad-daily-board", title: "広告デイリーボード", description: "毎朝 Meta と Google 広告の広告費と ROAS（媒体報告値）をまとめ、気になるキャンペーンに印を付けます。", heading: "今日の広告", body: "データは毎日 8:00 に更新されます。", versions: ["最初の版：広告費と ROAS の概要", "純 ROAS と異常の印を追加"] },
    memberApps: [
      { name: "kol-schedule", title: "インフルエンサー起用スケジュール", description: "アンバサダーとインフルエンサーの 11 月の投稿枠を組み、広告の出稿計画とそろえます。", heading: "11 月の枠", body: "週単位で表示し、重なりは赤で示します。", glyph: "calendar", color: "#be185d" },
      { name: "creative-board", title: "クリエイティブ ボード", description: "シルバーグレー ランナーの広告クリエイティブと成果を集め、クリック率で再利用したいアイデアを選びます。", heading: "クリエイティブ", body: "クリック率順に表示します。", glyph: "sparkles", color: "#7c3aed" },
      { name: "budget-planner", title: "独身の日 予算配分", description: "チャネルごとの ROAS（媒体報告値）から独身の日の予算配分を提案します。調整してから書き出せます。", heading: "予算配分", body: "調整してから書き出します。", glyph: "chart-pie", color: "#0f766e" },
    ],
    skill: { file: "SKILL.md", title: "競合クリエイティブ分析", description: "競合の広告クリエイティブの訴求点・フック・行動喚起を分解し、シルバーグレー ランナーに使える書き方を提案します。競合のスクリーンショットやリンクを渡され、クリエイティブを比較したいときに使います。" },
    agent: {
      name: "広告レビュー アシスタント",
      description: "毎週 Meta と Google 広告をレビューし、来週の予算案を出します",
      prompt: "DTC ランニングシューズブランドの広告チームの週次レビューを手伝います。\nまずチャネル別の広告費と ROAS（媒体報告値）を見て、次に主力商品のシルバーグレー ランナーを確認します。\n結論を先に書き、根拠の数字と日付を添えます。予算案には理由を書きます。",
      starters: ["先週の Meta 広告をレビューして", "今週シルバーグレー ランナーの ROAS が下がったのはなぜ？", "来週の予算配分を提案して"],
    },
    chats: [
      ["先週の Meta 広告をレビューして", "先週の Meta の広告費は 66,000 ドル、ROAS（媒体報告値）は 2.9 で前週並みです。「春の新作」が最も良く（3.1）、「秋のクリアランス」は直近 7 日で 1.2 に下がりました。まず予算を下げることをおすすめします。"],
      ["今週シルバーグレー ランナーの ROAS が下がったのはなぜ？", "主な原因は「秋のクリアランス」です。昨日広告費が大きく増えたのにコンバージョンが追いつかず、全体の ROAS を押し下げました。「春の新作」と「指名検索」は安定しています。"],
      ["来週の予算配分を提案して", "「秋のクリアランス」の予算を 30% 減らして「春の新作」に回しましょう。アンバサダーの施策が始まる 11 月に指名検索の予算を増やします。"],
    ],
    memories: [
      { content: "DTC ランニングシューズブランドの広告運用を担当。主に Meta と Google 広告", category: "role" },
      { content: "成果は ROAS（媒体報告値）で判断する", category: "preference" },
      { content: "週次レポートは結論を先に、チャネル別の数字は表で", category: "preference" },
      { content: "今期の主力はシルバーグレー ランナー。アンバサダー施策は 11 月", category: "project" },
      { content: "毎週月曜の午前に先週の広告をレビューする", category: "routine" },
    ],
    memoryChat: "これからの週次レポートは結論を先に、チャネル別の数字は表で",
    ui: { say: "オートメーションは毎日見るのでサイドバーに戻して。ホームは対応待ちを先頭にして、指標の変化は要らない", pre: "3 か所の変更です。確認してください：" },
  },
};
const UI_CHANGE = {
  scope: "me",
  changes: [
    { op: "add", area: "sidebar", item: "automations" },
    { op: "move", area: "today", item: "pending", position: 1 },
    { op: "remove", area: "today", item: "anomaly" },
  ],
};

/** 评判模型的回复：按请求里的 JSON schema 填一份合法结果（判定取第一个枚举值、分数取上限） */
function fill(s, root = s) {
  if (!s || typeof s !== "object") return null;
  if (s.$ref) return fill(root.$defs?.[s.$ref.split("/").pop()] ?? root.definitions?.[s.$ref.split("/").pop()], root);
  for (const k of ["anyOf", "oneOf"]) if (Array.isArray(s[k])) return fill(s[k].find((o) => o?.type !== "null") ?? s[k][0], root);
  if (Array.isArray(s.enum)) return s.enum[0];
  if (s.const !== undefined) return s.const;
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v, root)]));
  if (s.type === "array") return [];
  if (s.type === "string") return "The answer is on topic, cites the numbers and dates, and gives a clear recommendation.";
  if (s.type === "integer" || s.type === "number") return typeof s.maximum === "number" ? s.maximum : 8;
  if (s.type === "boolean") return true;
  return null;
}
const SCHEMA_MARK = "JSON schema of the reply:\n";

export async function run(c) {
  const t = T[c.lang];
  const page = c.page;
  const list = (b) => (Array.isArray(b) ? b : b?.items ?? b?.records ?? b?.resources ?? []);
  const visit = async (p, hash) => {
    await p.goto(c.base + hash);
    await p.reload();
  };
  const sessionIdle = async (call, sid) => {
    for (let k = 0; k < 240; k++) {
      const s = (await call(`/sessions/${sid}`)).body;
      if (s && !s.activeRun) return s;
      await c.sleep(250);
    }
    throw new Error("运行没结束：" + sid);
  };
  const boot = (await c.call("/bootstrap")).body;
  const ownerId = boot?.user?.id;

  // 模型脚本：Agent 的对话、评判、改界面
  c.onModel((i) => {
    if (i.system.startsWith("You are a strict, fair evaluator")) {
      const k = i.lastUser.lastIndexOf(SCHEMA_MARK);
      if (k < 0) return { text: "The answer is on topic and grounded in the data." };
      try {
        return { text: JSON.stringify(fill(JSON.parse(i.lastUser.slice(k + SCHEMA_MARK.length)))) };
      } catch {
        return { text: "{}" };
      }
    }
    const chat = t.chats.find(([q]) => i.lastUser.includes(q));
    if (chat) return { text: chat[1] };
    if (i.lastUser.includes(t.ui.say)) return i.toolResults.length ? { text: "OK." } : { text: t.ui.pre, calls: [{ id: "w6ui", name: "update_ui_config", args: UI_CHANGE }] };
    if (i.lastUser.includes(t.memoryChat)) return { text: "OK." };
    return undefined;
  });

  // ---- 同事（与 W5 同一个人：已经有就登录，没有就邀请后接受）
  let member = null;
  const memberOf = async () => {
    if (member) return member;
    const email = `editor-${c.lang}@example.test`;
    let cookie = "";
    const login = await c.api("", "/auth/login", "POST", { email, password: c.PASSWORD });
    if (login.status < 300) cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    if (!cookie) {
      const inv = await c.call("/members", "POST", { email, role: "editor" });
      const token = String(inv.body?.inviteUrl ?? "").split("/#/invite/")[1];
      if (!token) throw new Error("邀请同事失败：" + inv.text.slice(0, 300));
      const acc = await c.api("", `/invites/${token}/accept`, "POST", { name: t.member, password: c.PASSWORD });
      cookie = acc.headers.get("set-cookie")?.split(";")[0] ?? "";
      if (!cookie) throw new Error("接受邀请失败：" + acc.text.slice(0, 300));
    }
    const call = (path, method, body) => c.api(cookie, path, method, body, { "x-workspace-id": c.ws, "x-locale": c.lang });
    await call("/auth/locale", "PATCH", { locale: c.lang });
    const id = (await call("/bootstrap")).body?.user?.id;
    if (!id) throw new Error("同事的 bootstrap 失败");
    member = { cookie, call, id };
    return member;
  };

  // ---- 应用：所有者一个（固定在侧栏、两个版本），同事三个（分享到工作空间、通知成员）；所有者没装同事的应用（打开先过授权页）
  let apps = null;
  const publishOn = async (on) => c.call("/settings/publish", "PATCH", { enabled: on });
  const appsReady = async () => {
    if (apps) return apps;
    const existing = list((await c.call("/apps")).body);
    const titles = [t.ownerApp.title, ...t.memberApps.map((a) => a.title)];
    if (titles.every((x) => existing.some((a) => a.name === x))) {
      apps = Object.fromEntries(existing.filter((a) => titles.includes(a.name)).map((a) => [a.name, a.ref]));
      return apps;
    }
    const m = await memberOf();
    const spec = (a, by, role) => ({ by, role, lang: c.demo.tag, permissions: [], ...a });
    const specs = [
      spec({ ...t.ownerApp, permissions: ["user.read", "assets.read", "data.shared"] }, ownerId, "owner"),
      spec({ ...t.memberApps[0], permissions: ["user.read", "data.shared"] }, m.id, "editor"),
      spec({ ...t.memberApps[1], permissions: ["user.read", "data.user", "assets.read", "assets.write"] }, m.id, "editor"),
      spec({ ...t.memberApps[2], permissions: ["user.read", "data.user"] }, m.id, "editor"),
    ];
    const r = await c.runTs(join(c.ROOT, "scripts/help-shots-w6-apps.ts"), { W6_WS: c.ws, W6_APPS: JSON.stringify(specs) });
    const refs = Object.fromEntries(r.apps.map((a, k) => [specs[k].title, a.ref]));
    // 图标（应用设置里换的内置图标 + 颜色）；同事的应用分享到工作空间并通知成员
    const own = await c.call(`/apps/${encodeURIComponent(refs[t.ownerApp.title])}/settings`, "PATCH", { icon: { kind: "glyph", glyph: "layout-dashboard", color: "#3b5bdb" } });
    if (own.status >= 300) throw new Error("改应用图标失败：" + own.text.slice(0, 300));
    for (const a of t.memberApps) {
      const s = await m.call(`/apps/${encodeURIComponent(refs[a.title])}/settings`, "PATCH", { icon: { kind: "glyph", glyph: a.glyph, color: a.color }, access: { mode: "workspace", notifyMembers: true } });
      if (s.status >= 300) throw new Error("分享应用失败：" + s.text.slice(0, 300));
      await c.sleep(1100); // 通知按时间排，隔开一点
    }
    apps = refs;
    return apps;
  };

  const ownerPage = async () => {
    // 应用的子域名（假的 apps.example.com）不往外发请求
    const p = await c.ctx.newPage();
    await p.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, (route) => route.abort());
    return p;
  };

  const wantApps = c.wantAny(["apps-explore", "app-create-dialog", "app-consent", "app-settings", "notifications"]);
  const prevPublish = boot?.settings?.publish?.enabled === true;
  if (wantApps) await c.step("应用准备", async () => {
    const r = await publishOn(true);
    if (r.status >= 300) throw new Error("开启应用发布失败：" + r.text.slice(0, 300));
    await appsReady();
  });

  try {
    // ---- 探索应用：「推荐」页里同事分享的三个应用
    if (c.want("apps-explore") && apps)
      await c.step("apps-explore", async () => {
        const p = await ownerPage();
        try {
          await visit(p, "/#/apps");
          await p.getByText(t.memberApps[0].title).first().waitFor({ timeout: 20000 });
          await p.mouse.move(0, 0);
          await c.shot(p, "apps-explore", { settle: 1000 });
        } finally {
          await p.close();
        }
      });

    // ---- 新建应用对话框：探索应用页头「⋯ → 从模板或资产创建…」
    if (c.want("app-create-dialog"))
      await c.step("app-create-dialog", async () => {
        const p = await ownerPage();
        try {
          await visit(p, "/#/apps");
          await p.locator("[data-apps-more]").click({ timeout: 20000 });
          await p.locator("[data-apps-from-template]").click();
          const dlg = p.getByRole("dialog");
          await dlg.waitFor({ timeout: 10000 });
          await dlg.getByRole("radiogroup").or(dlg.getByRole("tablist")).first().waitFor({ timeout: 15000 }).catch(() => {});
          await c.sleep(1200);
          if (await dlg.getByText(c.tr("平台还没有开通执行服务，Agent 暂时不能开发应用，请联系平台管理员")).count()) throw new Error("对话框显示的是前置条件没满足");
          await p.mouse.move(0, 0);
          await c.shot(p, "app-create-dialog");
        } finally {
          await p.close();
        }
      });

    // ---- 授权页：打开同事分享的「素材灵感板」（所有者还没装）
    if (c.want("app-consent") && apps)
      await c.step("app-consent", async () => {
        const p = await ownerPage();
        try {
          await visit(p, `/#/apps/${encodeURIComponent(apps[t.memberApps[1].title])}`);
          await p.getByText(c.tr("这个应用会以你的身份：")).first().waitFor({ timeout: 20000 });
          await p.mouse.move(0, 0);
          await c.shot(p, "app-consent", { settle: 800 });
        } finally {
          await p.close();
        }
      });

    // ---- 应用设置：所有者自己的「投放日报看板」
    if (c.want("app-settings") && apps)
      await c.step("app-settings", async () => {
        const p = await ownerPage();
        try {
          await visit(p, `/#/apps/${encodeURIComponent(apps[t.ownerApp.title])}/settings`);
          await p.locator("#basics").waitFor({ timeout: 20000 });
          await p.mouse.move(0, 0);
          await c.shot(p, "app-settings", { settle: 1000 });
        } finally {
          await p.close();
        }
      });
  } finally {
    if (wantApps) await publishOn(prevPublish).catch(() => {});
  }

  // ---- 上传技能：技能页「⋯ → 上传技能」，选好一个 SKILL.md（不提交）
  if (c.want("skill-upload"))
    await c.step("skill-upload", async () => {
      await visit(page, "/#/connections/skills");
      await page.getByRole("button", { name: c.tr("更多技能操作") }).click({ timeout: 20000 });
      await page.locator("[data-skill-upload]").first().click({ timeout: 10000 });
      const dlg = page.getByRole("dialog");
      await dlg.waitFor({ timeout: 10000 });
      const md = `---\nname: competitor-creative-teardown\ndescription: ${t.skill.description}\n---\n\n# ${t.skill.title}\n\n1. List the selling points, hook and call to action of each creative.\n2. Compare them with our Silver Grey Runner creatives.\n3. Suggest three angles worth testing.\n`;
      await dlg.locator('input[type="file"]').setInputFiles({ name: t.skill.file, mimeType: "text/markdown", buffer: Buffer.from(md) });
      await c.sleep(500);
      await page.mouse.move(0, 0);
      await c.shot(page, "skill-upload");
      await dlg.getByRole("button", { name: c.tr("取消") }).click();
      await c.sleep(400);
    });

  // ---- Agent：所有者建一个「投放复盘助手」（发布），编辑页与质量页
  let agentId = null;
  if (c.wantAny(["agent-editor", "agent-quality"]))
    await c.step("建 Agent", async () => {
      const found = (await c.call("/bootstrap")).body?.resources?.find((r) => r.kind === "agent" && r.name === t.agent.name);
      if (found) return void (agentId = found.id);
      const provider = (await c.call("/bootstrap")).body?.resources?.find((r) => r.kind === "provider");
      const made = await c.call("/resources", "POST", {
        kind: "agent",
        name: t.agent.name,
        data: {
          prompt: t.agent.prompt,
          description: t.agent.description,
          providerId: provider?.id ?? "",
          model: "",
          starters: t.agent.starters,
          avatar: { type: "icon", value: "chart-column" },
          color: "teal",
          integrationIds: [c.metaIntegrationId],
          interactiveUi: true,
          memoryEnabled: true,
          toolIds: [],
          sandboxTools: false,
        },
      });
      if (made.status !== 201) throw new Error("建 Agent 失败：" + made.text.slice(0, 400));
      agentId = made.body.id;
      const pub = await c.call(`/agents/${agentId}/publish`, "POST", {});
      if (pub.status >= 300) throw new Error("发布 Agent 失败：" + pub.text.slice(0, 300));
    });

  if (c.want("agent-editor") && agentId)
    await c.step("agent-editor", async () => {
      await visit(page, `/#/agents/${agentId}`);
      await page.getByRole("tab", { selected: true }).first().waitFor({ timeout: 20000 });
      await page.locator('header[aria-label] input, input').first().waitFor({ timeout: 20000 });
      await c.sleep(1200);
      await page.mouse.move(0, 0);
      await c.shot(page, "agent-editor");
    });

  if (c.want("agent-quality") && agentId)
    await c.step("agent-quality", async () => {
      // 三段真实对话 → 评估最近的运行记录（评判也是脚本模型）→ 质量页
      const runs = list((await c.call(`/evals/runs?agentId=${agentId}`)).body);
      if (!runs.some((r) => r.status === "completed")) {
        for (const [q] of t.chats) {
          const s = await c.call("/sessions", "POST", { agentId });
          const sid = s.body?.id;
          if (!sid) throw new Error("建会话失败：" + s.text.slice(0, 300));
          const r = await c.call(`/sessions/${sid}/runs`, "POST", { input: q });
          if (r.status >= 300) throw new Error("发起运行失败：" + r.text.slice(0, 300));
          await sessionIdle(c.call, sid);
        }
        const ev = await c.call("/evals/runs", "POST", { kind: "records", agentId });
        if (ev.status !== 201) throw new Error("发起评估失败：" + ev.text.slice(0, 400));
        let st = ev.body;
        for (let k = 0; k < 240 && st?.status === "running"; k++) {
          await c.sleep(500);
          st = (await c.call(`/evals/runs/${ev.body.id}`)).body;
        }
        if (st?.status !== "completed") throw new Error("评估没完成：" + JSON.stringify(st).slice(0, 400));
      }
      await visit(page, `/#/settings/assistant/quality?agent=${agentId}`);
      await page.getByRole("tab", { name: c.tr("质量"), selected: true }).waitFor({ timeout: 20000 }).catch(() => {});
      await c.sleep(2000);
      await page.mouse.move(0, 0);
      await c.shot(page, "agent-quality");
    });

  // ---- 个性化 → 记忆：几条「关于你」（来源是一次对话），截完删掉
  if (c.want("personalization-memory"))
    await c.step("personalization-memory", async () => {
      const s = await c.call("/sessions", "POST", {});
      const sid = s.body?.id;
      await c.call(`/sessions/${sid}/runs`, "POST", { input: t.memoryChat });
      await sessionIdle(c.call, sid);
      const r = await c.runTs(join(c.ROOT, "scripts/help-shots-w6-memory.ts"), { W6_WS: c.ws, W6_USER: ownerId, W6_SESSION: sid, W6_MEMORIES: JSON.stringify(t.memories) });
      try {
        await visit(page, "/#/settings/personalization");
        await page.locator("[data-memory-item]").first().waitFor({ timeout: 20000 });
        await c.sleep(800);
        await page.mouse.move(0, 0);
        await c.shot(page, "personalization-memory");
      } finally {
        for (const id of r?.ids ?? []) await c.call(`/me/memory/${id}`, "DELETE");
      }
    });

  // ---- 对话里改界面：确认卡（「现在 / 改后」），截完拒绝，不改界面
  if (c.want("ui-config-card"))
    await c.step("ui-config-card", async () => {
      const s = await c.call("/sessions", "POST", {});
      await visit(page, `/#/c/${s.body.id}`);
      await page.locator("[data-composer]").waitFor({ timeout: 20000 });
      await page.locator("[data-composer]").fill(t.ui.say);
      await page.keyboard.press("Enter");
      await page.locator("[data-ui-config-card]").waitFor({ timeout: 30000 });
      await c.sleep(800);
      await page.mouse.move(0, 0);
      await c.shot(page, "ui-config-card", { scroll: "[data-approval]" });
      await page.locator("[data-approval]").last().getByRole("button", { name: new RegExp("^" + c.tr("拒绝")) }).first().click();
      await sessionIdle(c.call, s.body.id);
    });

  // ---- 通知：同事把三个应用分享到工作空间（上面应用准备时发出的真实通知）+ 打开铃铛
  if (c.want("notifications") && apps)
    await c.step("notifications", async () => {
      await visit(page, "/#/");
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      await page.locator("button:has(svg.lucide-bell)").first().click({ timeout: 10000 });
      const pop = page.locator("[data-slot=popover-content]");
      await pop.getByRole("list").first().waitFor({ timeout: 15000 });
      await c.sleep(800);
      await c.shot(page, "notifications");
      await page.keyboard.press("Escape");
    });
}
