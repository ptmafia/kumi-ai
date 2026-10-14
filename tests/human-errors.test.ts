/**
 * 错误统一人话化（稳定性反馈 2026-10-14 C1、I3、I4、I10、M7）：shared/tool-error.ts、shared/run-error.ts。
 * 用 3008 备份里的真实原文：「应用代码里用到了 data.」截断、harness 包装下的 HTTP 失败、pi-durable 英文原生报错、供应商原文。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { connectionFailureView, firstSentence, parseHttpFailure, toolFailure, toolFailureView, unwrapToolError } from "../shared/tool-error.ts";
import { humanRunError, runErrorView } from "../shared/run-error.ts";
import { stepSummary } from "../src/features/conversation/stepSummary.ts";
import { serverText, isRewrittenServerText } from "../src/features/conversation/serverText.ts";
import { publishFailureReason } from "../src/features/conversation/publishFailure.ts";
import { readableKey } from "../shared/human-text.ts";
import { sessionPreview } from "../shared/session-preview.ts";

const wrap = (body: string) => `<harness>\n${body}\n</harness>`;

test("C1：首句不在「data.user」「v1.2」里的点断开；中文句号、后跟空白的英文句号照断", () => {
  assert.equal(firstSentence("应用代码里用到了 data.user、data.shared，但 kumi-app.json 的 permissions 没有申请：把它们加进去。重新构建后再发布"), "应用代码里用到了 data.user、data.shared，但 kumi-app.json 的 permissions 没有申请：把它们加进去。");
  assert.equal(firstSentence("版本 v1.2 已发布。下一步"), "版本 v1.2 已发布。");
  assert.equal(firstSentence("Done. Next step"), "Done.");
  assert.equal(firstSentence("ROAS 是 2.34！"), "ROAS 是 2.34！");
  assert.equal(firstSentence(wrap("[error] 发布前检查没过。请先修好。")), "发布前检查没过。");
});

test("C1：发布缺权限的说明先写权限显示名；发布失败说明是人话、不露标识", () => {
  const raw = "应用用到的权限还没申请：「保存你自己的数据」。把这些权限（data.user）加进 kumi-app.json 的 permissions、重新构建后再发布";
  assert.equal(firstSentence(raw), "应用用到的权限还没申请：「保存你自己的数据」。");
  assert.equal(publishFailureReason(wrap(`[error] ${raw}`)), "应用用到的权限还没申请");
});

test("I4：harness 解包——嵌套、没收尾、[warn]、命令输出在前取 [error]、MCP 内容块数组", () => {
  assert.equal(unwrapToolError(wrap("[error] 缺少路径参数「ad_account_id」")), "缺少路径参数「ad_account_id」");
  assert.equal(unwrapToolError("<harness>\n[error] 外层\n<harness>\n[error] 里层\n</harness>\n</harness>"), "外层\n里层");
  assert.equal(unwrapToolError("<harness>\n[error] 没收尾的诊断"), "没收尾的诊断");
  assert.equal(unwrapToolError(wrap("[warn] 只取到一部分")), "只取到一部分");
  assert.equal(unwrapToolError("npm ERR! code ENOENT\nsome output\n" + wrap("[error] 构建失败：找不到入口文件")), "构建失败：找不到入口文件");
  assert.equal(unwrapToolError(wrap("[error] 实时查询失败：Meta：调用「Meta」超时（30 秒）\n[next] [{\"kind\":\"retry\"}]")), "实时查询失败：Meta：调用「Meta」超时（30 秒）");
  assert.equal(unwrapToolError('[{"type":"text","text":"{\\"error\\":{\\"code\\":\\"INTERNAL\\",\\"message\\":\\"这个查询没能完成。\\"}}"}]'), "这个查询没能完成。");
});

test("I4：HTTP 失败在 harness 包装下也认得（之前从不生效）；HTML 正文不当说明", () => {
  assert.deepEqual(parseHttpFailure(wrap('[error] 「Google Sheets」返回了 HTTP 404：{"error":{"code":404,"message":"Requested entity was not found.","status":"NOT_FOUND"}}')), { status: 404, platformMessage: "Requested entity was not found." });
  assert.deepEqual(parseHttpFailure("「Google Analytics」返回了 HTTP 404：<!DOCTYPE html>\n<html lang=en>"), { status: 404, platformMessage: null });
  const s = stepSummary({ name: "读取表格", status: "error", result: wrap("[error] 「Google Sheets」返回了 HTTP 404：{}") });
  assert.equal(s, "读取表格：找不到这个对象（404）");
});

test("I4：pi-durable 英文原生报错人话化；英文 / JSON 原文不直接给人看", () => {
  assert.deepEqual(toolFailure('Tool call "write" was not executed because the assistant response hit the output token limit, so its arguments may be truncated. Re-issue the call.'), { kind: "truncated" });
  assert.deepEqual(toolFailure(wrap("[error] Tool open_app_project is not available")), { kind: "unavailable", tool: "open_app_project" });
  assert.deepEqual(toolFailure('Tool "mcp_ab12_cd34" is unavailable'), { kind: "unavailable", tool: "mcp_ab12_cd34" });
  assert.deepEqual(toolFailure("AgentHarness was closed while the operation was active"), { kind: "aborted" });
  assert.deepEqual(toolFailure(wrap("[error] Tool call blocked: 用户拒绝了本次工具调用")), { kind: "denied" });
  assert.deepEqual(toolFailure("TypeError: Cannot read properties of undefined (reading 'rows')"), { kind: "unknown" });
  assert.deepEqual(toolFailure('[{"type":"text","text":"Failed to execute Get-Business-Context: organization_id is required"}]'), { kind: "unknown" });
  const s = stepSummary({ name: "写文件", status: "error", result: 'Tool call "write" was not executed because the assistant response hit the output token limit' });
  assert.equal(s, "写文件失败：这一步写得太长被截断了，没有执行，Kumi 会重试");
  assert.equal(stepSummary({ name: "调用工具", status: "error", result: "TypeError: x is undefined" }), "调用工具失败：执行出错了（原始信息在详情里）");
  // Kumi 自己写的中文提示照原样取第一句
  assert.equal(stepSummary({ name: "计算", status: "error", result: "没有指标「单客成本」。可以用的指标：…" }), "计算失败：没有指标「单客成本」。");
  assert.deepEqual(toolFailureView({ kind: "denied" }), { key: "你拒绝了这一步" });
});

test("I3：供应商 / 运行错误映射（3008 备份原文 + 各类），原文进详情；Kumi 自己的中文提示不动", () => {
  const cases: [string, string][] = [
    ['400: {"message":"Reasoning is mandatory for this endpoint and cannot be disabled.","code":400,"metadata":{"provider_name":null}}', "模型服务不接受这次请求的设置：请工作空间管理员检查模型设置"],
    ['400: {"message":"DeepSeek is not a valid model ID","code":400}', "模型设置有误：模型服务不认这个模型，请工作空间管理员检查模型设置"],
    ['400 {"error":{"message":"claude-sonnet-5-5 does not support non-default temperature","type":"invalid_request_error"},"type":"error"}', "模型服务不接受这次请求的设置：请工作空间管理员检查模型设置"],
    ["AgentHarness was closed while the operation was active", "运行被中断了，可以重新发送"],
    ['401 {"error":{"message":"Incorrect API key provided"}}', "模型服务认证失败：请工作空间管理员检查模型设置里的密钥"],
    ['429 {"error":{"type":"rate_limit_error","message":"Number of requests per minute exceeded"}}', "模型服务请求太频繁，请稍后再试"],
    ['529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', "模型服务繁忙，请稍后再试"],
    ['400 {"error":{"message":"This model\'s maximum context length is 128000 tokens"}}', "对话内容超出了模型一次能读的长度：请新开一个会话继续，或少带一些附件后重试"],
    ['402 {"error":{"message":"Insufficient Balance"}}', "模型服务的账户额度不足：请工作空间管理员检查模型服务的账户"],
    ["500 Internal Server Error", "模型服务出错了，请稍后再试"],
    ["fetch failed", "连不上模型服务，请稍后再试"],
    ["Something exploded", "运行出错了，请稍后再试"],
  ];
  for (const [raw, want] of cases) {
    assert.equal(humanRunError(raw), want, raw);
    assert.equal(serverText(raw), want, raw);
    assert.equal(isRewrittenServerText(raw), true, raw);
  }
  for (const own of ["用户停止了运行", "已达到最大轮数", "服务升级，运行被中断；可以点「继续」接着完成", "运行未完成：model_error", "Agent 一直在重复同样的调用，已停止"]) {
    assert.equal(runErrorView(own), null, own);
    assert.equal(isRewrittenServerText(own), false, own);
  }
  assert.equal(humanRunError('429 {"error":"rate limit"}', "en"), "Too many requests to the model service. Try again later.");
});

test("M7 / I10：连接失败原因、键名可读兜底", () => {
  assert.equal(connectionFailureView("HTTP 401 Unauthorized: invalid_token").key, "凭据无效或已过期，请重新授权");
  assert.equal(connectionFailureView("connect ECONNREFUSED 10.0.0.1:443").key, "连不上这个服务，请检查地址或稍后重试");
  assert.equal(connectionFailureView("The operation was aborted due to timeout").key, "连接超时，请稍后重试");
  assert.equal(connectionFailureView("Streamable HTTP error: Error POSTing to endpoint: {\"jsonrpc\":\"2.0\"}").key, "服务没有正常响应，请检查服务设置或稍后重试");
  assert.equal(readableKey("cost_basis"), "Cost basis");
  assert.equal(readableKey("perMemberAvg"), "Per member avg");
  for (const keep of ["Meta", "2024-10", "按会员", "ROAS", "a"]) assert.equal(readableKey(keep), keep);
});

test("M6：会话列表预览去掉卡片动作等 JSON 块（新旧两种写法）、去行内 Markdown", () => {
  assert.equal(sessionPreview('点了「提交选择」；选了「B-3 · 带一点对话感」\n\n<card_action>\n{"stepId":"call_01","card":"版本 B"}\n</card_action>'), "点了「提交选择」；选了「B-3 · 带一点对话感」");
  assert.equal(sessionPreview('点了「用选中的版本」；选了「B」 <card_action> {"stepId":"call_01a11b9968d073b1bc414df5","card":"移动端'), "点了「用选中的版本」；选了「B」");
  assert.equal(sessionPreview("帮我看 **上周** 的 `ROAS`"), "帮我看 上周 的 ROAS");
  assert.equal(sessionPreview("x".repeat(300)).length, 200);
});

test("C1：括号里的英文句号不断句（真实：「第 1 条变更的格式不对（group：Invalid enum value. Expected …）」）", () => {
  assert.equal(firstSentence("第 1 条变更的格式不对（group：Invalid enum value. Expected 'metric' | 'identity', received '口径'）"), "第 1 条变更的格式不对（group：Invalid enum value. Expected 'metric' | 'identity', received '口径'）");
  assert.equal(firstSentence("找不到「a.b」。再试"), "找不到「a.b」。");
});
