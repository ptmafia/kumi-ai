// multi 组 · 第二部分：多实例（kumi_stabp_mi，两个进程 INSTANCE_ID a / b，共用 pg 与 DATA_DIR 卷）。每条 3 次。
// node multi.mjs [M1 M2 M3 M4 M5 M6]（不给 = 全部）
import { readFileSync, rmSync, existsSync } from "node:fs";
import { makeCopy, runCase, expect, log, sleep, PROOT } from "./plib.mjs";
import { resetDb, pgServer, initPg, pgq, readSse, waitRun, cloneTo } from "./mlib.mjs";

const FILE = `${PROOT}/runs-multi.jsonl`;
const DB = "kumi_stabp_mi";
const MOD = "多实例";
const want = new Set(process.argv.slice(2));
const on = (k) => !want.size || want.has(k);

const dir = makeCopy("multi-mi");
resetDb(DB);
const A = pgServer(dir, DB, "a", "miA");
const B = pgServer(dir, DB, "b", "miB");
log("A 启动", await A.start(), "ms");
const { owner } = await initPg(DB, A);
log("B 启动", await B.start(), "ms");
const cA = cloneTo(owner, A.base), cB = cloneTo(owner, B.base);
const runRow = async (id) => (await pgq(DB, `select id, status, "instanceId", "heartbeatAt", error from runs where id = $1`, [id]))[0];
const dupMeter = async (runId) => pgq(DB, `select "meterKey", count(*) n from usage_events where "runId" = $1 and "meterKey" is not null group by 1 having count(*) > 1`, [runId]);
const usageOf = async (runId) => pgq(DB, `select count(*) n, coalesce(sum("inputTokens"),0) i, coalesce(sum("outputTokens"),0) o from usage_events where "runId" = $1`, [runId]);
const logOf = (s) => (existsSync(s.logFile) ? readFileSync(s.logFile, "utf8") : "");
const ESSAY = (topic, n) => `写一篇约 ${n} 字的短文，主题「${topic}」，分 ${Math.max(3, Math.round(n / 150))} 段，每段开头写「第 N 段」。不要调用任何工具，直接写。`;

async function post(c, sid, input) {
  const t0 = Date.now();
  const r = await c.api(`/sessions/${sid}/runs`, "POST", { input });
  return { ...r, ms: Date.now() - t0, runId: r.body?.runId };
}
/** SIGTERM 并等退出（不像 Server.stop 20 秒就 SIGKILL） */
async function term(s, maxMs = 240_000) {
  const c = s.child;
  if (!c || c.exitCode !== null) return 0;
  const t0 = Date.now();
  const exited = new Promise((r) => c.once("exit", r));
  c.kill("SIGTERM");
  await Promise.race([exited, sleep(maxMs)]);
  if (c.exitCode === null && c.signalCode === null) { c.kill("SIGKILL"); await exited; return -1; }
  return Date.now() - t0;
}
const alive = (s) => s.child && s.child.exitCode === null && s.child.signalCode === null;
async function ensureUp(...ss) { for (const s of ss) if (!alive(s)) log("重启", s.logFile, await s.start(), "ms"); }

try {
  // M1：同一会话 A、B 交替发消息
  if (on("M1")) await runCase(MOD, "同一会话 A/B 交替发消息", 3, async (i) => {
    await ensureUp(A, B);
    const s = await cA.ok("/sessions", "POST", {});
    const seq = [cA, cB, cA, cB];
    const steps = [];
    const inputs = [];
    for (let k = 0; k < seq.length; k++) {
      const c = seq[k];
      const input = `只回复四个字符：收到${i}${k}`;
      inputs.push(input);
      const p = await post(c, s.id, input); // 上一轮 run_finished 一到就发（最坏情况：租约刚要交出）
      if (p.status >= 300) { steps.push({ k, at: c === cA ? "A" : "B", postStatus: p.status, body: p.body }); continue; }
      const ev = await readSse(c, p.runId, 0, { timeoutMs: 3 * 60_000 });
      const fin = ev.events.find((e) => e.type === "run_finished");
      const first = ev.events[0];
      const row = await runRow(p.runId);
      steps.push({ k, at: c === cA ? "A" : "B", runId: p.runId, postMs: p.ms, status: fin?.data?.status ?? row?.status, inst: row?.instanceId, err: fin?.data?.error ?? row?.error ?? null, startDelayMs: first ? undefined : null });
    }
    const dA = await cA.ok(`/sessions/${s.id}`), dB = await cB.ok(`/sessions/${s.id}`);
    const users = dA.messages.filter((m) => m.role === "user").map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content));
    const asst = dA.messages.filter((m) => m.role === "assistant" && String(m.content ?? "").trim());
    const sameAB = JSON.stringify(dA.messages.map((m) => m.id)) === JSON.stringify(dB.messages.map((m) => m.id));
    const orderOk = JSON.stringify(users.map((u) => u.trim())) === JSON.stringify(inputs);
    const allDone = steps.every((x) => x.status === "completed");
    const instOk = steps.every((x) => !x.inst || x.inst === (x.at === "A" ? "a" : "b"));
    const ok = allDone && orderOk && sameAB && asst.length === inputs.length && instOk;
    return { ok, detail: `步骤 ${JSON.stringify(steps)}；用户消息 ${users.length}/${inputs.length} 顺序${orderOk ? "对" : "错 " + JSON.stringify(users)}；回答 ${asst.length}；A/B 读到一致 ${sameAB}`, ids: { sessionId: s.id } };
  }, FILE);

  // M2：A 在跑长运行时 kill -9，B 接管
  if (on("M2")) await runCase(MOD, "kill -9 A 后 B 接管运行", 3, async (i) => {
    await ensureUp(A, B);
    const s = await cA.ok("/sessions", "POST", {});
    const p = await post(cA, s.id, ESSAY(["秋天的城市", "海边的小镇", "冬夜的车站"][i - 1], 4000));
    expect(p.status < 300, "发消息 " + p.status);
    const ev = await readSse(cA, p.runId, 0, { stopAfter: (e) => e.type === "text_delta", timeoutMs: 120_000 });
    expect(ev.events.some((e) => e.type === "text_delta"), "A 上没开始出字：" + ev.events.map((e) => e.type).join(","));
    await sleep(1000);
    const before = await runRow(p.runId);
    if (before.status !== "running") return { ok: false, detail: "测法：kill 前运行已结束 " + before.status, ids: { runId: p.runId } };
    const tKill = Date.now();
    await A.kill9();
    let tTake = null, row;
    for (;;) {
      row = await runRow(p.runId);
      if (tTake === null && row.instanceId === "b") tTake = Date.now() - tKill;
      if (!["running", "awaiting_approval"].includes(row.status)) break;
      if (Date.now() - tKill > 6 * 60_000) break;
      await sleep(1000);
    }
    const tEnd = Date.now() - tKill;
    const all = await readSse(cB, p.runId, 0, { timeoutMs: 30_000 });
    const types = all.events.map((e) => e.type);
    const finished = types.filter((t) => t === "run_finished").length;
    const notice = all.events.find((e) => JSON.stringify(e.data ?? "").includes("已由当前实例接着运行"));
    const d = await cB.ok(`/sessions/${s.id}`);
    const asst = d.messages.filter((m) => m.role === "assistant" && m.runId === p.runId);
    const texts = asst.map((m) => String(m.content ?? ""));
    const paraCount = (texts.join("\n").match(/第\s*[0-9一二三四五六七八九十]+\s*段/g) ?? []).length;
    const dup = await dupMeter(p.runId);
    const use = await usageOf(p.runId);
    const ok = row.status === "completed" && tTake !== null && finished === 1 && !dup.length;
    const aStart = await A.start();
    return { ok, detail: `kill 前 ${before.status}/${before.instanceId}；接管(instanceId→b) ${tTake}ms；结束 ${tEnd}ms 状态 ${row.status} ${row.error ?? ""}；run_finished ${finished} 个；接管提示 ${notice ? notice.type : "无"}；回答消息 ${asst.length} 条（${asst.map((x) => String(x.content).length + "字/" + (x.data?.stopReason ?? "")).join("，")}）段标 ${paraCount}；usage ${JSON.stringify(use)} 重复 meterKey ${dup.length}；A 重启 ${aStart}ms`, ids: { sessionId: s.id, runId: p.runId }, takeoverMs: tTake, finishMs: tEnd };
  }, FILE);

  // M3：A 上的运行出确认卡，从 B 批准（同时 A 也点一次），只执行一次
  if (on("M3")) await runCase(MOD, "确认卡跨实例批准只执行一次", 3, async (i) => {
    await ensureUp(A, B);
    const s = await cA.ok("/sessions", "POST", {});
    const title = `跨实例-${i}-${Date.now() % 10000}`;
    const p = await post(cA, s.id, `帮我建一个按时间的自动化，标题「${title}」，每天早上 9 点，内容是：用一句话说今天星期几。结果只发给我，不存资产库。直接出确认卡，不用再问我。`);
    expect(p.status < 300, "发消息 " + p.status);
    const ev = await readSse(cA, p.runId, 0, { stopAfter: (e) => e.type === "approval_required" || e.type === "input_required", timeoutMs: 180_000 });
    const ap = ev.events.find((e) => e.type === "approval_required");
    if (!ap) { await cA.api(`/runs/${p.runId}/cancel`, "POST", {}); return { ok: false, detail: "没出确认卡（模型行为）：" + ev.events.map((e) => e.type).join(","), ids: { sessionId: s.id, runId: p.runId } }; }
    // A 上继续跟事件，看 B 的批准多久传到驱动它的 A
    let tFirst = null, tToolEnd = null;
    const tail = readSse(cA, p.runId, ev.lastId, { timeoutMs: 180_000, onEvent: (e) => { tFirst ??= Date.now(); if (/tool.*(end|result)|message_saved/.test(e.type) && tToolEnd === null) tToolEnd = Date.now(); } });
    await sleep(200);
    const tDec = Date.now();
    const [rb, ra] = await Promise.all([
      cB.api(`/actions/${ap.data.actionId}/decision`, "POST", { approved: true }),
      sleep(30).then(() => cA.api(`/actions/${ap.data.actionId}/decision`, "POST", { approved: true })),
    ]);
    const t = await tail;
    const firstAfter = t.events[0];
    const decideToNext = tFirst ? tFirst - tDec : null;
    const decideToTool = tToolEnd ? tToolEnd - tDec : null;
    const w = await waitRun([cB, cA], p.runId, 180_000);
    const list = await cB.ok("/automations");
    const n = (list.items ?? []).filter((x) => x.title === title).length;
    const acts = await pgq(DB, `select id, status, kind from actions where "runId" = $1`, [p.runId]);
    const results = t.events.filter((e) => e.type === "tool_result" || e.type === "tool_execution_end").length;
    const ok = n === 1 && w.run?.status === "completed" && [rb.status, ra.status].filter((x) => x < 300).length >= 1;
    return { ok, detail: `B 批准 ${rb.status} ${JSON.stringify(rb.body).slice(0, 120)}；A 同时批准 ${ra.status} ${JSON.stringify(ra.body).slice(0, 120)}；批准后 A 上首个事件 ${firstAfter?.type} ${decideToNext}ms 后到达 A 的事件流，${decideToTool}ms 后出工具结果/消息；尾流事件 ${t.events.map((e) => e.type).join(",")}；运行 ${w.run?.status}；自动化「${title}」${n} 个；动作 ${JSON.stringify(acts)}；工具结果事件 ${results}`, ids: { sessionId: s.id, runId: p.runId, actionId: ap.data.actionId } };
  }, FILE);

  // M4：SSE 连 A，中途断开改连 B 带 after=lastId
  if (on("M4")) await runCase(MOD, "SSE 断线改连另一实例续传", 3, async (i) => {
    await ensureUp(A, B);
    const s = await cA.ok("/sessions", "POST", {});
    const p = await post(cA, s.id, ESSAY(["咖啡", "雨天", "旧书店"][i - 1], 1200));
    let n = 0;
    const p1 = await readSse(cA, p.runId, 0, { stopAfter: (e) => e.type === "text_delta" && ++n >= 2, timeoutMs: 120_000 });
    const tSwitch = Date.now();
    const p2 = await readSse(cB, p.runId, p1.lastId, { timeoutMs: 180_000 });
    const firstGap = p2.events[0] ? null : null;
    const full = await readSse(cB, p.runId, 0, { timeoutMs: 30_000 });
    const ids1 = p1.events.map((e) => e.id), ids2 = p2.events.map((e) => e.id), idsF = full.events.map((e) => e.id);
    const joined = [...ids1, ...ids2];
    const dupIds = joined.filter((x, k) => joined.indexOf(x) !== k);
    const missing = idsF.filter((x) => !joined.includes(x));
    const extra = joined.filter((x) => !idsF.includes(x));
    const txt = (evs) => evs.filter((e) => e.type === "text_delta").map((e) => e.data?.delta ?? "").join("");
    const textEq = txt([...p1.events, ...p2.events]) === txt(full.events);
    const d = await cB.ok(`/sessions/${s.id}`);
    const final = d.messages.filter((m) => m.role === "assistant" && m.runId === p.runId).map((m) => String(m.content)).join("");
    const ok = p2.finished && !dupIds.length && !missing.length && !extra.length && textEq;
    return { ok, detail: `A 段 ${ids1.length} 个（lastId ${p1.lastId}，text_delta ${p1.events.filter((e) => e.type === "text_delta").length}）；B 段 ${ids2.length} 个 结束=${p2.finished} 首个=${p2.events[0]?.type} 首个到达 ${p2.events.length ? "" : "无"}；全量 ${idsF.length}；重复 ${dupIds.length} 缺 ${missing.length} 多 ${extra.length}；拼接文字一致 ${textEq}（流 ${txt(full.events).length} 字 / 落库 ${final.length} 字）；切换到结束 ${Date.now() - tSwitch}ms`, ids: { sessionId: s.id, runId: p.runId } };
  }, FILE);

  // M5：两边同时 SIGTERM（A 上有在途运行），排空期间新请求的表现，再同时启动
  if (on("M5")) await runCase(MOD, "两实例同时优雅重启", 3, async (i) => {
    await ensureUp(A, B);
    const s = await cA.ok("/sessions", "POST", {});
    const s2 = await cB.ok("/sessions", "POST", {});
    const p = await post(cA, s.id, ESSAY(["春游", "夜市", "山路"][i - 1], 4000));
    await readSse(cA, p.runId, 0, { stopAfter: (e) => e.type === "text_delta", timeoutMs: 120_000 });
    const t0 = Date.now();
    const probes = { A: [], B: [] };
    const probe = async (name, srv, c) => {
      const seen = new Set();
      while (Date.now() - t0 < 200_000) {
        const rec = [];
        for (const [label, fn] of [
          ["readyz", () => fetch(srv.base + "/api/readyz").then(async (r) => r.status)],
          ["读会话", () => c.api(`/sessions/${s.id}`).then((r) => r.status)],
          ["新运行", () => c.api(`/sessions/${s2.id}/runs`, "POST", { input: "只回复：好" }).then((r) => `${r.status}${r.status >= 300 ? ":" + (r.body?.error ?? "").slice(0, 30) + (r.headers.get("retry-after") ? " RA=" + r.headers.get("retry-after") : "") : ":" + r.body?.runId}`)],
        ]) {
          try { rec.push(label + "=" + (await fn())); } catch (e) { rec.push(label + "=ERR(" + (e.cause?.code ?? e.message).toString().slice(0, 20) + ")"); }
        }
        const key = rec.join(" ");
        if (!seen.has(key)) { seen.add(key); probes[name].push(`+${Date.now() - t0}ms ${key}`); }
        if (rec.every((x) => x.includes("ERR"))) break;
        await sleep(700);
      }
    };
    const stops = Promise.all([term(A), term(B)]);
    await Promise.all([probe("A", A, cA), probe("B", B, cB)]);
    const [stopA, stopB] = await stops;
    const mid = await runRow(p.runId);
    const t1 = Date.now();
    const [upA, upB] = await Promise.all([A.start(), B.start()]);
    const w = await waitRun([cA, cB], p.runId, 300_000);
    // 排空期间若有「新运行」被接受，看它们的结局
    const accepted = [...probes.A, ...probes.B].join(" ").match(/run_[a-f0-9]{32}/g) ?? [];
    const accRes = [];
    for (const r of new Set(accepted)) accRes.push((await waitRun([cA, cB], r, 120_000)).run?.status);
    const after = await post(cB, s2.id, "只回复：重启后好");
    const wa = after.runId ? await waitRun([cB], after.runId, 120_000) : null;
    const ok = w.run?.status === "completed" && stopA > 0 && stopB > 0 && wa?.run?.status === "completed" && accRes.every((x) => x === "completed");
    return { ok, detail: `停机 A ${stopA}ms B ${stopB}ms；停后运行行 ${mid?.status}/${mid?.instanceId}；同时启动 A ${upA}ms B ${upB}ms（${Date.now() - t1}ms）；在途运行最终 ${w.run?.status} ${w.run?.error ?? ""}；排空期接受的新运行 ${JSON.stringify(accRes)}；重启后新消息 ${wa?.run?.status}；探测 A ${JSON.stringify(probes.A)} B ${JSON.stringify(probes.B)}`, ids: { sessionId: s.id, runId: p.runId } };
  }, FILE);

  // M6：同一 INSTANCE_ID 误配两进程（C 也用 a），A 上有在途运行
  if (on("M6")) await runCase(MOD, "同一 INSTANCE_ID 两进程告警", 3, async (i) => {
    await ensureUp(A, B);
    const C = pgServer(dir, DB, "a", `miC${i}`);
    const s = await cA.ok("/sessions", "POST", {});
    const p = await post(cA, s.id, ESSAY(["灯塔", "老街", "麦田"][i - 1], 1200));
    await readSse(cA, p.runId, 0, { stopAfter: (e) => e.type === "text_delta", timeoutMs: 120_000 });
    const aLog0 = logOf(A).length;
    const t0 = Date.now();
    const cStart = await C.start();
    const WARN = "另有一个进程在用同一个 INSTANCE_ID";
    let warnC = null, warnA = null;
    while (Date.now() - t0 < 120_000) {
      if (warnC === null && logOf(C).includes(WARN)) warnC = Date.now() - t0;
      if (warnA === null && logOf(A).slice(aLog0).includes(WARN)) warnA = Date.now() - t0;
      if (warnC !== null && warnA !== null) break;
      await sleep(1000);
    }
    const w = await waitRun([cA, cB], p.runId, 300_000);
    const all = await readSse(cB, p.runId, 0, { timeoutMs: 30_000 });
    const fins = all.events.filter((e) => e.type === "run_finished").length;
    const notices = all.events.filter((e) => /接着进行|接着运行|重启/.test(JSON.stringify(e.data ?? ""))).map((e) => e.type);
    const d = await cB.ok(`/sessions/${s.id}`);
    const asst = d.messages.filter((m) => m.role === "assistant" && m.runId === p.runId);
    const dup = await dupMeter(p.runId);
    const use = await usageOf(p.runId);
    const startupLine = (logOf(C).match(/启动接管[^\n]*/g) ?? []).join(" | ");
    const aLost = (logOf(A).slice(aLog0).match(/[^\n]*(所有权|接管|服务切换|fenc)[^\n]*/g) ?? []).slice(0, 3).join(" | ");
    await term(C, 60_000);
    const metricsA = await fetch(A.base + "/api/metrics", { headers: { authorization: "Bearer stabp-metrics" } }).then((r) => r.text()).catch(() => "");
    const conflictMetric = (metricsA.match(/kumi_instance_id_conflicts_total[^\n]*/g) ?? []).join(" ");
    const ok = (warnC !== null || warnA !== null) && w.run?.status === "completed" && fins === 1 && asst.length === 1 && !dup.length;
    return { ok, detail: `C 启动 ${cStart}ms；告警 C ${warnC}ms A ${warnA}ms；C 启动收尾「${startupLine}」；A 日志「${aLost.slice(0, 300)}」；运行 ${w.run?.status} ${w.run?.error ?? ""}（实例 ${(await runRow(p.runId))?.instanceId}）；run_finished ${fins}；提示 ${JSON.stringify(notices)}；回答消息 ${asst.length} 条；usage ${JSON.stringify(use)} 重复 meterKey ${dup.length}；A 指标 ${conflictMetric || "（无）"}`, ids: { sessionId: s.id, runId: p.runId } };
  }, FILE);

  // M6b：同上，但心跳缩到 3 秒（HEARTBEAT_MS=3000，三个进程一致）、运行更长，给检测留出两拍以上
  if (on("M6b")) {
    for (const s of [A, B]) { await term(s, 60_000); s.extra.HEARTBEAT_MS = "3000"; }
    await ensureUp(A, B);
    await runCase(MOD, "同一 INSTANCE_ID 两进程告警（心跳 3 秒）", 3, async (i) => {
      await ensureUp(A, B);
      const C = pgServer(dir, DB, "a", `miC6b${i}`, { HEARTBEAT_MS: "3000" });
      const s = await cA.ok("/sessions", "POST", {});
      const p = await post(cA, s.id, ESSAY(["灯塔", "老街", "麦田"][i - 1], 4000));
      await readSse(cA, p.runId, 0, { stopAfter: (e) => e.type === "text_delta", timeoutMs: 120_000 });
      const aLog0 = logOf(A).length;
      const t0 = Date.now();
      const cStart = await C.start();
      const WARN = "另有一个进程在用同一个 INSTANCE_ID";
      let warnC = null, warnA = null;
      while (Date.now() - t0 < 60_000) {
        if (warnC === null && logOf(C).includes(WARN)) warnC = Date.now() - t0;
        if (warnA === null && logOf(A).slice(aLog0).includes(WARN)) warnA = Date.now() - t0;
        if (warnC !== null && warnA !== null) break;
        await sleep(500);
      }
      const w = await waitRun([cA, cB], p.runId, 300_000);
      const d = await cB.ok(`/sessions/${s.id}`);
      const asst = d.messages.filter((m) => m.role === "assistant" && m.runId === p.runId);
      const dup = await dupMeter(p.runId);
      const startupLine = (logOf(C).match(/启动接管[^\n]*/g) ?? []).join(" | ");
      const metricsA = await fetch(A.base + "/api/metrics", { headers: { authorization: "Bearer stabp-metrics" } }).then((r) => r.text()).catch(() => "");
      const metricsC = await fetch(C.base + "/api/metrics", { headers: { authorization: "Bearer stabp-metrics" } }).then((r) => r.text()).catch(() => "");
      await term(C, 60_000);
      const m = (t) => (t.match(/^kumi_instance_id_conflicts_total[^\n]*/m) ?? ["（无）"])[0];
      const ok = (warnC !== null || warnA !== null) && w.run?.status === "completed" && asst.length === 1 && !dup.length;
      return { ok, detail: `C 启动 ${cStart}ms；告警 C ${warnC}ms A ${warnA}ms；C 启动收尾「${startupLine}」；运行 ${w.run?.status}（${w.ms}ms）；回答消息 ${asst.length} 条（${asst.map((x) => String(x.content).length + "字/" + (x.data?.stopReason ?? "")).join("，")}）；重复 meterKey ${dup.length}；指标 A ${m(metricsA)} C ${m(metricsC)}`, ids: { sessionId: s.id, runId: p.runId } };
    }, FILE);
  }

  const u = await pgq(DB, `select coalesce(sum("inputTokens"),0) i, coalesce(sum("cacheReadTokens"),0) c, count(*) n from usage_events`);
  const r = await pgq(DB, `select coalesce(sum("inputTokens"),0) i, count(*) n from runs`);
  log("用量 usage_events", u, "runs", r);
  log("全库重复 meterKey", await pgq(DB, `select "meterKey", count(*) n from usage_events where "meterKey" is not null group by 1 having count(*) > 1`));
} catch (e) {
  log("中止", e);
} finally {
  await Promise.all([term(A, 30_000), term(B, 30_000)]);
  if (!process.env.KEEP) rmSync(dir, { recursive: true, force: true });
}
