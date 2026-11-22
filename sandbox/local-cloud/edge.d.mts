import type { FakeCfScript } from "./cf-api.mjs";
/** 本地边缘：workerd（Miniflare）里跑真实的分发 Worker、outbound Worker 与上传的应用（仅限开发机与测试） */
export function startLocalEdge(o: {
  scripts: Map<string, FakeCfScript>;
  scriptsDir: string;
  secret: string;
  appsDomain?: string;
  port?: number;
  /** 路径表 KV（分发 Worker 的 DOMAINS 绑定）的读，传 cf-api 的 kvGet */
  readKv?: (key: string) => string | undefined;
  log?: (msg: string) => void;
}): Promise<{
  port: number;
  /** http://{name}.<appsDomain>:<port>/ */
  template: string;
  scriptChanged(script: string): Promise<void>;
  close(): Promise<void>;
}>;
