/**
 * 会话编排里不依赖 React 的部分（从 ConversationPage 抽出，useConversation 调用它们）：
 * 打开会话与 outbox 首发（I2）、发送失败后的重新同步（I6）、审批决策（M3）、自动命名后的补刷新（M2）、
 * 历史失败运行的重试输入（I5）。依赖一律注入，测试里用假的。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { shouldSendOutbox } from "../src/features/conversation/outbox.ts";
import { decideApproval, needsTitleRefresh, openConversation, retryInputFor, sendWithResync } from "../src/features/conversation/flows.ts";

const detail = (o: { activeRun?: string | null; users?: string[]; runs?: any[]; name?: string } = {}) =>
  ({
    session: { id: "s", agentId: "a", name: o.name ?? "新会话", activeRun: o.activeRun ?? null },
    messages: (o.users ?? []).map((t, i) => ({ id: `u${i}`, role: "user", content: t, data: {}, runId: "", createdAt: i })),
    runs: o.runs ?? [],
  }) as any;
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

test("shouldSendOutbox：没有在途运行、也没有任何消息时才发 outbox", () => {
  assert.equal(shouldSendOutbox(detail()), true);
  assert.equal(shouldSendOutbox(detail({ activeRun: "r1" })), false);
  assert.equal(shouldSendOutbox(detail({ users: ["已经发过"] })), false);
});

function openHarness(load: () => Promise<any>, outbox: string | null = "第一条输入") {
  const log: string[] = [];
  let box = outbox;
  let stale = false;
  const run = () =>
    openConversation({
      load,
      takeOutbox: () => {
        log.push("takeOutbox");
        const v = box;
        box = null;
        return v;
      },
      send: async (input) => void log.push(`send:${input}`),
      onLoaded: () => log.push("loaded"),
      onNotFound: () => log.push("notFound"),
      onForbidden: (m) => log.push(`forbidden:${m}`),
      onError: (m) => log.push(`error:${m}`),
      isStale: () => stale,
    });
  return { log, run, setStale: () => (stale = true) };
}

test("openConversation：加载成功 → 先显示会话，再按规则取用并发送 outbox", async () => {
  const h = openHarness(async () => detail());
  await h.run();
  assert.deepEqual(h.log, ["loaded", "takeOutbox", "send:第一条输入"]);
});

test("openConversation：已经有消息或在途运行时，outbox 取出后丢弃，不发送", async () => {
  const h = openHarness(async () => detail({ activeRun: "r1" }));
  await h.run();
  assert.deepEqual(h.log, ["loaded", "takeOutbox"]);
});

test("openConversation：404 → 会话不存在", async () => {
  const h = openHarness(async () => Promise.reject(httpError(404, "会话不存在")));
  await h.run();
  assert.deepEqual(h.log, ["notFound"]);
});

test("openConversation（I2）：404 以外的错误 → 原地报错、不动 outbox；重试成功后照原规则取用 outbox", async () => {
  let attempt = 0;
  const h = openHarness(async () => {
    if (++attempt === 1) throw httpError(502, "服务暂时不可用");
    return detail();
  });
  await h.run();
  assert.deepEqual(h.log, ["error:服务暂时不可用"], "加载失败时不能把 outbox 取走，否则重试后第一条输入就丢了");
  await h.run();
  assert.deepEqual(h.log, ["error:服务暂时不可用", "loaded", "takeOutbox", "send:第一条输入"]);
});

test("openConversation：网络层失败（没有 status，浏览器给的是英文 Failed to fetch）也走原地报错，提示改成中文", async () => {
  const h = openHarness(async () => Promise.reject(new TypeError("Failed to fetch")));
  await h.run();
  assert.deepEqual(h.log, ["error:网络连接失败，请检查网络后重试。"]);
});

test("openConversation：已经过期（切走了 / StrictMode 的第一次 effect）就什么都不做", async () => {
  const ok = openHarness(async () => detail());
  ok.setStale();
  await ok.run();
  assert.deepEqual(ok.log, []);
  const bad = openHarness(async () => Promise.reject(httpError(500, "x")));
  bad.setStale();
  await bad.run();
  assert.deepEqual(bad.log, []);
});

function sendHarness(result: any, loaded?: any) {
  const log: string[] = [];
  let draft = "诊断一下";
  const run = (input = "诊断一下") =>
    sendWithResync(
      {
        send: async () => result,
        load: async () => {
          log.push("load");
          if (!loaded) throw new Error("load 失败");
          return loaded;
        },
        setSending: (v) => log.push(`sending:${v}`),
        setDraft: (f) => (draft = f(draft)),
        onResynced: () => log.push("resynced"),
        refreshQuietly: () => log.push("refresh"),
        toastError: (m) => log.push(`toast:${m}`),
      },
      input,
    );
  return { log, run, draft: () => draft, setDraft: (v: string) => (draft = v) };
}

test("sendWithResync：成功 → 清空草稿、安静刷新", async () => {
  const h = sendHarness({ ok: true });
  await h.run();
  assert.deepEqual(h.log, ["sending:true", "sending:false", "refresh"]);
  assert.equal(h.draft(), "");
});

test("sendWithResync：400 之类的错误 → 不重新同步（错误和重试在 pending 轮里原地显示）", async () => {
  const h = sendHarness({ ok: false, status: 400, message: "请先配置模型" });
  await h.run();
  assert.deepEqual(h.log, ["sending:true", "sending:false"]);
  assert.equal(h.draft(), "诊断一下");
});

test("sendWithResync：网络错误但运行其实已建好 → 重新同步后清空草稿、不提示", async () => {
  const h = sendHarness({ ok: false, message: "网络连接失败，消息没有发出" }, detail({ activeRun: "r1" }));
  await h.run();
  assert.deepEqual(h.log, ["sending:true", "sending:false", "load", "resynced", "refresh"]);
  assert.equal(h.draft(), "");
});

test("sendWithResync：重新同步时用户已经改了草稿 → 不清空", async () => {
  const h = sendHarness({ ok: false, message: "x" }, detail({ activeRun: "r1" }));
  const p = h.run();
  h.setDraft("改过的草稿");
  await p;
  assert.equal(h.draft(), "改过的草稿");
});

test("sendWithResync：409 且服务端有别的在途运行 → 草稿留着、不提示", async () => {
  const h = sendHarness({ ok: false, status: 409, message: "会话正在运行" }, detail({ activeRun: "r2", users: ["别的"] }));
  await h.run();
  assert.deepEqual(h.log, ["sending:true", "sending:false", "load", "resynced", "refresh"]);
  assert.equal(h.draft(), "诊断一下");
});

test("sendWithResync：确实没发出去 → 草稿为空时还回去，并提示原因", async () => {
  const h = sendHarness({ ok: false, message: "网络连接失败，消息没有发出" }, detail());
  h.setDraft("");
  await h.run();
  assert.deepEqual(h.log.slice(-1), ["toast:网络连接失败，消息没有发出"]);
  assert.equal(h.draft(), "诊断一下");
});

test("sendWithResync：重新同步本身失败 → 静默", async () => {
  const h = sendHarness({ ok: false, message: "x" });
  await h.run();
  assert.deepEqual(h.log, ["sending:true", "sending:false", "load"]);
});

const approval = { actionId: "act1", name: "示例营销指标", tool: "tool_x", agentId: "ag1", args: {} };

function decideHarness(fail?: { path: string; err: Error }) {
  const log: string[] = [];
  const deps = {
    post: async (path: string, body: unknown) => {
      log.push(`post:${path}:${JSON.stringify(body)}`);
      if (fail && path.includes(fail.path)) throw fail.err;
      return {};
    },
    dismiss: (id: string) => log.push(`dismiss:${id}`),
    refreshQuietly: () => log.push("refresh"),
    toastError: (m: string) => log.push(`toast:${m}`),
  };
  return { log, deps };
}

test("decideApproval：普通允许 → 提交决策、移除卡片，不刷新", async () => {
  const h = decideHarness();
  await decideApproval(h.deps, approval, { approved: true, reason: "", alwaysAllow: false });
  assert.deepEqual(h.log, ['post:/actions/act1/decision:{"approved":true,"reason":""}', "dismiss:act1"]);
});

test("decideApproval（M3）：以后自动允许 → 先写白名单、成功后安静刷新一次，再提交决策", async () => {
  const h = decideHarness();
  await decideApproval(h.deps, approval, { approved: true, reason: "ok", alwaysAllow: true });
  assert.deepEqual(h.log, [
    'post:/agents/ag1/auto-approve:{"tool":"tool_x","enabled":true}',
    "refresh",
    'post:/actions/act1/decision:{"approved":true,"reason":"ok"}',
    "dismiss:act1",
  ]);
});

test("decideApproval：写白名单失败 → 不提交决策、不刷新，提示错误", async () => {
  const h = decideHarness({ path: "auto-approve", err: httpError(403, "没有权限") });
  await decideApproval(h.deps, approval, { approved: true, reason: "", alwaysAllow: true });
  assert.deepEqual(h.log, ['post:/agents/ag1/auto-approve:{"tool":"tool_x","enabled":true}', "toast:没有权限"]);
});

test("decideApproval：409（已处理或已超时）→ 移除卡片并提示", async () => {
  const h = decideHarness({ path: "decision", err: httpError(409, "这条审批已经处理或已过期") });
  await decideApproval(h.deps, approval, { approved: false, reason: "", alwaysAllow: false });
  // 照实说「你刚才的选择没有生效」，并告诉用户可以让 Kumi 重新提交（调研 ③：不静默丢掉确认）
  assert.deepEqual(h.log.slice(1), ["dismiss:act1", "toast:这张确认卡已经过期或处理过了，你刚才的选择没有生效；需要的话在对话里让 Kumi 重新提交"]);
});

const run = (o: any = {}) => ({ id: "r1", status: "completed", mode: "live", error: null, ...o });

test("needsTitleRefresh（M2）：真实模型的第一次运行结束、名字还是截断出来的临时名 → 需要补一次刷新", () => {
  const input = "请帮我分析一下最近两周落地页转化率下降的原因并给出可验证的建议";
  const provisional = input.slice(0, 32);
  assert.equal(needsTitleRefresh(detail({ name: provisional, users: [input], runs: [run()] })), true);
  assert.equal(needsTitleRefresh(detail({ name: "落地页转化下降分析", users: [input], runs: [run()] })), false, "已经生成了标题");
  assert.equal(needsTitleRefresh(detail({ name: provisional, users: [input], runs: [run({ mode: "demo" })] })), false, "演示模式不生成标题");
  assert.equal(needsTitleRefresh(detail({ name: provisional, users: [input, "再来"], runs: [run(), run({ id: "r2" })] })), false, "只看第一次运行");
  assert.equal(needsTitleRefresh(detail({ name: provisional, users: [input], runs: [run({ status: "running" })] })), false);
  assert.equal(needsTitleRefresh(detail({ name: "短问题", users: [" 短问题 "], runs: [run()] })), true, "服务端截断前会先 trim");
});

test("retryInputFor（I5）：优先用本次页面里发过的输入；历史上最后一次运行失败时，用最后一条用户消息", () => {
  const messages = detail({ users: ["第一问", " 第二问 "] }).messages;
  assert.equal(retryInputFor("刚发的", run({ status: "failed", error: "x" }), messages), "刚发的");
  assert.equal(retryInputFor(null, run({ status: "failed", error: "模型服务返回 500" }), messages), "第二问");
  assert.equal(retryInputFor(null, run({ status: "cancelled", error: "已达到运行时间上限" }), messages), null);
  assert.equal(retryInputFor(null, run({ status: "failed", error: null }), messages), null);
  assert.equal(retryInputFor(null, undefined, messages), null);
});

test("retryInputFor（N1）：运行在 accept 之前就失败时输入没有落库，不能拿上一轮的问题来重试", () => {
  const messages = detail({ users: ["第一问"] }).messages; // createdAt = 0
  assert.equal(retryInputFor(null, run({ status: "failed", error: "会话忙", createdAt: 5 }), messages), null, "最后一条用户消息早于这次运行 → 不属于它");
  assert.equal(retryInputFor(null, run({ status: "failed", error: "模型服务返回 500", createdAt: 0 }), messages), "第一问", "同一毫秒落库仍算这次运行的输入");
});
