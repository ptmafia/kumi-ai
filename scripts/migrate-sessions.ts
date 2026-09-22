// 存量会话迁移脚本：把旧 `messages` 表里的会话线性消息链，迁移成新运行时
// （AgentHarness）读取的 JSONL 会话文件（data/sessions/<workspaceId>/<sessionId>.jsonl）。
//
// ---- 设计约束：不自己拼 JSONL 行 ----
//
// 与 server/studio/sessions.ts 的做法一致（见该文件头注释）：分支/条目/提交格式
// 全部交给 Core 处理，这里只调用 Core 公开的写入 API（Session.branch()/
// createBranch()、Branch.appendMessage()）。唯一手写的是"打开/新建这个会话文件"
// 这一步，且这一步本身也是照抄 server/studio/sessions.ts 的 openSessionStore()——
// 直接复用它，而不是自己再实现一遍"写 header 行"的逻辑，避免同一件事在两个地方
// 各自维护、后续 Core 升级格式版本时其中一处忘了跟着改。
//
// 消息内容的来源是 `messages.data` 列（写入时序列化的完整 AgentMessage JSON），
// 不是 `messages.role`/`messages.content` 两列拼出来的——那两列是运行时为了
// SQL 查询方便而摘出来的"摘要"（content 是从结构化 content 数组里挑出来的纯文本，
// 会丢失 assistant 消息的 tool_call/thinking 块、toolResult 消息的 toolCallId/
// toolName/isError 等字段）。只有 data 列是保真的完整消息，appendMessage() 需要
// 一个完整、类型正确的 AgentMessage，用 role+content 现拼一个假的会破坏消息形状。
//
// ---- 线性消息链天然是合法的树 ----
//
// messages 表按 (sessionId, createdAt, rowid) 排序就是一条线性对话链，每条的
// parent 就是前一条。Branch.appendMessage() 内部（Core 的 appendToBranch()）
// 本来就是"把新条目的 parentId 设成当前分支 tip，再把 tip 移到新条目"，按顺序
// 依次 appendMessage 天然重建出这条链，不需要我们自己算 parentId。
//
// ---- 幂等 ----
//
// 每个会话独立判断：JSONL 里 "main" 分支上已有的 message 条目数 >= messages
// 表里这个会话的行数，就认为已经迁移完，整体跳过。如果只有一部分（0 < 已有数
// < 表行数），只追加缺的那一段——但追加前会校验已有条目的 role 是否与 messages
// 表对应位置逐条一致，不一致就直接报错拒绝，而不是悄悄在错位的地方续写（这种
// 半吊子状态理论上不该出现在"迁移脚本是这批会话唯一写入方"的场景下，但迁移
// 不可逆，宁可报错人工核查，不可静默写坏数据）。
//
// ---- 不删除任何东西 ----
//
// 本脚本只 INSERT（通过 Core 写 JSONL）、只读 messages 表，从不 DELETE/UPDATE/
// DROP messages 表的任何行——迁移之后 messages 表仍然是唯一的权威历史副本。
//
// ---- 运行前置条件 ----
//
// 本脚本假定：迁移目标会话此前从未被 harness 运行时打开过（sessions.storagePath
// 为空）。如果在把 STUDIO_RUNTIME 切到 "harness" 之后、且某个旧会话已经被用户
// 在新运行时下继续对话过，再对它跑这个脚本，"已有条目数"里混的是新运行时自己
// 产生的消息，不是这个脚本迁移进去的——上面提到的 role 逐条校验会在这种情况下
// 大概率报错拦下来，但更稳妥的做法是只在切换运行时之前、对着确定还没被 harness
// 碰过的旧会话跑这个脚本。
//
// ---- 已知但本脚本范围之外的问题（见 task-16-report.md）----
//
// server/api.ts 的 `GET /sessions/:id` 在 `s.storagePath` 非空时会把
// legacyMessages（查 messages 表）和 jsonlMessages（读 JSONL）拼在一起返回。
// 这个合并逻辑假设两边的消息互不重叠（典型场景：会话在运行时切换前后各产生一段
// 历史）。本脚本执行后，被迁移的会话会同时出现在两边、内容重复——这不是本脚本
// 能在自己的文件范围内修的（改动面在 server/api.ts，超出 Task 16 的文件列表），
// 已经在报告里作为阻塞性发现单独说明，需要在对真实数据执行迁移前由人决定怎么处理。

import { copyFileSync } from "node:fs";
import { join } from "node:path";
import {
  BACKGROUND_CONTEXT,
  type Context as ChordContext,
  type Entry,
} from "@earendil-works/pi-agent-core";
import { db, dataDir, now, type Context } from "../server/store";
import { openSessionStore, sessionIndexPath } from "../server/studio/sessions";
import { createLocalFileSystem } from "../server/studio/filesystem";

const MAIN_BRANCH = "main";

/** 只用来做 dry-run 阶段"这个会话是否已经有 JSONL 文件"的只读探测——不打开
 * Session（openSessionStore 会有 DB/文件副作用，dry-run 不能碰），只检查文件
 * 是否存在。复用 FileSystem 抽象而不是 node:fs，跟 server/studio/sessions.ts
 * 用的是同一个 root（data/sessions/），行为与真实运行时一致。 */
const planFileSystem = createLocalFileSystem(join(dataDir, "sessions"));

interface MessageRow {
  id: string;
  role: string;
  content: string;
  data: string;
  createdAt: number;
}

export interface SessionPlanItem {
  workspaceId: string;
  sessionId: string;
  messageCount: number;
  jsonlExists: boolean;
}

export interface MigrationSessionResult {
  workspaceId: string;
  sessionId: string;
  legacyCount: number;
  existingCount: number;
  migratedCount: number;
  skipped: boolean;
}

export interface MigrationReport {
  dryRun: boolean;
  plan: SessionPlanItem[];
  backupPath?: string;
  results?: MigrationSessionResult[];
}

function messageRowsFor(workspaceId: string, sessionId: string): MessageRow[] {
  return db
    .prepare(
      "SELECT id,role,content,data,createdAt FROM messages WHERE workspaceId=? AND sessionId=? ORDER BY createdAt,rowid",
    )
    .all(workspaceId, sessionId) as unknown as MessageRow[];
}

async function buildPlan(): Promise<SessionPlanItem[]> {
  const rows = db
    .prepare(
      "SELECT sessionId,workspaceId,COUNT(*) as messageCount FROM messages GROUP BY sessionId,workspaceId ORDER BY sessionId",
    )
    .all() as { sessionId: string; workspaceId: string; messageCount: number }[];
  const plan: SessionPlanItem[] = [];
  for (const row of rows) {
    const path = sessionIndexPath(row.workspaceId, row.sessionId);
    const existsResult = await planFileSystem.exists(
      path,
      BACKGROUND_CONTEXT as ChordContext,
    );
    plan.push({
      workspaceId: row.workspaceId,
      sessionId: row.sessionId,
      messageCount: row.messageCount,
      jsonlExists: existsResult.ok ? existsResult.value : false,
    });
  }
  return plan;
}

function printPlan(plan: SessionPlanItem[]): void {
  const totalMessages = plan.reduce((sum, p) => sum + p.messageCount, 0);
  console.log(
    `[migrate-sessions] DRY RUN：共 ${plan.length} 个会话、${totalMessages} 条历史消息在 messages 表中`,
  );
  for (const p of plan) {
    console.log(
      `  - ${p.workspaceId}/${p.sessionId}: ${p.messageCount} 条消息` +
        (p.jsonlExists
          ? "（JSONL 已存在，执行时会校验后只追加缺的部分，或整体跳过）"
          : "（尚无 JSONL，执行时会新建）"),
    );
  }
  console.log(
    "[migrate-sessions] 以上是计划，未做任何修改。加 --yes 才会真正执行（会先备份数据库）。",
  );
}

/** 执行前备份：WAL 模式下直接 cp 可能漏掉还没合并进主文件的数据，所以先
 * checkpoint 再复制。studio.sqlite 本身不是会话正文——用 node:fs 直接复制是
 * 任务约束里明确允许的例外，不违反"业务层不得直接用 node:fs"的规则。 */
function backupDatabase(): string {
  db.exec("PRAGMA wal_checkpoint(FULL);");
  const dbPath = join(dataDir, "studio.sqlite");
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const backupPath = join(dataDir, `studio.sqlite.bak-${stamp}`);
  copyFileSync(dbPath, backupPath);
  return backupPath;
}

function isMessageEntry(
  entry: Entry,
): entry is Extract<Entry, { type: "message" }> {
  return entry.type === "message";
}

async function migrateSession(
  ctx: Context,
  item: SessionPlanItem,
): Promise<MigrationSessionResult> {
  const rows = messageRowsFor(item.workspaceId, item.sessionId);
  const session = await openSessionStore(ctx, item.sessionId);
  let branch = await session.branch(MAIN_BRANCH, BACKGROUND_CONTEXT as ChordContext);
  if (!branch) {
    branch = await session.createBranch(
      MAIN_BRANCH,
      null,
      BACKGROUND_CONTEXT as ChordContext,
    );
  }
  const existingEntries = (
    await session.findEntries(
      { type: "message", order: "asc" },
      BACKGROUND_CONTEXT as ChordContext,
    )
  ).filter(isMessageEntry);

  // 幂等判断的安全网：已有条目跟 messages 表对应位置的 role 必须逐条一致，
  // 不一致就拒绝继续（可能是别的写入者碰过这个会话，见文件头"运行前置条件"）。
  const overlap = Math.min(existingEntries.length, rows.length);
  for (let i = 0; i < overlap; i++) {
    const existingRole = (existingEntries[i].message as { role?: string })
      ?.role;
    if (existingRole !== rows[i].role) {
      throw new Error(
        `会话 ${item.workspaceId}/${item.sessionId} 的 JSONL 第 ${i} 条消息 role` +
          `（${existingRole}）与 messages 表第 ${i} 条（${rows[i].role}）不一致，` +
          "拒绝继续迁移这个会话，请人工核查后再处理（可能已被其它写入者写过）。",
      );
    }
  }

  if (existingEntries.length >= rows.length) {
    return {
      workspaceId: item.workspaceId,
      sessionId: item.sessionId,
      legacyCount: rows.length,
      existingCount: existingEntries.length,
      migratedCount: 0,
      skipped: true,
    };
  }

  for (let i = existingEntries.length; i < rows.length; i++) {
    const message = JSON.parse(rows[i].data);
    await branch.appendMessage(message, BACKGROUND_CONTEXT as ChordContext);
  }

  return {
    workspaceId: item.workspaceId,
    sessionId: item.sessionId,
    legacyCount: rows.length,
    existingCount: existingEntries.length,
    migratedCount: rows.length - existingEntries.length,
    skipped: false,
  };
}

export interface MigrateOptions {
  yes?: boolean;
}

/** 迁移入口。默认 dry-run（不加 { yes: true } 只打印计划，零副作用）；
 * { yes: true } 才真正执行：先备份，再逐会话迁移（幂等、不删除任何东西）。 */
export async function migrate(
  options: MigrateOptions = {},
): Promise<MigrationReport> {
  const plan = await buildPlan();
  if (!options.yes) {
    printPlan(plan);
    return { dryRun: true, plan };
  }

  const backupPath = backupDatabase();
  console.log(`[migrate-sessions] 已备份数据库到 ${backupPath}`);

  const results: MigrationSessionResult[] = [];
  for (const item of plan) {
    const ctx: Context = {
      workspaceId: item.workspaceId,
      userId: "migration-script",
      role: "owner",
    };
    const result = await migrateSession(ctx, item);
    results.push(result);
    console.log(
      result.skipped
        ? `[migrate-sessions] ${item.workspaceId}/${item.sessionId}: 跳过（JSONL 已有 ${result.existingCount} 条，>= messages 表 ${result.legacyCount} 条）`
        : `[migrate-sessions] ${item.workspaceId}/${item.sessionId}: 迁移了 ${result.migratedCount} 条（此前已有 ${result.existingCount} 条）`,
    );
  }

  return { dryRun: false, plan, backupPath, results };
}

function parseArgs(argv: string[]): MigrateOptions {
  return { yes: argv.includes("--yes") };
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === `file://${process.argv[1]}`;

if (isMainModule) {
  migrate(parseArgs(process.argv.slice(2)))
    .then(() => {
      process.exitCode = 0;
    })
    .catch((error) => {
      console.error("[migrate-sessions] 迁移失败：", error);
      process.exitCode = 1;
    });
}
