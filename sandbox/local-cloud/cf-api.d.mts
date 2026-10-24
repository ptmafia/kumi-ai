export type FakeCfScript = {
  metadata: any;
  modules: Record<string, string>;
  assets: Record<string, Buffer>;
};
export type FakeCf = {
  base: string;
  /** 接下来 n 个请求直接断开连接（模拟网络抖动） */
  dropNext(n: number): void;
  /** 接下来 n 个请求返回 HTTP status（模拟 429 限流 / 5xx），可带响应头（如 Retry-After） */
  failNext(n: number, status: number, headers?: Record<string, string>): void;
  calls: { method: string; path: string }[];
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
}): Promise<FakeCf>;
