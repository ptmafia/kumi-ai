// Exercises the shipped production server against an isolated temporary data directory.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

const portProbe = createServer();
await new Promise((resolve) => portProbe.listen(0, "127.0.0.1", resolve));
const port = portProbe.address().port;
await new Promise((resolve) => portProbe.close(resolve));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "pi-studio-production-test-"));
let child,
  logs = "",
  cookie = "",
  workspace = "";
async function start() {
  logs = "";
  child = spawn(process.execPath, ["dist/server.js", "--production"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      DATA_DIR: dataDir,
      ALLOW_SIGNUP: "false",
      COOKIE_SECURE: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (value) => {
    logs += value;
  });
  child.stderr.on("data", (value) => {
    logs += value;
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${logs}`);
    try {
      if ((await fetch(base + "/api/auth/status")).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`Server did not start: ${logs}`);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
}
async function api(path, method = "GET", body) {
  const response = await fetch(base + "/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      cookie,
      "x-workspace-id": workspace,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  if (response.headers.has("set-cookie"))
    cookie = response.headers.get("set-cookie").split(";")[0];
  return result;
}
try {
  await start();
  const page = await fetch(base + "/");
  assert.equal(page.status, 200);
  const html = await page.text();
  const entry = html.match(/src="(\/assets\/[^\"]+\.js)"/);
  assert.ok(entry, "The production HTML must reference a built JS bundle");
  assert.equal((await fetch(base + entry[1])).status, 200);
  assert.equal((await api("/auth/status")).setupRequired, true);
  await api("/auth/setup", "POST", {
    name: "Local smoke test",
    email: "smoke@example.test",
    password: "isolated-smoke-test-only",
  });
  const initial = await api("/bootstrap");
  workspace = initial.workspace.id;
  const agent = initial.resources.find((r) => r.kind === "agent");
  const session = await api("/sessions", "POST", { agentId: agent.id });
  const run = await api("/sessions/" + session.id + "/runs", "POST", {
    input: "本地构建验收",
  });
  const stream = await fetch(base + "/api/runs/" + run.runId + "/events", {
    headers: { cookie, "x-workspace-id": workspace },
    signal: AbortSignal.timeout(15000),
  });
  const events = await stream.text();
  assert.ok(events.includes("run_finished"));
  const finished = await api("/runs/" + run.runId);
  assert.equal(finished.status, "completed", finished.error);
  assert.equal(finished.mode, "demo");
  await stop();
  await start();
  const restored = await api("/sessions/" + session.id);
  assert.ok(
    restored.messages.some(
      (message) =>
        message.role === "assistant" && message.content.includes("演示模式"),
    ),
  );
  assert.equal(restored.session.activeRun, null);
  const afterRestart = await api("/bootstrap");
  assert.equal(afterRestart.workspace.id, workspace);
  console.log(
    JSON.stringify(
      {
        productionStartup: "passed",
        staticAssets: "passed",
        initialAccount: "passed",
        piCoreRun: "passed",
        sse: "passed",
        restartPersistence: "passed",
      },
      null,
      2,
    ),
  );
} finally {
  await stop();
  rmSync(dataDir, { recursive: true, force: true });
}
