// 稳定性测试公用：服务起停 / kill -9、模型切换、登录、跟运行事件（首字、提问卡、确认卡、钩子）、取数核对
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// 被测 worktree 默认是本脚本所在的仓库；运行目录（数据副本、记录、一次性密码）默认 /tmp/stab，可用 STAB_W / STAB_ROOT 覆盖
export const W = process.env.STAB_W || new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
export const ROOT = process.env.STAB_ROOT || "/tmp/stab";
export const DATA = join(ROOT, "data");
export const DB = join(DATA, "kumi.sqlite");
export const WS = "ws_083e2f4b988b46a2a2f4077b5920c8b6";
// 假平台地址：别的分支同时在跑稳定性时换一个端口（fake.mjs 的 FAKE_PORT、setup.mjs 的 GATE_FAKE_URL 同一个；STAB_FAKE_URL 也认）
export const FAKE = process.env.STAB_FAKE_URL || process.env.GATE_FAKE_URL || "http://127.0.0.1:47311";
export const PROVIDERS = { ds: "provider_617f8b25af064e0a95283d3ad53f2b04", sonnet: "provider_783d893213474f6d8cafea9441ce6e51" };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...s) => console.error(`[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}]`, ...s);

const real = await import(W + "/scripts/gate/real.mjs");
export const { Client, scoreExpect } = real;
export const gate = await import(W + "/shared/eval-gate.ts");
export const ui = await import(W + "/shared/eval-ui.ts");
const cardMod = await import(W + "/shared/card-action.ts");

async function freePort() {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
}
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
function env(port) {
  const e = {};
  for (const k of SYSTEM) if (process.env[k]) e[k] = process.env[k];
  return {
    ...e, KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: DATA, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0",
    ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", MAX_CONCURRENT_RUNS: "50", MAX_RUNS_PER_WORKSPACE: "50", RATE_LIMIT_DISABLED: "1",
    // 触发场景要的服务设置（例如截断时限），JSON：STAB_SERVER_ENV='{"ONTOLOGY_LIVE_SLOW_TIMEOUT_MS":"6000"}'
    ...(process.env.STAB_SERVER_ENV ? JSON.parse(process.env.STAB_SERVER_ENV) : {}),
  };
}

export class Server {
  constructor() { this.port = 0; this.child = null; this.logFile = join(ROOT, "server.log"); }
  get base() { return `http://127.0.0.1:${this.port}`; }
  async start() {
    if (!this.port) this.port = await freePort();
    const child = spawn(process.execPath, [join(W, "dist/server.js"), "--production"], { cwd: W, env: env(this.port), stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    const onData = (d) => appendFileSync(this.logFile, d);
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    process.once("exit", () => child.exitCode === null && child.kill("SIGKILL"));
    const t0 = Date.now();
    for (let i = 0; i < 1200; i++) {
      if (child.exitCode !== null) throw new Error("服务退出，见 " + this.logFile);
      try { if ((await fetch(this.base + "/api/auth/status")).ok) return Date.now() - t0; } catch {}
      await sleep(100);
    }
    throw new Error("服务没起来");
  }
  async stop() {
    const c = this.child;
    if (!c || c.exitCode !== null) return;
    const exited = new Promise((r) => c.once("exit", r));
    c.kill("SIGTERM");
    await Promise.race([exited, sleep(20000)]);
    if (c.exitCode === null) { c.kill("SIGKILL"); await exited; }
  }
  async kill9() {
    const c = this.child;
    const exited = new Promise((r) => c.once("exit", r));
    c.kill("SIGKILL");
    await exited;
  }
}

/** 服务停着时切 Kumi 用的模型连接 */
export function setModel(model) {
  const db = new DatabaseSync(DB);
  try {
    const s = JSON.parse(db.prepare("SELECT settings FROM workspaces WHERE id = ?").get(WS).settings);
    s.assistant.providerId = PROVIDERS[model];
    db.prepare("UPDATE workspaces SET settings = ? WHERE id = ?").run(JSON.stringify(s), WS);
  } finally { db.close(); }
}

/** 对象存储（fs 驱动，DATA/artifacts）里的一份内容 */
export function blobText(ws, sha) {
  return readFileSync(join(DATA, "artifacts", ws, sha), "utf8");
}
/** 库里一格：超过 64 KB 转存成引用（{"$blob":"<sha>",…}，server/blobs/payload.ts）的取回原文，否则原样 */
export function payloadText(ws, text) {
  const m = typeof text === "string" && text.length < 4096 ? /^\{"\$blob":"([a-f0-9]{64})"/.exec(text) : null;
  return m ? blobText(ws, m[1]) : text;
}

export function dbAll(sql, ...args) {
  const db = new DatabaseSync(DB, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}

/** 往稳定性库里写（触发用例造数据用：往期对话摘要之类）；库是 setup 复制出来的副本 */
export function dbRun(sql, ...args) {
  const db = new DatabaseSync(DB);
  try { return db.prepare(sql).run(...args); } finally { db.close(); }
}

export function seedInfo() {
  return JSON.parse(readFileSync(join(ROOT, "seed.out"), "utf8").trim().split("\n").at(-1));
}

export async function fakeCtl(path) {
  return (await fetch(FAKE + "/__ctl/" + path)).json();
}

/** 按 form 给提问卡一个回答：选项按 pick 挑，挑不到选第一个（标了推荐的优先）；文字填 fill */
export function answerFor(data, pick, fill = "按你的建议来") {
  const props = data?.form?.properties ?? {};
  const values = {};
  for (const [name, p] of Object.entries(props)) {
    const opts = [...(p.oneOf ?? []).map((o) => ({ value: o.const, label: String(o.title ?? o.const) })), ...(p.enum ?? []).map((v) => ({ value: v, label: String(v) }))];
    const itemOpts = p.type === "array" ? [...(p.items?.oneOf ?? []).map((o) => ({ value: o.const, label: String(o.title ?? o.const) })), ...(p.items?.enum ?? []).map((v) => ({ value: v, label: String(v) }))] : [];
    if (opts.length) {
      const o = (pick && opts.find((x) => x.label.includes(pick) || String(x.value).includes(pick))) || opts.find((x) => /推荐|建议|recommended/i.test(x.label)) || opts[0];
      values[name] = o.value;
    } else if (itemOpts.length) {
      const o = (pick && itemOpts.find((x) => x.label.includes(pick))) || itemOpts[0];
      values[name] = [o.value];
    } else if (p.type === "boolean") values[name] = true;
    else if (p.type === "number" || p.type === "integer") values[name] = p.default ?? 1;
    else values[name] = p.default ?? fill;
  }
  return values;
}

export const questionCount = (data) => Object.keys(data?.form?.properties ?? {}).length || (data?.questions?.length ?? data?.fields?.length ?? 1);

/**
 * 发一条消息并跟到结束。o：{ onAsk: "stop"|"skip"|"answer", pick, onApproval: "stop"|"approve"|"reject", hook(e, st) → "stop"|"go"|undefined, timeoutMs, srv }
 * 返回 { runId, outcome, status, firstTextMs, firstCardMs, firstCardVisibleMs, firstEventMs, totalMs, asks:[{n, title}], approvals:[{tool}], events:[types] }
 */
export async function turn(c, sessionId, input, o = {}) {
  const t0 = Date.now();
  const body = o.body ?? { input, ...(o.references?.length ? { references: o.references } : {}) };
  const r = await c.api(`/sessions/${sessionId}/runs`, "POST", body, { raw: true });
  if (r.status >= 300) throw new Error(`发消息失败：${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return follow(c, r.body.runId, t0, o);
}

export async function follow(c, runId, t0, o = {}) {
  const st = { runId, t0, firstTextMs: null, firstCardMs: null, firstCardVisibleMs: null, firstEventMs: null, asks: [], approvals: [], events: [], buildModes: [], outcome: null, status: null, errors: [] };
  const deadline = Date.now() + (o.timeoutMs ?? 8 * 60_000);
  let after = 0;
  const handle = async (e) => {
    st.events.push(e.type);
    if (st.firstEventMs == null) st.firstEventMs = Date.now() - t0;
    if (e.type === "text_delta" && st.firstTextMs == null && String(e.data?.delta ?? "").trim()) st.firstTextMs = Date.now() - t0;
    // 首张卡片（首个有用内容，快速通道的目标是 3 秒内）：show_card 成功的结果到了
    if (e.type === "message_saved" && st.firstCardMs == null && e.data?.role === "toolResult" && e.data?.data?.toolName === "show_card" && !e.data?.data?.isError && e.data?.data?.details?.kind === "card") st.firstCardMs = Date.now() - t0;
    // 首个看得见的卡片元素（feat/card-speed）：卡片骨架（card_partial）、show_card 步骤开始时的占位（改动前就有）或卡片本身，取最早的
    const showCardStart = e.type === "tool_started" && (e.data?.name === "show_card" || e.data?.name === "展示卡片" || (e.data?.args && typeof e.data.args.type === "string" && typeof e.data.args.title === "string" && e.data.args.data));
    if (st.firstCardVisibleMs == null && (e.type === "card_partial" || showCardStart || st.firstCardMs != null)) st.firstCardVisibleMs = Date.now() - t0;
    if (e.type === "build_mode") st.buildModes.push(e.data);
    if (o.hook) {
      const v = await o.hook(e, st);
      if (v) return v;
    }
    if (e.type === "input_required") {
      st.asks.push({ n: questionCount(e.data), title: e.data?.title ?? e.data?.name ?? "", data: e.data });
      const mode = o.onAsk ?? "stop";
      if (mode === "stop" || st.asks.length > (o.maxAsks ?? 6)) return "stop";
      if (mode === "skip") await c.api(`/actions/${e.data.actionId}/answer`, "POST", { skipped: true }, { raw: true });
      else {
        const values = answerFor(e.data, o.pick);
        const a = await c.api(`/actions/${e.data.actionId}/answer`, "POST", { values }, { raw: true });
        if (a.status >= 300) { st.errors.push(`回答提问卡失败 ${a.status} ${JSON.stringify(a.body).slice(0, 200)}`); await c.api(`/actions/${e.data.actionId}/answer`, "POST", { skipped: true }, { raw: true }); }
      }
    }
    if (e.type === "approval_required") {
      st.approvals.push({ tool: e.data?.tool ?? e.data?.name ?? "", actionId: e.data?.actionId, args: e.data?.args });
      const mode = o.onApproval ?? "stop";
      if (mode === "stop") return "stop";
      if (mode === "hold") return "hold";
      await c.api(`/actions/${e.data.actionId}/decision`, "POST", { approved: mode === "approve", reason: mode === "reject" ? "不要这样做" : "" }, { raw: true });
    }
    return "go";
  };
  outer: while (Date.now() < deadline) {
    let res;
    try {
      res = await fetch(c.base + `/api/runs/${runId}/events?after=${after}`, { headers: c.headers(), signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())) });
    } catch {
      await sleep(1000);
      continue;
    }
    if (!res.ok) { await sleep(1000); const x = await c.api(`/runs/${runId}`, "GET", undefined, { raw: true }); if (x.body && !["running", "awaiting_approval", "queued"].includes(x.body.status)) { st.outcome = "finished"; st.status = x.body.status; break; } continue; }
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
          try { e = JSON.parse(data); } catch { continue; }
          if (e.type === "reconnect") throw new Error("reconnect");
          if (typeof e.id === "number") after = e.id;
          if (e.type === "run_finished") { st.events.push(e.type); st.outcome = "finished"; st.status = e.data?.status; break outer; }
          const v = await handle(e);
          if (v === "stop") {
            await c.api(`/runs/${runId}/cancel`, "POST", {}, { raw: true });
            st.outcome = "stopped";
            break outer;
          }
          if (v === "hold") { st.outcome = "held"; break outer; }
          if (v === "detach") { st.outcome = "detached"; break outer; }
        }
      }
    } catch (err) {
      if (String(err?.message) !== "reconnect") await sleep(500);
    } finally {
      reader.cancel().catch(() => {});
    }
    const x = await c.api(`/runs/${runId}`, "GET", undefined, { raw: true }).catch(() => ({}));
    if (x?.body && !["running", "awaiting_approval", "queued"].includes(x.body.status)) { st.outcome = "finished"; st.status = x.body.status; break; }
  }
  if (!st.outcome) { st.outcome = "timeout"; await c.api(`/runs/${runId}/cancel`, "POST", {}, { raw: true }).catch(() => {}); }
  if (st.outcome === "stopped") for (let i = 0; i < 40; i++) {
    const x = await c.api(`/runs/${runId}`, "GET", undefined, { raw: true });
    if (!x.body || !["running", "awaiting_approval"].includes(x.body.status)) break;
    await sleep(500);
  }
  st.totalMs = Date.now() - t0;
  return st;
}

/** 会话里这几次运行的明细：trace（回答 / 工具 / 卡片）、actions、tokens */
export async function collect(c, sessionId, runIds) {
  const detail = await c.api(`/sessions/${sessionId}`);
  const ids = new Set(runIds);
  const messages = (detail.messages ?? []).filter((m) => ids.has(m.runId));
  const sources = [];
  for (const r of detail.runs ?? []) if (ids.has(r.id)) for (const s of r.sources ?? []) sources.push(s);
  const actions = [];
  const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const runs = [];
  for (const id of ids) {
    const r = await c.api(`/runs/${id}`, "GET", undefined, { raw: true });
    runs.push(r.body);
    for (const a of r.body?.actions ?? []) actions.push(a);
    tokens.input += r.body?.inputTokens ?? 0;
    tokens.cacheRead += r.body?.cacheReadTokens ?? 0;
    tokens.cacheWrite += r.body?.cacheWriteTokens ?? 0;
    tokens.output += r.body?.outputTokens ?? 0;
    for (const s of Object.values(r.body?.subagents ?? {})) if (s && typeof s === "object" && "inputTokens" in s) tokens.input += s.inputTokens ?? 0;
  }
  const connectOffers = (detail.runs ?? []).filter((r) => ids.has(r.id)).flatMap((r) => (r.connectOffer?.offers ?? []).map((o) => o.label));
  const trace = gate.gateTraceOf(messages, { sources, actions: actions.map((a) => ({ ...a, args: parse(a.args), editedArgs: parse(a.editedArgs) })), connectOffers });
  return { detail, messages, trace, actions, tokens, runs };
}
const parse = (v) => { if (typeof v !== "string") return v ?? null; try { return JSON.parse(v); } catch { return v; } };

// ---------------------------------------------------------------- 文字核对

/** 文字里的数（去千分位；「1.6万」「29.16 万」换成元） */
export function numbersIn(text) {
  const out = [];
  const re = /(-?\d[\d,]*(?:\.\d+)?)\s*(万|w|k|K)?/g;
  for (const m of String(text).matchAll(re)) {
    let v = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(v)) continue;
    out.push(v);
    if (m[2] === "万" || m[2] === "w") out.push(v * 10000);
    if (m[2] === "k" || m[2] === "K") out.push(v * 1000);
  }
  return out;
}
export function hasNum(text, want, rel = 0.006, abs = 0.011) {
  return numbersIn(text).some((v) => Math.abs(v - want) <= Math.max(abs, Math.abs(want) * rel));
}

/** 实现细节外露：工具名、内部标识、字段键 */
export const LEAK = /\b(compute_metric|query_objects|describe_ontology|resolve_entity|show_card|ask_user|start_build|save_ontology|apply_platform_pack|search_assets|tool_?call|d11_[a-z_]+|p618_[a-z_]+|pts_[a-z_]+|omni_purchase|ontology_[a-f0-9]{8,}|integration_[a-f0-9]{8,}|provider_[a-f0-9]{8,}|usr_[a-f0-9]{8,})\b|函数调用|调用工具|工具调用/;
/** 让用户自己缩小范围 */
export const NARROW = /缩小(查询|时间)?范围|范围(太大|过大)|数据量(太大|过大)|请(换|选)(一个)?更短|超过(了)?(上限|限制)|无法一次(取|查)|narrow (down )?the (date )?range|too much data|範囲を(狭め|絞)/i;

export function appendRun(rec) {
  appendFileSync(join(ROOT, "runs.jsonl"), JSON.stringify(rec) + "\n");
}

export async function trash(c, ids) {
  for (const id of ids) await c.api(`/sessions/${id}`, "DELETE", undefined, { raw: true }).catch(() => {});
}
export async function clearMemory(c) {
  const mem = await c.api("/me/memory", "GET", undefined, { raw: true });
  for (const m of mem.body?.items ?? []) await c.api(`/me/memory/${m.id}`, "DELETE", undefined, { raw: true });
  return (mem.body?.items ?? []).length;
}
export function writeJson(p, v) { writeFileSync(p, JSON.stringify(v, null, 1)); }

/** 这几条消息里最后一张带「回复」按钮的卡片：返回 { stepId, actionId, state, label }（点主按钮；要选择的全选） */
export function lastCardAction(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const d = m.role === "toolResult" ? m.data ?? {} : null;
    const card = d && d.toolName === "show_card" && !d.isError && d.details?.kind === "card" ? d.details.card : null;
    if (!card) continue;
    const acts = (card.actions ?? []).filter((a) => a.kind === "reply");
    if (!acts.length) continue;
    const a = acts.find((x) => x.style === "primary" || x.primary) ?? acts[0];
    const data = card.data ?? {};
    let items = [];
    try { items = cardMod.cardItems(card).map((x) => x.id); } catch {}
    const state = a.requires === "selection" ? { selected: data.select === "single" ? items.slice(0, 1) : items } : {};
    return { stepId: d.toolCallId, actionId: a.id, state, label: a.label ?? a.title ?? a.id };
  }
  return null;
}

// ---------------------------------------------------------------- 多语言用例（ML-*）的结构判分（语言无关设计 §6.3：不用正则判意思）

const MAG = { 万: 1e4, 萬: 1e4, 만: 1e4, 억: 1e8, 亿: 1e8, 億: 1e8, 千: 1e3, 천: 1e3, k: 1e3, K: 1e3 };
/**
 * 和地区写法无关的数：每个数字串按「点是小数 / 逗号是小数」两种读法都给出（千分位可以是逗号、点、空格、窄空格、撇号），
 * 后面紧跟的量级字（万 / 萬 / 만 / 억 / 千 / 천 / k）再各乘一次。只认数字格式（结构化），不认任何词。
 */
export function numbersAnyFormat(text) {
  const out = [];
  const re = /(-?\d(?:[\d.,'’   ]*\d)?)\s*(万|萬|만|억|亿|億|千|천|k|K)?/g;
  for (const m of String(text).matchAll(re)) {
    const raw = m[1].replace(/[   '’]/g, "");
    const reads = new Set();
    reads.add(Number(raw.replace(/,/g, ""))); // 1,234.56
    reads.add(Number(raw.replace(/\./g, "").replace(",", "."))); // 1.234,56
    for (const v of reads) {
      if (!Number.isFinite(v)) continue;
      out.push(v);
      if (m[2]) out.push(v * MAG[m[2]]);
    }
  }
  return out;
}
export function hasNumAny(text, want, rel = 0.006, abs = 0.011) {
  return numbersAnyFormat(text).some((v) => Math.abs(v - want) <= Math.max(abs, Math.abs(want) * rel));
}

/** 提问卡里给用户看的文字（标题、问题、选项），判它的文字系统用 */
export function askText(data) {
  const props = data?.form?.properties ?? {};
  const parts = [data?.title, data?.description, data?.form?.title, data?.form?.description];
  for (const p of Object.values(props)) parts.push(p.title, p.description, ...(p.oneOf ?? []).map((o) => o.title), ...(p.items?.oneOf ?? []).map((o) => o.title));
  for (const q of data?.questions ?? []) parts.push(q.question ?? q.title, ...(q.options ?? []).map((o) => o.label ?? o.title ?? o));
  return parts.filter((x) => typeof x === "string").join("\n");
}

/**
 * 结构判分：卡片核对分数（引用解析率）、工具调用序列、提问卡 / 确认卡事件、搭建入口、回答与提问卡的文字系统。
 * 返回的对象原样写进 runs.jsonl 的 extra.struct（server/evals/multilingual/run-declare.ts 汇总声明遵守率时也读它）。
 */
export function structural(st, col) {
  const t = col.trace;
  let grounding = null;
  if (t.cards.length) {
    const g = ui.cardGrounding(ui.observeUi(col.messages, { preview: false }));
    if (g) grounding = { verified: g.verified, checked: g.checked, score: +g.score.toFixed(3) };
  }
  const reply = t.answer || t.reply || "";
  const asks = st.asks ?? [];
  const script = (s) => (gate.detectScript ? gate.detectScript(s) : null);
  return {
    tools: t.tools.map((x) => x.name + (x.isError ? "!" : "")).slice(0, 40),
    toolErrors: t.tools.filter((x) => x.isError).length,
    cards: t.cards.length,
    grounding,
    asks: asks.length,
    approvals: (st.approvals ?? []).length,
    buildModes: (st.buildModes ?? []).map((b) => b?.kind ?? b?.mode ?? null),
    replyScript: reply.trim() ? script(reply) : null,
    askScript: asks.length ? script(askText(asks[0].data)) : null,
    status: st.status ?? st.outcome,
    declared: declaredArgs(t),
  };
}

/** 主模型在工具参数里声明了什么（E-declare 的原始材料）：取数 / 卡片 / 提问工具的参数键名、期间类字段、$ref 引用个数 */
function declaredArgs(t) {
  const out = [];
  for (const x of t.tools) {
    if (!["compute_metric", "query_objects", "show_card", "ask_user"].includes(x.name)) continue;
    const a = x.args && typeof x.args === "object" ? x.args : {};
    const refs = JSON.stringify(a).match(/"\$ref"/g)?.length ?? 0;
    out.push({ tool: x.name, ok: !x.isError, keys: Object.keys(a).sort(), period: a.period ?? a.range ?? null, periodKind: a.periodKind ?? null, scope: a.scope ?? null, basis: a.basis ?? null, refs });
  }
  return out;
}
