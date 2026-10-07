/** 本地开发：STUDIO_PUBLIC_TUNNEL=cloudflared 时启动临时隧道，拿到公网地址给应用工具回调 Studio。用假的 cloudflared 测。 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPublicTunnel } from "../server/studio/public-tunnel.ts";

const dir = mkdtempSync(join(tmpdir(), "fake-cloudflared-"));
const fake = (name: string, body: string) => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
};

test("从 cloudflared 的输出里拿到 trycloudflare 地址；参数里带上本地端口；stop 结束进程", async () => {
  const args = join(dir, "args.txt");
  const bin = fake("ok", `echo "$@" > ${args}\necho "INF Requesting new quick Tunnel" 1>&2\necho "INF |  https://brave-test-words.trycloudflare.com  |" 1>&2\nsleep 30`);
  const t = await startPublicTunnel(3008, { bin, timeoutMs: 5000 });
  assert.equal(t.url, "https://brave-test-words.trycloudflare.com");
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(args, "utf8"), /tunnel --no-autoupdate --url http:\/\/127\.0\.0\.1:3008/);
  t.stop();
});

test("拿不到地址（超时或进程退出）时报清楚的错，不挂住启动", async () => {
  await assert.rejects(startPublicTunnel(3008, { bin: fake("silent", "sleep 30"), timeoutMs: 300 }), /隧道/);
  await assert.rejects(startPublicTunnel(3008, { bin: fake("dies", "echo boom 1>&2; exit 1"), timeoutMs: 5000 }), /隧道/);
  await assert.rejects(startPublicTunnel(3008, { bin: join(dir, "not-installed"), timeoutMs: 5000 }), /cloudflared/);
});
