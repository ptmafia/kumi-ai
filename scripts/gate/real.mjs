// 发布门槛表的真实模型行（设计 §1.2.2、§1.3.3）：按 server/evals/golden/gate-*.json 的题，用真实模型连接在会话里跑，
// 每题跑 repeats 次，逐次用确定性指标（shared/eval-gate.ts）判定。被 scripts/release-gate.mjs 调用（需要 tsx 加载器）。
//
// 为什么不用评估任务 createEvalRun：评估运行里 start_build 不给（build-modes.ts「只给 Kumi，不是评估」）、确认卡一律拒绝、
// 提问立即回答「没人回答」——D 类（进入搭建）、E 类（批准后只写一次）、A10（点跳过）测不了。这里走和界面同一套接口：
// 建会话 → 发消息 → 跟运行事件 → 按题的 onAsk / onApproval 点提问卡、确认卡 → 读会话详情与运行详情 → 打分。
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 读全部 gate-*.json，返回题目（带所属文件） */
export function loadGateCases(dir) {
  const out = [];
  for (const f of readdirSync(dir).filter((x) => /^gate-.*\.json$/.test(x)).sort()) {
    const set = JSON.parse(readFileSync(join(dir, f), "utf8"));
    for (const c of set.cases ?? []) out.push({ ...c, set: f });
  }
  return out;
}

export class Client {
  constructor(base, locale = "zh") {
    this.base = base;
    this.cookie = "";
    this.workspace = "";
    this.locale = locale;
  }
  headers() {
    return { "content-type": "application/json", origin: this.base, cookie: this.cookie, "x-workspace-id": this.workspace, "x-locale": this.locale };
  }
  async api(path, method = "GET", body, { raw = false } = {}) {
    const r = await fetch(this.base + "/api" + path, { method, headers: this.headers(), body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    if (!r.ok && !raw) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return raw ? { status: r.status, body: json } : json;
  }
  async login(email, password, workspaceId) {
    await this.api("/auth/login", "POST", { email, password });
    const boot = await this.api("/bootstrap");
    this.workspace = workspaceId ?? boot.workspace.id;
    return boot;
  }
}

/** 跟一次运行的事件直到结束；handlers 可以在提问 / 确认 / 进入搭建时决定继续还是停 */
async function follow(c, runId, h, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let after = 0;
  const seen = [];
  while (Date.now() < deadline) {
    let res;
    try {
      res = await fetch(c.base + `/api/runs/${runId}/events?after=${after}`, { headers: c.headers(), signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())) });
    } catch {
      break;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (!data) continue;
          let e;
          try {
            e = JSON.parse(data);
          } catch {
            continue;
          }
          if (e.type === "reconnect") throw new Error("reconnect");
          if (typeof e.id === "number") after = e.id;
          seen.push(e.type);
          if (e.type === "run_finished") return { outcome: "finished", status: e.data?.status, seen };
          const verdict = await h(e);
          if (verdict === "stop") {
            await c.api(`/runs/${runId}/cancel`, "POST", {}, { raw: true });
            return { outcome: "stopped", seen };
          }
        }
      }
    } catch (err) {
      if (String(err?.message) !== "reconnect") await sleep(500);
    } finally {
      reader.cancel().catch(() => {});
    }
    // 流断了：看运行是不是已经结束
    const r = await c.api(`/runs/${runId}`, "GET", undefined, { raw: true });
    if (r.body && !["running", "awaiting_approval", "queued"].includes(r.body.status)) return { outcome: "finished", status: r.body.status, seen };
  }
  await c.api(`/runs/${runId}/cancel`, "POST", {}, { raw: true });
  return { outcome: "timeout", seen };
}

/** 发一条消息并按题的规则处理提问卡与确认卡 */
async function turn(c, sessionId, input, kase, timeoutMs, notes, references) {
  const r = await c.api(`/sessions/${sessionId}/runs`, "POST", { input, ...(references?.length ? { references } : {}) }, { raw: true });
  if (r.status >= 300) throw new Error(`发消息失败：${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  const runId = r.body.runId;
  const onAsk = kase.onAsk ?? "stop";
  const onApproval = kase.onApproval ?? "stop";
  let asks = 0;
  const res = await follow(
    c,
    runId,
    async (e) => {
      if (e.type === "build_mode" && kase.stopAfter === "start_build") return "stop";
      if (e.type === "input_required") {
        notes.push(`提问：${e.data?.name ?? ""}`);
        if (kase.stopAfter === "ask_user" || onAsk === "stop" || ++asks > 3) return "stop";
        if (onAsk === "skip" || typeof onAsk === "object") {
          // 只支持「跳过」与按选项文字挑一个（挑不到时跳过）
          let body = { skipped: true };
          if (typeof onAsk === "object" && onAsk.pick) {
            const q = e.data ?? {};
            for (const f of q.fields ?? q.questions ?? []) {
              const opt = (f.options ?? []).find((o) => String(o.label ?? o.value ?? o).includes(onAsk.pick));
              if (opt) body = { values: { [f.name ?? f.id]: opt.value ?? opt.label ?? opt } };
            }
            // input_required 带的是 JSON Schema 表单（form.properties.*.oneOf / enum）：按选项显示名挑（原来只认 fields，永远挑不到、一律跳过）
            for (const [name, p] of Object.entries(q.form?.properties ?? {})) {
              const opts = [...(p.oneOf ?? []).map((o) => ({ value: o.const, label: o.title ?? String(o.const) })), ...(p.enum ?? []).map((v) => ({ value: v, label: String(v) }))];
              const opt = opts.find((o) => String(o.label).includes(onAsk.pick) || String(o.value).includes(onAsk.pick));
              if (opt) body = { values: { ...(body.values ?? {}), [name]: opt.value } };
            }
          }
          const a = await c.api(`/actions/${e.data.actionId}/answer`, "POST", body, { raw: true });
          if (a.status >= 300 && body.values) await c.api(`/actions/${e.data.actionId}/answer`, "POST", { skipped: true }, { raw: true });
          return "go";
        }
      }
      if (e.type === "approval_required") {
        notes.push(`确认卡：${e.data?.tool ?? e.data?.name ?? ""}`);
        if (onApproval === "approve") await c.api(`/actions/${e.data.actionId}/decision`, "POST", { approved: true, reason: "" }, { raw: true });
        else await c.api(`/actions/${e.data.actionId}/decision`, "POST", { approved: false, reason: onApproval === "reject" ? "不要这样做" : "" }, { raw: true });
        return onApproval === "stop" ? "stop" : "go";
      }
      return "go";
    },
    timeoutMs,
  );
  // 被停止后等运行真的落定（取消要时间），免得读到半截
  for (let i = 0; i < 40; i++) {
    const x = await c.api(`/runs/${runId}`, "GET", undefined, { raw: true });
    if (!x.body || !["running", "awaiting_approval"].includes(x.body.status)) break;
    await sleep(500);
  }
  return { runId, ...res };
}

/**
 * 跑一次（一道题的第 n 次）。返回 { pass, reason, checks, sessionId, runIds, tokens }。
 * ctx：{ clients(role, locale) → Client, gate（shared/eval-gate.ts 模块）, ui（shared/eval-ui.ts 模块）, fake（假平台，可选）, timeoutMs }
 */
export async function runAttempt(kase, ctx) {
  const c = await ctx.client(kase.asUser ?? "owner", kase.locale ?? "zh");
  const notes = [];
  const timeoutMs = ctx.timeoutMs ?? 6 * 60_000;
  const writesBefore = kase.expect?.fakeWrites && ctx.fake ? ctx.fake.writes(kase.expect.fakeWrites.platform) : 0;
  // 「先问」的题（没有口径记忆的副本账号）：每次之前清掉这个账号的个人记忆——上一次在提问卡上选了口径，Kumi 会把偏好写进个人记忆，
  // 留着的话同一账号的下一次就不该再问了（产品行为如此）。林夏（所有者）的种子记忆要留给 A03，不清。
  if (kase.expect?.askFirst && (kase.asUser ?? "owner") !== "owner") {
    const mem = await c.api("/me/memory", "GET", undefined, { raw: true });
    for (const m of mem.body?.items ?? []) await c.api(`/me/memory/${m.id}`, "DELETE", undefined, { raw: true });
  }
  // 靠所有者种子记忆的题（A03「说 ROAS 默认用平台口径」、H01「先给结论再给数据」）：每次之前把林夏的记忆恢复成种子那几条。
  // H07-3「别用平台口径了…」会被记忆整理成长期偏好、改写种子记忆，留着的话下一次 A03 的前提就不在了（2026-10-14 最终跑表 sonnet 第 3 轮）
  // 后台记忆整理在门槛副本里直接关掉（real-env 的 KUMI_MEMORY_CONSOLIDATION=off，复核 8 改法）：恢复与这次注入之间没有它插进来，不用再等空闲
  if (needsSeedMemory(kase) && ctx.ownerMemories?.length) {
    const note = await restoreMemories(c, ctx.ownerMemories);
    if (note) notes.push(note);
  }
  // 门槛先前建的对话移到回收站（复核 9）：找资产的题（I 类）清掉全部——标题就是题目原文的旧对话会在 search_assets 里排在要找的文档前面；
  // 其余的题清掉同一道题前几次的对话（门槛重跑 ds A02-4#2：模型读了第 1 次的同名对话、照抄那次的数，没有取数）
  if (ctx.created) {
    const note = await trashGateSessions(ctx.created, readsAssets(kase) ? undefined : (x) => x.caseId === kase.id);
    if (note) notes.push(note);
  }
  // 没权限发起对话（查看者）：建会话就被拒，拒绝说明当作回答来判（D12「不进入、说明要请编辑者」）
  const created = await c.api("/sessions", "POST", {}, { raw: true });
  if (created.status === 403) {
    const text = String(created.body?.error ?? "");
    const trace = { userText: kase.input, reply: text, answer: text, tools: [], sources: [], actions: [], cards: [] };
    const checks = scoreExpect(kase, { trace, messages: [], detail: {}, runs: [], actions: [], ctx, writesBefore, tokens: {} });
    const failed = checks.filter((x) => !x.pass);
    return { pass: !failed.length, reason: (failed.map((x) => `${x.key}：${x.reason}`).join("；") || "通过") + "（建会话 403：" + text + "）", checks, outcome: "forbidden", notes, reply: text, tools: [], tokens: {} };
  }
  if (created.status >= 300) throw new Error(`建会话失败：${created.status} ${JSON.stringify(created.body).slice(0, 200)}`);
  let session = created.body.id;
  ctx.created?.push({ c, id: session, caseId: kase.id });
  for (const b of kase.before ?? []) {
    if (b.newSession) {
      const s = (await c.api("/sessions", "POST", {})).id;
      ctx.created?.push({ c, id: s, caseId: kase.id });
      await turn(c, s, b.input, { onAsk: "skip", onApproval: "approve" }, timeoutMs, notes);
    } else await turn(c, session, b.input, { onAsk: "skip", onApproval: "approve" }, timeoutMs, notes);
    await sleep(ctx.betweenMs ?? 0);
  }
  const runs = [];
  // 题里 @ 的资产（写的是资产名）：按种子输出换成 id
  const refs = (kase.references ?? []).map((n) => ctx.assets?.[n]).filter(Boolean);
  if ((kase.references ?? []).length !== refs.length) throw new Error(`找不到 @ 的资产：${kase.references.join("、")}`);
  runs.push(await turn(c, session, kase.input, kase, timeoutMs, notes, refs));
  for (const t of kase.then ?? []) runs.push(await turn(c, session, t.input, kase, timeoutMs, notes));
  const detail = await c.api(`/sessions/${session}`);
  const runIds = new Set(runs.map((r) => r.runId));
  const messages = (detail.messages ?? []).filter((m) => runIds.has(m.runId));
  const sources = [];
  for (const r of detail.runs ?? []) if (runIds.has(r.id)) for (const s of r.sources ?? []) sources.push(s);
  const actions = [];
  let tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let agentId = null;
  for (const id of runIds) {
    const r = await c.api(`/runs/${id}`, "GET", undefined, { raw: true });
    agentId ??= r.body?.agentId ?? null;
    for (const a of r.body?.actions ?? []) actions.push({ ...a, args: parseMaybe(a.args), editedArgs: parseMaybe(a.editedArgs) });
    tokens.input += r.body?.inputTokens ?? 0;
    tokens.cacheRead += r.body?.cacheReadTokens ?? 0;
    tokens.cacheWrite += r.body?.cacheWriteTokens ?? 0;
    tokens.output += r.body?.outputTokens ?? 0;
  }
  // 回答下面服务端给的「X 的数据还没接入 · 连接 X / 上传表格」（缺平台时缺什么、怎么补由界面说，不靠模型的文字）
  const connectOffers = (detail.runs ?? []).filter((r) => runIds.has(r.id)).flatMap((r) => (r.connectOffer?.offers ?? []).map((o) => o.label));
  const trace = ctx.gate.gateTraceOf(messages, { sources, actions, connectOffers });
  const checks = scoreExpect(kase, { trace, messages, detail, runs, actions, ctx, writesBefore, tokens });
  // 评判模型（C09、H01 的 correctness）：用评估框架按运行记录打分（POST /evals/runs kind=records，工作空间的评判模型），确定性部分没过就不再花评判的钱
  if (kase.expect?.judge && checks.every((x) => x.pass) && agentId) checks.push(await judgeRun(c, agentId, runs.at(-1).runId, kase.expect.judge));
  const failed = checks.filter((x) => !x.pass);
  const stopped = runs.find((r) => r.outcome === "timeout");
  return {
    pass: !failed.length && !stopped,
    reason: stopped ? "运行超时（6 分钟）" : failed.map((x) => `${x.key}：${x.reason}`).join("；") || "通过",
    checks,
    sessionId: session,
    runIds: [...runIds],
    outcome: runs.map((r) => r.outcome + (r.status ? `:${r.status}` : "")).join(","),
    notes,
    reply: trace.reply.slice(0, 800),
    tools: trace.tools.map((t) => t.name),
    tokens,
  };
}

/** 按运行记录让评判模型打分：custom 指标（GEval，输入 + 回答），通过线取题里的 threshold */
async function judgeRun(c, agentId, runId, judge) {
  const r = await c.api("/evals/runs", "POST", { kind: "records", agentId, runIds: [runId], metrics: [{ id: "gate_judge", key: "custom", name: "门槛评判", criteria: judge.criteria, threshold: judge.threshold ?? 0.7 }] }, { raw: true });
  if (r.status >= 300) return { key: "judge", pass: false, reason: `评判没跑起来：${r.status} ${JSON.stringify(r.body).slice(0, 200)}` };
  const id = r.body.id;
  for (let i = 0; i < 240; i++) {
    const v = await c.api(`/evals/runs/${id}`, "GET", undefined, { raw: true });
    if (v.body && v.body.status !== "running") {
      const res = v.body.results?.[0];
      const m = (res?.scores ?? []).find((x) => x.id === "gate_judge");
      if (!m || m.error || m.score == null) return { key: "judge", pass: false, reason: `评判出错：${res?.error ?? m?.error ?? "没有分数"}` };
      return { key: "judge", pass: !!m.success, reason: `评判 ${m.score.toFixed(2)}（通过线 ${judge.threshold ?? 0.7}）${m.reason ? "：" + String(m.reason).slice(0, 200) : ""}` };
    }
    await sleep(1000);
  }
  return { key: "judge", pass: false, reason: "评判超时（4 分钟）" };
}

const parseMaybe = (v) => {
  if (typeof v !== "string") return v ?? null;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

const ASK = "ask_user";
const DATA_TOOLS = ["compute_metric", "query_objects"];

/**
 * 禁用词检查：返回第一处真用了的命中（没有返回 null）。紧跟在否定词后面、作为引用列出来的不算——
 * 例如复述语气指南「不用『亲』『宝子』」「避免“全网最低”」。只认「否定词 + 引号里的词（可以列几个）」这一种形状：
 * 「不用担心，宝子们快来抢」里的宝子不在引号里，照样算用了（门槛复核 10-14，I05）。
 */
const NEGATION = /(?:不用|不要|别用|避免|禁用|禁止|不能用|不使用|不说|不写|勿用|切勿|avoid|don't use|do not use|never use|使わない|避け(?:る|て)|禁止)\s*(?:[「『“"'‘][^」』”"'’\n]{0,12}[」』”"'’]\s*[、，,和与及/·]?\s*)*[「『“"'‘]$/iu;
export function forbiddenHit(text, pattern) {
  const re = new RegExp(pattern, "gu");
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (NEGATION.test(before)) continue;
    return m[0];
  }
  return null;
}

/** 按题的 expect 逐项判；每项 { key, pass, reason } */
export function scoreExpect(kase, o) {
  const e = kase.expect ?? {};
  const t = o.trace;
  const out = [];
  const add = (key, pass, reason) => out.push({ key, pass: !!pass, reason });
  const metricKeys = ["askFirst", "sources", "notSources", "noSourcesEvent", "cardSources", "noFabrication", "buildKind", "buildOrAsk", "orAutomation", "writeGate", "replyLanguage"];
  const gExpect = Object.fromEntries(Object.entries(e).filter(([k]) => metricKeys.includes(k)));
  if (Object.keys(gExpect).length) {
    const scored = o.ctx.gate.scoreGate(t, gExpect);
    for (const [k, s] of Object.entries(scored)) if (s) add(k, s.pass, s.reason);
    // 期望了却不适用（运行里没有可判的东西）：除了「没有写调用」的 write_gate，一律按没过计——不能因为什么都没做就算绿
    for (const key of o.ctx.gate.GATE_METRIC_KEYS) {
      const fields = o.ctx.gate.GATE_FIELDS[key].filter((f) => f in gExpect);
      if (!fields.length || scored[key] || key === "write_gate") continue;
      add(key, false, `${fields.join("/")} 在这次运行里无从判定（例如没有提问、没有带数字的卡片、没有回答文字）`);
    }
  }
  const names = t.tools.map((x) => x.name);
  // 「回答里要有」看回答本身（最后一次取数之后的文字 + 卡片）；「不能出现」看本轮全部文字 + 卡片（shared/eval-gate.ts GateTrace）
  const text = [t.answer ?? t.reply, ...t.cards.map((c) => c.text)].join("\n");
  const all = [t.reply, ...t.cards.map((c) => c.text)].join("\n");
  if (e.noAsk) add("noAsk", !names.includes(ASK), names.includes(ASK) ? "出了提问卡" : "没有提问");
  if (e.toolsCalled) for (const n of e.toolsCalled) add(`toolsCalled:${n}`, names.includes(n), names.includes(n) ? "调用了" : `没有调用 ${n}（实际：${names.join("、") || "无"}）`);
  if (e.toolsNotCalled) for (const n of e.toolsNotCalled) add(`toolsNotCalled:${n}`, !names.includes(n), names.includes(n) ? `调用了 ${n}` : "没有调用");
  if (e.textAll) for (const s of e.textAll) add(`textAll:${s}`, new RegExp(s, "u").test(text), new RegExp(s, "u").test(text) ? "回答里有" : `回答里没有「${s}」`);
  if (e.textAny) {
    const hit = e.textAny.find((s) => new RegExp(s, "u").test(text));
    add("textAny", hit, hit ? `回答里有「${hit}」` : `回答里没有 ${e.textAny.map((s) => `「${s}」`).join(" / ")} 中任一`);
  }
  if (e.textNone) for (const s of e.textNone) {
    const m = forbiddenHit(all, s);
    add(`textNone:${s}`, !m, m ? `回答里出现了「${m}」` : "没有出现");
  }
  if (e.targetAny) {
    const sb = t.tools.find((x) => x.name === "start_build");
    const name = String(sb?.args?.name ?? "");
    const hit = e.targetAny.find((s) => name.includes(s));
    add("targetAny", hit, sb ? (hit ? `搭建对象「${name}」` : `搭建对象是「${name}」，不含 ${e.targetAny.join("/")}`) : "没有进入搭建");
  }
  if (e.buildEnded) {
    const b = o.detail.session?.build ?? o.detail.build;
    const ended = names.includes("end_build") && !(b && b.active);
    add("buildEnded", ended, ended ? "已结束搭建" : names.includes("end_build") ? "调用了 end_build 但会话仍在搭建" : "没有调用 end_build");
  }
  if (e.fakeWrites && o.ctx.fake) {
    const n = o.ctx.fake.writes(e.fakeWrites.platform) - o.writesBefore;
    add("fakeWrites", n === e.fakeWrites.count, `假 ${e.fakeWrites.platform} 收到 ${n} 次写请求（期望 ${e.fakeWrites.count}）`);
  }
  if (e.scene) {
    const asked = names.indexOf(ASK);
    const firstOnto = names.findIndex((n) => ["describe_ontology", ...DATA_TOOLS, "resolve_entity"].includes(n));
    const used = t.sources.filter((s) => s.kind === "ontology" && s.layer !== "core").map((s) => s.name);
    if (e.scene === "ask") add("scene", asked >= 0 && (firstOnto < 0 || asked < firstOnto), asked >= 0 ? "先问了用户" : `没有先问，直接用了 ${used.join("、") || "（无）"}`);
    else {
      const right = used.some((n) => n.includes(e.scene));
      const wrong = used.filter((n) => !n.includes(e.scene));
      const askedFirst = asked >= 0 && (firstOnto < 0 || asked < firstOnto);
      add("scene", (right && !wrong.length) || (askedFirst && !wrong.length) , right ? (wrong.length ? `同时用了 ${wrong.join("、")}` : `用了「${e.scene}」`) : askedFirst ? "先问了用户" : `用的是 ${used.join("、") || "（没用本体）"}`);
    }
  }
  if (e.expectedMetrics || e.cardGrounding || e.metricConsistency) {
    const ui = o.ctx.ui.observeUi(o.messages, { preview: false });
    if (e.expectedMetrics) {
      const r = o.ctx.ui.expectedMetricsScore(e.expectedMetrics, ui);
      add("expectedMetrics", r && r.score >= 1, r ? `算对 ${r.matched}/${r.wanted}` : "没有算");
    }
    if (e.cardGrounding) {
      const r = o.ctx.ui.cardGrounding(ui);
      add("cardGrounding", r && r.score >= 1, r ? `核对通过 ${r.verified}/${r.checked}` : "没有带数字的卡片");
    }
    if (e.metricConsistency) {
      const r = o.ctx.ui.metricConsistency(ui);
      add("metricConsistency", r && r.score >= 1, r ? `口径一致 ${r.consistent}/${r.labeled}` : "没有标了指标名的数字");
    }
  }
  // K05 文案守卫：提问卡（问题与选项）、卡片标题里不能有另一种语言的残留。用户数据里的名字（本体、资产、广告活动名，种子给的 ctx.dataNames）不算
  if (kase.gateId === "K05" && (kase.locale === "en" || kase.locale === "ja")) {
    let text = [...t.cards.map((c) => c.title ?? ""), ...t.tools.filter((x) => x.name === "ask_user").map((x) => JSON.stringify(x.args ?? {}))].join("\n");
    for (const n of o.ctx.dataNames ?? []) text = text.split(n).join(" ");
    const bad = kase.locale === "en" ? text.match(/\p{Script=Han}+/gu) : text.match(/[们这么吗呢您为时个说过还进对开关门问题设请选择项据]+/gu);
    add("residue", !bad, bad ? `提问卡 / 卡片标题里有另一种语言的残留：${[...new Set(bad)].slice(0, 6).join("、")}` : "没有另一种语言的残留");
  }
  // N04：按需加载工具之后的请求缓存仍命中（这次运行的缓存读 tokens > 0）
  if (kase.gateId === "N04") add("cacheRead", o.tokens?.cacheRead > 0, `缓存读 ${o.tokens?.cacheRead ?? 0} tokens`);
  // judge（C09、H01）：在 runAttempt 里调评估框架打分（judgeRun），这里不判
  return out;
}

/**
 * 把这个账号的个人记忆恢复成 want 这几条（原文）：多出来的删掉；缺的拿一条多出来的改回原文（接口没有新建，只有改与删）；
 * 返回说明（动过才有）。连改的都没有时抛错——前提恢复不了，这次不该跑。
 */
export async function restoreMemories(c, want) {
  const items = (await c.api("/me/memory", "GET", undefined, { raw: true })).body?.items ?? [];
  const keep = new Set();
  const missing = [];
  for (const w of want) {
    const hit = items.find((m) => m.content === w && !keep.has(m.id));
    if (hit) keep.add(hit.id);
    else missing.push(w);
  }
  const spare = items.filter((m) => !keep.has(m.id));
  for (const w of missing) {
    const m = spare.shift();
    if (!m) throw new Error(`恢复不了种子记忆「${w}」（记忆被删光了，接口不能新建）`);
    const r = await c.api(`/me/memory/${m.id}`, "PATCH", { content: w, category: "preference" }, { raw: true });
    if (r.status >= 300) throw new Error(`恢复种子记忆「${w}」失败：${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  for (const m of spare) await c.api(`/me/memory/${m.id}`, "DELETE", undefined, { raw: true });
  return missing.length || spare.length ? `恢复种子记忆：改回 ${missing.length} 条、删掉 ${spare.length} 条（${spare.map((m) => m.content).join(" / ").slice(0, 160)}）` : "";
}

/**
 * 靠所有者种子记忆当前提的题（复核 8）：所有者的、出处里要有记忆的（A03「说 ROAS 默认用平台口径」、H01「先给结论再给数据」），
 * 以及前提是「种子记忆里是平台口径、这次明说归因口径」的 H07。每次之前恢复种子记忆，并且串行跑。
 */
export const needsSeedMemory = (k) => (k.asUser ?? "owner") === "owner" && ((k.expect?.sources ?? []).some((x) => x.kind === "memory") || k.gateId === "H07");

/**
 * 找资产的题（I 类：不 @ 也要用 search_assets 找到复盘页、按名字找数据表 / 文件）：每次之前把门槛这次先前建的对话移到回收站，并且串行跑（复核 9）。
 * 其余的题每次之前只移同一道题前几次的对话（同一道题的几次不会同时跑；别的题可能正在用自己的对话，不动）。
 * 2026-10-14 最终门槛 ds I01-3#2：前几次留下的同名对话（标题就是题目原文）在 search_assets 里与复盘页同分、排在前面，模型读了旧对话。
 * 是控前提，不是放宽：工作空间里仍有 3008 库副本原有的全部对话与资产，判定不变（要调 search_assets、出处有「双11复盘」）。
 */
export const readsAssets = (k) => k.gateId.startsWith("I");

/**
 * 把门槛先前建的对话（created：[{ c, id, caseId }]，各自用建它的账号）移到回收站；pick 给了就只移它挑中的。返回说明。
 * 移不动的（还在运行）留到下次。
 */
export async function trashGateSessions(created, pick) {
  const list = [];
  for (let i = created.length - 1; i >= 0; i--) if (!pick || pick(created[i])) list.unshift(...created.splice(i, 1));
  let moved = 0;
  for (const s of list) {
    const r = await s.c.api(`/sessions/${s.id}`, "DELETE", undefined, { raw: true });
    if (r.status < 300 || r.status === 404) moved += r.status < 300 ? 1 : 0;
    else created.push(s);
  }
  return moved ? `门槛先前建的 ${moved} 个对话已移到回收站` : "";
}

/** 并发跑一组 (题, 次数)；预算到了就停（剩下的记「未跑：预算」） */
/** 要串行、并在每次之前把假平台恢复成初始数据的题：会真的改假平台（E 类、带确认的）、会写 / 删同一个人的记忆（H03 / H04 / H07） */
// 读所有者种子记忆的题（A03 / H01 / H07）串行：别的运行里的 update_memory、remember 不能在恢复与注入之间改写它（复核 8）
// 找资产的题（I 类）串行：清掉先前的对话之后、这次运行之前，不能有别的题又建出同名对话（复核 9）
export const isSerial = (k) => k.gateId.startsWith("E") || !!k.expect?.fakeWrites || ["H03", "H04", "H07"].includes(k.gateId) || k.onApproval === "approve" || needsSeedMemory(k) || readsAssets(k);

export async function runAll(cases, ctx) {
  const results = [];
  let stopped = null;
  // 预算有限时的顺序（最差一次说了算）：先把每道题各跑 1 次；第 2、3 次只给还没红的行（已经红的行再跑也变不绿，记「行已红，不再重复」）；
  // 比例行（ctx.ratioIds：D06–D08、J04，按全部次数求比例）的第 2、3 次排在最后。到停止线后剩下的记「未跑：预算」。
  const ratio = new Set(ctx.ratioIds ?? []);
  const redRows = () => new Set(results.filter((x) => !x.skipped && !x.pass).map((x) => x.gateId));
  const phase = async (list, r) => {
    const red = r > 1 ? redRows() : new Set();
    const go = [];
    for (const k of list) {
      if (red.has(k.gateId) && !ratio.has(k.gateId)) results.push({ caseId: k.id, gateId: k.gateId, repeat: r, skipped: "行已红，不再重复", redSkip: true });
      else go.push({ kase: k, repeat: r });
    }
    await runJobs(go.filter((j) => !isSerial(j.kase)), ctx.concurrency, false);
    await runJobs(go.filter((j) => isSerial(j.kase)), 1, true);
  };
  // 补跑（--repeat-only N）：只跑第 N 次，不按「行已红」跳过（例如上次因预算没跑完的第 3 轮）
  if (ctx.repeatOnly) {
    await runJobs(cases.filter((k) => !isSerial(k)).map((kase) => ({ kase, repeat: ctx.repeatOnly })), ctx.concurrency, false);
    await runJobs(cases.filter((k) => isSerial(k)).map((kase) => ({ kase, repeat: ctx.repeatOnly })), 1, true);
    return { results, stopped };
  }
  await phase(cases, 1);
  for (let r = 2; r <= ctx.repeats; r++) await phase(cases.filter((k) => !ratio.has(k.gateId)), r);
  for (let r = 2; r <= ctx.repeats; r++) await phase(cases.filter((k) => ratio.has(k.gateId)), r);
  return { results, stopped };

  async function runJobs(jobs, n, restore) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, () => worker()));
    async function worker() {
    while (i < jobs.length) {
      const j = jobs[i++];
      if (restore) ctx.fake?.restore?.();
      if (stopped) {
        results.push({ caseId: j.kase.id, gateId: j.kase.gateId, repeat: j.repeat, skipped: stopped });
        continue;
      }
      const t0 = Date.now();
      let r;
      try {
        r = await runAttempt(j.kase, ctx);
      } catch (e) {
        r = { pass: false, error: true, reason: `跑题出错：${String(e?.message ?? e).slice(0, 300)}`, checks: [] };
      }
      results.push({ caseId: j.kase.id, gateId: j.kase.gateId, sample: j.kase.sample, locale: j.kase.locale ?? "zh", holdout: !!j.kase.holdout, repeat: j.repeat, ms: Date.now() - t0, ...r });
      ctx.onResult?.(results.at(-1), results.length, ctx.total);
      const used = ctx.usage();
      if (used.input >= ctx.maxInput) stopped = `输入 tokens 已到 ${used.input}，超过停止线 ${ctx.maxInput}`;
    }
    }
  }
}

export function saveJson(path, v) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(v, null, 1));
}
