/**
 * 回归：OAuth 凭证轮换不得推动资源的 updatedAt。
 *
 * updatedAt 在本项目里表示"这份资源的配置被人改过"，工具层拿它做运行中的权限
 * 复核：注册工具时快照一次，每次调用前比对，不一致就中断本次运行
 * （server/engine/tools.ts 第三层检查，server/runtime.ts 同处）。
 *
 * 曾经的问题：server/oauth.ts 的 writeAuth 把 secret 和 updatedAt 一起写，而
 * saveTokens 会在 access token 到期时被 MCP SDK 自动调用。结果每次静默续期都被
 * 复核判定成"用户改了配置"——长会话跑到 token 到期就必然报
 * 「MCP 权限或配置已变更，请重新发起任务」，新开会话重新快照才恢复，然后到期
 * 再犯。用户侧的现象就是"MCP 用一段时间就坏，重开会话就好"。
 *
 * 注意与 engine-tools.test.ts 里那条「执行前权限复核：MCP 资源在注册之后被编辑过
 * （updatedAt 漂移）时拒绝」的分工：那条测的是**真的改了配置**要中断，行为正确、
 * 保持不变；这里测的是**凭证轮换**不算配置变更。两者必须同时成立。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("oauth-refresh");
after(async () => { await teardownTestDb(); });

const { id, now, encrypt } = await import("../server/store");
const { StudioOAuthProvider } = await import("../server/oauth");

/** 直接落一条 mcp 资源，避开上层的鉴权与校验——这里只关心 updatedAt 的行为 */
async function seedMcpResource() {
  const wsId = id("ws");
  const rid = id("mcp");
  const at = now() - 60_000; // 明显早于"现在"，这样被推动时一定看得出来
  await seedWorkspace({ workspaceId: wsId, name: "oauth-refresh-fixture", createdAt: at, member: false });
  // 资产模型：主表 assets（updatedAt）+ 明细 asset_mcps（config、加密的 OAuth 凭证）
  const loc = "mcpd_" + rid;
  await insertRow("asset_mcps", { id: loc, config: JSON.stringify({ url: "https://example.com/mcp", enabledTools: ["echo"], auth: "oauth" }), secret: encrypt(JSON.stringify({})) });
  await insertRow("assets", {
    id: rid, workspaceId: wsId, kind: "mcp", locatorId: loc, parentId: null, name: "fixture mcp", description: "", ownerId: "system",
    visibility: "view", summary: "{}", size: 0, hasSecret: true, version: 0, createdBy: "system", updatedBy: "system", createdAt: at, updatedAt: at, deletedAt: null,
  });
  return { wsId, rid, at };
}

const readRow = async (rid: string) => {
  const a = (await findRow("assets", { id: rid })) as { updatedAt: number; locatorId: string };
  const d = (await findRow("asset_mcps", { id: a.locatorId })) as { secret: string };
  return { secret: d.secret, updatedAt: Number(a.updatedAt) };
};

const providerFor = (wsId: string, rid: string) =>
  new StudioOAuthProvider(
    { workspaceId: wsId, userId: "usr_fixture", role: "owner" } as never,
    rid,
    "http://127.0.0.1:3008",
  );

test("saveTokens（access token 自动续期）不推动 updatedAt", async () => {
  const { wsId, rid, at } = await seedMcpResource();
  const before = await readRow(rid);
  assert.equal(before.updatedAt, at, "前提：初始 updatedAt 就是种下的值");

  await providerFor(wsId, rid).saveTokens({
    access_token: "at-1",
    token_type: "Bearer",
    refresh_token: "rt-1",
  } as never);

  const after = await readRow(rid);
  assert.equal(
    after.updatedAt,
    at,
    "续期不是配置变更，updatedAt 必须保持不变，否则运行中的 MCP 复核会误判成配置已变更",
  );
  assert.notEqual(after.secret, before.secret, "前提：凭证本身确实写进去了");
});

test("连续多次续期都不推动 updatedAt", async () => {
  const { wsId, rid, at } = await seedMcpResource();
  const provider = providerFor(wsId, rid);
  for (let i = 0; i < 3; i++)
    await provider.saveTokens({
      access_token: "at-" + i,
      token_type: "Bearer",
    } as never);
  assert.equal((await readRow(rid)).updatedAt, at);
});

test("saveClientInformation 与 saveCodeVerifier 同样不推动 updatedAt", async () => {
  const { wsId, rid, at } = await seedMcpResource();
  const provider = providerFor(wsId, rid);

  await provider.saveClientInformation({
    client_id: "cid-1",
    redirect_uris: ["http://127.0.0.1:3008/api/mcp/oauth/callback"],
  } as never);
  assert.equal((await readRow(rid)).updatedAt, at, "动态注册写入不应算作配置变更");

  await provider.saveCodeVerifier("verifier-1");
  assert.equal((await readRow(rid)).updatedAt, at, "PKCE verifier 写入不应算作配置变更");
});

test("续期后凭证可以正常读回（没有为了不动 updatedAt 而写坏 secret）", async () => {
  const { wsId, rid } = await seedMcpResource();
  const provider = providerFor(wsId, rid);
  await provider.saveTokens({
    access_token: "at-roundtrip",
    token_type: "Bearer",
  } as never);
  assert.equal(((await provider.tokens()) as { access_token: string }).access_token, "at-roundtrip");
});

test("并发写入不同凭证字段互不覆盖（patchAuth 读-改-写不丢字段）", async () => {
  // final review batch 2, Minor 1：patchAuth 是"读出整份 JSON → 合并一个字段 →
  // 整份写回"。sqlite 下 tx() 持进程锁串行；pg/mysql 的默认隔离级别不串行，两个
  // 事务都先读到旧值，后提交的一方把先提交一方写的字段覆盖掉（丢失更新）。
  // 多轮放大竞态窗口：每轮三个字段同时写，最终三个字段都必须在。
  for (let round = 0; round < 8; round++) {
    const { wsId, rid } = await seedMcpResource();
    const p1 = providerFor(wsId, rid);
    const p2 = providerFor(wsId, rid);
    const p3 = providerFor(wsId, rid);
    await Promise.all([
      p1.saveTokens({ access_token: "at-c" + round, token_type: "Bearer" } as never),
      p2.saveClientInformation({ client_id: "cid-c" + round, redirect_uris: ["http://x/cb"] } as never),
      p3.saveCodeVerifier("verifier-c" + round),
    ]);
    const p = providerFor(wsId, rid);
    assert.equal(((await p.tokens()) as { access_token: string } | undefined)?.access_token, "at-c" + round, `第 ${round} 轮 tokens 丢失`);
    assert.equal(((await p.clientInformation()) as { client_id: string } | undefined)?.client_id, "cid-c" + round, `第 ${round} 轮 clientInformation 丢失`);
    assert.equal(await p.codeVerifier().catch(() => undefined), "verifier-c" + round, `第 ${round} 轮 codeVerifier 丢失`);
  }
});

test("真正改配置仍然会推动 updatedAt（对照组，确保没把复核机制整个废掉）", async () => {
  const { wsId, rid, at } = await seedMcpResource();
  const { updateResource } = await import("../server/store");
  (await updateResource(
    { workspaceId: wsId, userId: "usr_fixture", role: "owner" } as never,
    rid,
    "fixture mcp",
    { url: "https://changed.example.com/mcp", enabledTools: ["echo"] },
  ));
  assert.ok(
    (await readRow(rid)).updatedAt > at,
    "改 data 属于真正的配置变更，必须推动 updatedAt，运行中的复核要靠它中断",
  );
});

/**
 * 静态门禁：整个 server/ 里只有 store.ts 的 updateResource 允许推动
 * resources.updatedAt。
 *
 * 上面几条测的是 OAuth 这一条路径。但这个 bug 的本质是"某处写了 updatedAt，
 * 导致运行中的复核误判"，将来任何人在别的地方（连接状态回写、工具列表刷新、
 * 健康检查……）再写一次 updatedAt，上面的测试都不会红，线上现象却会复发。
 *
 * 复核判据分布在四个消费点（server/runtime.ts 两处、server/engine/tools.ts
 * 两处），在消费点逐个打补丁要改四处还会让逻辑变复杂；守住写入源头只要一条
 * 规则。所以这里直接扫源码：谁想推动 updatedAt，必须先来改这条白名单，并在
 * 改的时候想清楚"这算不算用户改了配置"。
 */
test("只有 updateResource 允许推动 resources.updatedAt（静态门禁）", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");

  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return name === "node_modules" ? [] : walk(p);
      return p.endsWith(".ts") ? [p] : [];
    });

  const root = new URL("../server/", import.meta.url).pathname;
  const offenders: string[] = [];

  // 整段匹配而不是逐行：SQL 完全可以跨行写（模板字符串里尤其常见），逐行扫
  // 会把 `UPDATE resources SET` 和下一行的 `updatedAt=?` 看成两件事而漏掉。
  // 这个漏洞是实测出来的——先用跨行写法把 bug 重新引入，门禁照样绿。
  const stmt = /UPDATE\s+resources\s+SET[\s\S]{0,240}?(?:WHERE|`|")/gi;

  for (const file of walk(root)) {
    const src = readFileSync(file, "utf8");
    const rel = file.slice(root.length);
    for (const m of src.matchAll(stmt)) {
      if (!/updatedAt/i.test(m[0])) continue;
      // 唯一合法的写入点：updateResource 更新 name/data 时一并推动 updatedAt。
      // 那才是"用户改了配置"，运行中的复核就该靠它中断。
      const allowed =
        rel === "store.ts" &&
        /name=\?\s*,\s*data=\?\s*,\s*updatedAt=\?/.test(m[0]);
      if (allowed) continue;
      const line = src.slice(0, m.index).split("\n").length;
      offenders.push(
        `server/${rel}:${line}  ${m[0].replace(/\s+/g, " ").trim()}`,
      );
    }
  }

  assert.deepEqual(
    offenders,
    [],
    "这些地方推动了 resources.updatedAt，会被运行中的 MCP/工具复核误判成" +
      "「配置已变更」而中断任务。凭证轮换、状态回写这类系统自身的写入不应" +
      "改动 updatedAt（参考 server/oauth.ts 的 writeAuth 与 store.ts 只写" +
      "secret 的那条语句）：\n" +
      offenders.join("\n"),
  );
});
