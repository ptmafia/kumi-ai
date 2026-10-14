/**
 * Cloudflare 执行服务的 /env 协议逻辑（sandbox/cloudflare-executor/src/bridge.js）。
 * 适配对象用 Docker 里的 Linux 容器模拟 Durable Object + Container（GNU 工具链，与 Cloudflare 沙箱同类环境）；
 * bridge 挂进本地 HTTP 服务后，用 Kumi 自己的 SandboxExecutionEnv 连上去跑一整套操作——验证的是端到端协议兼容。
 * 没有 Docker 时跳过。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-cf-bridge-"));
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const dockerOk = spawnSync("docker", ["image", "inspect", "python:3.12-slim"], { stdio: "ignore" }).status === 0;
const skip = dockerOk ? false : "需要 Docker 与 python:3.12-slim 镜像";

const { handleEnvRequest, sandboxIdOf, HOME, previewTargetOf } = await import("../sandbox/cloudflare-executor/src/bridge.js");
const { openSandboxEnv, captureExec } = await import("../server/engine/sandbox-env");
const { executeNativeTool } = await import("../server/engine/durable/tools");
const { createReadTool } = await import("@earendil-works/pi-durable/tools");
const { BACKGROUND_CONTEXT: cc } = await import("../server/engine/agent-types");

const containers = new Map<string, string>();
function containerFor(id: string): string {
  let name = containers.get(id);
  if (!name) {
    name = `kumi-cf-bridge-${id}-${process.pid}`;
    execFileSync("docker", ["run", "-d", "--rm", "--name", name, "python:3.12-slim", "sleep", "600"], { stdio: "ignore" });
    containers.set(id, name);
  }
  return name;
}
after(() => {
  for (const n of containers.values()) spawnSync("docker", ["rm", "-f", n], { stdio: "ignore" });
});
const adapter = (id: string) => ({
  async exec(cmd: string, o: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
    const args = ["exec", "-w", o.cwd ?? HOME, ...Object.entries(o.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]), containerFor(id), "timeout", String(Math.ceil((o.timeout ?? 600000) / 1000)), "bash", "-c", cmd];
    const r = spawnSync("docker", args, { encoding: "utf8" });
    if (r.status === 124) throw new Error("命令超时（timeout）");
    return { exitCode: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  },
  async readFile(path: string) {
    const r = spawnSync("docker", ["exec", containerFor(id), "base64", "-w0", path], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr || "No such file");
    return { content: r.stdout.trim(), encoding: "base64" };
  },
  async writeFile(path: string, b64: string) {
    const r = spawnSync("docker", ["exec", "-i", containerFor(id), "bash", "-c", `base64 -d > '${path}'`], { input: b64, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  },
  async destroy() {},
});

test("sandboxIdOf：Kumi 的 key 规范化成合法的沙箱 id（DNS 标签）", () => {
  assert.equal(sandboxIdOf("ws_ABC/session_1"), "ws-abc-session-1");
  assert.equal(sandboxIdOf("///"), null);
  assert.ok(sandboxIdOf("x".repeat(100))!.length <= 63);
});

test("bridge 端到端：Kumi 的 SandboxExecutionEnv 连上 Cloudflare 桥接逻辑，文件 / 命令 / 预览 / 原生 read 工具全部可用", { skip, timeout: 180_000 }, async () => {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const request = new Request(`http://bridge${req.url}`, { method: req.method, headers: req.headers as any, body: chunks.length ? Buffer.concat(chunks) : undefined });
    const r = (await handleEnvRequest(request, { token: "tok", getSandbox: adapter, previewUrl: (id: string, port: number) => `https://${port}-${id}.preview.example.com/` })) ?? new Response("x", { status: 404 });
    res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/`;
  try {
    await assert.rejects(openSandboxEnv({ baseUrl: base, token: "wrong", key: "ws1/s1" }), /401|认证/);
    const env = await openSandboxEnv({ baseUrl: base, token: "tok", key: "ws1/s1" });
    assert.equal(env.cwd, "/workspace");
    assert.ok((await env.writeFile("a/one.txt", "第一行\n第二行\n", cc)).ok);
    const t = await env.readTextFile("a/one.txt", cc);
    assert.ok(t.ok && t.value === "第一行\n第二行\n");
    const lines = await env.readTextLines("a/one.txt", { maxLines: 1 }, cc);
    assert.ok(lines.ok && lines.value.join() === "第一行");
    assert.ok((await env.appendFile("a/one.txt", "第三行\n", cc)).ok);
    const after1 = await env.readTextFile("/workspace/a/one.txt", cc);
    assert.ok(after1.ok && after1.value.endsWith("第三行\n"));
    assert.ok((await env.writeFile("a/b.bin", new Uint8Array([0, 1, 255]), cc)).ok);
    const bin = await env.readBinaryFile("a/b.bin", cc);
    assert.ok(bin.ok && [...bin.value].join() === "0,1,255");
    const info = await env.fileInfo("a/one.txt", cc);
    assert.ok(info.ok && info.value.kind === "file" && info.value.name === "one.txt" && info.value.size > 0);
    const list = await env.listDir("a", cc);
    assert.ok(list.ok);
    assert.deepEqual(list.value.map((f) => f.name).sort(), ["b.bin", "one.txt"]);
    const missing = await env.readTextFile("nope.txt", cc);
    assert.ok(!missing.ok && missing.error.code === "not_found");
    assert.ok((await env.renameFile("a/one.txt", "c/two.txt", cc)).ok);
    const ex = await env.exists("c/two.txt", cc);
    assert.ok(ex.ok && ex.value === true);
    const rmNonEmpty = await env.remove("c", undefined, cc);
    assert.ok(!rmNonEmpty.ok, "非递归删非空目录应失败");
    assert.ok((await env.remove("c", { recursive: true }, cc)).ok);
    const canon = await env.canonicalPath("a/b.bin", cc);
    assert.ok(canon.ok && canon.value === "/workspace/a/b.bin");
    const tmpd = await env.createTempDir("pre-", cc);
    assert.ok(tmpd.ok && tmpd.value.startsWith("/tmp/pre-"));
    const r = await captureExec(env, "echo out; echo err 1>&2; python3 -c 'print(2+3)'; exit 3", { maxBytes: 10000, maxLines: 100 }, cc);
    assert.ok(r.ok && r.value.exitCode === 3, JSON.stringify(r));
    assert.match(r.value.output, /out[\s\S]*5[\s\S]*err/);
    const to = await env.exec("sleep 5", { timeout: 1 }, cc);
    assert.ok(!to.ok && to.error.code === "timeout", JSON.stringify(to));
    assert.equal(await env.exposePort(8000, cc), "https://8000-ws1-s1.preview.example.com/");
    await env.writeFile("skills/hello/SKILL.md", "---\nname: hello\ndescription: 打招呼\n---\n\n说你好。\n", cc);
    const read = await executeNativeTool(createReadTool(), { path: "/workspace/skills/hello/SKILL.md" }, env, cc);
    assert.ok(!read.isError && JSON.stringify(read.content).includes("说你好"), JSON.stringify(read));
    await env.close();
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("沙箱镜像的主进程常驻（实测：python / node 官方镜像的默认 CMD 是交互解释器，没有 stdin 立刻退出，容器随之停止，命令全被杀成 137）", async () => {
  const { readFileSync } = await import("node:fs");
  const lines = readFileSync(new URL("../sandbox/cloudflare-executor/Dockerfile", import.meta.url), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const last = lines.filter((l) => /^(CMD|ENTRYPOINT)\b/.test(l)).at(-1) ?? "";
  assert.match(last, /^(CMD|ENTRYPOINT)\s+\[\s*"sleep"\s*,\s*"infinity"\s*\]$/, "最终阶段要有常驻的 CMD");
  const lastFrom = lines.map((l) => /^FROM\b/.test(l)).lastIndexOf(true);
  const finalStage = lines.slice(lastFrom);
  assert.ok(finalStage.includes(last), "常驻 CMD 要写在最后一个 FROM 之后");
});

test("预览路由（路径形式）：/previews/<沙箱>/<端口>/x 去前缀；以 / 开头的绝对路径（Vite 的 /@vite/client、/src/main.ts）按同源 Referer 回到所属沙箱；/env 协议与外站 Referer 不受影响", () => {
  const base = "https://kumi-sandbox.acme.workers.dev";
  const t = (path: string, referer?: string) => previewTargetOf(new URL(base + path), referer ?? null);
  assert.deepEqual(t("/previews/ws1-s1/5173/src/main.ts?t=1"), { id: "ws1-s1", port: 5173, path: "/src/main.ts" });
  assert.deepEqual(t("/previews/ws1-s1/5173"), { id: "ws1-s1", port: 5173, path: null });
  assert.deepEqual(t("/@vite/client", `${base}/previews/ws1-s1/5173/`), { id: "ws1-s1", port: 5173, path: "/@vite/client" });
  assert.deepEqual(t("/assets/a.css", `${base}/previews/ws1-s1/8000/about`), { id: "ws1-s1", port: 8000, path: "/assets/a.css" });
  assert.equal(t("/env/exec", `${base}/previews/ws1-s1/5173/`), undefined);
  assert.equal(t("/@vite/client", "https://evil.example/previews/ws1-s1/5173/"), undefined);
  assert.equal(t("/@vite/client"), undefined);
});
