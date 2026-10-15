// Kumi 应用 SDK v2 的类型（实现见 kumi-sdk.js；协议是 MCP Apps 2026-01-26）
export declare const PROTOCOL: "2026-01-26";
/** 页头标题旁的「应用」标记（三语） */
export declare const APP_BADGE: { zh: "应用"; en: "App"; ja: "アプリ" };
export declare function appBadgeLabel(locale?: string): string;
/** 把页面里所有 data-kumi-app-badge 换成这个语言（握手后 SDK 按 Kumi 的语言自动做） */
export declare function localizeAppBadges(locale?: string, root?: ParentNode): void;
/** 标准页头（和 Kumi 内置页面同款）：el 放到 body 最前面；actions 是右侧按钮区 */
export declare function pageHeader(opts?: { title?: string; description?: string; actions?: Node[]; locale?: string; doc?: Document }): {
  el: HTMLElement;
  actions: HTMLElement;
  setTitle(title: string): void;
  setDescription(description: string): void;
};
export declare class KumiError extends Error {
  status: number;
  /**
   * 给程序判断的错误代码。
   * - "integration_not_connected"：使用者还没连接这个系统集成（或授权已失效），提示对方去「连接与能力 → 系统集成」连接
   * - 数据表："table_not_found" "invalid_row" "unknown_column" "invalid_query" "unique_violation" "row_not_found" "conflict"
   *   "primary_key_immutable" "not_row_creator" "row_too_large" "row_limit" "quota_exceeded"
   * - "permission_denied"：应用没有获得这个权限（使用者撤销了，或 kumi-app.json 没申请）
   * - 本体："ontology_forbidden"（使用者还不能查看声明的本体，请找它的负责人）"ontology_unavailable"（本体没发布 / 被删）
   *   "unknown_type" "unknown_metric" "metric_unavailable"（指标暂不可算）"bad_query" "bad_filter" "action_check"（动作这次不能执行）
   *   "integration_missing" / "integration_not_connected"（实时数据的来源没接入 / 使用者没连接）"rejected"（使用者在确认卡上拒绝了）
   */
  code?: string;
  /**
   * 细节：数据表校验失败时 { column }（列名）；insertMany 里第几行出错时还有 { index }；
   * unique_violation 时 { columns }：撞上的唯一约束的列（单列 unique 是一列，组合唯一是多列，主键是 [主键列] 或 ["_id"]）
   */
  details?: { column?: string; columns?: string[]; index?: number; [k: string]: unknown };
  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>);
}

// ---- 结构化数据表（kumi-app.json 的 tables）----
export type ColumnType = "text" | "long_text" | "number" | "currency" | "percentage" | "date" | "datetime" | "boolean" | "single_select" | "multi_select" | "link" | "email" | "user" | "json";
/** 每行都有的系统字段（只读）：_id 是主键的字符串形式 */
export type SystemFields = { _id: string; _createdAt: number; _updatedAt: number; _createdBy: string; _updatedBy: string };
export type Row<T> = T & SystemFields;
type Scalar = string | number | boolean;
/** 条件：{ 列: 值 }（等于）或 { 列: { eq | ne | gt | gte | lt | lte | contains | in | empty } }，多个条件是「且」 */
export type Condition = Scalar | null | { eq?: Scalar; ne?: Scalar; gt?: Scalar; gte?: Scalar; lt?: Scalar; lte?: Scalar; contains?: string; in?: Scalar[]; empty?: boolean };
export type Where<T> = { [K in keyof T | keyof SystemFields]?: Condition };
/** "列" 升序，"-列" 降序；或 { column, direction } */
export type SortSpec<T> = `${string & keyof T}` | `-${string & keyof T}` | "_createdAt" | "-_createdAt" | "_updatedAt" | "-_updatedAt" | { column: string; direction?: "asc" | "desc" };
export type Query<T> = { where?: Where<T>; sort?: SortSpec<T>; /** 1–200，默认 50 */ limit?: number; /** 上一页的 nextCursor（null = 第一页） */ cursor?: string | null };
export type QueryResult<T> = { rows: Row<T>[]; nextCursor: string | null; /** 结果里出现的用户 id → 名字（user 列、创建人、修改人） */ users: Record<string, string> };
export type Metric = { op: "count" | "sum" | "avg" | "min" | "max"; column?: string; /** 结果里的键名，默认 count / <op>_<列> */ as?: string };
export type Aggregate<T> = { where?: Where<T>; groupBy?: string | { column: string; bucket?: "day" | "month" | "year" }; metrics?: Metric[]; /** "group" 或某个 metric 的键名，降序加 - */ sort?: string; limit?: number };
export type TableApi<T = Record<string, unknown>> = {
  insert(row: Partial<T>): Promise<Row<T>>;
  /** 最多 500 行，全部成功或全部失败 */
  insertMany(rows: Partial<T>[]): Promise<{ rows: Row<T>[] }>;
  get(id: string | number): Promise<Row<T> | null>;
  /** patch 里写 null 是清空；expectedUpdatedAt 不一致时抛 KumiError code "conflict" */
  update(id: string | number, patch: Partial<T>, o?: { expectedUpdatedAt?: number }): Promise<Row<T>>;
  delete(id: string | number): Promise<{ deleted: boolean }>;
  query(q?: Query<T>): Promise<QueryResult<T>>;
  count(q?: { where?: Where<T> }): Promise<number>;
  aggregate(q?: Aggregate<T>): Promise<{ groups: Record<string, unknown>[]; truncated?: boolean }>;
};
export type TableInfo = {
  name: string;
  title: string;
  description: string;
  scope: "user" | "shared";
  primaryKey: string | null;
  rowPolicy: "anyone" | "creator";
  columns: { name: string; title: string; type: ColumnType; required?: boolean; default?: unknown; options?: { value: string; label?: string; color?: string }[]; index?: boolean; unique?: boolean; maxLength?: number; currency?: string }[];
  /** 组合唯一：每一项是几列的列名，这几列的值合起来不能重复（单列唯一在列上：unique: true） */
  unique: string[][];
};
export type TablesApi = { list(): Promise<TableInfo[]>; table<T = Record<string, unknown>>(name: string): TableApi<T> } & { [name: string]: TableApi<any> };
export type ChatEvent =
  | { kind: "delta"; text: string }
  /** 前面推过的文字作废，当前回答的全文是 text（过程话被撤回、旧回答被重写替换时） */
  | { kind: "reset"; text: string }
  | { kind: "tool"; name: string; status: "started" | "finished"; isError?: boolean }
  | { kind: "approval_pending"; actionId: string; name: string }
  | { kind: "approval_decided"; actionId: string; approved: boolean };
/** text：最终回答（与 Kumi 界面同一口径）；error：给人看的一句原因，errorDetail：原始信息（排查用，不直接给使用者看） */
export type ChatResult = { sessionId: string; runId: string; status: "completed" | "failed" | "cancelled" | string; text: string; error?: string; errorDetail?: string };
export type AssetSummary = { id: string; name: string; format: "html" | "file" | "app"; mimeType?: string; size?: number; url?: string; updatedAt: number };
/** kumi.assets.search 的一条结果 */
export type AssetHit = { id: string; kind: AssetKind; name: string; folder?: string; updated: string; description?: string; snippet?: string; matched: string[] };
export type AssetKind = "page" | "file" | "message" | "table" | "app" | "ontology" | "conversation" | "folder";
/** kumi.assets.read 的结果：文本分段（content / nextOffset）、表格文件的行（columns / rows）、数据表（table / rows / total）、目录清单（listing） */
export type AssetRead = { id: string; kind: AssetKind; name: string; updated: string; content?: string; length?: number; offset?: number; nextOffset?: number; listing?: string; columns?: unknown[]; rows?: Record<string, unknown>[]; total?: number; totalRows?: number; nextCursor?: string | null; note?: string; [k: string]: unknown };
export type AssetContent =
  | { id: string; name: string; format: "html"; content: string }
  | { id: string; name: string; format: "file"; fileName: string; mimeType: string; base64: string }
  | { id: string; name: string; format: "app"; url: string };
// ---- 本体（kumi-app.json 的 ontology）----
/** 期间：预设或 { from, to }（含两端，按本体时区） */
export type OntologyPeriod = "today" | "yesterday" | "last_7_days" | "last_14_days" | "last_30_days" | "last_90_days" | "this_week" | "last_week" | "this_month" | "last_month" | { from: string; to: string };
/** 出处：指标名、口径版本、模式（live 实时 / stored 团队维护）、数据截至、只算的分群 */
export type OntologyProvenance = { title?: string; perspective?: "ours" | "platform"; version?: number; scope?: string; mode: "live" | "stored"; asOf?: number; fetchedAt?: number; platforms?: string[]; segment?: { name?: string; title: string; v: number }; [k: string]: unknown };
/**
 * describe() 不带参数的概览：只用来检查本体能不能用（available / reason），不要每次打开应用都调。
 * 条目少时每条是名字 + 一句话（detail: "summary"）；本体大时只有名字与每类数量（detail: "names"），q 按关键词筛、page 翻页。
 * 属性、口径、可按的维度要带 type / metric 看（构建时用 describe_ontology 工具看好，写进代码）。
 */
export type OntologySummary = {
  /** false：本体没发布、被删或改了标识，reason 写原因（界面显示空状态） */
  available: boolean;
  reason?: string;
  ontology: { core?: { id: string; title: string; v: number; summary?: string }; scenarios: { id: string; slug: string; title: string; v: number; summary?: string }[]; timezone?: string; currency?: string };
  detail?: "summary" | "names";
  counts?: { types: number; links: number; metrics: number; segments: number; actions: number };
  page?: number;
  pages?: number;
  types: { name: string; title: string; mode?: "live" | "stored"; summary?: string; count?: number }[];
  links: { name: string; title: string; from?: string; to?: string }[];
  metrics: { name: string; title: string; version?: number; summary?: string; available?: false }[];
  actions: { name: string; title: string; summary?: string }[];
  segments?: { name: string; title: string; on?: string; summary?: string; available?: false }[];
};
export type OntologyQuery = { where?: Record<string, Condition>; segment?: string; /** 只要我负责的（类型配了负责人时） */ mine?: boolean; period?: OntologyPeriod; sort?: string; /** 1–200 */ limit?: number; cursor?: string | null; include?: { link: string; limit?: number }[]; select?: string[] };
export type OntologyQueryResult = { type: string; typeTitle: string; rows: (Record<string, unknown> & { _oid: string; owner?: string | null; ownerName?: string | null })[]; nextCursor: string | null; mode: "live" | "stored"; asOf?: number; fetchedAt?: number; total?: number; truncated?: boolean; segment?: { name: string; title: string; v: number; count: number }; provenance: OntologyProvenance; source: string };
export type OntologyMetricQuery = { period: OntologyPeriod; groupBy?: string[]; grain?: "day" | "week" | "month"; filters?: Record<string, unknown>; segment?: string; mine?: boolean; compare?: "previous_period" | "counterpart" };
export type OntologyMetricRow = { group: Record<string, string | null | { id?: string; title: string }>; value: number | null; numerator?: number | null; denominator?: number | null; currency?: string; previous?: number | null; change?: number | null };
export type OntologyMetricResult = {
  rows: OntologyMetricRow[];
  total: { value: number | null; numerator?: number | null; denominator?: number | null; currency?: string };
  /** 多个币种时按币种分开的合计（total.value 为 null，不要自己相加） */
  totals?: { value: number | null; currency?: string }[];
  metric: { name: string; title: string; version: number; summary: string; format?: string };
  v: number;
  mode: "live" | "stored";
  asOf?: number;
  fetchedAt?: number;
  period: { from: string; to: string };
  timezone: string;
  truncated: boolean;
  warnings?: string[];
  provenance: OntologyProvenance;
  /** 出处文字（与 Agent 卡片「来源：」逐字相同）：用 kumi.ontology.sourceLabel(result) 取 */
  source: string;
  previous?: { period: { from: string; to: string }; total: { value: number | null } };
};
export type OntologyCandidate = { _oid: string; type: string; typeTitle: string; title: string; score: number; matchedBy: string; exact: boolean; mode: "live" | "stored" };
export type OntologyActionResult =
  | { ok: true; object: { _oid: string; title: string } | null; changes?: { property: string; title: string }[]; warnings?: string[] }
  | { ok: true; submitted: true; reviewId: string; reviewers: string[]; message: string }
  | { ok: false; unknown: true; object: { _oid: string; title: string } | null; message: string };

/** 系统集成一次调用的结果：平台返回的 HTTP 状态与响应（JSON 能解析就是对象，否则是文本；超过 256 KB 截断） */
export type IntegrationCallResult<T = unknown> = { ok: boolean; status: number; data: T; truncated: boolean };
type DataApi = {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<null>;
  list(prefix?: string): Promise<{ key: string; size: number }[]>;
  delete(key: string): Promise<null>;
};
/** MCP 的工具结果：content 给模型（一句摘要），structuredContent / _meta 给界面 */
export type CallToolResult = {
  content?: ({ type: "text"; text: string } | { type: string; [k: string]: unknown })[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
};
/** 在 Kumi 里的位置：会话里的卡片 / 右侧分栏 / 应用页 */
export type View = "inline" | "side" | "page";
export type HostState = {
  /** 协议里的显示模式：卡片里是 inline，分栏和应用页是 fullscreen */
  displayMode: "inline" | "fullscreen" | "pip";
  view: View;
  availableDisplayModes: ("inline" | "fullscreen" | "pip")[];
  theme?: "light" | "dark";
  locale?: string;
  containerDimensions?: { width?: number; maxWidth?: number; height?: number; maxHeight?: number };
  capabilities: Record<string, unknown>;
};
export type Kumi = {
  ready(): Promise<{ protocol: string; appRef: string; version: number }>;
  host: HostState;
  onHostContextChanged(cb: (patch: Partial<HostState>) => void): () => void;
  /** 这次工具调用的参数（工具界面里用） */
  toolInput<T = Record<string, unknown>>(): Promise<T>;
  /** 工具结果；订阅之前到的结果也会立即回调 */
  onToolResult(cb: (r: CallToolResult) => void): () => void;
  onToolCancelled(cb: (reason?: string) => void): () => void;
  /** 调本应用的工具（含 visibility: ["app"] 的）；写工具由用户在 Kumi 里确认后才执行，拒绝时抛 KumiError */
  callTool(name: string, args?: Record<string, unknown>): Promise<CallToolResult>;
  /** 以用户身份往会话里发一条消息（只在会话里可用，应用页里抛 501）；只用于用户明确点了的动作 */
  sendMessage(text: string): Promise<void>;
  /** 告诉 Agent 界面当前的状态（≤ 4 KB）：下一次模型请求时带上 */
  updateModelContext(content: string | Record<string, unknown>): Promise<void>;
  /** inline ↔ side；返回生效的位置 */
  requestDisplayMode(mode: "inline" | "side" | "fullscreen"): Promise<View>;
  /** 新窗口打开外部链接（经 Kumi 确认） */
  openLink(url: string): Promise<void>;
  /** 界面被收起或卸载前调用（最多等 0.5 秒）：把草稿存进 kumi.data.user */
  onTeardown(cb: () => void | Promise<void>): () => void;
  /** timeoutMs：最多等多久（毫秒，0 = 一直等）；不写时本体的只读能力默认 90 秒，其余一直等。超时以 KumiError（status 504、code "timeout"）结束 */
  invoke<T = unknown>(capability: string, args?: unknown, o?: { onChunk?: (chunk: unknown) => void; signal?: AbortSignal; timeoutMs?: number }): Promise<T>;
  user: { get(): Promise<{ user: { id: string; name: string }; workspace: { id: string; name: string }; role: "owner" | "editor" | "viewer" }> };
  agents: {
    /** onText 收到当前回答的全文（会撤回过程话、被替换的旧回答，显示用它）；onDelta 只是追加的增量 */
    chat(slot: string, input: string, o?: { sessionId?: string; onText?: (answer: string) => void; onDelta?: (text: string) => void; onEvent?: (e: ChatEvent) => void; signal?: AbortSignal }): Promise<ChatResult>;
  };
  data: { user: DataApi; shared: DataApi };
  /** 结构化数据表：kumi.tables.<表名>.insert / query / aggregate …（表在 kumi-app.json 的 tables 里声明） */
  tables: TablesApi;
  assets: {
    /** 在使用者有权查看的资产里按名称、描述、正文检索；每页最多 20 条，nextCursor 翻页 */
    search(query?: string, o?: { kind?: AssetKind; cursor?: string }): Promise<{ query: string; total: number; results: AssetHit[]; nextCursor: string | null }>;
    /** 读一项（页面转成文本，长的按 offset 分段；数据表给结构与第一页；表格文件给行，sheet 选工作表） */
    read(id: string, o?: { offset?: number; sheet?: string }): Promise<AssetRead>;
    /** 查一张数据表（与 Agent 的 query_table 相同）：where / sort / limit / cursor，或 aggregate 统计 */
    query(id: string, q?: { where?: Record<string, unknown>; sort?: string; limit?: number; cursor?: string; aggregate?: { groupBy?: string | { column: string; bucket?: "day" | "month" | "year" }; metrics: { op: "count" | "sum" | "avg" | "min" | "max"; column?: string; as?: string }[]; sort?: string; limit?: number } }): Promise<Record<string, unknown>>;
    /** 原始内容：HTML 源码、应用地址、文件的 base64（10 MB 以内） */
    file(id: string): Promise<AssetContent>;
    list(): Promise<AssetSummary[]>;
    save(asset: { name: string; description?: string; html: string } | { name: string; description?: string; file: { mimeType: string; base64: string; fileName?: string } }): Promise<{ id: string; name: string }>;
  };
  integrations: {
    /**
     * 以使用者的身份与凭据调用系统集成的一个动作；需要权限 integrations.call:<integration>。
     * 写动作（effect: write）执行前 Kumi 会弹确认卡，使用者允许后才执行、Promise 才返回（可能改过参数）；拒绝时抛 KumiError，code 为 "rejected"。读动作直接执行。
     */
    call<T = unknown>(integration: string, action: string, input?: Record<string, unknown>): Promise<IntegrationCallResult<T>>;
  };
  /**
   * 本体（kumi-app.json 的 ontology.use；权限 ontology.read:<标识>）：与 Agent 同一套口径，以使用者的身份与凭据读。
   * 数字一律用 metric 让 Kumi 算，不要在前端自己加减乘除；显示数字的地方必须显示 sourceLabel(result)。
   */
  ontology: {
    /** 能用的类型、属性、关系、指标、分群、动作；带 type / metric / link / action 之一看那一项的细节 */
    /** 只在需要时调（可用性检查、报 ontology_unavailable 后拿原因）；带 type / metric / link / action 看那一项的细节；q 按关键词筛、page 翻页 */
    describe(q?: { type?: string; metric?: string; link?: string; action?: string; q?: string; page?: number }): Promise<OntologySummary>;
    query(type: string, q?: OntologyQuery): Promise<OntologyQueryResult>;
    metric(name: string, q: OntologyMetricQuery): Promise<OntologyMetricResult>;
    resolve(text: string, q?: { type?: string; limit?: number }): Promise<OntologyCandidate[]>;
    /** 执行本体动作（权限 ontology.action:<动作>）：每次都先弹 Kumi 的动作确认卡，使用者允许后才执行；拒绝时抛 KumiError code "rejected"；要评审时返回 submitted */
    action(name: string, args: { object?: string; toIds?: string[]; params?: Record<string, unknown> }): Promise<OntologyActionResult>;
    /** 出处文字：「ROAS（平台口径） · 平台口径 v1 · 实时 · 只含 Meta」 */
    sourceLabel(result: { source?: string } | null | undefined): string;
  };
};
export type Transport = { start(onMessage: (m: any, origin?: string) => void): void; send(m: any): void; lock?(origin: string): void; stop?(): void };
export declare function postMessageTransport(o?: { self?: Window; target?: Window }): Transport;
export declare function createKumi(o?: { transport?: Transport; self?: Window; target?: Window; timeoutMs?: number; /** 本体只读能力默认等多久（毫秒，默认 90000） */ invokeTimeoutMs?: number; appInfo?: { name: string; version: string }; /** 自动把内容高度告诉宿主（默认 true） */ autoResize?: boolean }): Kumi;
export declare const kumi: Kumi | undefined;
