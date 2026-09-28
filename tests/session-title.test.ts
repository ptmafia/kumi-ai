import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-session-title-"));
const { db, now, addResource } = await import("../server/store");
const { sanitizeTitle, applyTitle, maybeGenerateTitle } = await import("../server/studio/session-title");
const { defaultAgent } = await import("../shared/types");
import type { Context } from "../server/store";

const workspaceId = "ws_session_title";
db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(workspaceId, "Title Fixture", now());
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

const liveAgent = addResource(ctx, "agent", "真实助手", { ...defaultAgent, providerId: "provider_fake" });
const demoAgent = addResource(ctx, "agent", "演示助手", { ...defaultAgent, providerId: "demo" });

let seq = 0;
function newSession(agentId: string, name: string) {
  const id = `session_title_${++seq}`;
  db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,archived,createdAt,updatedAt) VALUES(?,?,?,?,0,?,?)",
  ).run(id, workspaceId, agentId, name, now(), now());
  return id;
}
const nameOf = (id: string) => (db.prepare("SELECT name FROM sessions WHERE id=?").get(id) as { name: string }).name;

test("sanitizeTitle：去掉前缀、引号、句末标点，只取第一行，截到 16 字", () => {
  assert.equal(sanitizeTitle("标题：落地页转化诊断。"), "落地页转化诊断");
  assert.equal(sanitizeTitle("「Q3 投放复盘」\n第二行"), "Q3 投放复盘");
  assert.equal(sanitizeTitle('"周报"'), "周报");
  assert.equal(sanitizeTitle("一二三四五六七八九十一二三四五六七八"), "一二三四五六七八九十一二三四五六");
  assert.equal(sanitizeTitle("   "), null);
  assert.equal(sanitizeTitle(""), null);
});

test("applyTitle 只在名字仍是临时名时写入", () => {
  const id = newSession(liveAgent.id, "临时名");
  assert.equal(applyTitle(ctx, id, "临时名", "新标题"), true);
  assert.equal(nameOf(id), "新标题");
  assert.equal(applyTitle(ctx, id, "临时名", "再改"), false);
  assert.equal(nameOf(id), "新标题");
});

test("maybeGenerateTitle：真实模型 Agent 生成的标题会写回", async () => {
  const id = newSession(liveAgent.id, "帮我诊断一下这周落地页的转化漏斗");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "帮我诊断一下这周落地页的转化漏斗", "帮我诊断一下这周落地页的转化漏斗", {
    complete: async () => "落地页转化漏斗诊断",
  });
  assert.equal(nameOf(id), "落地页转化漏斗诊断");
});

test("maybeGenerateTitle：用户已经改过名就不覆盖", async () => {
  const id = newSession(liveAgent.id, "用户自己起的名字");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "输入", "输入", { complete: async () => "模型标题" });
  assert.equal(nameOf(id), "用户自己起的名字");
});

test("maybeGenerateTitle：模型失败时保持原名，也不抛错", async () => {
  const id = newSession(liveAgent.id, "原名");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "输入", "原名", {
    complete: async () => {
      throw new Error("429");
    },
  });
  assert.equal(nameOf(id), "原名");
});

test("maybeGenerateTitle：演示模式不调用模型", async () => {
  const id = newSession(demoAgent.id, "原名");
  let called = false;
  await maybeGenerateTitle(ctx, id, demoAgent.id, "输入", "原名", {
    complete: async () => {
      called = true;
      return "不该出现";
    },
  });
  assert.equal(called, false);
  assert.equal(nameOf(id), "原名");
});
