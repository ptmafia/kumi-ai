export type FakeCfScript = {
  metadata: any;
  modules: Record<string, string>;
  assets: Record<string, Buffer>;
};
export type FakeCfHostnameMode = "auto" | "active" | "pending" | "failed" | "taken" | "caa";
export type FakeCfHostname = {
  id: string;
  hostname: string;
  status: string;
  ssl: { id: string; type: "dv"; method: string; status: string; settings: Record<string, unknown>; validation_errors?: { message: string }[]; validation_records?: { txt_name: string; txt_value: string; status: string }[] };
  ownership_verification: { type: "txt"; name: string; value: string };
  verification_errors?: string[];
  created_at: string;
};
export type FakeCf = {
  base: string;
  /** 接下来 n 个请求直接断开连接（模拟网络抖动） */
  dropNext(n: number): void;
  /** 接下来 n 个请求返回 HTTP status（模拟 429 限流 / 5xx），可带响应头（如 Retry-After） */
  failNext(n: number, status: number, headers?: Record<string, string>): void;
  /** 接下来 n 个（给了 method 就只算这种方法的）请求照常处理（已生效），但回包丢失（直接断开连接） */
  loseResponseNext(n: number, method?: string): void;
  /** 接下来 n 个请求回 429（可带 Retry-After 秒数） */
  rateLimitNext(n: number, retryAfterSeconds?: number): void;
  calls: { method: string; path: string }[];
  /** 模拟的 SaaS 区 id 与路径表 KV 命名空间 id */
  zoneId: string;
  kvNamespace: string;
  /** 自定义主机名的当前样子（与官方 GET 返回的结构一致） */
  hostname(name: string): FakeCfHostname | undefined;
  hostnameNames(): string[];
  /** 测试：覆盖某个主机名的状态（PATCH 重新验证时清掉） */
  setHostname(name: string, patch: { status?: string; sslStatus?: string; validationErrors?: { message: string }[] }): void;
  setHostnameMode(mode: FakeCfHostnameMode): void;
  /** KV 原文；没有返回 undefined */
  kvGet(key: string, ns?: string): string | undefined;
  kvKeys(ns?: string): string[];
  /** 键的 metadata：没有这个键 undefined，写时没带 null */
  kvMeta(key: string, ns?: string): any;
  /** 每次 KV 写入先等这么久（毫秒，0 = 不等），让并发写的时间窗口重叠 */
  slowKvWrites(ms: number): void;
  /** 改分发 Worker 的 bindings（null = 脚本不存在，设置接口回 404） */
  setDispatchBindings(bindings: any[] | null): void;
  scripts: Map<string, FakeCfScript>;
  fetchApp(script: string, path: string): { status: number; body: string } | undefined;
  close(): Promise<void>;
};
export function startFakeCloudflare(o: {
  token: string;
  accountId: string;
  namespace: string;
  dir?: string;
  port?: number;
  onChange?: (script: string) => void | Promise<void>;
  zoneId?: string;
  kvNamespace?: string;
  stateDir?: string;
  hostnameMode?: FakeCfHostnameMode;
  activateAfterMs?: number;
  /** 分发 Worker 的脚本名（缺省 kumi-dispatch）与 bindings（缺省 DOMAINS → kvNamespace；null = 脚本不存在） */
  dispatchWorker?: string;
  dispatchBindings?: any[] | null;
  /** 假 DNS 文件（缺省 KUMI_FAKE_DNS_FILE）与 CNAME 目标（缺省 CF_SAAS_CNAME_TARGET）：预验证（ssl.method = txt）按它们推算状态 */
  dnsFile?: string;
  cnameTarget?: string;
}): Promise<FakeCf>;
