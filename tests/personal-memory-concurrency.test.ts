/**
 * 个人记忆写入的并发：writeMemory 先读、再判相似、再插入。pg 下同一个人两段会话同时整理（多实例 / 同一轮认领多个任务），
 * 不串行化就会插出两条相似记忆、超过每人上限。按 (workspaceId, userId) 在事务里串行化（pg 用事务级 advisory lock，
 * sqlite 本就串行）。两库都跑；sqlite 上同样应当成立。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { seedWorkspace, setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("personal-memory-concurrency");
const { repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const S = await import("../server/memory/store.ts");
const { MEMORY_PER_USER_MAX } = await import("../shared/personal-memory.ts");
after(teardownTestDb);

const { workspaceId, userId } = await seedWorkspace({ workspaceId: "ws_memc", userId: "u_memc" });
const owner = { workspaceId, userId };
const rows = () => repo(E.UserMemories).find({ where: { workspaceId, userId } });

test("同一个人并发写相似的记忆：只留一条（后到的合并进先到的）", async () => {
  await repo(E.UserMemories).delete({ workspaceId, userId });
  const contents = ["用户的周报喜欢用表格", "用户的周报喜欢用表格展示", "用户的周报都喜欢用表格", "用户周报喜欢用表格"];
  const out = await Promise.all(contents.map((content, i) => S.writeMemory(owner, { content, category: "preference", origin: "auto", sourceSessionId: `s${i}` }, 1000 + i)));
  assert.ok(out.every((r) => r.ok));
  const got = await rows();
  assert.equal(got.length, 1, JSON.stringify(got.map((r) => r.content)));
  assert.equal(out.filter((r) => r.ok && r.action === "created").length, 1);
});

test("接近上限时并发新增：总数不超过每人上限", async () => {
  await repo(E.UserMemories).delete({ workspaceId, userId });
  const base = Array.from({ length: MEMORY_PER_USER_MAX - 1 }, (_, i) => ({
    id: `um_fill_${i}`, workspaceId, userId, content: `填充条目编号 ${i} ${"甲乙丙丁戊己庚辛壬癸"[i % 10]}${i * 7919}`, category: "other",
    sourceSessionId: null, origin: "auto", confidence: 50, createdAt: i, confirmedAt: i, updatedAt: i,
  }));
  for (let i = 0; i < base.length; i += 50) await repo(E.UserMemories).insert(base.slice(i, i + 50));
  const fresh = ["用户负责华东区的线下门店", "用户每周一上午开例会", "用户偏好暗色主题的图表", "用户的老板叫张总监审批预算", "用户在杭州办公"];
  const out = await Promise.all(fresh.map((content, i) => S.writeMemory(owner, { content, category: "other", origin: "auto" }, 10_000 + i)));
  assert.ok(out.every((r) => r.ok && r.action === "created"), JSON.stringify(out));
  assert.equal((await rows()).length, MEMORY_PER_USER_MAX);
});

test("别人的写入不被串行化挡住：不同用户各写各的", async () => {
  const other = await seedWorkspace({ workspaceId: "ws_memc2", userId: "u_memc2" });
  const o2 = { workspaceId: other.workspaceId, userId: other.userId };
  const [a, b] = await Promise.all([
    S.writeMemory(o2, { content: "用户只用中文沟通", category: "preference", origin: "user" }, 1),
    S.writeMemory({ workspaceId, userId }, { content: "用户只用中文沟通", category: "preference", origin: "user" }, 1),
  ]);
  assert.ok(a.ok && a.action === "created" && b.ok && b.action === "created");
});
