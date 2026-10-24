// 站内搜索实测：用构建好的 dist/（Starlight 自带的 Pagefind 索引），在真浏览器里按中文、日文、英文各跑一组真实问法，
// 看期望的文章有没有排进前 3。输出每条的前 3 个结果与命中情况，最后给命中率。
// 用法：先 npm run build；再 node scripts/search-test.mjs（需要仓库根目录装好的 playwright-core，浏览器同截图脚本）。
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const DIST = resolve(fileURLToPath(new URL("../dist", import.meta.url)));
if (!existsSync(join(DIST, "pagefind"))) throw new Error("dist/pagefind 不存在：先 npm run build");
const CHROME =
  process.env.CHROME_PATH || join(homedir(), "Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell");

/** 每条：问法 → 可以接受的文章（slug，不带语言前缀），前 3 个里有任意一个就算命中 */
const CASES = {
  zh: [
    ["怎么连接 Meta 广告", ["data/meta"]],
    ["Shopify 的 Client ID 填在哪", ["data/shopify"]],
    ["Ptengine 授权了查不到数", ["data/ptengine"]],
    ["邀请同事", ["team/invite-roles", "start/first-answer"]],
    ["邀请链接过期了", ["team/invite-roles", "start/invited"]],
    ["查看者为什么不能提问", ["start/invited"]],
    ["ROAS 口径", ["ontology/define-metric", "ask/ask-data"]],
    ["平台口径和自有口径的区别", ["ask/ask-data", "ontology/define-metric"]],
    ["确认卡怎么撤回", ["ask/confirm-cards"]],
    ["暂停广告活动", ["data/meta", "ask/confirm-cards"]],
    ["自动规则", ["today/rules"]],
    ["每周一把复盘发给我", ["today/rules"]],
    ["今天一直是空的", ["today/today"]],
    ["本体是什么", ["ontology/what-is-ontology"]],
    ["回收站恢复", ["ask/library"]],
    ["做一个看板", ["apps/apps"]],
    ["技能环境变量", ["dev/skill-quickstart", "dev/skill-reference"]],
    ["Claude Code 接入 Kumi", ["dev/mcp-connect"]],
    ["积分用完了", ["account/plans-credits", "dev/errors-limits"]],
    ["错误码 429", ["dev/errors-limits"]],
  ],
  ja: [
    ["Meta 広告 接続", ["data/meta"]],
    ["Shopify Client ID どこ", ["data/shopify"]],
    ["Ptengine データが取れない", ["data/ptengine"]],
    ["メンバーを招待", ["team/invite-roles", "start/first-answer"]],
    ["招待リンク 期限切れ", ["team/invite-roles", "start/invited"]],
    ["閲覧者 質問できない", ["start/invited"]],
    ["ROAS 定義", ["ontology/define-metric", "ask/ask-data"]],
    ["媒体報告値 自社計測値", ["ask/ask-data", "ontology/define-metric"]],
    ["確認カード 取り消し", ["ask/confirm-cards"]],
    ["キャンペーン 停止", ["data/meta", "ask/confirm-cards"]],
    ["自動ルール", ["today/rules"]],
    ["毎週 振り返り 送る", ["today/rules"]],
    ["今日 空", ["today/today"]],
    ["オントロジーとは", ["ontology/what-is-ontology"]],
    ["ゴミ箱 復元", ["ask/library"]],
    ["ダッシュボード 作る", ["apps/apps"]],
    ["環境変数", ["dev/skill-quickstart", "dev/skill-reference"]],
    ["Claude Code 接続", ["dev/mcp-connect"]],
    ["クレジット 使い切った", ["account/plans-credits", "dev/errors-limits"]],
    ["エラーコード 429", ["dev/errors-limits"]],
  ],
  en: [
    ["connect meta ads", ["data/meta"]],
    ["shopify client id", ["data/shopify"]],
    ["invite link expired", ["team/invite-roles", "start/invited"]],
    ["platform-reported vs first-party", ["ask/ask-data", "ontology/define-metric"]],
    ["undo confirmation", ["ask/confirm-cards"]],
    ["automated rule", ["today/rules"]],
    ["environment variables skill", ["dev/skill-quickstart", "dev/skill-reference"]],
    ["claude code mcp", ["dev/mcp-connect"]],
    ["credits ran out", ["account/plans-credits", "dev/errors-limits"]],
    ["error 429", ["dev/errors-limits"]],
  ],
};

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".webp": "image/webp" };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  const f = join(DIST, p);
  if (!f.startsWith(DIST) || !existsSync(f) || !statSync(f).isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" });
  createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const summary = [];
try {
  const page = await browser.newPage();
  for (const [lang, cases] of Object.entries(CASES)) {
    await page.goto(`${base}/${lang}/`);
    let hits = 0;
    console.log(`\n## ${lang}`);
    for (const [q, want] of cases) {
      const top = await page.evaluate(async (q) => {
        const pf = await import("/pagefind/pagefind.js");
        const r = await pf.search(q);
        const data = await Promise.all(r.results.slice(0, 3).map((x) => x.data()));
        return data.map((d) => d.url);
      }, q);
      const slugs = top.map((u) => u.replace(/^\/(zh|en|ja)\//, "").replace(/\/$/, ""));
      const ok = slugs.some((s) => want.includes(s));
      if (ok) hits++;
      console.log(`${ok ? "✔" : "✖"} 「${q}」 → ${slugs.join(" | ") || "（无结果）"}`);
    }
    summary.push(`${lang}: ${hits}/${cases.length}`);
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`\n前 3 命中率：${summary.join("，")}`);
