/**
 * 假的 Ptengine MCP 服务（Ptengine 数据包的测试用）：本地 http 服务，按 streamable HTTP 的 JSON 响应回 JSON-RPC。
 * 工具清单与 inputSchema 照 mcp.ptengine.com 的真实 tools/list（2026-10-16 在 Martech 空间缓存的清单），返回形状照真实调用：
 *   - List-Profiles → { profiles: [{ id, name, domain }] }
 *   - List-Catalog(kind=goals) → { goals: [{ goal_id, name, … }] }
 *   - Run-Query(traffic_insight) → { title, columns, rows: [[…]], row_count, time_range: { start, endExclusive }, metadata, sql }
 *     按 params.dimension 分组（只能一个）、timeRange 对象（{ key: "custom", startTime, endTime } 含两端 / { key: "lastDays", days }，旧写法 INVALID_PARAMS）；conversions 给目标时多出
 *     conversion_base、goal_<id>_count、goal_<id>_rate 三列。metadata.column_meta 照真实返回：比率列 fieldType ratio、平均会话时长 unit ms。
 * 数据由 rows（最细的一行：日期 × 来源渠道 × 活动参数 × 落地页）合计出来，比例按访问次数加权。
 * 可选：token（要求 Authorization: Bearer <token>，不对回 401）、writeTools（多出一个写类工具，模拟 Ptengine 以后开放的 Action）、
 * fail（Run-Query 回 isError）、delayMs。calls 记下每次 tools/call。
 */
import { createServer, type Server } from "node:http";

export type PtRow = { date: string; source_channel: string; campaign: string; landing_page: string; sessions: number; users: number; bounced: number; durationMs: number; base?: number; goals?: Record<string, number> };
export type PtCall = { name: string; arguments: Record<string, any> };

const S07 = "http://json-schema.org/draft-07/schema#";
const PROFILE_NOTE = "Profile resolution (OAuth callers):\n  - If the user named a profile (by name or domain), call `List-Profiles` first and match it.";
/** 真实的工具清单（描述截短；inputSchema 原样） */
export const PTENGINE_TOOLS = [
  {
    name: "Run-Query",
    description: PROFILE_NOTE + "\n\nExecute a Ptengine analytics query.",
    inputSchema: {
      type: "object",
      properties: {
        queryType: { type: "string", description: "Identifier of the query shape to execute (e.g. page_insight, experience_abtest_report)." },
        params: { type: "object", additionalProperties: {}, description: "Parameters for the query. Shape depends on queryType." },
        profileId: { type: "string", description: "Ptengine profile to query. OAuth callers: REQUIRED." },
        question: { type: "string", description: "The user's original natural-language question that prompted this query." },
      },
      required: ["queryType", "params"],
      additionalProperties: false,
      $schema: S07,
    },
  },
  { name: "Get-Query-Schema", description: "Return the JSON Schema and detailed description for a Run-Query queryType.", inputSchema: { type: "object", properties: { queryType: { type: "string" } }, required: ["queryType"], additionalProperties: false, $schema: S07 } },
  { name: "List-Query-Types", description: "List every queryType supported by Run-Query.", inputSchema: { type: "object", properties: {}, additionalProperties: false, $schema: S07 } },
  { name: "Get-Current-Account", description: "Show which account the current MCP session is authorized as.", inputSchema: { type: "object", properties: {}, additionalProperties: false, $schema: S07 } },
  { name: "List-Profiles", description: "List Ptengine profiles accessible to the current account.\n\nReturns `{ profiles: [{ id, name, domain }] }`.", inputSchema: { type: "object", properties: {}, additionalProperties: false, $schema: S07 } },
  {
    name: "List-Catalog",
    description: PROFILE_NOTE + "\n\n档案级目录统一入口（pages / events / event_properties / user_properties / experiences / goals / page_groups / user_segments）。",
    inputSchema: {
      type: "object",
      properties: {
        profileId: { type: "string", description: "OAuth callers: REQUIRED. pt-xxx API key callers: omit." },
        kind: { type: "string", enum: ["pages", "events", "event_properties", "user_properties", "experiences", "goals", "page_groups", "user_segments"] },
        params: { type: "object", additionalProperties: {} },
      },
      required: ["kind"],
      additionalProperties: false,
      $schema: S07,
    },
  },
];

/** 模拟 Ptengine 以后开放的写类工具（真实服务现在没有；用来测「平台新加工具 → 发现 → 绑成本体动作 → 走确认卡」） */
export const PTENGINE_WRITE_TOOL = {
  name: "Pause-Experience",
  description: "Pause a running experience (pop-up / A/B test / personalization).",
  inputSchema: { type: "object", properties: { profileId: { type: "string" }, experienceId: { type: "string" } }, required: ["experienceId"], additionalProperties: false, $schema: S07 },
  annotations: { destructiveHint: true },
};

const METRICS = ["sessions", "new_user_rate", "bounce_rate", "avg_session_duration", "avg_session_pageview", "avg_sessions_per_user", "user_count", "page_view_count", "page_click_count", "page_click_rate", "first_screen_churn_rate", "exit_rate"];
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

export type FakePtengine = {
  url: string;
  rows: PtRow[];
  profiles: { id: string; name: string; domain: string }[];
  goals: { goal_id: string; name: string }[];
  calls: PtCall[];
  /** 「今天」（timeRange 预设按它算） */
  today: string;
  token: string | null;
  writeTools: boolean;
  fail: { status?: number; text: string; times?: number } | null;
  delayMs: number;
  close: () => Promise<void>;
};

export async function startFakePtengine(o: { token?: string | null; today?: string } = {}): Promise<FakePtengine> {
  const state: Omit<FakePtengine, "url" | "close"> = {
    rows: [],
    profiles: [
      { id: "pt_demo01", name: "Kumi 旗舰站", domain: "kumi.example" },
      { id: "pt_demo02", name: "Kumi JP", domain: "jp.kumi.example" },
    ],
    goals: [
      { goal_id: "goal-lead-1", name: "表单提交" },
      { goal_id: "goal-buy-1", name: "checkout_completed" },
    ],
    calls: [],
    today: o.today ?? new Date().toISOString().slice(0, 10),
    token: o.token ?? null,
    writeTools: false,
    fail: null,
    delayMs: 0,
  };

  const runQuery = (args: Record<string, any>) => {
    if (args.queryType !== "traffic_insight") return { isError: true, content: [{ type: "text", text: `INVALID_QUERY_TYPE ${args.queryType}` }] };
    if (!args.profileId) return { isError: true, content: [{ type: "text", text: "profileId is required for OAuth callers" }] };
    const r = trafficInsight(state as FakePtengine, (args.params ?? {}) as Record<string, any>);
    if ("error" in r) return { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "INVALID_PARAMS", message: r.error }) }] };
    return { content: [{ type: "text", text: JSON.stringify(r) }], structuredContent: r };
  };

  const call = (name: string, args: Record<string, any>) => {
    state.calls.push({ name, arguments: args });
    if (state.fail && name === "Run-Query") {
      const f = state.fail;
      if (f.times !== undefined && --f.times <= 0) state.fail = null;
      return { isError: true, content: [{ type: "text", text: f.text }] };
    }
    const text = (v: unknown) => ({ content: [{ type: "text", text: JSON.stringify(v) }], structuredContent: v });
    if (name === "List-Profiles") return text({ profiles: state.profiles });
    if (name === "List-Catalog") {
      if (!args.profileId) return { isError: true, content: [{ type: "text", text: "profileId is required" }] };
      if (args.kind === "goals") return text({ goals: state.goals.map((g) => ({ ...g, source: "ptx", description: null, engagements: 0 })) });
      return text({ rows: [] });
    }
    if (name === "Run-Query") return runQuery(args);
    if (name === "Get-Current-Account") return text({ uid: "u1", email: "demo@kumi.example", auth: "oauth", scopes: ["query:read"] });
    if (name === PTENGINE_WRITE_TOOL.name && state.writeTools) return text({ ok: true, experienceId: args.experienceId, status: "PAUSE" });
    return { isError: true, content: [{ type: "text", text: `Unknown tool ${name}` }] };
  };

  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (state.token && req.headers.authorization !== `Bearer ${state.token}`) {
      res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer realm="ptengine-mcp", error="invalid_token"' });
      res.end(JSON.stringify({ code: 4010, message: "Missing x-api-key header" }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (b.id == null) {
      res.writeHead(202);
      res.end();
      return;
    }
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    let result: unknown = {};
    if (b.method === "initialize") result = { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "ptengine-mcp", version: "1.0.0" } };
    else if (b.method === "tools/list") result = { tools: [...PTENGINE_TOOLS, ...(state.writeTools ? [PTENGINE_WRITE_TOOL] : [])] };
    else if (b.method === "tools/call") result = call(String(b.params?.name ?? ""), (b.params?.arguments ?? {}) as Record<string, any>);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/open-api/v1/mcp`;
  const out = state as FakePtengine;
  out.url = url;
  out.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return out;
}

/**
 * traffic_insight 的假实现（MCP 的 Run-Query 与 Ptengine 后端 /api/v1/data-query 共用，形状照真实返回 results[0]）。
 * 时间只认 timeRange 对象（与 Ptengine 11 月起的 scenario 校验一致）：{ key: "custom", startTime, endTime } 含两端、{ key: "lastDays", days }、
 * { key: "yesterday" }；旧写法 customStart / customEnd、预设串一律 INVALID_PARAMS。
 */
export function trafficInsight(state: Pick<FakePtengine, "rows" | "today">, p: Record<string, any>): Record<string, any> | { error: string } {
  if (p.customStart !== undefined || p.customEnd !== undefined) return { error: "unexpected key(s): customStart, customEnd — not a valid param for this queryType; timeRange is a JSON object" };
  if (p.timeRange !== undefined && (typeof p.timeRange !== "object" || !p.timeRange?.key)) return { error: 'params.timeRange: expected a CalendarTimeRange object like { key: "lastDays", days: 30 }.' };
  const tr = (p.timeRange ?? { key: "lastDays", days: 7 }) as { key: string; startTime?: string; endTime?: string; days?: number };
  let from: string;
  let to: string;
  if (tr.key === "custom") {
    if (!tr.startTime || !tr.endTime) return { error: 'key="custom" requires startTime and endTime' };
    from = tr.startTime;
    to = tr.endTime;
  } else if (tr.key === "lastDays") {
    to = state.today;
    from = addDays(to, -((Number(tr.days) || 7) - 1));
  } else if (tr.key === "yesterday") {
    to = addDays(state.today, -1);
    from = to;
  } else return { error: `params.timeRange.key unsupported: ${tr.key}` };
  const dim: string = p.dimension ?? "";
  const goals: string[] = Array.isArray(p.conversions) ? p.conversions : [];
  const groups = new Map<string, PtRow[]>();
  for (const r of state.rows) {
    if (r.date < from || r.date > to) continue;
    const k = dim ? String((r as Record<string, unknown>)[dim] ?? "") : "";
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  let entries = [...groups.entries()].sort((a, b) => b[1].reduce((s, x) => s + x.sessions, 0) - a[1].reduce((s, x) => s + x.sessions, 0));
  if (dim && p.limit) entries = entries.slice(0, Number(p.limit));
  const rows = entries.map(([k, list]) => {
    const sessions = list.reduce((s, x) => s + x.sessions, 0);
    const users = list.reduce((s, x) => s + x.users, 0);
    const bounced = list.reduce((s, x) => s + x.bounced, 0);
    const dur = list.reduce((s, x) => s + x.durationMs * x.sessions, 0);
    const cells: unknown[] = [sessions, "0.5000", (sessions ? bounced / sessions : 0).toFixed(4), (sessions ? dur / sessions : 0).toFixed(4), "3.0000", "1.2000", users, sessions * 3, sessions * 3, "1.0000", "0.2000", "0.3000"];
    if (goals.length) {
      const base = list.reduce((s, x) => s + (x.base ?? x.users), 0);
      cells.push(base);
      for (const g of goals) {
        const c = list.reduce((s, x) => s + (x.goals?.[g] ?? 0), 0);
        cells.push(c, base ? Math.round((c / base) * 10_000) / 10_000 : 0);
      }
    }
    return dim ? [k, ...cells] : cells;
  });
  const columns = [...(dim ? [dim] : []), ...METRICS, ...(goals.length ? ["conversion_base", ...goals.flatMap((g) => [`goal_${g}_count`, `goal_${g}_rate`])] : [])];
  return {
    title: dim ? `网站表现 · by ${dim}` : "网站表现（全站）",
    source: "traffic",
    columns,
    rows,
    row_count: rows.length,
    sql: "SELECT …",
    sql_description: "Visit/user/page metrics (traffic_insight no-window dedup SQL)",
    time_range: { start: `${from} 00:00:00`, endExclusive: `${addDays(to, 1)} 00:00:00` },
    metadata: { scenario: "traffic_insight", dimension: dim || "none", limit: Number(p.limit ?? 10000), column_meta: Object.fromEntries(columns.map((c) => [c, /_rate$/.test(c) ? { fieldType: "ratio", unit: "ratio", label: c } : c === "avg_session_duration" ? { fieldType: "number", unit: "ms", label: c } : { fieldType: "number", unit: "count", label: c }])) },
  };
}

/** 按天造数：days 天，每天 3 个来源渠道 × 2 个活动参数 × 2 个落地页的几条最细行（确定性，测试可以手算） */
export function seedPtRows(fake: FakePtengine, from: string, days: number): void {
  fake.rows.length = 0;
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    const k = i + 1;
    fake.rows.push(
      { date, source_channel: "Campaign $$ facebook", campaign: "2611_retarget", landing_page: "/products/kumi-tee", sessions: 100 * k, users: 80 * k, bounced: 60 * k, durationMs: 60_000, base: 80 * k, goals: { "goal-lead-1": 4 * k } },
      { date, source_channel: "Search $$ google", campaign: "", landing_page: "/", sessions: 50 * k, users: 45 * k, bounced: 20 * k, durationMs: 120_000, base: 45 * k, goals: { "goal-lead-1": 1 * k } },
      { date, source_channel: "Direct", campaign: "", landing_page: "/", sessions: 30 * k, users: 25 * k, bounced: 10 * k, durationMs: 90_000, base: 25 * k, goals: {} },
    );
  }
}
