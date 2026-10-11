/**
 * 本体 P1 迁移（1758000040000-OntologyP1，计划 docs/superpowers/plans/2026-10-11-ontology-p1.md §A.9）：三方言。
 * 7 张新表建好；when / check / key 这些保留字列能读写；关键唯一索引生效；可重复执行；
 * actions 加 detached（默认 0）、expiresAt，memberships 加 ruleMail（默认 1），旧行加列后取到默认值；down → up 往返。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("ontology-p1-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo, isUniqueViolation } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { OntologyP11758000040000, ONTOLOGY_P1_TABLES } = await import("../server/db/migrations/1758000040000-OntologyP1.ts");
const ws = "ws_onto_p1";
await seedWorkspace({ workspaceId: ws, userId: "u_p1", name: "Onto P1" });
const t0 = 1_760_000_000_000;
// actions.runId 有外键：先建会话与运行
await insertRow("sessions", { id: "s_p1", workspaceId: ws, agentId: "a", name: "s", createdAt: t0, updatedAt: t0 });
await insertRow("runs", { id: "run_p1", workspaceId: ws, sessionId: "s_p1", status: "completed", mode: "live", snapshot: "{}", createdAt: t0 });

const TABLES = ["scheduled_jobs", "onto_owners", "onto_rules", "onto_rule_states", "onto_rule_runs", "onto_gaps", "onto_aliases"];

const withRunner = async <T>(fn: (q: import("typeorm").QueryRunner) => Promise<T>): Promise<T> => {
  const q = getDataSource().createQueryRunner();
  try {
    return await fn(q);
  } finally {
    await q.release();
  }
};
const hasColumn = (t: string, c: string) =>
  withRunner(async (q) =>
    q.connection.options.type === "better-sqlite3"
      ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c)
      : q.hasColumn(t, c),
  );
const rejectsUnique = async (p: Promise<unknown>, label: string) => {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `${label}：应当撞唯一索引`);
  assert.ok(isUniqueViolation(err), `${label}：应当被识别为唯一冲突，实际 ${String((err as any)?.message)}`);
};

test("7 张新表都建好了，与导出的表清单一致", async () => {
  assert.deepEqual([...ONTOLOGY_P1_TABLES].sort(), [...TABLES].sort());
  await withRunner(async (q) => {
    for (const t of TABLES) assert.ok(await q.hasTable(t), `缺表 ${t}`);
  });
  for (const [t, c] of [["actions", "detached"], ["actions", "expiresAt"], ["memberships", "ruleMail"]]) assert.ok(await hasColumn(t, c), `缺列 ${t}.${c}`);
});

test("scheduled_jobs：key 列能读写；同一 (ws, kind, key) 唯一；时间读回 number", async () => {
  const r = repo(E.ScheduledJobs);
  const j = { workspaceId: ws, kind: "ontology_rules", nextRunAt: t0, status: "idle", instanceId: null, heartbeatAt: null, attempts: 0, lastRunAt: null, lastError: null, payload: "{}" };
  await r.insert({ ...j, id: "job_1", key: "ontology_core" });
  await r.insert({ ...j, id: "job_2", key: "ontology_s1" });
  await r.insert({ ...j, id: "job_3", key: "ontology_core", kind: "ontology_daily" });
  await rejectsUnique(r.insert({ ...j, id: "job_4", key: "ontology_core" }), "重复任务");
  const row = await r.findOneByOrFail({ id: "job_1" });
  assert.equal(row.key, "ontology_core");
  assert.equal(typeof row.nextRunAt, "number");
  assert.equal(row.nextRunAt, t0);
  assert.equal(await r.count({ where: { status: "idle", workspaceId: ws } }), 3);
});

test("onto_owners：同一对象只有一个手动负责人", async () => {
  const r = repo(E.OntoOwners);
  const o = { workspaceId: ws, ontologyId: "ontology_core", userId: "u_p1", by: "u_p1", at: t0 };
  await r.insert({ ...o, id: "ow_1", objectId: "o_a" });
  await r.insert({ ...o, id: "ow_2", objectId: "o_b" });
  await rejectsUnique(r.insert({ ...o, id: "ow_3", objectId: "o_a", userId: "u_x" }), "同一对象两个负责人");
  assert.equal(await r.count({ where: { workspaceId: ws, userId: "u_p1" } }), 2);
});

test("onto_rules：when / check 保留字列读写，大 JSON 能存超过 64 KB", async () => {
  const r = repo(E.OntoRules);
  const when = JSON.stringify({ segment: "high_potential", on: "enter", pad: "w".repeat(70_000) });
  await r.insert({
    id: "rule_1", workspaceId: ws, ontologyId: "ontology_core", createdBy: "u_p1", title: "高潜活动提醒", when, check: "daily@09:00",
    then: JSON.stringify([{ notify: ["owner"] }]), limits: JSON.stringify({ agentRunsPerDay: 3, actionsPerRun: 5, actionsPerDay: 10 }), status: "active",
    snoozedUntil: null, expiresAt: null, pausedReason: null, failures: 0, followers: "[]", muted: "[]", snoozes: "{}", nextCheckAt: t0, lastCheckAt: null, createdAt: t0, updatedAt: t0,
  });
  const row = await r.findOneByOrFail({ id: "rule_1" });
  assert.equal(row.when.length, when.length);
  assert.equal(row.check, "daily@09:00");
  assert.equal(row.nextCheckAt, t0);
  assert.equal(row.failures, 0);
  const found = await r.find({ where: { workspaceId: ws, ontologyId: "ontology_core", status: "active" } });
  assert.equal(found.length, 1);
});

test("onto_rule_states：同一规则同一对象一行；onto_rule_runs 的 cost 是浮点", async () => {
  const s = repo(E.OntoRuleStates);
  const st = { workspaceId: ws, ruleId: "rule_1", inSince: t0, leftAt: null, lastFiredAt: null };
  await s.insert({ ...st, id: "rs_1", objectId: "o_a" });
  await s.insert({ ...st, id: "rs_2", objectId: "o_b" });
  await rejectsUnique(s.insert({ ...st, id: "rs_3", objectId: "o_a" }), "同一规则同一对象两行状态");

  const runs = repo(E.OntoRuleRuns);
  await runs.insert({ id: "rr_1", workspaceId: ws, ruleId: "rule_1", at: t0, status: "ok", hits: 2, fired: JSON.stringify(["o_a", "o_b"]), actions: "[]", sessionId: null, reviewIds: null, error: null, cost: 0.125 });
  const run = await runs.findOneByOrFail({ id: "rr_1" });
  assert.equal(run.cost, 0.125);
  assert.equal(run.at, t0);
  assert.equal(run.hits, 2);
});

test("onto_gaps：key 能读写，同一 (ws, 本体, kind, key) 唯一；长 key 在 mysql 索引里放得下", async () => {
  const r = repo(E.OntoGaps);
  const g = { workspaceId: ws, ontologyId: "ontology_core", term: "复购", count: 1, users: JSON.stringify(["u_p1"]), detail: "{}", status: "open", firstSeenAt: t0, lastSeenAt: t0, processedAt: null, proposal: null, changeIds: null };
  await r.insert({ ...g, id: "gap_1", kind: "resolve_none", key: "复购" });
  await r.insert({ ...g, id: "gap_2", kind: "metric_missing", key: "复购" });
  await rejectsUnique(r.insert({ ...g, id: "gap_3", kind: "resolve_none", key: "复购" }), "重复缺口");
  const longKey = "键".repeat(255);
  await r.insert({ ...g, id: "gap_4", kind: "asked", key: longKey, term: longKey });
  assert.equal((await r.findOneByOrFail({ id: "gap_4" })).key, longKey);
  assert.equal((await r.findOneByOrFail({ id: "gap_1" })).key, "复购");
});

test("onto_aliases：同一本体里别名（规范化后）唯一", async () => {
  const r = repo(E.OntoAliases);
  const a = { workspaceId: ws, ontologyId: "ontology_core", type: "campaign", alias: "双十一", source: "gap", gapId: "gap_1", by: "u_p1", at: t0 };
  await r.insert({ ...a, id: "al_1", objectId: "o_a", aliasNorm: "双11" });
  await r.insert({ ...a, id: "al_2", objectId: "o_a", alias: "黑五", aliasNorm: "黑5" });
  await rejectsUnique(r.insert({ ...a, id: "al_3", objectId: "o_b", alias: "双 11", aliasNorm: "双11" }), "规范化后重复的别名");
  await r.insert({ ...a, id: "al_4", objectId: "o_b", ontologyId: "ontology_s1", aliasNorm: "双11" });
});

test("迁移幂等：再执行一次 up 不报错，数据不动", async () => {
  await withRunner((q) => new OntologyP11758000040000().up(q));
  assert.equal(await repo(E.OntoRules).count({ where: { workspaceId: ws } }), 1);
  assert.equal(await repo(E.ScheduledJobs).count({ where: { workspaceId: ws } }), 3);
});

test("down 删表删列；旧库（没有新列）up 之后旧行取到默认值；能再插入", async () => {
  const QUOTE = getDataSource().options.type === "mysql" ? "`" : '"';
  const Q = (s: string) => `${QUOTE}${s}${QUOTE}`;
  await withRunner((q) => new OntologyP11758000040000().down(q));
  await withRunner(async (q) => {
    for (const t of TABLES) assert.ok(!(await q.hasTable(t)), `down 后还在：${t}`);
  });
  for (const [t, c] of [["actions", "detached"], ["actions", "expiresAt"], ["memberships", "ruleMail"]]) assert.equal(await hasColumn(t, c), false, `down 后还在：${t}.${c}`);
  // 旧库里的动作行（没有新列）
  const cols = ["id", "workspaceId", "runId", "toolCallId", "name", "args", "status", "createdAt", "updatedAt"];
  const vals = ["'act_old'", `'${ws}'`, "'run_p1'", "'tc_x'", "'ontology_action'", "'{}'", "'pending'", String(t0), String(t0)];
  await getDataSource().query(`INSERT INTO ${Q("actions")} (${cols.map(Q).join(", ")}) VALUES (${vals.join(", ")})`);
  // down 再执行一次也不报错
  await withRunner((q) => new OntologyP11758000040000().down(q));

  await withRunner((q) => new OntologyP11758000040000().up(q));
  await withRunner(async (q) => {
    for (const t of TABLES) assert.ok(await q.hasTable(t), `重建后缺：${t}`);
  });
  const act = await repo(E.Actions).findOneByOrFail({ id: "act_old" });
  assert.equal(act.detached, 0);
  assert.equal(act.expiresAt ?? null, null);
  const m = await repo(E.Memberships).findOneByOrFail({ workspaceId: ws, userId: "u_p1" });
  assert.equal(m.ruleMail, 1);

  await repo(E.Actions).update({ id: "act_old" }, { detached: 1, expiresAt: t0 + 5 });
  const upd = await repo(E.Actions).findOneByOrFail({ id: "act_old" });
  assert.equal(upd.detached, 1);
  assert.equal(upd.expiresAt, t0 + 5);
  await repo(E.Memberships).update({ workspaceId: ws, userId: "u_p1" }, { ruleMail: 0 });
  assert.equal((await repo(E.Memberships).findOneByOrFail({ workspaceId: ws, userId: "u_p1" })).ruleMail, 0);

  const j = { workspaceId: ws, kind: "ontology_rules", key: "k", nextRunAt: t0, status: "idle", instanceId: null, heartbeatAt: null, attempts: 0, lastRunAt: null, lastError: null, payload: "{}" };
  await repo(E.ScheduledJobs).insert({ ...j, id: "job_after" });
  await rejectsUnique(repo(E.ScheduledJobs).insert({ ...j, id: "job_after2" }), "重建后的唯一索引");
});

test("新成员默认收规则邮件（ruleMail = 1），新动作默认不脱离会话（detached = 0）", async () => {
  await seedWorkspace({ workspaceId: "ws_p1_new", userId: "u_p1_new", name: "New" });
  assert.equal((await repo(E.Memberships).findOneByOrFail({ workspaceId: "ws_p1_new", userId: "u_p1_new" })).ruleMail, 1);
  await repo(E.Actions).insert({ id: "act_new", workspaceId: ws, runId: "run_p1", toolCallId: "tc_y", name: "x", args: "{}", status: "pending", result: null, createdAt: t0, updatedAt: t0, decidedBy: null, reason: null });
  const a = await repo(E.Actions).findOneByOrFail({ id: "act_new" });
  assert.equal(a.detached, 0);
  assert.equal(a.expiresAt ?? null, null);
});
