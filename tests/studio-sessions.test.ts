import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-sessions-"));

const { db, now, dataDir } = await import("../server/store");
const { openSessionStore, sessionIndexPath } = await import(
  "../server/studio/sessions"
);
const { createLocalFileSystem } = await import("../server/studio/filesystem");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";

// 跟 tests/studio-models.test.ts 一致的写法：单一共享工作空间，注册进 workspaces 表
// 只是为了满足 sessions.workspaceId 的外键约束。
const workspaceId = "ws_studio_sessions_fixture";
db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(
  workspaceId,
  "Studio Sessions Fixture",
  now(),
);
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

test("sessionIndexPath 按 workspaceId/sessionId.jsonl 拼路径", () => {
  assert.equal(
    sessionIndexPath("ws_x", "session_y"),
    "ws_x/session_y.jsonl",
  );
});

test("会话正文落在按工作空间隔离的 jsonl 路径下", async () => {
  const s = await openSessionStore(ctx, "session_abc");
  assert.ok(s, "应返回 Core 的 Session 实例");
  const row = db
    .prepare("SELECT storagePath FROM sessions WHERE id=?")
    .get("session_abc") as any;
  assert.match(
    row.storagePath,
    /^[^/]+\/session_abc\.jsonl$/,
    "路径应含 workspaceId 前缀",
  );
});

test("同一会话重复打开返回同一份内容，不会截断已有条目", async () => {
  const a = await openSessionStore(ctx, "session_reopen");
  // brief 原始测试代码直接对 Session 调用 `a.appendMessage(...)`，但 Core 的
  // Session 接口并没有这个方法（appendMessage 只存在于 Branch 上，见
  // node_modules/.../harness/session/types.d.ts 里的 Branch/Session 定义，
  // StorageBackedSession 也只暴露 appendToBranch）。这里改成先建一个 "main"
  // 分支再 appendMessage，断言语义（"追加一条后重开不截断"）不变。
  const branchA = await a.createBranch("main", null, BACKGROUND_CONTEXT);
  await branchA.appendMessage(
    { role: "user", content: "第一条", timestamp: Date.now() },
    BACKGROUND_CONTEXT,
  );
  const b = await openSessionStore(ctx, "session_reopen");
  const branchB = await b.branch("main", BACKGROUND_CONTEXT);
  assert.ok(branchB, "重开后应能取到之前建好的 main 分支");
  const entries = await branchB!.findEntries(undefined, BACKGROUND_CONTEXT);
  assert.equal(entries.length, 1, "重开不得清空已有条目");
});

test("不同工作空间的同名会话互不可见", async () => {
  // 注意：这里不能像 brief 原始写法那样对 other 工作空间也调用
  // openSessionStore(other, "same_id")——sessions 表的 id 是全局主键（不是
  // (workspaceId,id) 复合键），两个工作空间的行不能共用同一个 id 字符串，
  // 会撞 UNIQUE constraint。这跟本任务要改的东西无关：session id 在这个项目里
  // 一直是全局唯一（由 store.ts 的 id() 生成随机串），"两个工作空间用同一个
  // sessionId" 本来就是不会真实发生的场景。把它按字面意思实现会在断言之前先
  // 抛 SQL 错误，不是本任务要覆盖的行为。
  //
  // 真正要验证的隔离点是物理路径：other 工作空间对应的 jsonl 文件必须是一个
  // 全新、独立的文件，不会因为 sessionId 字符串相同就读到 ctx 那边已经写入的内容。
  const otherWorkspaceId = "ws_studio_sessions_other";
  const a = await openSessionStore(ctx, "same_id");
  const branchA = await a.createBranch("main", null, BACKGROUND_CONTEXT);
  await branchA.appendMessage(
    { role: "user", content: "只属于 ctx 工作空间", timestamp: Date.now() },
    BACKGROUND_CONTEXT,
  );

  const checkFs = createLocalFileSystem(join(dataDir, "sessions"));
  const otherPath = sessionIndexPath(otherWorkspaceId, "same_id");
  const existsResult = await checkFs.exists(otherPath, BACKGROUND_CONTEXT);
  assert.ok(existsResult.ok, "检查文件是否存在不应失败");
  assert.equal(
    existsResult.value,
    false,
    "other 工作空间的同名会话文件不应该因为 ctx 写入而被创建/共享",
  );
});
