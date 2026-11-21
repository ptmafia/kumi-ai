// 对象存储的 S3 兼容驱动（R2 / S3 / MinIO）：请求用 SigV4 签名（server/integrations/sigv4.ts，已用 AWS 官方测试向量核对过），不引 SDK。
// 端点是运维配置的基础设施（可以是内网的 MinIO），不是用户给的地址，所以直接 fetch、不走 safeFetch 的内网拦截。
// 用到的接口只有 PutObject / GetObject / HeadObject / DeleteObject / ListObjectsV2。
import { signV4, strictUrl } from "../integrations/sigv4.ts";
import type { BlobDriver, BlobListItem } from "./store.ts";

type Env = Record<string, string | undefined>;

export type S3Config = { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; pathStyle: boolean; timeoutMs: number };

/** 驱动选择与 s3 配置的启动校验（server/config.ts 调）：BLOB_STORE 只能是 fs / s3；选了 s3 时端点、桶、密钥必须齐 */
export function blobConfigErrors(env: Env): string[] {
  const kind = (env.BLOB_STORE ?? "").trim();
  if (kind && kind !== "fs" && kind !== "s3") return [`BLOB_STORE 只能是 fs / s3（现在是 "${env.BLOB_STORE}"）`];
  if (kind !== "s3") return [];
  const missing = ["BLOB_S3_ENDPOINT", "BLOB_S3_BUCKET", "BLOB_S3_ACCESS_KEY_ID", "BLOB_S3_SECRET_ACCESS_KEY"].filter((k) => !env[k]?.trim());
  if (missing.length) return [`BLOB_STORE=s3 时必须设置 ${missing.join("、")}`];
  try {
    const u = new URL(String(env.BLOB_S3_ENDPOINT));
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
  } catch {
    return [`BLOB_S3_ENDPOINT 要是 http(s) 地址（现在是 "${env.BLOB_S3_ENDPOINT}"）`];
  }
  return [];
}

export function s3ConfigFromEnv(env: Env = process.env): S3Config {
  const errors = blobConfigErrors({ ...env, BLOB_STORE: "s3" });
  if (errors.length) throw new Error(errors.join("；"));
  return {
    endpoint: String(env.BLOB_S3_ENDPOINT).trim().replace(/\/+$/, ""),
    bucket: String(env.BLOB_S3_BUCKET).trim(),
    region: env.BLOB_S3_REGION?.trim() || "us-east-1",
    accessKeyId: String(env.BLOB_S3_ACCESS_KEY_ID).trim(),
    secretAccessKey: String(env.BLOB_S3_SECRET_ACCESS_KEY).trim(),
    pathStyle: env.BLOB_S3_PATH_STYLE?.trim() !== "false",
    timeoutMs: Number(env.BLOB_S3_TIMEOUT_MS) > 0 ? Number(env.BLOB_S3_TIMEOUT_MS) : 30_000,
  };
}

const xmlAll = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]!);
const xmlOne = (xml: string, tag: string) => xmlAll(xml, tag)[0];
const unescapeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export function s3Driver(cfg: S3Config): BlobDriver {
  const base = new URL(cfg.endpoint);
  const urlOf = (key: string, query: [string, string][] = []) => {
    const u = cfg.pathStyle ? new URL(`${base.origin}${base.pathname.replace(/\/$/, "")}/${cfg.bucket}/${key}`) : new URL(`${base.protocol}//${cfg.bucket}.${base.host}${base.pathname.replace(/\/$/, "")}/${key}`);
    for (const [k, v] of query) u.searchParams.append(k, v);
    return u;
  };

  async function send(method: string, key: string, o: { query?: [string, string][]; body?: Uint8Array } = {}): Promise<Response> {
    const u = urlOf(key, o.query);
    const { path, query, search } = strictUrl(u);
    const headers: Record<string, string> = o.body ? { "content-type": "application/octet-stream" } : {};
    // 网络错误与 5xx 重试一次（这几个请求都是幂等的）
    for (let attempt = 0; ; attempt++) {
      const signed = signV4({ method, host: u.host, path, query, headers, body: o.body, credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey }, region: cfg.region, service: "s3", signBody: true });
      try {
        const res = await fetch(`${u.origin}${path}${search}`, { method, headers: { ...headers, ...signed.headers }, body: o.body as BodyInit | undefined, signal: AbortSignal.timeout(cfg.timeoutMs) });
        if (res.status >= 500 && attempt === 0) {
          await res.arrayBuffer().catch(() => undefined);
          continue;
        }
        return res;
      } catch (e) {
        if (attempt === 0) continue;
        throw new Error(`对象存储请求失败（${method} ${key}）：${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  const failed = async (res: Response, what: string) => {
    const text = await res.text().catch(() => "");
    return new Error(`对象存储${what}失败：HTTP ${res.status} ${xmlOne(text, "Code") ?? ""}`.trim());
  };

  const driver: BlobDriver = {
    name: "s3",
    async put(key, bytes) {
      const res = await send("PUT", key, { body: bytes });
      if (!res.ok) throw await failed(res, "写入");
      await res.arrayBuffer().catch(() => undefined);
    },
    async get(key) {
      const res = await send("GET", key);
      if (res.status === 404) {
        await res.arrayBuffer().catch(() => undefined);
        return null;
      }
      if (!res.ok) throw await failed(res, "读取");
      return Buffer.from(await res.arrayBuffer());
    },
    async stat(key) {
      const res = await send("HEAD", key);
      await res.arrayBuffer().catch(() => undefined);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`对象存储查询失败：HTTP ${res.status}`);
      const t = Date.parse(res.headers.get("last-modified") ?? "");
      return { mtimeMs: Number.isFinite(t) ? t : Date.now() };
    },
    // S3 没有「只改修改时间」：同样内容再写一次（内容寻址，覆盖也是同一份）
    async touch(key, bytes) {
      await driver.put(key, bytes);
    },
    async delete(key) {
      const res = await send("DELETE", key);
      await res.arrayBuffer().catch(() => undefined);
      if (!res.ok && res.status !== 404) throw new Error(`对象存储删除失败：HTTP ${res.status}`);
    },
    async *list(prefix) {
      let token: string | undefined;
      for (;;) {
        const query: [string, string][] = [["list-type", "2"], ["prefix", prefix]];
        if (token) query.push(["continuation-token", token]);
        const res = await send("GET", "", { query });
        if (!res.ok) throw await failed(res, "列举");
        const xml = await res.text();
        for (const c of xmlAll(xml, "Contents")) {
          const key = unescapeXml(xmlOne(c, "Key") ?? "");
          const t = Date.parse(xmlOne(c, "LastModified") ?? "");
          if (key) yield { key, mtimeMs: Number.isFinite(t) ? t : Date.now() } satisfies BlobListItem;
        }
        token = xmlOne(xml, "IsTruncated") === "true" ? unescapeXml(xmlOne(xml, "NextContinuationToken") ?? "") : undefined;
        if (!token) break;
      }
    },
    async deletePrefix(prefix) {
      const keys: string[] = [];
      for await (const it of driver.list(prefix)) keys.push(it.key);
      for (const k of keys) await driver.delete(k);
    },
  };
  return driver;
}
