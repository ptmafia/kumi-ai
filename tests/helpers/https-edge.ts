/**
 * 本地边缘的 https 入口（A/B 测试推全的多节点测试与走查用）：A/B 测试只能发在 https 的客户地址上（Ptengine 的投放范围只收 https，
 * server/integrations/ptengine/engage/wire.ts isUrl），本地边缘（tests/helpers/fake-edge.ts）只有 http。这里临时签一张本地 CA 与 *.localhost 的证书，
 * 起一个 https 服务把请求原样交给分发 Worker（edge.request，Host 决定是哪个客户域名）；子进程用 NODE_EXTRA_CA_CERTS 信任这张 CA，
 * 服务端回读线上 HTML（safeFetch）照常校验证书。地址：https://<host>:<port>/（端口写进 CF_PUBLISH_URL_TEMPLATE，客户域名的对外地址跟着带端口）。
 */
import https from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

export async function startHttpsEdge(edge: { request: (url: string, init?: RequestInit) => Promise<Response> }, hosts: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "kumi-https-edge-"));
  const ca = join(dir, "ca.pem");
  const caKey = join(dir, "ca.key");
  const key = join(dir, "leaf.key");
  const csr = join(dir, "leaf.csr");
  const cert = join(dir, "leaf.pem");
  const ext = join(dir, "leaf.ext");
  const run = (args: string[]) => execFileSync("openssl", args, { stdio: "ignore" });
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", ca, "-days", "2", "-subj", "/CN=kumi-test-edge-ca"]);
  run(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", csr, "-subj", "/CN=kumi-test-edge"]);
  writeFileSync(ext, `subjectAltName=${[...hosts, "localhost"].map((h) => `DNS:${h}`).join(",")}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`);
  run(["x509", "-req", "-in", csr, "-CA", ca, "-CAkey", caKey, "-CAcreateserial", "-out", cert, "-days", "2", "-extfile", ext]);
  const server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    try {
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => typeof v === "string" && !["host", "connection", "keep-alive", "transfer-encoding", "content-length"].includes(k))) as Record<string, string>;
      const r = await edge.request(`https://${req.headers.host}${req.url}`, { method: req.method, headers, ...(body.length && req.method !== "GET" && req.method !== "HEAD" ? { body: new Uint8Array(body) } : {}) });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  // 双栈监听：*.localhost 解析出 ::1 与 127.0.0.1，哪个先连都能到
  await new Promise<void>((r) => server.listen(0, "::", r));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    caFile: ca,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => {
          rmSync(dir, { recursive: true, force: true });
          r();
        });
      }),
  };
}
