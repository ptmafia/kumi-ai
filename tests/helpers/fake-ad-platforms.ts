/**
 * 假的广告与电商平台（计划 M1-6；M1-11 / M2 走查共用）：一个本地 http 服务，按 shared/ontology/standard-actions.ts 的标准读动作
 * 模拟 Meta Graph（cursor 分页、time_range、filtering）、Google Ads search（GAQL 里的日期范围、nextPageToken、可调页大小）、
 * Shopify GraphQL（客户端凭据换令牌、X-Shopify-Access-Token、variables.query 的 created_at / name 筛选、pageInfo 游标）、
 * GA4 runReport（offset / limit / rowCount）。可以注入失败（401 / 429 / 5xx）、超过 256 KB 的响应、每条记录加大（pad）、延迟。
 * 用法：const fake = await startFakePlatforms(); 往 fake.meta.insights 等数组里放数据；fake.integrations() 给出四个集成的定义与凭据。
 * 需要 process.env.ALLOW_PRIVATE_INTEGRATIONS = "true"（集成引擎才放行 127.0.0.1）。
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { STANDARD_ACTIONS, STANDARD_PLATFORMS, type StandardPlatform } from "../../shared/ontology/standard-actions.ts";

/** 假平台只模拟走 HTTP 的四个（Ptengine 走 MCP，假服务见 tests/helpers/fake-ptengine-mcp.ts） */
export type FakePlatform = Exclude<StandardPlatform, "ptengine">;
export type FakeCall = { platform: FakePlatform | "token"; method: string; path: string; query: Record<string, string>; body: any; /** 请求头（小写键；托管授权测试核对 developer-token 等） */ headers?: Record<string, string>; /** 客户端在回复之前断开的时间（中止 / 超时） */ abortedAt?: number };

/** ads：活动下的广告与创意（落地页链接、网址参数；Graph API 的字段展开 ads{creative{…}} 按原样回） */
export type MetaCampaign = { id: string; name: string; status?: string; account_id?: string; daily_budget?: string; ads?: { data: { id?: string; creative?: Record<string, unknown> }[] } };
export type MetaInsight = { campaign_id: string; campaign_name?: string; date_start: string; date_stop?: string; spend: string; account_currency?: string; action_values?: { action_type: string; value: string }[] };
export type GoogleCampaign = { campaign: { id: string; name: string; status?: string; resourceName?: string }; customer?: { id: string }; campaignBudget?: { id: string; amountMicros: string } };
export type GoogleRow = { campaign: { id: string; name?: string }; segments: { date: string }; metrics: { costMicros: string; conversionsValue: number }; customer?: { currencyCode: string } };
export type ShopifyOrder = Record<string, unknown> & { id: string; name: string; createdAt: string };
export type ShopifyCustomer = Record<string, unknown> & { id: string; createdAt: string };
/** 商品（list_products 的节点）与款式（list_product_variants 的节点，带所属商品） */
export type ShopifyProduct = Record<string, unknown> & { id: string; handle: string; title: string };
export type ShopifyVariant = Record<string, unknown> & { id: string; legacyResourceId: string; product: Record<string, unknown> & { handle: string } };
export type Ga4Row = { dimensionValues: { value: string }[]; metricValues: { value: string }[] };

export const FAKE_IDS = { metaAccount: "act_1001", googleCustomer: "1234567890", ga4Property: "555000" };
const TOKENS = { meta: "meta-token-x1", google_ads: "google-token-x1", ga4: "ga4-token-x1" } as const;
const SHOPIFY_CLIENT = { id: "shop-client-id", secret: "shpss_fake-secret-1" };

export type FakePlatforms = {
  url: string;
  /** accounts：/me/adaccounts 返回的列表（不给 = 默认一个 Fake Meta 账户；空数组 = system user token 常见的空列表） */
  meta: { campaigns: MetaCampaign[]; insights: MetaInsight[]; accounts?: Record<string, unknown>[] };
  google: { campaigns: GoogleCampaign[]; rows: GoogleRow[]; pageSize: number };
  shopify: {
    orders: ShopifyOrder[];
    customers: ShopifyCustomer[];
    products: ShopifyProduct[];
    variants: ShopifyVariant[];
    tokensIssued: number;
    /**
     * Kumi 托管的 Shopify 应用（ho 托管授权）：令牌地址也认授权码换令牌（client_id + client_secret + code + expiring=1）与刷新（每个 refresh token 只能用一次）。
     * codes：「安装页」发出去、还没用过的授权码；grantedScope：换令牌时回的 scope（模拟商家没同意全部权限）
     */
    hosted?: { clientId: string; secret: string; codes: Set<string>; grantedScope?: string; usedRefresh: Set<string> };
  };
  ga4: { rows: Ga4Row[] };
  /** 除默认令牌外还认的访问令牌（托管授权的假 Google 授权服务发的令牌登记在这里；Shopify 的认 X-Shopify-Access-Token） */
  accept: Partial<Record<FakePlatform, Set<string>>>;
  /** 某个平台的请求一律回这个状态（times 次后恢复；不写 times = 一直） */
  fail: Partial<Record<FakePlatform, { status: number; times?: number; /** 回这个响应体（不给就是通用错误） */ body?: unknown; /** 只让这些请求失败（不给 = 全部） */ match?: (c: FakeCall) => boolean }>>;
  /** 某个平台的请求回一个超过 256 KB 的响应 */
  big: Partial<Record<FakePlatform, boolean>>;
  /** Meta insights 每条记录多带这么多字节（模拟 actions 数组很长的真实账户：页越大、日期越长，单次响应越大） */
  pad: Partial<Record<FakePlatform, number>>;
  delayMs: Partial<Record<FakePlatform, number>>;
  /** 按请求顺序各用一个延迟（用完再看 delayMs）：模拟「第一次慢到超时、重试就好了」 */
  delaySeq: Partial<Record<FakePlatform, number[]>>;
  /** 同时在处理的请求最多有几个（按平台；reset 清零）：验证并发上限 */
  maxInFlight: Partial<Record<FakePlatform, number>>;
  /** 按请求算延迟（优先于 delaySeq / delayMs）：模拟「带 actions 的一页 10 秒」这类和请求内容有关的耗时 */
  delayFn: Partial<Record<FakePlatform, (c: FakeCall) => number>>;
  /** Meta insights 只回 fields 里列的字段（和真实平台一样；date_start / date_stop 总是带）。默认关：老测试的数据里有 fields 没列的键 */
  honorFields: Partial<Record<FakePlatform, boolean>>;
  calls: FakeCall[];
  callsOf(p: FakePlatform): FakeCall[];
  /** 清掉调用记录与注入的失败（数据不动） */
  reset(): void;
  /** 四个集成：资产名、定义（data）、全空间凭据信封（secret，JSON 串） */
  integrations(): Record<FakePlatform, { name: string; data: Record<string, unknown>; secret: string }>;
  close(): Promise<void>;
};

const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
  });
const cursor = (n: number) => Buffer.from(`o:${n}`).toString("base64url");
const offsetOf = (c: unknown) => {
  if (typeof c !== "string" || !c) return 0;
  const m = /^o:(\d+)$/.exec(Buffer.from(c, "base64url").toString("utf8"));
  return m ? Number(m[1]) : 0;
};

/** 把搜索语法切成词：空白分开，引号里的、括号里的算一个词 */
function searchTerms(q: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < q.length; i++) {
    const ch = q[i];
    if (ch === "\\" && quoted && i + 1 < q.length) {
      cur += ch + q[++i];
      continue;
    }
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "(") depth++;
    else if (!quoted && ch === ")") depth--;
    if (!quoted && depth === 0 && /\s/.test(ch)) {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const unquote = (v: string) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, "$1") : v);

/** 一个词：key:值（值可以是 a,b 列表、"带空格的值"）；括号里 OR 连起来的是一组 */
function shopifyTerm(node: Record<string, unknown>, term: string): boolean {
  if (term.startsWith("(") && term.endsWith(")")) return term.slice(1, -1).split(/\s+OR\s+/).some((t) => shopifyMatch(node, t));
  // 对账用的两个排除：test:false、-status:cancelled
  if (term === "test:false") return node.test !== true;
  if (term === "-status:cancelled") return !node.cancelledAt;
  const m = /^([a-z_]+):(>=|<=|>|<)?(.+)$/s.exec(term);
  if (!m) return true;
  const [, key, op, raw] = m;
  const value = unquote(raw);
  const list = raw.startsWith('"') ? [value] : value.split(",");
  const product = (node.product as Record<string, unknown> | undefined) ?? {};
  // 客户（customers 查询）按 customer_date 筛注册时间，created_at 不是它的筛选字段（https://shopify.dev/docs/api/admin-graphql/latest/queries/customers ）：
  // 和真实店一样不按它筛（3008 真实例：新客数翻了 50–110 秒全店客户、0 条）；订单、商品照旧认 created_at
  const isCustomer = "numberOfOrders" in node;
  if ((key === "created_at" && !isCustomer) || (key === "customer_date" && isCustomer)) {
    const d = String(node.createdAt).slice(0, 10);
    if (op === ">=") return d >= value;
    if (op === ">") return d > value;
    if (op === "<=") return d <= value;
    if (op === "<") return d < value;
    return true;
  }
  if (key === "name") return String(node.name) === value;
  if (key === "handle") return list.includes(String(node.handle ?? product.handle));
  if (key === "status" || key === "product_status") return list.map((x) => x.toLowerCase()).includes(String(node.status ?? product.status ?? "").toLowerCase());
  if (key === "id") return list.includes(String(node.legacyResourceId ?? node.id));
  if (key === "product_id" || key === "product_ids") return list.includes(String(product.legacyResourceId ?? ""));
  if (key === "sku") return list.includes(String(node.sku ?? ""));
  if (key === "title") return String(node.title ?? "").toLowerCase().includes(value.toLowerCase());
  return true;
}

/** Shopify 搜索语法的一部分：created_at 比较（客户用 customer_date）、name、handle:a,b、status / product_status 列表、id、product_id(s)、sku、title、(a OR b)、"带引号的值"；词之间是 AND */
function shopifyMatch(node: Record<string, unknown>, q: unknown): boolean {
  if (typeof q !== "string" || !q.trim()) return true;
  return searchTerms(q.trim()).every((t) => shopifyTerm(node, t));
}

export async function startFakePlatforms(): Promise<FakePlatforms> {
  const inFlight: Partial<Record<FakePlatform, number>> = {};
  const state = {
    meta: { campaigns: [] as MetaCampaign[], insights: [] as MetaInsight[], accounts: undefined as Record<string, unknown>[] | undefined },
    google: { campaigns: [] as GoogleCampaign[], rows: [] as GoogleRow[], pageSize: 10_000 },
    shopify: { orders: [] as ShopifyOrder[], customers: [] as ShopifyCustomer[], products: [] as ShopifyProduct[], variants: [] as ShopifyVariant[], tokensIssued: 0 } as FakePlatforms["shopify"],
    ga4: { rows: [] as Ga4Row[] },
    accept: {} as FakePlatforms["accept"],
    fail: {} as FakePlatforms["fail"],
    big: {} as FakePlatforms["big"],
    pad: {} as FakePlatforms["pad"],
    delayMs: {} as FakePlatforms["delayMs"],
    delaySeq: {} as FakePlatforms["delaySeq"],
    maxInFlight: {} as FakePlatforms["maxInFlight"],
    delayFn: {} as FakePlatforms["delayFn"],
    honorFields: {} as FakePlatforms["honorFields"],
    calls: [] as FakeCall[],
  };
  const shopTokens = new Set<string>();

  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const raw = await readBody(req);
    let body: any = raw;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      /* 表单或文本 */
    }
    const query = Object.fromEntries(u.searchParams);
    const json = (status: number, v: unknown) => {
      if (res.headersSent) return;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    const platform: FakePlatform | "token" | null = u.pathname === "/shopify/admin/oauth/access_token" ? "token" : u.pathname.startsWith("/meta/") ? "meta" : u.pathname.startsWith("/google/") ? "google_ads" : u.pathname.startsWith("/shopify/") ? "shopify" : u.pathname.startsWith("/ga4/") ? "ga4" : null;
    if (!platform) return json(404, { error: "not found" });
    const call: FakeCall = { platform, method: req.method!, path: u.pathname, query, body, headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])) };
    state.calls.push(call);
    res.on("close", () => {
      if (!res.writableEnded) call.abortedAt = Date.now();
    });

    if (platform === "token") {
      const form = new URLSearchParams(raw);
      const h = state.shopify.hosted;
      // Kumi 托管的 Shopify 应用：授权码换令牌（会过期的离线令牌）与刷新（轮换）
      if (h && form.get("client_id") === h.clientId) {
        if (form.get("client_secret") !== h.secret) return json(401, { error: "invalid_client", error_description: `echo ${form.get("client_secret")}` });
        const issue = () => {
          const n = ++state.shopify.tokensIssued;
          const token = `shpat_hosted-${n}`;
          shopTokens.add(token);
          return { access_token: token, scope: h.grantedScope ?? "read_orders,read_customers,read_products,read_inventory", expires_in: 3600, refresh_token: `shprt_hosted-${n}`, refresh_token_expires_in: 7776000 };
        };
        if (form.get("grant_type") === "refresh_token") {
          const rt = form.get("refresh_token") ?? "";
          if (!rt.startsWith("shprt_hosted-") || h.usedRefresh.has(rt)) return json(400, { error: "invalid_grant" });
          h.usedRefresh.add(rt);
          return json(200, issue());
        }
        const code = form.get("code") ?? "";
        if (form.get("expiring") !== "1" || !h.codes.has(code)) return json(400, { error: "invalid_request" });
        h.codes.delete(code);
        return json(200, issue());
      }
      if (form.get("grant_type") !== "client_credentials" || form.get("client_id") !== SHOPIFY_CLIENT.id || form.get("client_secret") !== SHOPIFY_CLIENT.secret) return json(400, { error: "invalid_client" });
      const token = `shpat_fake-${++state.shopify.tokensIssued}`;
      shopTokens.add(token);
      return json(200, { access_token: token, scope: "read_orders,read_customers", expires_in: 86399 });
    }
    const fn = state.delayFn[platform];
    const delay = fn ? fn(state.calls[state.calls.length - 1]) : state.delaySeq[platform]?.length ? state.delaySeq[platform]!.shift() : state.delayMs[platform];
    inFlight[platform] = (inFlight[platform] ?? 0) + 1;
    state.maxInFlight[platform] = Math.max(state.maxInFlight[platform] ?? 0, inFlight[platform]!);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    inFlight[platform]!--;
    const f = state.fail[platform];
    if (f && (f.times === undefined || f.times > 0) && (!f.match || f.match(state.calls[state.calls.length - 1]))) {
      if (f.times !== undefined) f.times--;
      return json(f.status, f.body ?? { error: { message: `fake ${platform} error ${f.status}`, code: f.status } });
    }
    // 认证
    if (platform === "shopify") {
      const tok = String(req.headers["x-shopify-access-token"] ?? "");
      if (!shopTokens.has(tok) && !state.accept.shopify?.has(tok)) return json(401, { errors: "[API] Invalid API key or access token (unrecognized login or wrong password)" });
    } else if (req.headers.authorization !== `Bearer ${TOKENS[platform]}` && !state.accept[platform]?.has(String(req.headers.authorization ?? "").replace(/^Bearer /, ""))) {
      return json(401, { error: { message: "Invalid OAuth access token.", type: "OAuthException", code: 190 } });
    }
    if (state.big[platform]) return json(200, { data: [{ blob: "x".repeat(300_000) }] });

    if (platform === "meta") {
      const path = u.pathname.replace(/^\/meta\/v[\d.]+/, "");
      const limit = Math.max(1, Math.min(500, Number(query.limit) || 25));
      // 字段展开（ads.limit(10){creative{…}}）按顶层字段名认
      const keep = state.honorFields.meta && typeof query.fields === "string" ? new Set([...query.fields.split(",").map((f) => f.trim().split(/[.{(]/)[0]), "date_start", "date_stop"]) : null;
      const page = <T>(list: T[]) => {
        const start = offsetOf(query.after);
        const data = list.slice(start, start + limit).map((r) => (keep && r && typeof r === "object" ? (Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k))) as T) : r));
        const more = start + limit < list.length;
        return json(200, { data, paging: { cursors: { before: cursor(start), after: cursor(start + data.length) }, ...(more ? { next: `https://graph.facebook.com/next?after=${cursor(start + data.length)}` } : {}) } });
      };
      const filtering = query.filtering ? (JSON.parse(query.filtering) as { field: string; operator: string; value: unknown }[]) : [];
      const passFilter = (id: string) => filtering.every((x) => !/\bid$/.test(x.field) || x.operator !== "IN" || (x.value as string[]).includes(id));
      // 标准写动作（P1 N3）：POST /{campaign_id}，请求体 { status } 或 { daily_budget }
      if (req.method === "POST" && /^\/[0-9]+$/.test(path)) {
        const c = state.meta.campaigns.find((x) => x.id === path.slice(1));
        if (!c) return json(400, { error: { message: "Unsupported post request. Object does not exist", code: 100 } });
        if (body?.status !== undefined) c.status = String(body.status);
        if (body?.daily_budget !== undefined) c.daily_budget = String(body.daily_budget);
        return json(200, { success: true });
      }
      if (path === "/me/adaccounts") return page(state.meta.accounts ?? [{ id: FAKE_IDS.metaAccount, account_id: FAKE_IDS.metaAccount.slice(4), name: "Fake Meta", currency: "CNY", timezone_name: "Asia/Shanghai", account_status: 1 }]);
      if (path === `/${FAKE_IDS.metaAccount}/campaigns`) return page(state.meta.campaigns.filter((c) => passFilter(c.id)));
      if (path === `/${FAKE_IDS.metaAccount}/insights`) {
        const tr = query.time_range ? (JSON.parse(query.time_range) as { since: string; until: string }) : null;
        const rows = state.meta.insights.filter((r) => (!tr || (r.date_start >= tr.since && r.date_start <= tr.until)) && passFilter(r.campaign_id));
        // 账户级（对账用）：整段时间合成一行
        if (query.level === "account") {
          const spend = rows.reduce((a, r) => a + Number(r.spend), 0);
          return page(rows.length ? [{ account_id: FAKE_IDS.metaAccount.slice(4), spend: spend.toFixed(2), account_currency: rows[0].account_currency, date_start: tr?.since, date_stop: tr?.until }] : []);
        }
        const pad = state.pad.meta ? { actions_pad: "x".repeat(state.pad.meta) } : {};
        // time_increment=all_days：整段时间按活动汇总成一行（日期是整段的起止），与 Meta 一致
        if (query.time_increment === "all_days") {
          // 数字字段（花费、曝光、点击……写成字符串的数）相加；actions / action_values 这类 [{ action_type, value }] 按 action_type 相加
          const by = new Map<string, Record<string, unknown>>();
          const isNum = (v: unknown) => typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v);
          for (const r of rows as unknown as Record<string, unknown>[]) {
            const key = String(r.campaign_id);
            const cur = by.get(key);
            if (!cur) {
              by.set(key, { ...structuredClone(r), date_start: tr?.since ?? r.date_start, date_stop: tr?.until ?? r.date_start });
              continue;
            }
            for (const [k, v] of Object.entries(r)) {
              if (k === "campaign_id" || k.startsWith("date_")) continue;
              if (isNum(v) && isNum(cur[k])) cur[k] = String(Math.round((Number(cur[k]) + Number(v)) * 1e6) / 1e6);
              else if (Array.isArray(v)) {
                const list = (Array.isArray(cur[k]) ? cur[k] : (cur[k] = [])) as { action_type: string; value: string }[];
                for (const a of v as { action_type: string; value: string }[]) {
                  const hit = list.find((x) => x.action_type === a.action_type);
                  if (hit) hit.value = String(Number(hit.value) + Number(a.value));
                  else list.push({ ...a });
                }
              }
            }
          }
          return page([...by.values()].map((r) => ({ account_id: FAKE_IDS.metaAccount.slice(4), ...r, ...pad })));
        }
        return page(rows.map((r) => ({ account_id: FAKE_IDS.metaAccount.slice(4), date_stop: r.date_start, ...r, ...pad })));
      }
      return json(400, { error: { message: "Unknown path", code: 100 } });
    }
    if (platform === "google_ads") {
      // 标准写动作（P1 N3）：campaigns:mutate 改状态、campaignBudgets:mutate 改预算
      const mutate = /\/customers\/([0-9]+)\/(campaigns|campaignBudgets):mutate$/.exec(u.pathname);
      if (mutate && req.method === "POST") {
        const results: { resourceName: string }[] = [];
        for (const op of body?.operations ?? []) {
          const rn = String(op?.update?.resourceName ?? "");
          const id = rn.split("/").pop();
          if (mutate[2] === "campaigns") {
            const c = state.google.campaigns.find((x) => x.campaign.id === id);
            if (!c || op.updateMask !== "status") return json(400, { error: { code: 400, message: "INVALID_ARGUMENT" } });
            c.campaign.status = op.update.status;
          } else {
            const c = state.google.campaigns.find((x) => x.campaignBudget?.id === id);
            if (!c || op.updateMask !== "amountMicros" || !/^[0-9]+$/.test(String(op.update.amountMicros))) return json(400, { error: { code: 400, message: "INVALID_ARGUMENT" } });
            c.campaignBudget!.amountMicros = String(op.update.amountMicros);
          }
          results.push({ resourceName: rn });
        }
        return json(200, { results });
      }
      // 授权账号能直接访问的客户账号（内置模板的试调用动作）
      if (u.pathname.endsWith("/customers:listAccessibleCustomers")) return json(200, { resourceNames: [`customers/${FAKE_IDS.googleCustomer}`] });
      if (!u.pathname.endsWith(`/customers/${FAKE_IDS.googleCustomer}/googleAds:search`)) return json(404, { error: { code: 404, message: "not found" } });
      const q = String(body?.query ?? "");
      const between = /segments\.date\s+BETWEEN\s+'(\d{4}-\d{2}-\d{2})'\s+AND\s+'(\d{4}-\d{2}-\d{2})'/i.exec(q);
      const idIn = /campaign\.id\s+IN\s+\(([^)]*)\)/i.exec(q);
      const ids = idIn ? idIn[1].split(",").map((s) => s.trim().replace(/^'|'$/g, "")) : null;
      const list: unknown[] = /segments\.date/i.test(q)
        ? state.google.rows.filter((r) => (!between || (r.segments.date >= between[1] && r.segments.date <= between[2])) && (!ids || ids.includes(r.campaign.id)))
        : state.google.campaigns.filter((c) => !ids || ids.includes(c.campaign.id));
      // customer 级（对账用）：整段时间合成一行
      if (/FROM\s+customer\b/i.test(q)) {
        const micros = (list as GoogleRow[]).reduce((a, r) => a + Number(r.metrics?.costMicros ?? 0), 0);
        return json(200, { results: list.length ? [{ customer: { id: FAKE_IDS.googleCustomer }, metrics: { costMicros: String(micros) } }] : [], fieldMask: "metrics.costMicros" });
      }
      const start = offsetOf(body?.pageToken);
      const size = state.google.pageSize;
      const results = list.slice(start, start + size);
      return json(200, { results, ...(start + size < list.length ? { nextPageToken: cursor(start + size) } : {}), fieldMask: "campaign.id" });
    }
    if (platform === "shopify") {
      const q = String(body?.query ?? "");
      const vars = (body?.variables ?? {}) as { first?: number; after?: string; query?: string };
      if (/\bordersCount\(/.test(q)) return json(200, { data: { ordersCount: { count: state.shopify.orders.filter((n) => shopifyMatch(n, vars.query)).length, precision: "EXACT" } } });
      const field = /\bproductVariants\(/.test(q) ? "productVariants" : /\bproducts\(/.test(q) ? "products" : /\borders\(/.test(q) ? "orders" : /\bcustomers\(/.test(q) ? "customers" : /\bshop\s*\{/.test(q) ? "shop" : null;
      if (field === "shop") return json(200, { data: { shop: { id: "gid://shopify/Shop/1", name: "Fake Shop", myshopifyDomain: "fake.myshopify.com", ianaTimezone: "Asia/Shanghai", currencyCode: "CNY" } } });
      if (!field) return json(200, { errors: [{ message: "unsupported query" }] });
      // get_product_inventory：商品连同各自的款式（variants(first: 100)）一次返回；只在款式里出现过的商品也算（和真实店一样，款式一定有所属商品）
      if (field === "products" && /\bvariants\(first:\s*(\d+)\)/.test(q)) {
        const per = Number(/\bvariants\(first:\s*(\d+)\)/.exec(q)![1]);
        const byHandle = new Map<string, Record<string, unknown>>();
        for (const v of state.shopify.variants) if (!byHandle.has(v.product.handle)) byHandle.set(v.product.handle, { ...v.product });
        for (const p of state.shopify.products) byHandle.set(p.handle, { ...(byHandle.get(p.handle) ?? {}), ...p });
        const first = Math.max(1, Math.min(250, Number(vars.first) || 50));
        const nodes = [...byHandle.values()]
          .filter((n) => shopifyMatch(n, vars.query))
          .slice(0, first)
          .map((p) => {
            const vs = state.shopify.variants.filter((v) => v.product.handle === p.handle).map(({ product: _p, ...v }) => v);
            return { ...p, variants: { nodes: vs.slice(0, per), pageInfo: { hasNextPage: vs.length > per } } };
          });
        return json(200, { data: { products: { nodes } }, extensions: { cost: { requestedQueryCost: first * (per + 2) } } });
      }
      const source: Record<string, unknown>[] = field === "orders" ? state.shopify.orders : field === "customers" ? state.shopify.customers : field === "products" ? state.shopify.products : state.shopify.variants;
      const all = source.filter((n) => shopifyMatch(n, vars.query));
      const first = Math.max(1, Math.min(250, Number(vars.first) || 50));
      const start = offsetOf(vars.after);
      const nodes = all.slice(start, start + first);
      const more = start + first < all.length;
      return json(200, { data: { [field]: { nodes, pageInfo: { hasNextPage: more, endCursor: nodes.length ? cursor(start + nodes.length) : null } } }, extensions: { cost: { requestedQueryCost: first * 2 } } });
    }
    // GA4
    if (!u.pathname.endsWith(`/properties/${FAKE_IDS.ga4Property}:runReport`)) return json(404, { error: { code: 404 } });
    const range = (body?.dateRanges ?? [])[0] as { startDate: string; endDate: string } | undefined;
    const ymd = (s: string) => s.replace(/-/g, "");
    const rows = state.ga4.rows.filter((r) => !range || (r.dimensionValues[0].value >= ymd(range.startDate) && r.dimensionValues[0].value <= ymd(range.endDate)));
    const offset = Number(body?.offset) || 0;
    const limit = Number(body?.limit) || 10_000;
    return json(200, { dimensionHeaders: (body?.dimensions ?? []).map((d: { name: string }) => ({ name: d.name })), metricHeaders: (body?.metrics ?? []).map((m: { name: string }) => ({ name: m.name, type: "TYPE_INTEGER" })), rows: rows.slice(offset, offset + limit), rowCount: rows.length });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;

  const actionsOf = (p: FakePlatform) =>
    STANDARD_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "read" }));
  const fake: FakePlatforms = {
    url,
    meta: state.meta,
    google: state.google,
    shopify: state.shopify,
    ga4: state.ga4,
    accept: state.accept,
    fail: state.fail,
    big: state.big,
    pad: state.pad,
    delayMs: state.delayMs,
    delaySeq: state.delaySeq,
    maxInFlight: state.maxInFlight,
    delayFn: state.delayFn,
    honorFields: state.honorFields,
    calls: state.calls,
    callsOf: (p) => state.calls.filter((c) => c.platform === p),
    reset() {
      state.calls.length = 0;
      for (const k of Object.keys(state.fail)) delete state.fail[k as FakePlatform];
      for (const k of Object.keys(state.big)) delete state.big[k as FakePlatform];
      for (const k of Object.keys(state.pad)) delete state.pad[k as FakePlatform];
      for (const k of Object.keys(state.delayMs)) delete state.delayMs[k as FakePlatform];
      for (const k of Object.keys(state.delaySeq)) delete state.delaySeq[k as FakePlatform];
      for (const k of Object.keys(state.maxInFlight)) delete state.maxInFlight[k as FakePlatform];
      for (const k of Object.keys(state.delayFn)) delete state.delayFn[k as FakePlatform];
      for (const k of Object.keys(state.honorFields)) delete state.honorFields[k as FakePlatform];
    },
    integrations() {
      const base = (p: FakePlatform, path: string, auth: Record<string, unknown>) => ({
        slug: STANDARD_PLATFORMS[p].slug,
        description: "假平台",
        baseUrl: url + path,
        auth,
        credentialScope: "workspace",
        headers: {},
        actions: actionsOf(p),
        status: "ready",
      });
      return {
        meta: { name: "Meta Ads", data: base("meta", "/meta/v21.0", { type: "bearer" }), secret: JSON.stringify({ token: TOKENS.meta }) },
        google_ads: { name: "Google Ads", data: base("google_ads", "/google/v18", { type: "bearer" }), secret: JSON.stringify({ token: TOKENS.google_ads }) },
        shopify: {
          name: "Shopify",
          data: base("shopify", "/shopify/admin/api/2025-07", {
            type: "oauth2",
            oauth: { grantType: "client_credentials", authorizeUrl: "", tokenUrl: url + "/shopify/admin/oauth/access_token", scopes: [], clientId: SHOPIFY_CLIENT.id, tokenAuth: "body", tokenHeader: "X-Shopify-Access-Token", tokenPrefix: "" },
          }),
          secret: JSON.stringify({ clientSecret: SHOPIFY_CLIENT.secret }),
        },
        ga4: { name: "GA4", data: base("ga4", "/ga4/v1beta", { type: "bearer" }), secret: JSON.stringify({ token: TOKENS.ga4 }) },
      };
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
  return fake;
}

// ---------------------------------------------------------------- 「双 11」数据

/**
 * 「双 11」夹具（2026-11-01 至 11-11，11 天）：
 * - Meta m1–m8 进「双 11 大促」，每天花费 10×i、购买价值 30×i（ROAS 3）；m9 不进，每天花费 1000、没有转化。
 * - Google g1–g6 进「双 11 大促」，每天花费 5×j（costMicros）、转化价值 10×j（ROAS 2）。
 * 手算：Meta 花费 10×36×11 = 3960、价值 11880；Google 花费 5×21×11 = 1155、价值 2310；合计 5115 / 14190 → ROAS 2.7742。
 * m9：花费 11000。
 */
export const PROMO_DAYS = Array.from({ length: 11 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
export const META_PROMO = Array.from({ length: 8 }, (_, i) => `m${i + 1}`);
export const GOOGLE_PROMO = Array.from({ length: 6 }, (_, i) => `g${i + 1}`);

export function seedDouble11(fake: FakePlatforms, o: { googleCurrency?: string; metaCurrency?: string } = {}): void {
  const metaCur = o.metaCurrency ?? "CNY";
  fake.meta.campaigns.splice(0, Infinity, ...[...META_PROMO, "m9"].map((id) => ({ id: `23850000000${id.slice(1)}`, name: id === "m9" ? "日常拉新" : `双11 Meta ${id}`, status: "ACTIVE" })));
  fake.meta.insights.splice(0, Infinity);
  for (const d of PROMO_DAYS) {
    META_PROMO.forEach((id, i) =>
      fake.meta.insights.push({
        campaign_id: `23850000000${id.slice(1)}`,
        campaign_name: `双11 Meta ${id}`,
        date_start: d,
        spend: String(10 * (i + 1)),
        account_currency: metaCur,
        action_values: [
          { action_type: "link_click", value: "999" },
          { action_type: "purchase", value: String(30 * (i + 1)) },
        ],
      }),
    );
    fake.meta.insights.push({ campaign_id: "238500000009", campaign_name: "日常拉新", date_start: d, spend: "1000", account_currency: metaCur });
  }
  fake.google.campaigns.splice(0, Infinity, ...GOOGLE_PROMO.map((id) => ({ campaign: { id: `9000${id.slice(1)}`, name: `双11 Google ${id}`, status: "ENABLED" } })));
  fake.google.rows.splice(0, Infinity);
  for (const d of PROMO_DAYS)
    GOOGLE_PROMO.forEach((id, j) =>
      fake.google.rows.push({
        campaign: { id: `9000${id.slice(1)}`, name: `双11 Google ${id}` },
        segments: { date: d },
        metrics: { costMicros: String(5 * (j + 1) * 1_000_000), conversionsValue: 10 * (j + 1) },
        customer: { currencyCode: o.googleCurrency ?? "CNY" },
      }),
    );
}

export const metaCampaignId = (id: string) => `23850000000${id.slice(1)}`;
export const googleCampaignId = (id: string) => `9000${id.slice(1)}`;
