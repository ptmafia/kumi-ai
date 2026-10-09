/**
 * AWS SigV4 签名（server/integrations/sigv4.ts）对照 AWS 官方测试向量：
 * tests/fixtures/aws-sigv4/ 是 awslabs/aws-c-auth 的 tests/aws-signing-test-suite/v4（Apache-2.0，LICENSE / NOTICE 同目录），
 * 每个用例比对规范请求、待签字符串与签名（请求头签名方式）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { amzDate, canonicalQuery, signV4, strictUrl, uriEncode } from "../server/integrations/sigv4.ts";

const dir = new URL("./fixtures/aws-sigv4/", import.meta.url).pathname;
const cases = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory());

/** 解析 request.txt：请求行、请求头（以空白开头的行接在上一个头的值后面；同名头保留多次）、空行后的请求体 */
function parseRequest(raw: string) {
  const [head, ...rest] = raw.split("\n\n");
  const lines = head.split("\n");
  const first = lines.shift()!;
  const m = /^(\S+) (.*) HTTP\/1\.1$/.exec(first)!;
  const target = m[2];
  const q = target.indexOf("?");
  const path = q < 0 ? target : target.slice(0, q);
  const rawQuery = q < 0 ? "" : target.slice(q + 1);
  const headers: [string, string][] = [];
  for (const line of lines.filter((l) => l !== "")) {
    if (/^\s/.test(line) && headers.length) headers[headers.length - 1][1] += " " + line.trim();
    else {
      const i = line.indexOf(":");
      headers.push([line.slice(0, i), line.slice(i + 1)]);
    }
  }
  const query: [string, string][] = rawQuery
    ? rawQuery.split("&").map((p) => {
        const i = p.indexOf("=");
        const [k, v] = i < 0 ? [p, ""] : [p.slice(0, i), p.slice(i + 1)];
        return [decodeURIComponent(k), decodeURIComponent(v)];
      })
    : [];
  return { method: m[1], path, query, headers, body: rest.join("\n\n") };
}

test("官方测试向量：规范请求、待签字符串、签名全部一致", () => {
  assert.ok(cases.length >= 30, `测试向量只有 ${cases.length} 个`);
  for (const name of cases) {
    const ctx = JSON.parse(readFileSync(join(dir, name, "context.json"), "utf8"));
    const req = parseRequest(readFileSync(join(dir, name, "request.txt"), "utf8"));
    const headers: Record<string, string[]> = {};
    let host = "";
    for (const [k, v] of req.headers) {
      if (k.toLowerCase() === "host") host = v.trim();
      else (headers[k] ??= []).push(v);
    }
    const out = signV4({
      method: req.method,
      host,
      path: req.path,
      query: req.query,
      headers,
      body: req.body,
      credentials: {
        accessKeyId: ctx.credentials.access_key_id,
        secretAccessKey: ctx.credentials.secret_access_key,
        ...(ctx.credentials.token && !ctx.omit_session_token ? { sessionToken: ctx.credentials.token } : {}),
      },
      region: ctx.region,
      service: ctx.service,
      date: new Date(ctx.timestamp),
      signBody: !!ctx.sign_body,
      normalize: ctx.normalize !== false,
    });
    const expected = (f: string) => readFileSync(join(dir, name, f), "utf8").trim();
    assert.equal(out.canonicalRequest, expected("header-canonical-request.txt"), name + "：规范请求");
    assert.equal(out.stringToSign, expected("header-string-to-sign.txt"), name + "：待签字符串");
    assert.equal(out.signature, expected("header-signature.txt"), name + "：签名");
  }
});

test("X-Amz-Date 格式、严格编码、查询串排序", () => {
  assert.equal(amzDate(new Date("2015-08-30T12:36:00.123Z")), "20150830T123600Z");
  assert.equal(uriEncode("a b+c!*'()~/ሴ"), "a%20b%2Bc%21%2A%27%28%29~%2F%E1%88%B4");
  assert.equal(uriEncode("/a b/", true), "/a%20b/");
  assert.equal(canonicalQuery([["b", "2"], ["a", "z"], ["a", "y"], ["A", "1"]]), "A=1&a=y&a=z&b=2");
  // 发出去的路径与查询串改写成严格编码：空格是 %20、! 也编码
  const u = strictUrl(new URL("https://email.us-east-1.amazonaws.com/v2/email/a%20b!?q=x y&r=1+1"));
  assert.equal(u.path, "/v2/email/a%20b%21");
  assert.equal(u.search, "?q=x%20y&r=1%201");
  assert.deepEqual(u.query, [["q", "x y"], ["r", "1 1"]]);
});

test("有 Session Token 时签进 X-Amz-Security-Token；signBody 时带 X-Amz-Content-Sha256；Authorization 的格式", () => {
  const out = signV4({
    method: "POST",
    host: "email.us-east-1.amazonaws.com",
    path: "/v2/email/outbound-emails",
    query: [],
    headers: { "Content-Type": "application/json" },
    body: '{"a":1}',
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", sessionToken: "tok" },
    region: "us-east-1",
    service: "ses",
    date: new Date("2026-10-08T00:00:00Z"),
    signBody: true,
  });
  assert.equal(out.headers["X-Amz-Security-Token"], "tok");
  assert.match(out.headers["X-Amz-Content-Sha256"], /^[0-9a-f]{64}$/);
  assert.match(out.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261008\/us-east-1\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
});
