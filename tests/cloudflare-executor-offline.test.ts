/**
 * 执行服务的离线沙箱（计划 2026-11-22-ptengine-native Task 12 安全复审：落地页区块坐标测量跑不可信页面，不在 Kumi 的进程 / 容器里）：
 *   - /env/open {key, offline: true} → envId 带 off-- 前缀（与普通会话不会撞上）、回应确认 offline: true；
 *   - 离线沙箱不能开预览；普通 envId 与离线 envId 各自合法，伪造的不合法；
 *   - 容器控制：MeasureSandbox（internet: false）启动容器时 enableInternet: false。
 * 本地执行器的离线会话：docker run 参数里网络层断开（--network none）、只读挂载、资源上限、去掉全部能力。
 * 用假的 container / sandbox 测纯逻辑（src/bridge.js、src/container.js 与 Workers 运行时无关）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { ContainerControl } from "../sandbox/cloudflare-executor/src/container.js";
import { handleEnvRequest, isOfflineId, offlineIdOf, sandboxIdOf } from "../sandbox/cloudflare-executor/src/bridge.js";
import { offlineDockerArgs } from "../sandbox/local-executor/server.mjs";

const req = (path: string, body: unknown, token = "tok") => new Request(`https://x.example${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

test("bridge /env/open offline：envId 带 off-- 前缀并确认 offline；普通会话 id 不可能出现 --；离线沙箱不能开预览", async () => {
  const opened: string[] = [];
  const deps = {
    token: "tok",
    previewUrl: (id: string, port: number) => `https://x.example/previews/${id}/${port}/`,
    getSandbox: (id: string) => {
      opened.push(id);
      return { exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }), readFile: async () => ({ content: "" }), writeFile: async () => {} };
    },
  };
  const o = await handleEnvRequest(req("/env/open", { key: "measure/2B9F-uuid", offline: true }), deps);
  assert.equal(o!.status, 200);
  const ob = (await o!.json()) as { envId: string; offline?: boolean };
  assert.equal(ob.offline, true);
  assert.equal(ob.envId, "off--measure-2b9f-uuid");
  assert.ok(isOfflineId(ob.envId));
  // 普通会话：没有 offline 字段，id 里不会有 --
  const n = await handleEnvRequest(req("/env/open", { key: "off--evil/x" }), deps);
  const nb = (await n!.json()) as { envId: string; offline?: boolean };
  assert.equal(nb.offline, undefined);
  assert.equal(nb.envId, sandboxIdOf("off--evil/x"));
  assert.ok(!nb.envId.includes("--") && !isOfflineId(nb.envId));
  // 离线沙箱不开预览；普通的照常
  assert.equal((await handleEnvRequest(req("/env/expose", { envId: ob.envId, port: 3000 }), deps))!.status, 400);
  assert.equal((await handleEnvRequest(req("/env/expose", { envId: nb.envId, port: 3000 }), deps))!.status, 200);
  // 伪造的 envId 不合法
  assert.equal((await handleEnvRequest(req("/env/exec", { envId: "off--", argv: ["true"] }), deps))!.status, 404);
  assert.equal((await handleEnvRequest(req("/env/exec", { envId: "Off--X", argv: ["true"] }), deps))!.status, 404);
  assert.equal(offlineIdOf("a".repeat(80)).length <= 63, true);
});

test("容器控制：离线沙箱启动容器时 enableInternet: false，普通沙箱 true", async () => {
  const starts: unknown[] = [];
  const mk = () => {
    const c = { running: false, start(o: unknown) { starts.push(o); c.running = true; }, async setInactivityTimeout() {} };
    return c;
  };
  const off = mk();
  await new ContainerControl(() => off, { internet: false, log: { error() {} } }).ensureRunning();
  const on = mk();
  await new ContainerControl(() => on, { log: { error() {} } }).ensureRunning();
  assert.deepEqual(starts, [{ enableInternet: false }, { enableInternet: true }]);
});

test("本地执行器的离线会话：docker run 网络层断开、只读挂载、只有 /tmp 可写、内存 / 进程数 / CPU 上限、去掉全部能力、非 root、不透传执行器环境", () => {
  const a = offlineDockerArgs({ name: "kumi-offline-x", root: "/tmp/s", argv: ["node", "/opt/kumi-measure/runner.mjs", "bundle.json"], env: { LANG: "C.UTF-8", CF_SANDBOX_TOKEN: "secret", KUMI_ENCRYPTION_KEY: "k" } });
  const s = a.join(" ");
  for (const part of ["--network none", "--pull never", "--memory 1g", "--memory-swap 1g", "--pids-limit 512", "--cap-drop ALL", "--security-opt no-new-privileges", "--read-only", "--user 1000:1000", "-v /tmp/s:/workspace:ro", "-e LANG=C.UTF-8"]) assert.ok(s.includes(part), part);
  assert.ok(!s.includes("secret") && !s.includes("KUMI_ENCRYPTION_KEY") && !s.includes("CF_SANDBOX_TOKEN"), "不透传执行器 / Kumi 的环境变量");
  assert.deepEqual(a.slice(-3), ["node", "/opt/kumi-measure/runner.mjs", "bundle.json"]);
});
