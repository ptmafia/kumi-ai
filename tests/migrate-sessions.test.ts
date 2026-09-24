import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-migrate-"));

const { now, id, dataDir } = await import("../server/store");
const { legacyDb: db } = await import("./helpers/db.ts");
// store 不再在 import 时建连接（ORM 迁移 Task 6-8），先 initDb 再碰任何表
await (await import("../server/db/data-source.ts")).initDb();
const { openSessionStore } = await import("../server/studio/sessions");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
const migrateModule = await import("../scripts/migrate-sessions");
const { migrate } = migrateModule;
import type { Context } from "../server/store";
import type { Entry } from "@earendil-works/pi-agent-core";

// 与其它 tests/studio-*.test.ts 一致：一个共享工作空间，满足 sessions.workspaceId
// 的外键约束。
const workspaceId = "ws_migrate_fixture";
(await db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(
  workspaceId,
  "Migrate Sessions Fixture",
  now(),
));
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

async function insertSessionRow(sessionId: string, name: string) {
  (await db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
  ).run(sessionId, workspaceId, "agent_fixture", name, now(), now()));
}

/** 按 role 造一条形状合法的 AgentMessage（跟 server/runtime.ts 实际写库时的
 * message 形状保持一致：role="user" 是 UserMessage，"assistant" 是
 * AssistantMessage，"toolResult" 是 ToolResultMessage）。 */
function agentMessageFor(role: "user" | "assistant" | "toolResult", text: string, ts: number) {
  if (role === "user") {
    return { role, content: text, timestamp: ts };
  }
  if (role === "assistant") {
    return {
      role,
      content: [{ type: "text", text }],
      api: "messages",
      provider: "demo",
      model: "demo-model",
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: ts,
    };
  }
  return {
    role,
    toolCallId: `call_${ts}`,
    toolName: "demo_tool",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: ts,
  };
}

function messageText(m: any): string {
  return typeof m.content === "string"
    ? m.content
    : (m.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}

/** 造一个有 N 条历史消息的会话：user/assistant 交替，第三条起插一条 toolResult，
 * 跟真实数据里 role 有 user/assistant/toolResult 三种取值的情况对齐。 */
async function seedSession(sessionId: string, roles: ("user" | "assistant" | "toolResult")[]) {
  await insertSessionRow(sessionId, sessionId);
  const runId = id("run");
  const base = now();
  for (const [i, role] of roles.entries()) {
    const ts = base + i;
    const text = `${role}-content-${sessionId}-${i}`;
    const m = agentMessageFor(role, text, ts);
    (await db.prepare(
      "INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      id("msg"),
      workspaceId,
      sessionId,
      runId,
      role,
      messageText(m),
      JSON.stringify(m),
      ts,
    ));
  }
}

/** 用新运行时真正的读取路径（Session.findEntries）把一个会话的 message 条目
 * 读回来——跟 server/api.ts 的 jsonlMessages() 调用方式一致，不是我们自己拼
 * 出来的假读法。 */
async function readJsonlEntries(sessionId: string) {
  const session = await openSessionStore(ctx, sessionId);
  const entries = await session.findEntries(
    { type: "message", order: "asc" },
    BACKGROUND_CONTEXT as any,
  );
  return (entries as Entry[])
    .filter((e): e is Extract<Entry, { type: "message" }> => e.type === "message")
    .map((e) => ({
      role: (e.message as any).role as string,
      content: messageText(e.message),
    }));
}

/** dry-run 零副作用校验：对 dataDir 下所有文件内容做哈希快照，加上 sessions/
 * messages 两张表的全量内容（按主键排序），覆盖"文件没变"和"数据库没变"两层。 */
async function snapshotDataDir() {
  const files: Record<string, string> = {};
  async function walk(dir: string) {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        // studio.sqlite* 本身在下面单独用 SQL 快照覆盖（WAL 模式下的原始字节会
        // 因为 checkpoint 等无害操作而变化，不适合直接哈希文件内容）。
        if (relative(dataDir, full).startsWith("studio.sqlite")) continue;
        const content = await fsp.readFile(full);
        files[relative(dataDir, full)] = createHash("sha256")
          .update(content)
          .digest("hex");
      }
    }
  }
  await walk(dataDir);
  const sessionsRows = (await db
    .prepare("SELECT * FROM sessions ORDER BY id")
    .all());
  const messagesRows = (await db
    .prepare("SELECT * FROM messages ORDER BY id")
    .all());
  return { files, sessionsRows, messagesRows };
}

test("迁移后 JSONL 内容与 messages 表逐条一致（条数、role、content）", async () => {
  const SID = "session_migrate_parity";
  await seedSession(SID, ["user", "assistant", "toolResult", "assistant"]);

  const report = await migrate({ yes: true });
  assert.equal(report.dryRun, false);

  const rows = (await db
    .prepare("SELECT * FROM messages WHERE sessionId=? ORDER BY createdAt,rowid")
    .all(SID)) as any[];
  const entries = await readJsonlEntries(SID);
  assert.equal(entries.length, rows.length, "条数必须一致");
  for (let i = 0; i < rows.length; i++) {
    assert.equal(entries[i].role, rows[i].role, `第 ${i} 条 role 必须一致`);
    assert.equal(entries[i].content, rows[i].content, `第 ${i} 条 content 必须一致`);
  }
});

test("role 取值逐条保持一致（user/assistant/toolResult 都不能错位或被归一化）", async () => {
  const SID = "session_migrate_role_pin";
  await seedSession(SID, ["user", "assistant", "toolResult", "assistant", "user"]);

  await migrate({ yes: true });

  const rows = (await db
    .prepare("SELECT role FROM messages WHERE sessionId=? ORDER BY createdAt,rowid")
    .all(SID)) as any[];
  const entries = await readJsonlEntries(SID);
  assert.deepEqual(
    entries.map((e) => e.role),
    rows.map((r) => r.role),
    "role 序列必须逐条相等，且必须原样保留 user/assistant/toolResult 三种取值",
  );
  // 显式钉住这三种取值真的都出现过，不是巧合地只测了 user/assistant。
  assert.ok(rows.some((r) => r.role === "toolResult"));
  assert.ok(rows.some((r) => r.role === "user"));
  assert.ok(rows.some((r) => r.role === "assistant"));
});

test("迁移是幂等的：重复执行不产生重复条目", async () => {
  const SID = "session_migrate_idempotent";
  await seedSession(SID, ["user", "assistant", "toolResult"]);

  await migrate({ yes: true });
  const first = (await readJsonlEntries(SID)).length;
  await migrate({ yes: true });
  const second = (await readJsonlEntries(SID)).length;
  assert.equal(second, first, "重复执行不应追加重复条目");
  assert.equal(first, 3, "第一次迁移应写入全部 3 条");
});

test("dry-run 不修改任何东西（文件与数据库快照前后必须完全一致）", async () => {
  const SID = "session_migrate_dry_run";
  await seedSession(SID, ["user", "assistant"]);

  const before = await snapshotDataDir();
  const report = await migrate({ yes: false });
  const after = await snapshotDataDir();

  assert.equal(report.dryRun, true);
  assert.deepEqual(after, before, "dry-run 必须零副作用");
});

test("迁移不会删除或修改 messages 表里的任何一行", async () => {
  const SID = "session_migrate_preserve";
  await seedSession(SID, ["user", "assistant", "toolResult"]);
  const before = (await db
    .prepare("SELECT * FROM messages WHERE sessionId=? ORDER BY id")
    .all(SID));

  await migrate({ yes: true });

  const after = (await db
    .prepare("SELECT * FROM messages WHERE sessionId=? ORDER BY id")
    .all(SID));
  assert.deepEqual(after, before, "messages 表的行必须原样保留");
});

test("迁移成功后会在 sessions.migratedAt 写入标记（server/api.ts 靠它判断只读 JSONL）", async () => {
  const SID = "session_migrate_marker";
  await seedSession(SID, ["user", "assistant"]);

  const before = (
    (await db.prepare("SELECT migratedAt FROM sessions WHERE id=? AND workspaceId=?").get(SID, workspaceId)) as any
  ).migratedAt;
  assert.equal(before, null, "迁移前 migratedAt 应为空");

  await migrate({ yes: true });

  const after = (
    (await db.prepare("SELECT migratedAt FROM sessions WHERE id=? AND workspaceId=?").get(SID, workspaceId)) as any
  ).migratedAt;
  assert.equal(typeof after, "number", `迁移后 migratedAt 应写入一个时间戳数字，实际：${JSON.stringify(after)}`);
  assert.ok(after > 0, "migratedAt 应是一个正的时间戳");
});

test("幂等判断以 migratedAt 标记为准，不是条目数启发式——标记已存在时即使 JSONL 条目数少于 messages 表也不会被补齐", async () => {
  const SID = "session_migrate_marker_priority";
  await seedSession(SID, ["user", "assistant", "toolResult"]);

  // 靶向构造一种理论上不该出现、但要验证标记优先级的状态：只手写 1 条 JSONL
  // 条目（远少于 messages 表的 3 条），却直接打上 migratedAt 标记（模拟"标记
  // 与实际条目数不同步"的边缘情况）。如果脚本仍然按旧的"条目数 >= 表行数"
  // 启发式判断幂等，会认为没迁移完、继续追加剩下 2 条；新逻辑应该完全信任标记，
  // 直接跳过、不碰这个会话。
  const session = await openSessionStore(ctx, SID);
  let branch = await session.branch("main", BACKGROUND_CONTEXT as any);
  if (!branch)
    branch = await session.createBranch("main", null, BACKGROUND_CONTEXT as any);
  const firstRow = (await db
    .prepare(
      "SELECT data FROM messages WHERE sessionId=? ORDER BY createdAt,rowid LIMIT 1",
    )
    .get(SID)) as any;
  await branch.appendMessage(JSON.parse(firstRow.data), BACKGROUND_CONTEXT as any);
  (await db.prepare(
    "UPDATE sessions SET migratedAt=? WHERE id=? AND workspaceId=?",
  ).run(now(), SID, workspaceId));

  const entriesBefore = await readJsonlEntries(SID);
  assert.equal(entriesBefore.length, 1, "构造状态：JSONL 只有 1 条，明显少于 messages 表的 3 条");

  const report = await migrate({ yes: true });
  const result = report.results!.find(
    (r) => r.sessionId === SID && r.workspaceId === workspaceId,
  );
  assert.ok(result, "报告里应包含这个会话的结果");
  assert.equal(result!.skipped, true, "migratedAt 已标记的会话应被跳过，不管条目数是否对得上");
  assert.equal(result!.migratedCount, 0, "不应尝试补齐缺的条目");

  const entriesAfter = await readJsonlEntries(SID);
  assert.equal(
    entriesAfter.length,
    1,
    "JSONL 条目数不应发生任何变化——标记优先于条目数比较，脚本完全不应该再碰这个会话",
  );
});

test("执行时会先做一次带时间戳的数据库备份，dry-run 不会", async () => {
  const SID = "session_migrate_backup";
  await seedSession(SID, ["user"]);

  const dryReport = await migrate({ yes: false });
  assert.equal(dryReport.backupPath, undefined);

  const realReport = await migrate({ yes: true });
  assert.ok(realReport.backupPath, "执行时应返回备份文件路径");
  const stat = await fsp.stat(realReport.backupPath!);
  assert.ok(stat.size > 0, "备份文件应该是真实数据库文件的拷贝，不能是空文件");
});
