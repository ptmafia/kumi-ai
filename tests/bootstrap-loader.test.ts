import test from "node:test";
import assert from "node:assert/strict";
import { createBootstrapLoader, OFFLINE_NETWORK_REASON, type AppState } from "../src/app/bootstrapLoader.ts";

/** 手动 resolve / reject 的 Promise，用来精确控制每个请求什么时候返回。 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
/** 语义回归时这些 Promise 会永远不 settle；给每条测试设超时，让它失败而不是卡住整个 npm test。 */
const T = { timeout: 2000 };
const boot = (id: string, ws = "w1") => ({ id, workspace: { id: ws } }) as any;
const httpError = (status: number) => Object.assign(new Error("HTTP " + status), { status });

/** 每次 fetchBootstrap / fetchAuthStatus 调用都返回一个新的 deferred，由测试决定何时返回。 */
function setup(workspaceId = "w1", overrides: { now?: () => number } = {}) {
  const boots: ReturnType<typeof deferred<any>>[] = [];
  const auths: ReturnType<typeof deferred<any>>[] = [];
  const states: AppState[] = [];
  const ws = { id: workspaceId, sets: [] as string[] };
  const loader = createBootstrapLoader({
    fetchBootstrap: () => {
      const d = deferred<any>();
      boots.push(d);
      return d.promise;
    },
    fetchAuthStatus: () => {
      const d = deferred<any>();
      auths.push(d);
      return d.promise;
    },
    getWorkspaceId: () => ws.id,
    setWorkspace: (id) => {
      ws.id = id;
      ws.sets.push(id);
    },
    onState: (s) => states.push(s),
    ...overrides,
  });
  const last = () => states[states.length - 1];
  return { loader, boots, auths, states, ws, last };
}
/** 记录一个 Promise 是否已经 settle，以及结果。 */
function track(p: Promise<void>) {
  const t = { settled: false, error: undefined as unknown };
  p.then(
    () => (t.settled = true),
    (e) => {
      t.settled = true;
      t.error = e;
    },
  );
  return t;
}

test("(a) 前台刷新进行中时，后台刷新直接跳过，不发新请求", T, async () => {
  const { loader, boots, last } = setup();
  const fg = track(loader.refresh());
  await loader.refresh({ background: true });
  assert.equal(boots.length, 1, "后台刷新不应再发请求");
  boots[0].resolve(boot("A"));
  await flush();
  assert.equal(fg.settled, true);
  assert.equal(fg.error, undefined);
  assert.deepEqual(last(), { status: "ready", data: boot("A") });
});

test("(a') 后台刷新进行中时再来一次后台刷新，也跳过", T, async () => {
  const { loader, boots } = setup();
  const bg = loader.refresh({ background: true });
  await loader.refresh({ background: true });
  assert.equal(boots.length, 1);
  boots[0].resolve(boot("A"));
  await bg;
});

test("(b) 前台 A 进行中又来前台 B：A 要等 B 的数据应用后才 resolve，最终是 B 的数据", T, async () => {
  const { loader, boots, states, last } = setup();
  const a = track(loader.refresh());
  const b = track(loader.refresh());
  assert.equal(boots.length, 2, "前台刷新总是发新请求");

  boots[0].resolve(boot("A"));
  await flush();
  assert.equal(a.settled, false, "A 被 B 取代，不能在 B 应用之前返回");
  assert.equal(states.length, 0, "被取代的 A 的结果要丢弃");

  boots[1].resolve(boot("B"));
  await flush();
  assert.equal(a.settled, true);
  assert.equal(b.settled, true);
  assert.equal(a.error, undefined);
  assert.deepEqual(last(), { status: "ready", data: boot("B") });
  assert.equal(states.length, 1);
});

test("(b') B 先返回、A 后返回：A 晚到的旧数据不覆盖 B", T, async () => {
  const { loader, boots, last } = setup();
  const a = loader.refresh();
  const b = loader.refresh();
  boots[1].resolve(boot("B"));
  await Promise.all([a, b]);
  boots[0].resolve(boot("A"));
  await flush();
  assert.deepEqual(last(), { status: "ready", data: boot("B") });
});

test("(b'') 被取代的 A 在 B 失败时一起 reject", T, async () => {
  const { loader, boots } = setup();
  const a = track(loader.refresh());
  const b = track(loader.refresh());
  boots[0].resolve(boot("A"));
  boots[1].reject(httpError(500));
  await flush();
  assert.equal((a.error as Error)?.message, "HTTP 500");
  assert.equal((b.error as Error)?.message, "HTTP 500");
});

test("前台刷新失败时 reject，不改 state", T, async () => {
  const { loader, boots, states } = setup();
  const p = loader.refresh();
  boots[0].reject(httpError(500));
  await assert.rejects(p, /HTTP 500/);
  assert.equal(states.length, 0);
});

test("(c) 403 且存有 workspaceId：先清空，重试一次，然后应用", T, async () => {
  const { loader, boots, ws, last } = setup("w-old");
  const p = loader.refresh();
  boots[0].reject(httpError(403));
  await flush();
  assert.equal(ws.id, "", "403 后要先清掉 workspaceId");
  assert.equal(boots.length, 2, "清空后重试一次");
  boots[1].resolve(boot("B", "w-new"));
  await p;
  assert.deepEqual(ws.sets, ["", "w-new"]);
  assert.deepEqual(last(), { status: "ready", data: boot("B", "w-new") });
});

test("(c') 403 但没有 workspaceId：不重试，直接 reject", T, async () => {
  const { loader, boots } = setup("");
  const p = loader.refresh();
  boots[0].reject(httpError(403));
  await assert.rejects(p, /HTTP 403/);
  assert.equal(boots.length, 1);
});

test("(d) 401：进入 auth 状态，setupRequired 取自 auth/status", T, async () => {
  const { loader, boots, auths, last } = setup();
  const p = loader.refresh();
  boots[0].reject(httpError(401));
  await flush();
  assert.equal(auths.length, 1);
  auths[0].resolve({ setupRequired: true, user: null });
  await p;
  assert.deepEqual(last(), { status: "auth", setupRequired: true });
});

test("(d'') 已经进入应用后再遇到 401（登录过期）：不切到登录页、不卸载页面——state 保持 ready，交给重新登录对话框", T, async (t) => {
  t.mock.method(console, "warn", () => {});
  const { loader, boots, auths, states, last } = setup();
  const first = loader.refresh();
  boots[0].resolve(boot("A"));
  await first;
  const fg = loader.refresh();
  boots[1].reject(httpError(401));
  await assert.rejects(fg, (e: any) => e.status === 401);
  const bg = loader.refresh({ background: true });
  boots[2].reject(httpError(401));
  await bg;
  assert.equal(auths.length, 0, "不去查 auth/status");
  assert.deepEqual(last(), { status: "ready", data: boot("A") });
  assert.ok(!states.some((s) => s.status === "auth"));
});

test("(d') 401 之后 auth/status 返回前被新请求取代：auth 结果丢弃", T, async () => {
  const { loader, boots, auths, last } = setup();
  const a = loader.refresh();
  boots[0].reject(httpError(401));
  await flush();
  const b = loader.refresh();
  boots[1].resolve(boot("B"));
  auths[0].resolve({ setupRequired: false, user: null });
  await Promise.all([a, b]);
  assert.deepEqual(last(), { status: "ready", data: boot("B") });
});

test("(e) init() 之后，之前在途请求的结果被丢弃（退出登录后重新初始化）", T, async () => {
  const { loader, boots, auths, last } = setup();
  const before = track(loader.refresh());
  const init = loader.init();
  assert.deepEqual(last(), { status: "loading" });
  auths[0].resolve({ setupRequired: false, user: null });
  await init;
  assert.deepEqual(last(), { status: "auth", setupRequired: false });

  boots[0].resolve(boot("stale"));
  await flush();
  assert.deepEqual(last(), { status: "auth", setupRequired: false }, "init 之前的请求晚到也不能把 state 改回 ready");
  assert.equal(before.settled, true, "被 init 取代的前台刷新在 init 完成时返回");
});

test("(e') init() 已登录：拉 bootstrap 并应用，之前在途请求晚到的数据丢弃", T, async () => {
  const { loader, boots, auths, last } = setup();
  void loader.refresh();
  const init = loader.init();
  auths[0].resolve({ setupRequired: false, user: { id: "u" } });
  await flush();
  assert.equal(boots.length, 2);
  boots[1].resolve(boot("fresh"));
  await init;
  boots[0].resolve(boot("stale"));
  await flush();
  assert.deepEqual(last(), { status: "ready", data: boot("fresh") });
});

test("init() 网络失败：进入 offline 状态，不抛出；浏览器给的英文报错换成中文说明（M3 验收）", T, async () => {
  const { loader, auths, last } = setup();
  const init = loader.init();
  // fetch 本身失败时浏览器给的是英文（Chrome "Failed to fetch"、Safari "Load failed"），没有 HTTP status
  auths[0].reject(new TypeError("Failed to fetch"));
  await init;
  assert.deepEqual(last(), { status: "offline", error: OFFLINE_NETWORK_REASON });
  assert.doesNotMatch(OFFLINE_NETWORK_REASON, /本地服务/, "SaaS：不再提本地服务");
});

test("init({ quiet: true })（连接失败页的自动重试）：不先切到 loading，失败时直接给新的 offline 状态", T, async () => {
  const { loader, auths, states } = setup();
  const init = loader.init({ quiet: true });
  auths[0].reject(new TypeError("Failed to fetch"));
  await init;
  assert.deepEqual(states, [{ status: "offline", error: OFFLINE_NETWORK_REASON }]);
});

test("init() 服务端返回错误（带 HTTP status）：offline 页照写服务端给的原因", T, async () => {
  const { loader, auths, last } = setup();
  const init = loader.init();
  auths[0].reject(Object.assign(new Error("数据库暂时不可用"), { status: 500 }));
  await init;
  assert.deepEqual(last(), { status: "offline", error: "数据库暂时不可用" });
});

test("(f) 后台刷新失败：state 不变，不抛出，只写一行 console.warn", T, async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { loader, boots, states } = setup();
  const p = loader.refresh({ background: true });
  boots[0].reject(httpError(500));
  await p;
  assert.equal(states.length, 0);
  assert.equal(warn.mock.callCount(), 1);
});

test("后台刷新失败之后，下一次后台刷新照常发请求（不会一直被当成在途）", T, async (t) => {
  t.mock.method(console, "warn", () => {});
  const { loader, boots, last } = setup();
  const p = loader.refresh({ background: true });
  boots[0].reject(httpError(500));
  await p;
  const q = loader.refresh({ background: true });
  assert.equal(boots.length, 2);
  boots[1].resolve(boot("A"));
  await q;
  assert.deepEqual(last(), { status: "ready", data: boot("A") });
});

test("后台刷新进行中来了前台刷新：后台结果丢弃，前台照常应用", T, async () => {
  const { loader, boots, states, last } = setup();
  const bg = loader.refresh({ background: true });
  const fg = loader.refresh();
  assert.equal(boots.length, 2);
  boots[1].resolve(boot("FG"));
  await fg;
  boots[0].resolve(boot("BG"));
  await bg;
  assert.equal(states.length, 1);
  assert.deepEqual(last(), { status: "ready", data: boot("FG") });
});

test("后台刷新：在途请求未超过 20 秒时跳过", T, async () => {
  const clock = { now: 0 };
  const { loader, boots } = setup("w1", { now: () => clock.now });
  const fg = track(loader.refresh());
  clock.now = 19999;
  await loader.refresh({ background: true });
  assert.equal(boots.length, 1, "未超过 20 秒不应再发新请求");
  boots[0].resolve(boot("A"));
  await flush();
  assert.equal(fg.settled, true);
});

test("后台刷新：在途请求超过 20 秒视为过期，发新请求并让旧请求失效", T, async () => {
  const clock = { now: 0 };
  const { loader, boots, last } = setup("w1", { now: () => clock.now });
  const fg = track(loader.refresh());
  clock.now = 20001;
  const bg = loader.refresh({ background: true });
  assert.equal(boots.length, 2, "超过 20 秒应发新请求，取代在途的旧请求");
  boots[1].resolve(boot("B"));
  await flush();
  boots[0].resolve(boot("A"));
  await flush();
  await bg;
  assert.equal(fg.settled, true, "前台 refresh() 应随最新（第二次）请求一起 resolve");
  assert.deepEqual(last(), { status: "ready", data: boot("B") });
});

test("patch()：已进入应用时就地改数据（运行中轮询合并轻量结果），不发请求；还没进入应用时什么都不做", T, async () => {
  const { loader, boots, states } = setup();
  loader.patch((b) => ({ ...b, id: "never" }));
  assert.equal(states.length, 0, "还没进入应用：忽略");
  const done = loader.refresh();
  boots[0].resolve(boot("b1"));
  await done;
  loader.patch((b) => ({ ...b, activeSessions: [{ id: "s1" }] }) as any);
  const last = states.at(-1)!;
  assert.equal(last.status, "ready");
  assert.equal((last as any).data.id, "b1");
  assert.deepEqual((last as any).data.activeSessions, [{ id: "s1" }]);
  assert.equal(boots.length, 1, "不发请求");
});
