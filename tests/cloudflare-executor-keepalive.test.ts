/**
 * 稳定性 P1-2（/tmp/stab-3008 report）：预览开着约 2 分钟就被回收、心跳续不住，回收后每次心跳都拉起一个空容器。
 * 执行器侧（sandbox/cloudflare-executor）：
 *   - 容器的空闲回收时长（setInactivityTimeout）每个 Durable Object 实例都要自己设，失败要能重试；
 *     DO 重启后容器还在跑时也要补设（平台文档：A restarted Durable Object begins without one）；
 *   - /env/keepalive {key}：容器在跑 → 续期并回 alive；容器不在（已回收 / 从没起过）→ gone，**绝不 start 新容器**。
 * 这里用假的 container 对象测纯逻辑（src/container.js、src/bridge.js 与 Workers 运行时无关）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { ContainerControl, INACTIVITY_MS } from "../sandbox/cloudflare-executor/src/container.js";
import { handleEnvRequest } from "../sandbox/cloudflare-executor/src/bridge.js";

function fakeContainer(o: { running?: boolean; failTimeoutTimes?: number } = {}) {
  const calls: string[] = [];
  let fail = o.failTimeoutTimes ?? 0;
  const c = {
    running: o.running ?? false,
    start(_opts: unknown) {
      calls.push("start");
      c.running = true;
    },
    async setInactivityTimeout(ms: number) {
      calls.push(`timeout:${ms}`);
      if (fail > 0) {
        fail--;
        throw new Error("container is not running yet");
      }
    },
  };
  return { c, calls };
}

const quiet = { error() {}, warn() {} };

test("空闲回收时长：与注释一致的 10 分钟", () => {
  assert.equal(INACTIVITY_MS, 10 * 60_000);
});

test("ensureRunning：没在跑时 start 并设空闲回收时长；设置失败不吞掉——下次调用重试，直到成功", async () => {
  const { c, calls } = fakeContainer({ failTimeoutTimes: 1 });
  const ctl = new ContainerControl(() => c, { log: quiet });
  await ctl.ensureRunning();
  assert.deepEqual(calls, ["start", `timeout:${INACTIVITY_MS}`]);
  assert.equal(ctl.timeoutApplied, false, "第一次失败（容器还没就绪）不能当成已设置");
  await ctl.ensureRunning();
  assert.deepEqual(calls.slice(2), [`timeout:${INACTIVITY_MS}`], "第二次调用补设，不再 start");
  assert.equal(ctl.timeoutApplied, true);
  await ctl.ensureRunning();
  assert.equal(calls.length, 3, "设好后不重复设");
});

test("DO 重启后容器还在跑：新实例第一次接触容器就补设空闲回收时长（之前只在自己 start 时设，重启后就没有了）", async () => {
  const { c, calls } = fakeContainer({ running: true });
  const ctl = new ContainerControl(() => c, { log: quiet });
  await ctl.applyTimeout();
  assert.deepEqual(calls, [`timeout:${INACTIVITY_MS}`]);
});

test("keepalive：容器在跑 → alive 并确保回收时长已设；容器不在 → gone，不 start", async () => {
  const live = fakeContainer({ running: true });
  const a = await new ContainerControl(() => live.c, { log: quiet }).keepalive();
  assert.equal(a.status, "alive");
  assert.equal(a.timeoutApplied, true);
  assert.deepEqual(live.calls, [`timeout:${INACTIVITY_MS}`]);

  const gone = fakeContainer({ running: false });
  const g = await new ContainerControl(() => gone.c, { log: quiet }).keepalive();
  assert.equal(g.status, "gone");
  assert.deepEqual(gone.calls, [], "回收后不拉起空容器");

  const none = await new ContainerControl(() => undefined, { log: quiet }).keepalive();
  assert.equal(none.status, "gone", "没有容器绑定也算 gone");
});

const req = (path: string, body: unknown, token = "tok") =>
  new Request(`https://exec.example${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

test("bridge /env/keepalive {key}：按 key 找沙箱，只调 keepalive，不 exec / 不读写文件（这些都会拉起容器）", async () => {
  const seen: string[] = [];
  let state: "alive" | "gone" = "alive";
  const deps = {
    token: "tok",
    getSandbox: (id: string) => ({
      exec: async () => {
        seen.push(`exec:${id}`);
        return { exitCode: 0, stdout: "", stderr: "" };
      },
      readFile: async () => {
        seen.push(`read:${id}`);
        return { content: "" };
      },
      writeFile: async () => {
        seen.push(`write:${id}`);
      },
      keepalive: async () => {
        seen.push(`keepalive:${id}`);
        return { status: state, timeoutApplied: state === "alive" };
      },
    }),
  };
  const r = await handleEnvRequest(req("/env/keepalive", { key: "WS_1/sess_2" }), deps);
  assert.equal(r!.status, 200);
  assert.deepEqual(await r!.json(), { status: "alive", timeoutApplied: true });
  state = "gone";
  const g = await handleEnvRequest(req("/env/keepalive", { key: "WS_1/sess_2" }), deps);
  assert.deepEqual(await g!.json(), { status: "gone", timeoutApplied: false });
  assert.deepEqual(seen, ["keepalive:ws-1-sess-2", "keepalive:ws-1-sess-2"]);
  // 鉴权与参数
  assert.equal((await handleEnvRequest(req("/env/keepalive", { key: "a/b" }, "bad"), deps))!.status, 401);
  assert.equal((await handleEnvRequest(req("/env/keepalive", { key: "" }), deps))!.status, 400);
});

test("bridge /env/keepalive：适配对象不支持 keepalive 时回 501（不退回会拉起容器的探测）", async () => {
  const deps = { token: "tok", getSandbox: () => ({ exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }), readFile: async () => ({ content: "" }), writeFile: async () => {} }) };
  const r = await handleEnvRequest(req("/env/keepalive", { key: "a/b" }), deps);
  assert.equal(r!.status, 501);
});
