/**
 * 服务端写进事件 / runs.error 的固定提示（运行错误、run_notice、中断说明）：落库的是简体中文原文，
 * 显示时按当前语言翻译。只认得下面列出的固定句子与句式；其余文本（模型 / 工具的原始报错）原样显示。
 * 句子与 server/engine（wiring.ts、recovery.ts、tools.ts、concurrency.ts、instance.ts、generation.ts、approval.ts）里的文案一一对应。
 */
import { locale, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { runErrorView } from "../../../shared/run-error.ts";
import { LOOP_STOP_REASON, NOTICE_ASK, NOTICE_FINAL_CREDITS, NOTICE_FINAL_LOOP, NOTICE_FINAL_TIME, NOTICE_FINAL_TURNS, NOTICE_REMIND, NOTICE_REMIND_FAIL, NOTICE_SWALLOWED, NOTICE_TOOL, NOTICE_REWRITE } from "../../../shared/run-guard.ts";

/**
 * 运行保护的提示（服务端落库的是写「Agent」的固定原文）：显示时主语换成这次的回答者（Kumi，或子 Agent 的名字），
 * 写用户关心的结果（UX 审查 #7）。zh 也走这张表。
 */
const WHO: Record<string, string> = {
  [LOOP_STOP_REASON]: msg("{name} 一直在重复同样的操作，已停下"),
  [NOTICE_FINAL_LOOP]: msg("{name} 在重复同样的操作，已请它用现有结果回答"),
  [NOTICE_FINAL_TURNS]: msg("步骤数到了上限，{name} 先用现有结果给出总结"),
  [NOTICE_FINAL_TIME]: msg("运行时间到了上限，{name} 先用现有结果给出总结"),
  [NOTICE_FINAL_CREDITS]: msg("积分已用完，{name} 先用现有结果给出总结"),
  [NOTICE_REMIND]: msg("提醒 {name} 收尾：在重复同样的调用"),
  [NOTICE_REMIND_FAIL]: msg("提醒 {name} 换个做法：反复遇到同一个错误"),
  [NOTICE_ASK]: msg("提醒 {name} 提问：说要先问清信息，但没有发出问题"),
  [NOTICE_TOOL]: msg("提醒 {name} 调用工具：说要出卡片或调用工具，但没有调用"),
  [NOTICE_SWALLOWED]: msg("请 {name} 重发工具调用：上一次的调用没有送达"),
  [NOTICE_REWRITE]: msg("请 {name} 核对后重写回答：数字、卡片或说法有对不上的地方"),
};

/** 纯内部机制的提示（平台提醒 Kumi 提问、收尾、换做法、重发）：只记进运行详情（展开的步骤列表），不进转录正文 */
const INTERNAL = new Set<string>([NOTICE_REMIND, NOTICE_REMIND_FAIL, NOTICE_ASK, NOTICE_TOOL, NOTICE_SWALLOWED, NOTICE_REWRITE]);

/** 子 Agent 转发来的提示：「子 Agent 名 · 原文」 */
const forwarded = (text: string): { agent: string; notice: string } | null => {
  const i = text.lastIndexOf(" · ");
  return i > 0 && WHO[text.slice(i + 3)] ? { agent: text.slice(0, i), notice: text.slice(i + 3) } : null;
};

export const isInternalNotice = (text: string): boolean => INTERNAL.has(text) || INTERNAL.has(forwarded(text)?.notice ?? "");

/** 整句固定的文案 */
const EXACT = new Set<string>([
  msg("运行已停止"),
  msg("服务在上次运行期间退出；外部动作不会自动重试，请核实执行记录。"),
  msg("用户停止了运行"),
  msg("已达到运行时间上限"),
  msg("已达到最大轮数"),
  msg("运行已终止"),
  msg("服务升级，运行被中断；可以点「继续」接着完成"),
  msg("服务切换时这次运行被中断，为免重复执行已停止。"),
  msg("审批超时未处理"),
  msg("这条审批已经处理或已过期"),
  msg("审批决策未能保存，本次工具调用已拒绝"),
  msg("工作空间没有配置执行服务"),
  // MCP 连接失败的原因（shared/tool-error.ts connectionFailureView，作为 run_notice 的 {reason}）
  msg("凭据无效或已过期，请重新授权"),
  msg("找不到这个服务地址，请检查地址"),
  msg("连接超时，请稍后重试"),
  msg("连不上这个服务，请检查地址或稍后重试"),
  msg("服务出错了，请稍后重试"),
  msg("服务没有正常响应，请检查服务设置或稍后重试"),
  // 执行环境打不开（server/engine/wiring.ts，稳定性反馈 I11：原始报错只写日志）
  msg("执行环境暂时打不开，这次运行用不了文件和命令工具，可以稍后再试。"),
  msg("演示运行失败"),
  // 运行保护（server/engine/loop-guard.ts、shared/run-guard.ts）
  msg("Agent 一直在重复同样的调用，已停止"),
  msg("已提醒收尾：Agent 在重复同样的调用"),
  msg("已提醒换个做法：Agent 反复遇到同一个错误"),
  msg("已要求收尾：Agent 仍在重复调用，最后一轮不再提供工具"),
  msg("已达到最大轮数，最后一轮请 Agent 写出总结"),
  msg("已达到运行时间上限，最后一轮请 Agent 写出总结"),
  msg("已提醒提问：Agent 说要先问清信息，但没有发出问题"),
  msg("已提醒调用工具：Agent 说要出卡片或调用工具，但这一轮没有调用"),
  msg("已请 Agent 重发工具调用：模型生成的调用没有送达，服务商只返回了文字"),
  // 计费：积分用完进收尾轮（shared/run-guard.ts 的 NOTICE_FINAL_CREDITS）
  msg("积分已用完，这一轮请 Agent 先写出总结"),
  // 计费：积分用完、收尾轮也没写出总结（或评估运行）时的停止原因（shared/run-guard.ts 的 CREDITS_STOP_REASON）
  msg("积分已用完，运行已停止"),
  // 恢复批 V1（server/engine/recovery.ts）：重启 / 接管后接着跑的提示、开始处理前就退出的运行
  msg("服务重启后，这次运行已自动接着进行。"),
  msg("原来处理这次运行的服务实例失联，已由当前实例接着运行。"),
  msg("服务在这条消息开始处理之前退出，消息没有发出，请重新发送。"),
  // 运行排队（server/engine/run-queue.ts）：排队的消息没能开始
  msg("排队的请求已丢失，请重新发送"),
  msg("发起人已不在这个工作空间，排队的消息没有发出"),
  msg("会话已经不在了，排队的消息没有发出"),
]);

/** 带变量的句式：正则的命名分组就是占位符；句式之间可能直接首尾相连（recovery.ts 把几句拼成一段） */
const PATTERNS: [RegExp, string][] = [
  // i18n-ignore：匹配服务端 run_notice 的固定前缀
  [/服务升级期间，排队的消息没有发出，请重新发送：\n(?<messages>[\s\S]*)$/, msg("服务升级期间，排队的消息没有发出，请重新发送：\n{messages}")],
  // i18n-ignore：匹配服务端 run_notice 的固定前缀
  [/沙箱暂时不可用，这次运行用不了文件和命令工具：(?<error>[\s\S]*)$/, msg("执行环境暂时不可用，这次运行用不了文件和命令工具：{error}")],
  // i18n-ignore：匹配服务端 run_notice 的固定句式
  [/MCP 服务(?:器)?「(?<name>[^」]*)」连接失败，本次运行无法使用它的工具：(?<reason>[\s\S]*)$/, msg("MCP 服务「{name}」连接失败，本次运行无法使用它的工具：{reason}")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句式
  [/服务在上次运行执行工具(?<tools>.*?)期间退出，这些调用的结果未知，系统不会自动重试；请先核实它们是否已经生效。/, msg("服务在上次运行执行工具{tools}期间退出，这些调用的结果未知，系统不会自动重试；请先核实它们是否已经生效。")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句式
  [/另有等待审批的(?<names>.*?)尚未执行，审批已失效。/, msg("另有等待审批的{names}尚未执行，审批已失效。")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句式
  [/服务在上次运行等待审批的(?<names>.*?)时退出；尚未执行，审批已失效。/, msg("服务在上次运行等待审批的{names}时退出；尚未执行，审批已失效。")],
  // i18n-ignore：匹配恢复时被打断的工具调用说明（recovery.ts recordResumedInterruptions）的固定句式
  [/服务在执行(?<tools>.*?)时退出，结果未知，系统不会自动重试；如再次以同样的参数调用其中有副作用的工具，会先请你确认。/, msg("服务在执行{tools}时退出，结果未知，系统不会自动重试；如再次以同样的参数调用其中有副作用的工具，会先请你确认。")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句子
  [/服务在上次运行期间退出；运行已中止，外部动作不会自动重试，请核实执行记录。/, msg("服务在上次运行期间退出；运行已中止，外部动作不会自动重试，请核实执行记录。")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句式
  [/运行中止时还有 (?<n>\d+) 条插话消息没有送达，如仍需要请重新发送。/, msg("运行中止时还有 {n} 条插话消息没有送达，如仍需要请重新发送。")],
  // i18n-ignore：匹配子 Agent 的运行保护提示（转到顶层运行时前缀子 Agent 名，server/engine/loop-guard.ts）
  [/^(?<agent>[^\n]+?) · (?<notice>已提醒收尾：Agent 在重复同样的调用|已提醒换个做法：Agent 反复遇到同一个错误|已要求收尾：Agent 仍在重复调用，最后一轮不再提供工具|已达到最大轮数，最后一轮请 Agent 写出总结|已达到运行时间上限，最后一轮请 Agent 写出总结|已提醒提问：Agent 说要先问清信息，但没有发出问题|已提醒调用工具：Agent 说要出卡片或调用工具，但这一轮没有调用|已请 Agent 重发工具调用：模型生成的调用没有送达，服务商只返回了文字|积分已用完，这一轮请 Agent 先写出总结)$/, msg("{agent} · {notice}")],
];

/** 这段服务端文字显示时被换成了人话（原文该放进「详情」） */
export const isRewrittenServerText = (text: string): boolean => !!text && !WHO[text] && !forwarded(text) && !!runErrorView(text);

/** 把服务端产出的固定提示翻译成当前语言；认不出的文本原样返回。who：这次的回答者名（运行保护的提示用它作主语，默认 Kumi） */
export function serverText(text: string, who?: string): string {
  if (!text) return text;
  if (WHO[text]) return t(WHO[text], { name: who || "Kumi" });
  const fw = forwarded(text);
  if (fw) return t(WHO[fw.notice], { name: fw.agent });
  // 模型服务商 / 运行时的原文（「400: {…}」「AgentHarness was closed…」）：换成人话，原文在「详情」（shared/run-error.ts，稳定性反馈 I3）
  const run = runErrorView(text);
  if (run) return t(run.key, run.params);
  if (locale() === "zh") return text;
  if (EXACT.has(text)) return t(text);
  // 英文句子之间要空格；中文 / 日文直接相连
  const sep = locale() === "en" ? " " : "";
  let out = text;
  let hit = false;
  for (const [re, key] of PATTERNS) {
    out = out.replace(re, (...args) => {
      hit = true;
      const groups = (args.at(-1) ?? {}) as Record<string, string>;
      const params: Record<string, string> = {};
      for (const [k, v] of Object.entries(groups)) params[k] = EXACT.has(v) ? t(v) : v;
      return t(key, params) + sep;
    });
  }
  return hit ? out.trim() : text;
}
