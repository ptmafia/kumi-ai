// 帮助站截图 · W8 开发者指南与配方（help/PLAN-v2.md §7）：外部 AI 客户端连 Kumi MCP 的 OAuth 同意页、外部写操作在 Kumi 里的确认页、API Key 页。
// 由 help/scripts/screenshots.mjs 载入，每种语言调一次 run(c)。外部客户端是本地模拟的：动态注册 + PKCE 授权（tests/helpers/mcp.ts 的做法），
// 回跳地址只是个本地占位地址（不会真的打开）。
import { authorizeAndToken, pkce, rawModern, registerClient } from "../tests/helpers/mcp.ts";

export const NAMES = ["oauth-consent", "mcp-confirm-page", "api-keys"];

const CLIENT = "Claude";
const REDIRECT = "http://127.0.0.1:9999/callback";
const TEXT = {
  zh: { auto: { title: "每周一投放复盘", instruction: "取上周一到周日 Meta 的花费与 ROAS（平台口径），对比前一周，写结论和依据，重点看银灰跑鞋" }, keys: ["数据仓库同步", "周报脚本"] },
  en: { auto: { title: "Monday ad review", instruction: "Pull last Monday–Sunday Meta spend and ROAS (platform-reported), compare with the week before, and write the takeaways with evidence — focus on the Silver Grey Runner" }, keys: ["Data warehouse sync", "Weekly report script"] },
  ja: { auto: { title: "毎週月曜の広告レビュー", instruction: "先週月曜〜日曜の Meta の広告費と ROAS（媒体報告値）を前週と比べ、結論と根拠をまとめる。シルバーグレー ランナーを重点的に" }, keys: ["データウェアハウス連携", "週次レポートスクリプト"] },
};

export async function run(c) {
  const t = TEXT[c.lang];

  // ---- OAuth 同意页：外部客户端（动态注册）发起授权 → 浏览器打开授权地址 → Kumi 的「连接外部应用」同意页
  if (c.want("oauth-consent"))
    await c.step("oauth-consent", async () => {
      const reg = await registerClient(c.base, { client_name: CLIENT, redirect_uris: [REDIRECT] });
      if (reg.status !== 201 && reg.status !== 200) throw new Error("注册客户端失败：" + JSON.stringify(reg.json));
      const u = new URL(c.base + "/oauth/authorize");
      u.search = new URLSearchParams({ response_type: "code", client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256", state: "help", scope: "kumi:read kumi:run kumi:write", resource: c.base + "/mcp" }).toString();
      const page = await c.ctx.newPage();
      try {
        await page.goto(u.toString());
        await page.waitForURL(/\/oauth\/consent/, { timeout: 20000 });
        await page.locator("#consent-workspace").waitFor({ timeout: 20000 });
        // 工作空间选成这一语言的演示工作空间
        const picked = await page.locator("#consent-workspace").textContent();
        if (!picked?.includes(c.demo.workspace)) {
          await page.locator("#consent-workspace").click();
          await page.getByRole("option", { name: new RegExp(c.demo.workspace) }).first().click();
        }
        await page.mouse.move(0, 0);
        await c.shot(page, "oauth-consent", { settle: 800 });
      } finally {
        await page.close();
      }
    });

  // ---- 外部写操作的确认页：外部客户端（已授权）调 kumi_create_automation → 只生成确认 → 用户在 Kumi 里打开确认链接
  if (c.want("mcp-confirm-page"))
    await c.step("mcp-confirm-page", async () => {
      const reg = await registerClient(c.base, { client_name: CLIENT, redirect_uris: [REDIRECT] });
      const tok = await authorizeAndToken(c.base, c.cookie, { workspaceId: c.ws, clientId: reg.json.client_id, redirectUri: REDIRECT });
      const r = await rawModern(c.base, tok.access_token, "tools/call", { name: "kumi_create_automation", arguments: { ...t.auto, schedule: { freq: "weekly", days: [1], time: "09:00" } } }, { clientName: CLIENT, headers: { "accept-language": c.demo.tag } });
      const url = r.json?.result?.structuredContent?.confirmUrl;
      if (!url) throw new Error("没有拿到确认链接：" + r.text.slice(0, 600));
      const page = await c.ctx.newPage();
      try {
        await page.goto(url);
        await page.getByRole("button", { name: c.tr("允许") }).first().waitFor({ timeout: 20000 });
        await page.mouse.move(0, 0);
        await c.shot(page, "mcp-confirm-page", { settle: 800 });
      } finally {
        await page.close();
      }
    });

  // ---- API Key：建两个示例 Key 后的列表
  if (c.want("api-keys"))
    await c.step("api-keys", async () => {
      const list = await c.call("/api-keys");
      const have = new Set((Array.isArray(list.body) ? list.body : list.body?.records ?? list.body?.keys ?? []).map((k) => k.name));
      for (const [i, name] of t.keys.entries()) {
        if (have.has(name)) continue;
        const r = await c.call("/api-keys", "POST", { name, expiresInDays: i === 0 ? 90 : null });
        if (r.status !== 201) throw new Error("建 API Key 失败：" + r.text.slice(0, 300));
      }
      await c.page.goto(c.base + "/#/settings/api-keys");
      await c.page.reload();
      await c.page.getByText(t.keys[0]).first().waitFor({ timeout: 20000 });
      await c.shot(c.page, "api-keys", { settle: 800 });
    });
}
