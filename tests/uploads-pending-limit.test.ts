// 待发送附件上限在并发下失效（稳定性审查 M2：并发 40 个上传全部 201、待发送 40 条，上限 32）：
// 「数一数还有几个待发送 + 写入」要在同一把锁里；会话附件与首页附件两条路径都看；两个进程共用 DATA_DIR（多实例）时也不能越过上限。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("uploads-pending-limit");
after(teardownTestDb);
const { saveUpload, saveHomeUpload, listUploads, listHomeUploads } = await import("../server/engine/uploads.ts");
const { dataDir } = await import("../server/store.ts");
import type { Context } from "../server/store";

const ctx: Context = { workspaceId: "ws_uplimit", userId: "u_uplimit", role: "owner" };
const file = (i: number) => ({ name: `表-${i}.csv`, mimeType: "text/csv", bytes: Buffer.from(`a,b\n${i},2\n`) });

test("会话附件：并发 40 个上传，只有 32 个成功，其余报「待发送的附件太多了」；待发送正好 32 条", async () => {
  const rs = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => saveUpload(ctx, "session_uplimit_a", file(i))));
  const ok = rs.filter((r) => r.status === "fulfilled").length;
  assert.equal(ok, 32);
  for (const r of rs) if (r.status === "rejected") assert.match(String((r.reason as Error).message), /待发送的附件太多了/);
  const pending = (await listUploads(ctx, "session_uplimit_a")).filter((u) => u.pending);
  assert.equal(pending.length, 32);
  // 文件与清单一致：没有写进磁盘却不在清单里的孤儿文件
  const index = JSON.parse(readFileSync(join(dataDir, "uploads", ctx.workspaceId, "session_uplimit_a", "index.json"), "utf8"));
  assert.equal(index.length, 32);
});

test("首页附件：并发 40 个上传，同样只成功 32 个", async () => {
  const rs = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => saveHomeUpload(ctx, file(i))));
  assert.equal(rs.filter((r) => r.status === "fulfilled").length, 32);
  assert.equal((await listHomeUploads(ctx)).length, 32);
});

test("两个进程共用 DATA_DIR（多实例）各并发 20 个上传到同一会话：合计不超过 32、清单不丢条目", async () => {
  const sessionId = "session_uplimit_mp";
  const script = `
    const { saveUpload } = await import(${JSON.stringify(new URL("../server/engine/uploads.ts", import.meta.url).href)});
    const ctx = ${JSON.stringify(ctx)};
    const rs = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => saveUpload(ctx, ${JSON.stringify(sessionId)}, { name: "p" + process.pid + "-" + i + ".csv", mimeType: "text/csv", bytes: Buffer.from("a\\n" + i) })));
    console.log("OK=" + rs.filter((r) => r.status === "fulfilled").length);
    process.exit(0);
  `;
  const child = () =>
    new Promise<number>((resolve, reject) => {
      const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { env: { ...process.env, DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("exit", (code) => {
        const m = /OK=(\d+)/.exec(out);
        if (code !== 0 || !m) reject(new Error(`子进程失败（${code}）：${err.slice(-800)}`));
        else resolve(Number(m[1]));
      });
    });
  const [a, b] = await Promise.all([child(), child()]);
  const pending = (await listUploads(ctx, sessionId)).filter((u) => u.pending);
  assert.equal(a + b, 32, `两个进程各成功 ${a} / ${b}`);
  assert.equal(pending.length, 32, "清单里正好 32 条（没有互相覆盖丢条目）");
});

test("跨进程锁：崩溃留下的过期锁会被拆掉；别人正持有的锁要等它放开", async () => {
  const { mkdirSync, utimesSync, existsSync, rmSync } = await import("node:fs");
  const dir = join(dataDir, "uploads", ctx.workspaceId, "session_uplimit_lock");
  mkdirSync(`${dir}.lock`, { recursive: true });
  const old = (Date.now() - 120_000) / 1000;
  utimesSync(`${dir}.lock`, old, old);
  await saveUpload(ctx, "session_uplimit_lock", file(1));
  assert.equal(existsSync(`${dir}.lock`), false, "用完就放开");
  // 新鲜的锁：上传等着，锁放开后才写进去
  mkdirSync(`${dir}.lock`);
  let done = false;
  const p = saveUpload(ctx, "session_uplimit_lock", file(2)).then(() => (done = true));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(done, false, "锁还在时不写");
  rmSync(`${dir}.lock`, { recursive: true });
  await p;
  assert.equal((await listUploads(ctx, "session_uplimit_lock")).length, 2);
});
