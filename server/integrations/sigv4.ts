// AWS Signature Version 4（https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html）：
// 系统集成的 aws_sigv4 认证用它给每个请求签名。只用 node:crypto，不加运行时依赖；
// 用 AWS 官方测试向量（awslabs/aws-c-auth tests/aws-signing-test-suite/v4，见 tests/fixtures/aws-sigv4/）核对，
// 测试里的假 AWS 服务端再用独立实现（aws4）重算签名。
// 签的内容：方法、规范化路径（非 S3 双重编码）、规范化查询串、所有要发出的请求头 + host、请求体的 SHA-256。
import { createHash, createHmac } from "node:crypto";

export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

export type SignInput = {
  method: string;
  /** host（含非默认端口），与实际发出的 Host 头一致 */
  host: string;
  /** 请求行上的路径（不含查询串）：生产里是已经按 RFC 3986 严格编码过的样子 */
  path: string;
  /** 查询参数（已解码的键值对），规范化时重新严格编码并排序 */
  query: [string, string][];
  /** 要发出的请求头（名字大小写随意；host 不用给） */
  headers: Record<string, string | string[]>;
  /** 要发出的请求体（与签名用的是同一份字节） */
  body?: string | Uint8Array;
  credentials: AwsCredentials;
  region: string;
  service: string;
  date?: Date;
  /** 加 x-amz-content-sha256 头并签进去（S3 必须；其他服务可选） */
  signBody?: boolean;
  /** 规范 URI 前先去掉 . / .. 段、合并连续斜杠（非 S3 默认要；S3 从不） */
  normalize?: boolean;
};

export type Signed = {
  /** 要加到请求上的头：X-Amz-Date、X-Amz-Security-Token（有临时凭据时）、X-Amz-Content-Sha256（signBody 时）、Authorization */
  headers: Record<string, string>;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
};

const sha256Hex = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
const hmac = (key: string | Buffer, v: string) => createHmac("sha256", key).update(v, "utf8").digest();

/** RFC 3986 严格编码：只有 A-Z a-z 0-9 - . _ ~ 原样，其余按 UTF-8 字节 %XX（大写） */
export function uriEncode(s: string, keepSlash = false): string {
  let out = "";
  for (const byte of Buffer.from(s, "utf8")) {
    const c = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === "/")) out += c;
    else out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

/** 去掉 . 与 .. 段、合并连续的 /（RFC 3986 §5.2.4，再加上 AWS 的「多个斜杠算一个」） */
function normalizePath(path: string): string {
  const segs: string[] = [];
  const parts = path.split("/");
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") segs.pop();
    else segs.push(p);
  }
  const trailing = path.length > 1 && (path.endsWith("/") || /\/\.\.?$/.test(path)) && segs.length > 0;
  return "/" + segs.join("/") + (trailing ? "/" : "");
}

/** 规范 URI：S3 不规范化、只编码一次（路径已经是编码后的样子）；其他服务（默认先规范化）再把（已编码的）路径整体编码一次——即双重编码 */
export function canonicalUri(path: string, service: string, normalize = true): string {
  if (!path) return "/";
  if (service === "s3") return path;
  return uriEncode(normalize ? normalizePath(path) : path, true);
}

export function canonicalQuery(query: [string, string][]): string {
  return query
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

/** 请求头值：去掉两头空白、连续空白（含折行）压成一个空格 */
const trimValue = (v: string) => v.replace(/\s+/g, " ").trim();

/** X-Amz-Date：YYYYMMDD'T'HHMMSS'Z' */
export const amzDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function signV4(input: SignInput): Signed {
  const date = input.date ?? new Date();
  const stamp = amzDate(date);
  const day = stamp.slice(0, 8);
  const body = input.body ?? "";
  const payloadHash = sha256Hex(body);
  const add: Record<string, string> = { "X-Amz-Date": stamp };
  if (input.credentials.sessionToken) add["X-Amz-Security-Token"] = input.credentials.sessionToken;
  if (input.signBody) add["X-Amz-Content-Sha256"] = payloadHash;

  // 同名头（大小写不同、或多次出现）的值按出现顺序用逗号连起来
  const merged = new Map<string, string[]>();
  const push = (name: string, value: string | string[]) => {
    const k = name.toLowerCase();
    if (k === "authorization") return;
    const list = merged.get(k) ?? [];
    for (const v of Array.isArray(value) ? value : [value]) list.push(trimValue(v));
    merged.set(k, list);
  };
  for (const [k, v] of Object.entries(input.headers)) if (k.toLowerCase() !== "host") push(k, v);
  for (const [k, v] of Object.entries(add)) {
    merged.delete(k.toLowerCase());
    push(k, v);
  }
  merged.set("host", [trimValue(input.host)]);
  const names = [...merged.keys()].sort();
  const signedHeaders = names.join(";");
  const canonicalHeaders = names.map((n) => `${n}:${merged.get(n)!.join(",")}\n`).join("");

  const canonicalRequest = [input.method.toUpperCase(), canonicalUri(input.path, input.service, input.normalize !== false), canonicalQuery(input.query), canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmac("AWS4" + input.credentials.secretAccessKey, day);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, input.service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
  add.Authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers: add, canonicalRequest, stringToSign, signature };
}

/**
 * 把一个要发出的请求的路径与查询串改写成严格编码（签的与发的逐字节一致）：
 * 路径每段先解码再严格编码（encodeURIComponent 不编的 ! ' ( ) * 也编掉），查询串同理、空格是 %20 不是 +。
 */
export function strictUrl(url: URL): { path: string; query: [string, string][]; search: string } {
  const path = url.pathname
    .split("/")
    .map((seg) => {
      try {
        return uriEncode(decodeURIComponent(seg));
      } catch {
        return seg;
      }
    })
    .join("/");
  const query = [...url.searchParams.entries()];
  const search = query.length ? "?" + query.map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join("&") : "";
  return { path, query, search };
}
