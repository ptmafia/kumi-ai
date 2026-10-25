// 设置 → 已连接的外部应用（MCP 服务端设计 §4.7）：所有角色都有；我的连接、所有者的团队连接与两个开关、怎么连接、断开的确认文案。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { ConnectedAppsView, connectSteps, disconnectConfirm, grantScopesText, CONNECT_CLIENTS } = await import("../src/features/settings/ConnectedApps.tsx");
const { visibleSettingsTabs, SETTINGS_LABEL } = await import("../src/features/settings/nav.ts");
const { parseHash, toHash } = await import("../src/app/routes.ts");

const grant = (o: Record<string, unknown> = {}) => ({
  id: "grant_1",
  clientName: "Claude Code",
  clientId: "c1",
  workspaceId: "w1",
  workspaceName: "增长团队",
  userId: "u1",
  userName: "Nathan",
  scopes: ["kumi:read", "kumi:write"],
  createdAt: Date.now() - 3 * 86400_000,
  lastUsedAt: Date.now() - 5 * 60_000,
  expiresAt: Date.now() + 100 * 86400_000,
  ...o,
});
const noop = () => {};
const render = (p: Record<string, unknown>) =>
  renderToStaticMarkup(h(ConnectedAppsView, { owner: false, currentWorkspaceId: "w1", mcpUrl: "https://kumi.example.com/mcp", client: "claude-code", onClient: noop, saving: null, onRetry: noop, onDisconnect: noop, onToggle: noop, ...p } as any));

test("页签：放在 API Key 后面，所有角色都看得到；路由互逆", () => {
  assert.equal(SETTINGS_LABEL["connected-apps"], "已连接的外部应用");
  const owner = visibleSettingsTabs("owner");
  assert.equal(owner.indexOf("connected-apps"), owner.indexOf("api-keys") + 1);
  for (const role of ["editor", "member", "viewer"] as const) assert.ok(visibleSettingsTabs(role).includes("connected-apps"), role);
  assert.deepEqual(parseHash("#/settings/connected-apps"), { name: "settings", tab: "connected-apps" });
  assert.equal(toHash({ name: "settings", tab: "connected-apps" }), "#/settings/connected-apps");
});

test("加载中、出错（就地重试）", () => {
  assert.match(render({ load: { status: "loading" } }), /正在加载已连接的外部应用/);
  const err = render({ load: { status: "error", message: "网络连接失败" } });
  assert.match(err, /已连接的外部应用加载失败：网络连接失败/);
  assert.match(err, />重试</);
});

test("空状态：引导到「怎么连接」；MCP 地址可复制，Claude Code 的命令带上地址", () => {
  const html = render({ load: { status: "ready", data: { mine: [], team: null, settings: { enabled: true, inlineConfirm: true } } } });
  assert.match(html, /还没有连接外部应用/);
  assert.match(html, />查看连接方法</);
  assert.match(html, /id="how-to-connect"/);
  assert.match(html, /data-mcp-url="true">https:\/\/kumi\.example\.com\/mcp</);
  assert.match(html, /claude mcp add --transport http kumi https:\/\/kumi\.example\.com\/mcp/);
  assert.match(html, /\/mcp，选 kumi 完成登录/);
  // 不是所有者：没有团队连接与开关
  assert.doesNotMatch(html, /团队成员的连接/);
  assert.doesNotMatch(html, /允许外部 AI 客户端连接/);
});

test("我的连接：客户端名、工作空间、权限短名、授权日期、最近使用、断开", () => {
  const html = render({ load: { status: "ready", data: { mine: [grant(), grant({ id: "grant_2", clientName: "Cursor", lastUsedAt: null, scopes: ["kumi:read"] })], team: null, settings: { enabled: true, inlineConfirm: true } } } });
  assert.match(html, /Claude Code/);
  assert.match(html, /增长团队 · 只读、提交写操作/);
  assert.match(html, /授权/);
  assert.match(html, /最近使用 5 ?分钟前/);
  assert.match(html, /还没用过/);
  assert.match(html, /aria-label="断开「Cursor」"/);
  assert.equal(grantScopesText(["kumi:write", "kumi:read", "kumi:run"]), "只读、交给 Kumi 做事、提交写操作");
});

test("所有者：团队成员的连接（多成员名）与两个开关；外部连接关掉时连接标「已暂停」、直接确认的开关不可用", () => {
  const data = { mine: [grant()], team: [grant({ id: "grant_t", userId: "u2", userName: "张伟", clientName: "ChatGPT" })], settings: { enabled: true, inlineConfirm: true } };
  const html = render({ owner: true, load: { status: "ready", data } });
  assert.match(html, /团队成员的连接/);
  assert.match(html, /张伟 · 增长团队/);
  assert.match(html, /允许外部 AI 客户端连接/);
  assert.match(html, /关闭后，这个工作空间里所有成员的外部连接立即失效；重新打开后恢复/);
  assert.match(html, /在外部客户端里直接确认/);
  assert.match(html, /高风险的始终要到 Kumi 里确认/);
  const off = render({ owner: true, load: { status: "ready", data: { ...data, settings: { enabled: false, inlineConfirm: true } } } });
  assert.match(off, /已暂停/);
  assert.match(off, /aria-label="在外部客户端里直接确认"[^>]*disabled=""|disabled=""[^>]*aria-label="在外部客户端里直接确认"/);
  const noTeam = render({ owner: true, load: { status: "ready", data: { ...data, team: [] } } });
  assert.match(noTeam, /其他成员还没有连接外部应用/);
});

test("断开的确认：说清撤回不了、之后要重新授权；断开成员的写对方名字", () => {
  const mine = disconnectConfirm(grant() as any, true);
  assert.equal(mine.title, "断开「Claude Code」？");
  assert.match(mine.description, /撤回不了：要再用，需要在 Claude Code 里重新授权/);
  const other = disconnectConfirm(grant({ userName: "张伟" }) as any, false);
  assert.equal(other.title, "断开 张伟 的「Claude Code」？");
  assert.match(other.description, /对方要再用，需要重新授权/);
});

test("怎么连接：每个客户端都有步骤，命令与配置里带上 MCP 地址；不露服务端实现细节", () => {
  const url = "https://kumi.example.com/mcp";
  for (const c of CONNECT_CLIENTS) {
    const steps = connectSteps(c, url);
    assert.ok(steps.length >= 2, c);
    assert.ok(steps.some((s) => s.text.includes("允许")), `${c} 要说明在授权页上允许`);
  }
  assert.equal(connectSteps("codex", url)[0].code, `codex mcp add kumi --url ${url}`);
  assert.equal(connectSteps("codex", url)[1].code, "codex mcp login kumi");
  assert.match(connectSteps("cursor", url)[0].code!, /"url": "https:\/\/kumi\.example\.com\/mcp"/);
  assert.match(connectSteps("vscode", url)[0].code!, /"type": "http"/);
  // ChatGPT 现行入口（2026-10）：先在「应用与连接器 → 高级设置」打开开发者模式，再「创建」（设计 2026-10-25-m G12）
  const gpt = connectSteps("chatgpt", url).map((s) => s.text);
  assert.match(gpt[0], /开发者模式/);
  assert.match(gpt[0], /应用与连接器/);
  assert.match(gpt[1], /创建/);
  assert.match(gpt[1], /OAuth/);
  const html = render({ load: { status: "ready", data: { mine: [], team: null, settings: { enabled: true, inlineConfirm: true } } }, client: "chatgpt" });
  assert.match(html, /aria-pressed="true"[^>]*>ChatGPT</);
  assert.doesNotMatch(html, /Cloudflare|KUMI_PUBLIC_URL|OAuth 2\.1/);
});

test("设计复核 I11：怎么连接先列网页端（Claude、ChatGPT），终端命令放后面；代码在窄屏换行、不被裁掉", () => {
  assert.deepEqual([...CONNECT_CLIENTS], ["claude", "chatgpt", "cursor", "vscode", "claude-code", "codex"]);
  const html = render({ load: { status: "ready", data: { mine: [], team: null, settings: { enabled: true, inlineConfirm: true } } }, client: "claude-code" });
  assert.match(html, /<pre[^>]*whitespace-pre-wrap[^>]*>claude mcp add/);
  assert.doesNotMatch(html, /<pre[^>]*whitespace-pre /);
});
