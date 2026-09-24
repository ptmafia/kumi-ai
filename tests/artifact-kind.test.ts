/**
 * 资产（artifact）作为一种 resource kind 的落库与校验。
 *
 * 这一层单独先行：artifact 的渲染与保存交互还在设计中，但"资产是 Resource 的
 * 一种 kind"是需求直接给定的，与后续怎么渲染无关。先把类型这层加上并提交，是
 * 为了避开与 harness 迁移在 server/api.ts 上的合并冲突窗口。
 *
 * 这里只测数据层：schema 校验、落库读回、外键约束、与既有 kind 不串味。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-artifact-"));

const { id, now, addResource, resource, validateResource, resources } = await import("../server/store");
const { legacyDb: db } = await import("./helpers/db.ts");
// store 不再在 import 时建连接（ORM 迁移 Task 6-8），先 initDb 再碰任何表
await (await import("../server/db/data-source.ts")).initDb();

async function seedWorkspace() {
  const wsId = id("ws");
  (await db.prepare(
    "INSERT INTO workspaces(id,name,createdAt,settings,secret) VALUES(?,?,?,?,?)",
  ).run(wsId, "artifact-fixture", now(), "{}", null));
  return { workspaceId: wsId, userId: "usr_fixture", role: "owner" } as never;
}

const html = "<!doctype html><title>t</title><p>hello</p>";

test("artifact 能通过校验并落库，读回内容一致", async () => {
  const ctx = await seedWorkspace();
  const data = (await validateResource(ctx, "artifact", {
    format: "html",
    content: html,
    description: "一张测试页面",
  }));
  const res = await addResource(ctx, "artifact", "测试资产", data);
  const back = await resource(ctx, res.id, "artifact");
  assert.equal(back.kind, "artifact");
  assert.equal(back.name, "测试资产");
  assert.equal(back.data.content, html);
  assert.equal(back.data.format, "html");
});

test("agentId / sessionId 缺省为空字符串，不是 undefined", async () => {
  const ctx = await seedWorkspace();
  const data = (await validateResource(ctx, "artifact", {
    format: "html",
    content: html,
  }));
  assert.equal(data.agentId, "");
  assert.equal(data.sessionId, "");
  assert.equal(data.description, "");
});

test("空内容被拒", async () => {
  const ctx = await seedWorkspace();
  await assert.rejects(async () =>
    (await validateResource(ctx, "artifact", { format: "html", content: "" })),
  );
});

test("超过 1MB 的内容被拒（resources.data 随 bootstrap 全量下发）", async () => {
  const ctx = await seedWorkspace();
  await assert.rejects(async () =>
    (await validateResource(ctx, "artifact", {
      format: "html",
      content: "x".repeat(1_000_001),
    })),
  );
});

test("目前只接受 html，其它 format 被拒", async () => {
  const ctx = await seedWorkspace();
  await assert.rejects(async () =>
    (await validateResource(ctx, "artifact", { format: "svg", content: "<svg/>" })),
  );
});

test("填了不存在的 agentId 会被拒（避免资产指向已删除的 Agent）", async () => {
  const ctx = await seedWorkspace();
  await assert.rejects(async () =>
    (await validateResource(ctx, "artifact", {
      format: "html",
      content: html,
      agentId: "agent_does_not_exist",
    })),
  );
});

test("sessionId 不校验存在性：会话可归档或删除，资产不该因此失效", async () => {
  const ctx = await seedWorkspace();
  const data = (await validateResource(ctx, "artifact", {
    format: "html",
    content: html,
    sessionId: "session_long_gone",
  }));
  assert.equal(data.sessionId, "session_long_gone");
});

test("artifact 与既有 kind 互不串味：按 kind 列举只拿到自己的", async () => {
  const ctx = await seedWorkspace();
  (await addResource(
    ctx,
    "artifact",
    "资产甲",
    (await validateResource(ctx, "artifact", { format: "html", content: html })),
  ));
  (await addResource(
    ctx,
    "memory",
    "记忆甲",
    (await validateResource(ctx, "memory", {
      content: "一条记忆",
      scope: "workspace",
    })),
  ));
  const artifacts = await resources(ctx, "artifact");
  const memories = await resources(ctx, "memory");
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].name, "资产甲");
  assert.equal(memories.length, 1);
  assert.equal(memories[0].name, "记忆甲");
});
