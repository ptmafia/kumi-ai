import test, { mock, after } from "node:test";
import assert from "node:assert/strict";
import { promises as fsp } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow } from "./helpers/db.ts";

await setupTestDb("sessions");
after(async () => { await teardownTestDb(); });

const { dataDir } = await import("../server/store");
const { openSessionStore, sessionIndexPath, deleteSessionStorage, upsertSessionRow } =
  await import("../server/engine/sessions");
const { createLocalFileSystem } = await import("../server/engine/filesystem");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";

// 跟 tests/engine-models.test.ts 一致的写法：单一共享工作空间，注册进 workspaces 表
// 只是为了满足 sessions.workspaceId 的外键约束。
const workspaceId = "ws_engine_sessions_fixture";
await seedWorkspace({ workspaceId: workspaceId, name: "Studio Sessions Fixture", member: false });
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

// Fix 1（路径注入）用到的第二个真实工作空间：用来验证恶意 sessionId/workspaceId
// 无法把文件写进这个目录。
const workspaceIdA = "ws_engine_sessions_a";
await seedWorkspace({ workspaceId: workspaceIdA, name: "Studio Sessions Fixture A", member: false });

test("sessionIndexPath 按 workspaceId/sessionId.jsonl 拼路径", () => {
  assert.equal(
    sessionIndexPath("ws_x", "session_y"),
    "ws_x/session_y.jsonl",
  );
});

test("会话正文落在按工作空间隔离的 jsonl 路径下", async () => {
  const s = await openSessionStore(ctx, "session_abc");
  assert.ok(s, "应返回 Core 的 Session 实例");
  const row = (await findRow("sessions", { id: "session_abc" })) as any;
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
  const otherWorkspaceId = "ws_engine_sessions_other";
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

// ---- Fix 1: sessionId / workspaceId 路径注入 ----

test("sessionIndexPath 拒绝非法 sessionId（空、'..'、'.'、含分隔符、以 . 开头）", () => {
  const badSessionIds = ["", "..", ".", "a/b", "a\\b", ".hidden", "../escaped_file"];
  for (const bad of badSessionIds) {
    assert.throws(
      () => sessionIndexPath("ws_ok", bad),
      `sessionId=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
});

test("sessionIndexPath 拒绝非法 workspaceId（空、'..'、'.'、含分隔符、以 . 开头）", () => {
  const badWorkspaceIds = ["", "..", ".", "a/b", "a\\b", ".hidden", "../ws_a"];
  for (const bad of badWorkspaceIds) {
    assert.throws(
      () => sessionIndexPath(bad, "session_ok"),
      `workspaceId=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
});

test("恶意 sessionId 无法借 '../' 逃逸进入另一个工作空间目录", async () => {
  // 复现审查者报告的场景：sessionId 里带 '../<其它 workspaceId>/<新 id>'，
  // 字符串拼接后会落进 ws_engine_sessions_a 目录，且因为目标文件原本不存在，
  // 身份校验(header.cwd)不会救场。
  const maliciousSessionId = `../${workspaceIdA}/escaped_into_a`;
  await assert.rejects(() => openSessionStore(ctx, maliciousSessionId));

  const rootFs = createLocalFileSystem(join(dataDir, "sessions"));
  const escapedExists = await rootFs.exists(
    `${workspaceIdA}/escaped_into_a.jsonl`,
    BACKGROUND_CONTEXT,
  );
  assert.ok(escapedExists.ok, "检查文件是否存在不应失败");
  assert.equal(
    escapedExists.value,
    false,
    "恶意 sessionId 不应能在另一个工作空间目录下创建出文件",
  );
});

test("恶意 workspaceId 无法借 '../' 逃逸进入另一个工作空间目录", async () => {
  // 构造成跟 sessionId 那个用例同样的"净位移落在别的工作空间目录里"模式：
  // "<真实workspaceId>/../ws_engine_sessions_a" 拼上 sessionId 后 normalize 会
  // 抵消掉前一段，残余部分不带开头的 '../'，所以不会被 filesystem.ts 已有的
  // "净剩 ../ 才拒绝"边界检查碰巧挡住——专门验证 sessions.ts 自身对 workspaceId
  // 的校验有没有生效，而不是靠外键或 filesystem.ts 的巧合防护。
  // 直接注册一个 id 本身就带 '../' 的 workspace 行，绕开 sessions.workspaceId 的
  // 外键约束。
  const maliciousWorkspaceId = `${workspaceId}/../${workspaceIdA}`;
  await seedWorkspace({ workspaceId: maliciousWorkspaceId, name: "Malicious Workspace", member: false });
  const maliciousCtx: Context = {
    workspaceId: maliciousWorkspaceId,
    userId: "u_fixture",
    role: "owner",
  };
  await assert.rejects(() =>
    openSessionStore(maliciousCtx, "escaped_via_workspace_id"),
  );

  const rootFs = createLocalFileSystem(join(dataDir, "sessions"));
  const escapedExists = await rootFs.exists(
    `${workspaceIdA}/escaped_via_workspace_id.jsonl`,
    BACKGROUND_CONTEXT,
  );
  assert.ok(escapedExists.ok, "检查文件是否存在不应失败");
  assert.equal(
    escapedExists.value,
    false,
    "恶意 workspaceId 不应能在另一个工作空间目录下创建出文件",
  );
});

// ---- Fix 3: 会话缓存无失效钩子，close() 后应能重新 open ----

test("会话 close() 后再次 openSessionStore 应返回一个可用的新实例，而不是缓存住的死实例", async () => {
  const sid = "session_close_then_reopen";
  const a = await openSessionStore(ctx, sid);
  await a.close(BACKGROUND_CONTEXT);

  const b = await openSessionStore(ctx, sid);
  assert.notEqual(b, a, "close 之后重开必须拿到一个新的 Session 实例");

  // 副作用验证：新实例必须真的可用，而不仅仅是"看起来不是同一个对象"——
  // 用一次真实的写操作（建分支）证明它没有立刻抛 "Session is closed"。
  const branch = await b.createBranch("main", null, BACKGROUND_CONTEXT);
  assert.ok(branch, "重开后的实例应能正常创建分支");
});

// ---- Fix 4: 初始 header 写入应是 tmp + rename 原子发布，不是直接 writeFile ----

test("header 写入经由 renameFile 原子发布：rename 失败时不得在目标路径留下任何文件", async () => {
  // 用 node:test 的 mock 劫持 node:fs 的 promises.rename——filesystem.ts 的
  // renameFile() 就是调用这同一个单例对象的 rename 方法（import { promises as
  // fsp } from "node:fs" 在整个进程里是同一份引用），所以这里能强制让"重命名
  // 发布"这一步失败，而不影响普通的 writeFile。
  //
  // 如果实现仍是直接 writeFile（未修复前），这个 mock 完全不会被触发：写入会
  // 直接成功，openSessionStore 不会拒绝，目标文件会被创建——测试就会在两处
  // 断言上都失败，而不是因为编译/运行错误。
  const sid = "session_atomic_header_write";
  const path = sessionIndexPath(workspaceId, sid);

  const renameMock = mock.method(fsp, "rename", async () => {
    const err = new Error("模拟 rename 失败") as NodeJS.ErrnoException;
    err.code = "EXDEV";
    throw err;
  });
  try {
    await assert.rejects(
      () => openSessionStore(ctx, sid),
      "rename 失败时 openSessionStore 必须拒绝，不能吞掉错误",
    );
  } finally {
    renameMock.mock.restore();
  }

  const rootFs = createLocalFileSystem(join(dataDir, "sessions"));
  const exists = await rootFs.exists(path, BACKGROUND_CONTEXT);
  assert.ok(exists.ok, "检查文件是否存在不应失败");
  assert.equal(
    exists.value,
    false,
    "rename 失败时目标路径不应该出现一个（哪怕是部分写入的）文件——" +
      "这正是 tmp+rename 相对直接 writeFile 的原子性保证",
  );
});

/**
 * 迁移引入的缺陷：删会话没有删正文。
 *
 * 迁移前，对话正文在 `messages` 表里，`sessionId REFERENCES sessions(id) ON DELETE
 * CASCADE`——删掉 sessions 行，消息由 SQLite 连带删除，没人需要写一行代码。迁移后
 * 正文改存 `data/sessions/<ws>/<sid>.jsonl`，级联随之失效，而没有任何一处补上文件
 * 删除（修复前 `grep -rn "unlink\|rmSync" server/` 只命中 skills.ts 与 index.ts 的
 * 锁文件）。结果是用户在界面上删掉会话，完整对话记录永久留在磁盘上——这是隐私
 * 问题，不只是占空间。发现时本机已有 3 个孤儿 jsonl（sessions 表无对应行）。
 *
 * 一并清 openSessions 缓存：那是 `Promise<Session>` 的登记表，不清的话文件删了、
 * 缓存里还攥着一个指向已删文件的 Session，后续任何一次写入都会把文件重新变出来。
 */
test("deleteSessionStorage 删除正文文件并清掉缓存", async () => {
  const sid = "session_delete_storage";
  const path = sessionIndexPath(workspaceId, sid);
  const rootFs = createLocalFileSystem(join(dataDir, "sessions"));

  const opened = await openSessionStore(ctx, sid);
  assert.ok(opened, "前置：会话应能打开");
  const before = await rootFs.exists(path, BACKGROUND_CONTEXT);
  assert.ok(before.ok, "检查文件是否存在不应失败");
  assert.equal(before.value, true, "前置：正文文件应已存在");

  await deleteSessionStorage(ctx, sid);

  const after = await rootFs.exists(path, BACKGROUND_CONTEXT);
  assert.ok(after.ok, "检查文件是否存在不应失败");
  assert.equal(after.value, false, "删除后正文文件必须消失");

  // 缓存若没清，这次 open 会拿到旧的 Session 实例（指向已删文件）而不是重建一个。
  const reopened = await openSessionStore(ctx, sid);
  assert.notEqual(
    reopened,
    opened,
    "缓存必须已失效——重新打开应得到新实例，而不是攥着已删文件的旧实例",
  );
  await deleteSessionStorage(ctx, sid);
});

test("deleteSessionStorage 对不存在的会话是安全的空操作", async () => {
  // 删除路径必须容忍"文件本就不在"：会话建好但从未跑过任何一次运行时，
  // storagePath 还是 NULL、jsonl 也还没被创建出来，删会话不该因此报错。
  await deleteSessionStorage(ctx, "session_never_existed_at_all");
});

// final review batch 2, Minor 2：openSessionStore 在同一进程内按 key 去重，但会话行的
// "查不到就插"本身是 check-then-act。pg/mysql 的默认隔离级别不串行：两个并发调用都
// 查不到行，后插的一方撞主键报错。这里直接并发调用 upsertSessionRow 覆盖这条路径。
test("并发 upsertSessionRow 同一个新会话：都成功，只落一行", async () => {
  for (let round = 0; round < 5; round++) {
    const sid = `session_concurrent_${round}`;
    const path = sessionIndexPath(workspaceId, sid);
    const results = await Promise.all([1, 2, 3].map(() => upsertSessionRow(workspaceId, sid, path)));
    // 恰好一个调用真正插入（返回 undefined），其余看到已存在的行
    assert.equal(results.filter((r) => r === undefined).length, 1, `第 ${round} 轮：${JSON.stringify(results)}`);
    const row = await findRow("sessions", { id: sid });
    assert.equal(row?.storagePath, path);
  }
});

test("upsertSessionRow：同一 id 已属于别的工作空间时仍然报错，不被当成并发重试吞掉", async () => {
  const sid = "session_owned_by_a";
  await upsertSessionRow(workspaceIdA, sid, sessionIndexPath(workspaceIdA, sid));
  await assert.rejects(() => upsertSessionRow(workspaceId, sid, sessionIndexPath(workspaceId, sid)));
});
