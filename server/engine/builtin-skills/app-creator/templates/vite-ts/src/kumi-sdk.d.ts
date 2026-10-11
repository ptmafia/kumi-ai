// Kumi 应用 SDK v2 的类型（实现见 kumi-sdk.js；协议是 MCP Apps 2026-01-26）
export declare const PROTOCOL: "2026-01-26";
export declare class KumiError extends Error {
  status: number;
  /**
   * 给程序判断的错误代码。
   * - "integration_not_connected"：使用者还没连接这个系统集成（或授权已失效），提示对方去「连接与能力 → 系统集成」连接
   * - 数据表："table_not_found" "invalid_row" "unknown_column" "invalid_query" "unique_violation" "row_not_found" "conflict"
   *   "primary_key_immutable" "not_row_creator" "row_too_large" "row_limit" "quota_exceeded"
   * - "permission_denied"：应用没有获得这个权限（使用者撤销了，或 kumi-app.json 没申请）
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
  | { kind: "tool"; name: string; status: "started" | "finished"; isError?: boolean }
  | { kind: "approval_pending"; actionId: string; name: string }
  | { kind: "approval_decided"; actionId: string; approved: boolean };
export type ChatResult = { sessionId: string; runId: string; status: "completed" | "failed" | "cancelled" | string; text: string; error?: string };
export type AssetSummary = { id: string; name: string; format: "html" | "file" | "app"; mimeType?: string; size?: number; url?: string; updatedAt: number };
export type AssetContent =
  | { id: string; name: string; format: "html"; content: string }
  | { id: string; name: string; format: "file"; fileName: string; mimeType: string; base64: string }
  | { id: string; name: string; format: "app"; url: string };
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
  invoke<T = unknown>(capability: string, args?: unknown, o?: { onChunk?: (chunk: unknown) => void; signal?: AbortSignal }): Promise<T>;
  user: { get(): Promise<{ user: { id: string; name: string }; workspace: { id: string; name: string }; role: "owner" | "editor" | "viewer" }> };
  agents: {
    chat(slot: string, input: string, o?: { sessionId?: string; onDelta?: (text: string) => void; onEvent?: (e: ChatEvent) => void; signal?: AbortSignal }): Promise<ChatResult>;
  };
  data: { user: DataApi; shared: DataApi };
  /** 结构化数据表：kumi.tables.<表名>.insert / query / aggregate …（表在 kumi-app.json 的 tables 里声明） */
  tables: TablesApi;
  assets: {
    list(): Promise<AssetSummary[]>;
    read(id: string): Promise<AssetContent>;
    save(asset: { name: string; description?: string; html: string } | { name: string; description?: string; file: { mimeType: string; base64: string; fileName?: string } }): Promise<{ id: string; name: string }>;
  };
  integrations: {
    /**
     * 以使用者的身份与凭据调用系统集成的一个动作；需要权限 integrations.call:<integration>。
     * 写动作（effect: write）执行前 Kumi 会弹确认卡，使用者允许后才执行、Promise 才返回（可能改过参数）；拒绝时抛 KumiError，code 为 "rejected"。读动作直接执行。
     */
    call<T = unknown>(integration: string, action: string, input?: Record<string, unknown>): Promise<IntegrationCallResult<T>>;
  };
};
export type Transport = { start(onMessage: (m: any, origin?: string) => void): void; send(m: any): void; lock?(origin: string): void; stop?(): void };
export declare function postMessageTransport(o?: { self?: Window; target?: Window }): Transport;
export declare function createKumi(o?: { transport?: Transport; self?: Window; target?: Window; timeoutMs?: number; appInfo?: { name: string; version: string }; /** 自动把内容高度告诉宿主（默认 true） */ autoResize?: boolean }): Kumi;
export declare const kumi: Kumi | undefined;
