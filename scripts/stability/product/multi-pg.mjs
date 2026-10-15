// multi 组 · 第一部分：pg 关键路径（单实例，kumi_stabp）。每条 3 次。
// node multi-pg.mjs
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { Client, makeCopy, runCase, expect, log, sleep, PROOT, testPw } from "./plib.mjs";
import { resetDb, pgServer, initPg, pgq, readSse, waitRun, OWNER } from "./mlib.mjs";

const FILE = `${PROOT}/runs-multi.jsonl`;
const DB = "kumi_stabp";
const M = "pg关键路径";
const dir = makeCopy("multi-pg");
resetDb(DB);
const S = pgServer(dir, DB, "solo", "pg");
log("启动", await S.start(), "ms");
const { owner, ws } = await initPg(DB, S);
const st = { members: [], sessions: [], folders: [], assets: [], automations: [], runIds: [] };

async function chat(c, sid, input, o = {}) {
  const r = await c.api(`/sessions/${sid}/runs`, "POST", { input });
  if (r.status >= 300) throw new Error(`发消息 ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  const runId = r.body.runId;
  st.runIds.push(runId);
  const ev = await readSse(c, runId, 0, { stopAfter: o.stopAfter });
  return { runId, ev };
}

try {
  // 1. 注册（接受邀请建号）/ 登录 / 错误密码 / 登出
  await runCase(M, "注册与登录", 3, async (i) => {
    const email = `m${i}-${Date.now()}@stabp.test`, password = testPw("m" + i);
    const inv = await owner.ok("/members", "POST", { email, role: "member" });
    const token = inv.inviteUrl.split("/").pop();
    const info = await new Client(S.base).api(`/invites/${token}`);
    expect(info.status === 200, "邀请信息 " + info.status);
    const m = new Client(S.base);
    const acc = await m.api(`/invites/${token}/accept`, "POST", { name: "成员" + i, password });
    expect(acc.status === 200 && acc.body.workspaceId === ws, "接受邀请 " + acc.status + JSON.stringify(acc.body));
    const boot = await m.ok("/bootstrap");
    expect(boot.workspace?.id === ws, "新成员 bootstrap 工作空间不对");
    const reuse = await new Client(S.base).api(`/invites/${token}/accept`, "POST", { name: "x", password: testPw("another") });
    expect(reuse.status >= 400, "邀请链接可以重复使用：" + reuse.status);
    await m.ok("/auth/logout", "POST", {});
    const after = await m.api("/bootstrap");
    expect(after.status === 401, "登出后 bootstrap 仍 " + after.status);
    const bad = await new Client(S.base).api("/auth/login", "POST", { email, password: password + "x" });
    expect(bad.status === 401 || bad.status === 400, "错误密码返回 " + bad.status);
    const m2 = new Client(S.base);
    await m2.login(email, password, ws);
    st.members.push({ email, password, id: boot.user?.id ?? m2.user?.id });
    return { ok: true, ids: { email, userId: boot.user?.id } };
  }, FILE);

  // 2. 建会话发一条消息拿到回答
  await runCase(M, "会话发消息拿到回答", 3, async (i) => {
    const s = await owner.ok("/sessions", "POST", {});
    st.sessions.push(s.id);
    const { runId, ev } = await chat(owner, s.id, `只回复数字：${i}+${i} 等于几？`);
    const run = await owner.ok(`/runs/${runId}`);
    const d = await owner.ok(`/sessions/${s.id}`);
    const a = d.messages.filter((m) => m.role === "assistant");
    const blank = a.filter((m) => typeof m.content === "string" && !m.content.trim());
    const ok = run.status === "completed" && ev.finished && a.length - blank.length === 1 && a.some((m) => String(m.content).includes(String(i * 2)));
    return { ok, detail: (blank.length ? `【异常】有 ${blank.length} 条只含空白的回答消息 ${JSON.stringify(blank.map((m) => ({ id: m.id, content: m.content, keys: Object.keys(m) })))}；` : "") + (ok ? `${ev.events.length} 个事件` : `期望 completed 且回答含 ${i * 2}；实际 ${run.status} ${run.error ?? ""} 回答=${JSON.stringify(a.map((x) => x.content)).slice(0, 200)}`), ids: { sessionId: s.id, runId } };
  }, FILE);

  // 3. 上传 / 下载（会话附件：二进制 + 中文文件名）+ 首页上传
  await runCase(M, "上传与下载", 3, async (i) => {
    const sid = st.sessions[i - 1];
    const bytes = randomBytes(150_000 + i * 1000);
    const name = `测试文件-${i}.bin`;
    const up = await fetch(S.base + `/api/sessions/${sid}/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { ...owner.headers(), "content-type": "application/octet-stream" }, body: bytes });
    const meta = await up.json();
    expect(up.status === 201, "上传 " + up.status + JSON.stringify(meta));
    const dl = await fetch(S.base + `/api/sessions/${sid}/uploads/${meta.id}`, { headers: owner.headers() });
    const got = Buffer.from(await dl.arrayBuffer());
    expect(dl.status === 200 && got.equals(bytes), `下载 ${dl.status} 长度 ${got.length}/${bytes.length}`);
    const cd = dl.headers.get("content-disposition") || "";
    expect(decodeURIComponent(cd).includes(name), "下载文件名不对：" + cd);
    const home = await fetch(S.base + `/api/uploads?name=${encodeURIComponent("首页-" + i + ".txt")}`, { method: "POST", headers: { ...owner.headers(), "content-type": "text/plain" }, body: "hello " + i });
    expect(home.status === 201, "首页上传 " + home.status);
    const list = await owner.ok("/uploads");
    expect(JSON.stringify(list).includes("首页-" + i), "首页上传列表里没有");
    return { ok: true, ids: { sessionId: sid, uploadId: meta.id } };
  }, FILE);

  // 4. 存消息成资产 → 建目录 → 移入 → 目录进回收站 → 恢复
  await runCase(M, "目录移动回收站恢复", 3, async (i) => {
    const sid = st.sessions[i - 1];
    const d = await owner.ok(`/sessions/${sid}`);
    const am = d.messages.filter((m) => m.role === "assistant" && String(m.content ?? "").trim()).at(-1);
    const asset = await owner.ok("/assets/messages", "POST", { sessionId: sid, entryId: am.id, name: `回答-${i}` });
    st.assets.push(asset.id);
    const f = await owner.ok("/assets/folders", "POST", { name: `目录-${i}` });
    st.folders.push(f.id);
    await owner.ok(`/assets/${asset.id}`, "PATCH", { parentId: f.id });
    const inF = await owner.ok(`/assets?parentId=${f.id}`);
    expect(inF.items.some((x) => x.id === asset.id), "移动后目录里没有");
    await owner.ok(`/assets/${f.id}`, "DELETE");
    const trash = await owner.ok("/assets?scope=trash");
    expect(trash.items.some((x) => x.id === f.id), "回收站里没有目录");
    const gone = await owner.api(`/assets/${asset.id}`);
    expect(gone.status === 404, "目录进回收站后里面的资产仍能打开：" + gone.status);
    await owner.ok(`/assets/${f.id}/restore`, "POST", {});
    const back = await owner.ok(`/assets?parentId=${f.id}`);
    expect(back.items.some((x) => x.id === asset.id), "恢复后目录里没有资产");
    const g = await owner.ok(`/assets/${asset.id}`);
    expect(g.asset.parentId === f.id, "恢复后资产不在原目录");
    return { ok: true, ids: { folder: f.id, asset: asset.id } };
  }, FILE);

  // 5. 分享给成员 + 通知未读计数
  await runCase(M, "分享给成员与通知未读", 3, async (i) => {
    const mem = st.members[i - 1];
    const mc = new Client(S.base);
    await mc.login(mem.email, mem.password, ws);
    const before = (await mc.ok("/notifications/unread-count")).count;
    const pre = await mc.api(`/assets/${st.assets[i - 1]}`);
    const sh = await owner.ok(`/assets/${st.assets[i - 1]}/sharing`, "PUT", { grants: [{ userId: mem.id ?? mc.user?.id, permission: "view" }] });
    let after = before;
    for (let k = 0; k < 10 && after === before; k++) { await sleep(300); after = (await mc.ok("/notifications/unread-count")).count; }
    const see = await mc.api(`/assets/${st.assets[i - 1]}`);
    const list = await mc.ok("/notifications");
    await mc.ok("/notifications/read", "POST", {});
    const zero = (await mc.ok("/notifications/unread-count")).count;
    const ok = after === before + 1 && see.status === 200 && zero === 0;
    return { ok, detail: `分享前能看 ${pre.status}；未读 ${before}→${after}→已读 ${zero}；分享后打开 ${see.status}；通知 ${JSON.stringify(list).slice(0, 160)}；sharing=${JSON.stringify(sh).slice(0, 120)}`, ids: { asset: st.assets[i - 1], member: mem.email } };
  }, FILE);

  // 6. 建按时间的自动化（对话里，确认卡）+ 立即运行 + 结果通知
  await runCase(M, "建自动化并立即运行", 3, async (i) => {
    const s = await owner.ok("/sessions", "POST", {});
    const title = `每日问候-${i}`;
    const { runId, ev } = await chat(owner, s.id, `帮我建一个按时间的自动化，标题「${title}」，每天早上 9 点，内容是：用一句话说今天星期几。结果只发给我，不存资产库。直接出确认卡，不用再问我。`, { stopAfter: (e) => e.type === "approval_required" || e.type === "input_required" });
    const ap = ev.events.find((e) => e.type === "approval_required");
    if (!ap) { await owner.api(`/runs/${runId}/cancel`, "POST", {}); return { ok: false, detail: "没出确认卡：" + ev.events.map((e) => e.type).join(","), ids: { sessionId: s.id, runId } }; }
    await owner.ok(`/actions/${ap.data.actionId}/decision`, "POST", { approved: true });
    const w = await waitRun([owner], runId, 4 * 60_000);
    const list = await owner.ok("/automations");
    const items = (list.items ?? list).filter?.((x) => (x.title ?? x.name) === title) ?? [];
    if (items.length !== 1) return { ok: false, detail: `期望 1 个「${title}」，实际 ${items.length}；运行 ${w.run?.status}；列表 ${JSON.stringify(list).slice(0, 300)}`, ids: { sessionId: s.id, runId } };
    const aid = items[0].id;
    st.automations.push(aid);
    const before = (await owner.ok("/notifications/unread-count")).count;
    const t0 = Date.now();
    const rn = await owner.ok(`/automations/${aid}/run`, "POST", {});
    let det, last;
    for (let k = 0; k < 240; k++) {
      det = await owner.ok(`/automations/${aid}`);
      last = det.runs?.[0];
      if (last && !["queued", "running"].includes(last.status)) break;
      await sleep(1000);
    }
    let after = before;
    for (let k = 0; k < 20 && after === before; k++) { after = (await owner.ok("/notifications/unread-count")).count; if (after === before) await sleep(500); }
    const ok = last && ["succeeded", "completed", "done", "ok"].includes(last.status) && after > before;
    return { ok, detail: `立即运行 ${Date.now() - t0}ms 状态 ${last?.status} ${JSON.stringify(last).slice(0, 200)}；未读 ${before}→${after}；run=${JSON.stringify(rn)}`, ids: { sessionId: s.id, runId, automation: aid } };
  }, FILE);

  // 7. 本体列表
  await runCase(M, "本体列表", 3, async () => {
    const r = await owner.api("/ontology");
    return { ok: r.status === 200, detail: `${r.status} ${JSON.stringify(r.body).slice(0, 200)}` };
  }, FILE);

  // 8. 重启后数据仍在（SIGTERM 优雅停 → 再起），cookie 仍有效
  const snap = async () => {
    const q = async (sql) => Number((await pgq(DB, sql))[0].n);
    return {
      sessions: (await owner.ok("/sessions")).items?.length ?? (await owner.ok("/sessions")).sessions?.length,
      members: (await owner.ok("/members")).length,
      folders: (await owner.ok("/assets?kind=folder&flat=1")).items.length,
      automations: ((await owner.ok("/automations")).items ?? []).length,
      notifications: (await owner.ok("/notifications")).items?.length,
      ontology: JSON.stringify(await owner.ok("/ontology")).length,
      messagesDb: await q(`select count(*) n from session_commits`),
      runsDb: await q(`select count(*) n from runs`),
      uploads: JSON.stringify(await owner.ok("/uploads")).length,
    };
  };
  await runCase(M, "重启后数据仍在", 3, async (i) => {
    const a = await snap();
    const t0 = Date.now();
    await S.stop();
    const stopMs = Date.now() - t0;
    const startMs = await S.start();
    const b = await snap();
    const sid = st.sessions[i - 1];
    const d = await owner.ok(`/sessions/${sid}`);
    const diff = Object.keys(a).filter((k) => a[k] !== b[k]);
    const ok = !diff.length && d.messages.length >= 2;
    return { ok, detail: `停 ${stopMs}ms 起 ${startMs}ms；${ok ? "一致" : "不一致：" + diff.map((k) => `${k} ${a[k]}→${b[k]}`).join("；")}`, ids: { sessionId: sid } };
  }, FILE);

  const u = await pgq(DB, `select coalesce(sum("inputTokens"),0) i, coalesce(sum("cacheReadTokens"),0) c, count(*) n from usage_events`);
  const r = await pgq(DB, `select coalesce(sum("inputTokens"),0) i, count(*) n from runs`);
  log("用量 usage_events", u, "runs", r);
  log("重复 meterKey", await pgq(DB, `select "meterKey", count(*) n from usage_events where "meterKey" is not null group by 1 having count(*) > 1`));
} catch (e) {
  log("中止", e);
} finally {
  await S.stop();
  if (!process.env.KEEP) rmSync(dir, { recursive: true, force: true });
}
