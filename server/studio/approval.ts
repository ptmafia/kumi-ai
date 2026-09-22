// 人在回路审批：把 server/runtime.ts 里内联在工具执行路径中的做法（`perform` 函数，
// 见 runtime.ts:611-694）改造为挂在 AgentHarness 的 before_tool 钩子上。业务逻辑
// "照搬"，只改外壳——三处语义变化见下方函数内注释，逐行对照见
// .superpowers/sdd/2026-09-22-harness-migration-phase2/task-6-brief.md。
//
// 已确认的接口事实（来自 pi-agent-core dist 里的真实类型/实现，不是待验证的假设）：
//
//   1. before_tool 钩子的 event 是
//      `HookMap["before_tool"]["event"] & {lane: string; runId: string}`
//      （agent-harness.d.ts:605-609），运行时真实传入的字段见
//      harness/runtime/drive/tools.js:314-320：
//      `{lane, runId: drive.operationId, toolCallId, toolName, args}`。
//      `runId`/`toolName`/`args` 三项齐全，足够重算现有的内容寻址 actionId
//      （公式与 runtime.ts:621 完全相同，只是 rid 换成 event.runId）。
//
//   2. before_tool 的返回值形状是
//      `{args?: Record<string, JsonValue>; block?: {reason: string; terminate?: boolean}} | undefined`
//      （agent-harness.d.ts:550-563）。拒绝用 `return {block:{reason}}`，不 throw——
//      spec 早期版本写的"抛出带理由的错误"是 execute() 方案下的写法，这里不适用。
//
//   3. 钩子不是通过 `AgentHarnessOptions.hooks` 注册的——AgentHarnessOptions 这个
//      接口（agent-harness.d.ts 里 `interface AgentHarnessOptions`）根本没有 hooks
//      字段。真实注册方式是构造完 harness 之后调用
//      `harness.hooks.on("before_tool", handler)`（Hooks 接口见
//      agent-harness.d.ts:611-614）。本文件因此把"产出"定义成一个可以直接传给
//      `harness.hooks.on(...)` 的 handler，用 HookRegistration 包一层，方便
//      harness.ts 取用，也方便测试直接调 `.handler(event, context)`。
//      （brief 里"注册进 AgentHarnessOptions.hooks"的表述以此为准做了修正，见
//      task-6-report.md。）
//
//   4. 崩溃语义：before_tool 钩子在 `publishToolIntent()` 把这次调用持久化为
//      effect_pending **之前**跑（tools.js 305-338 行）。进程崩溃重启后，只要这次
//      工具调用还没跑完，`startToolInvocation` 就会从头重跑，钩子也就跟着从头重跑
//      一遍——这正是"崩溃后不重复问人"的机制来源：钩子重跑时先查 actions 表，
//      已有 approved/rejected 决策直接采用，不必再等一次人类。
//
// 语义变化（相对 runtime.ts 的 perform，不是机械照抄）：
//   - 删除了"查到 old.status==='completed' 就返回缓存结果"的分支：幂等由 Harness
//     自己的操作模型承担，`actions` 表不再兼任幂等账本（这正是 spec §3.2 要解决的
//     "actions 表身兼二职"问题）。
//   - "查到 old 为其它状态就抛错"改成了崩溃去重：old.status==='approved' 直接放行，
//     'rejected' 直接 block；其余状态（例如崩溃发生在真正等待人类决策的当口，决策
//     从未落地）视同"还没问过"，往下走同一条"向人发起审批"的路径，但不重新
//     INSERT（id 是主键，重复 INSERT 会冲突）。
//   - 拒绝从 `throw new Error(...)` 改成 `return {block:{reason}}`。
//
// 必须原样保留的四项人在回路能力（B 端合规要求）：拒绝理由、autoApprove 白名单、
// 单动作审批超时（approvalTimeoutSeconds，默认 300s）、决策落库（actions 表的
// decidedBy / reason 两列）。
//
// 历史坑：INSERT INTO actions(...) 必须写显式列名（曾经用 VALUES(?,?,...) 省略列
// 名，给表加列后导致全部工具执行中断）。

import {
  db,
  resource,
  sha,
  now,
  fail,
  requireEdit,
  authorize,
  type Context,
} from "../store";
import { emit } from "../runtime";
import type { AgentConfig, Resource as ResourceRecord } from "../../shared/types";
import type { HookHandler } from "@earendil-works/pi-agent-core";

export type ApprovalVerdict = { approved: boolean; reason: string };

/** 可以直接传给 `harness.hooks.on("before_tool", registration.handler)` 的注册体。 */
export type HookRegistration = {
  handler: HookHandler<"before_tool">;
};

function stableStringify(x: unknown): string {
  return JSON.stringify(x, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a.localeCompare(b),
          ),
        )
      : v,
  );
}

/** 与 runtime.ts:621 完全相同的内容寻址公式，rid 改用 event.runId。导出供测试
 * 独立核对，不重复实现一份哈希逻辑。*/
export function computeActionId(
  runId: string,
  toolName: string,
  args: unknown,
): string {
  return "act_" + sha(runId + toolName + stableStringify(args)).slice(0, 40);
}

/** 等待中的审批：actionId -> 决策 resolver。全局一张 Map 就够，因为 actionId 本身
 * 就是 (runId, toolName, args) 的内容寻址哈希，天然跨 run 不会撞。进程重启后这张
 * 表随进程一起清空——"崩溃后不重复问"靠的是查 actions 表，不靠这张内存表。 */
const pending = new Map<string, (verdict: ApprovalVerdict) => void>();

/** 仅供测试观察："这一次是否真的向人发起了一轮新的审批请求"（跳过了 auto-approve
 * 与崩溃去重复用旧决策的路径）。生产代码不应订阅这个——SSE 的 approval_required
 * 事件才是真正的通知通道，这里只是给 before_tool 钩子补一个可观察点，方便验证
 * "崩溃重启后不重复询问"这条断言。*/
const listeners = new Set<() => void>();
export function onApprovalRequired(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * 构造一份挂到某个 agent 执行上的 before_tool 审批钩子。
 *
 * ctx 是这次工具调用所在运行的上下文（workspaceId 等），agent 提供 autoApprove 白
 * 名单与 approvalTimeoutSeconds；钩子内部的判定与落库一律读 event.runId。
 *
 * （历史记录：这个函数曾经接受第三个 `runId` 参数，只被塞进 HookRegistration 记账，
 * handler 内部从不读它——判定用的 aid 始终由 event.runId 算出。这个死参数已经造成
 * 过实际的误导（让人误以为"构造参数与真实 operationId 需要对齐"是一个待解决的问
 * 题），所以直接删掉了，而不是留着加注释。）
 */
export function createApprovalHook(
  ctx: Context,
  agent: ResourceRecord<AgentConfig>,
): HookRegistration {
  const handler: HookHandler<"before_tool"> = async (event) => {
    // 与 server/studio/tools.ts 的 check() 用同一个模式（也与 server/api.ts:126-128
    // 的 SSE 长连接循环一致）：API Key 上下文没有 memberships 行，访问权在 key 解析
    // 时已经裁定过；cookie 会话上下文必须重新查一遍 memberships 表——审批是比工具
    // 执行更敏感的路径，运行期间被撤权必须能被这里感知到，不能只信任闭包捕获的
    // ctx.role 快照。
    if (ctx.apiKeyId) requireEdit(ctx);
    else requireEdit(authorize(ctx.userId, ctx.workspaceId));

    const rid = event.runId;
    const name = event.toolName;
    const args = event.args;
    // 每次都重新读 agent 资源的最新配置（而不是闭包捕获的 agent.data），与
    // runtime.ts 里 perform 内部 `resource(ctx, definition.id, "agent").data` 的
    // 做法一致：autoApprove 白名单可能在运行期间被编辑过。
    const cfg = resource(ctx, agent.id, "agent").data as AgentConfig;
    const aid = computeActionId(rid, name, args);

    const old = db.prepare("SELECT * FROM actions WHERE id=?").get(aid) as
      | { status: string; reason: string | null }
      | undefined;
    if (old) {
      if (old.status === "approved") return undefined;
      if (old.status === "rejected")
        return {
          block: { reason: old.reason || "用户拒绝了本次工具调用" },
        };
      // 其它状态（崩溃发生在真正等人类决策的当口，决策从未落地）：不能重新
      // INSERT（id 是主键），落到下面统一的"向人发起审批"分支继续等待。
    } else {
      const autoApproved = (cfg.autoApprove || []).includes(name);
      db.prepare(
        "INSERT INTO actions(id,workspaceId,runId,toolCallId,name,args,status,result,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?)",
      ).run(
        aid,
        ctx.workspaceId,
        rid,
        event.toolCallId,
        name,
        JSON.stringify(args),
        autoApproved ? "approved" : "awaiting_approval",
        null,
        now(),
        now(),
      );
      if (autoApproved) {
        db.prepare(
          "UPDATE actions SET status=?,decidedBy=?,updatedAt=? WHERE id=?",
        ).run("approved", "auto", now(), aid);
        return undefined;
      }
    }

    for (const cb of listeners) cb();
    db.prepare("UPDATE runs SET status=? WHERE id=?").run(
      "awaiting_approval",
      rid,
    );
    emit(ctx, rid, "approval_required", {
      actionId: aid,
      name,
      tool: name,
      agentId: agent.id,
      args,
    });

    const windowMs = (cfg.approvalTimeoutSeconds || 300) * 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const verdict = await new Promise<ApprovalVerdict>((resolvePromise) => {
      pending.set(aid, resolvePromise);
      timer = setTimeout(
        () => resolvePromise({ approved: false, reason: "审批超时未处理" }),
        windowMs,
      );
    });
    clearTimeout(timer);
    pending.delete(aid);
    db.prepare("UPDATE runs SET status=? WHERE id=?").run("running", rid);

    if (!verdict.approved) {
      db.prepare(
        "UPDATE actions SET status=?,reason=?,updatedAt=? WHERE id=?",
      ).run("rejected", verdict.reason || null, now(), aid);
      return {
        block: { reason: verdict.reason || "用户拒绝了本次工具调用" },
      };
    }
    return undefined;
  };
  return { handler };
}

/**
 * 人类对某个待批动作做出的决策——镜像 runtime.ts 里的 decideAction（同一份 HTTP
 * 接口未来应当同时喂给旧运行时的 liveRuns 路径与这里的 pending 路径，但接哪个具体
 * 端点不在本任务范围内）。决策先落库，再尝试唤醒内存中的等待者；如果本进程里已经
 * 没有等待者了（崩溃重启后，等待方是新进程里重跑的钩子，不是这个 resolver），
 * 就把状态改回 expired，决策仍然留痕，只是这次决策唤不醒任何东西。
 */
export function decideApproval(
  ctx: Context,
  actionId: string,
  approved: boolean,
  reason = "",
) {
  requireEdit(ctx);
  const a = db
    .prepare("SELECT * FROM actions WHERE id=? AND workspaceId=?")
    .get(actionId, ctx.workspaceId) as
    | { runId: string; status: string }
    | undefined;
  if (!a) fail(404, "审批不存在");
  if (a.status !== "awaiting_approval") fail(409, "该审批已经处理或过期");
  const resolve = pending.get(actionId);
  db.prepare(
    "UPDATE actions SET status=?,decidedBy=?,reason=?,updatedAt=? WHERE id=?",
  ).run(approved ? "approved" : "rejected", ctx.userId, reason || null, now(), actionId);
  if (!resolve) {
    db.prepare("UPDATE actions SET status=?,updatedAt=? WHERE id=?").run(
      "expired",
      now(),
      actionId,
    );
    return {
      ok: true,
      resumed: false,
      message: "该运行已不在当前进程，决策已记录但无法继续执行",
    };
  }
  pending.delete(actionId);
  resolve({ approved, reason: reason || "" });
  emit(ctx, a.runId, "approval_decided", { actionId, approved, reason });
  return { ok: true, resumed: true };
}
