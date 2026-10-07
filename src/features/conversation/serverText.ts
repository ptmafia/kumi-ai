/**
 * 服务端写进事件 / runs.error 的固定提示（运行错误、run_notice、中断说明）：落库的是简体中文原文，
 * 显示时按当前语言翻译。只认得下面列出的固定句子与句式；其余文本（模型 / 工具的原始报错）原样显示。
 * 句子与 server/studio（wiring.ts、recovery.ts、tools.ts、concurrency.ts、instance.ts、generation.ts、approval.ts）里的文案一一对应。
 */
import { locale, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";

/** 整句固定的文案 */
const EXACT = new Set<string>([
  msg("运行已停止"),
  msg("服务在上次运行期间退出；外部动作不会自动重试，请核实执行记录。"),
  msg("用户停止了运行"),
  msg("已达到运行时间上限"),
  msg("已达到最大轮数"),
  msg("运行已终止"),
  msg("服务升级，运行被中断；可以点「继续」接着完成"),
  msg("本实例与数据库失联期间，运行所有权已被其他实例回收；已停止以免重复执行"),
  msg("审批超时未处理"),
  msg("该审批已经处理或过期"),
  msg("审批决策未能保存，本次工具调用已拒绝"),
  msg("工作空间没有配置执行服务"),
  msg("演示运行失败"),
]);

/** 带变量的句式：正则的命名分组就是占位符；句式之间可能直接首尾相连（recovery.ts 把几句拼成一段） */
const PATTERNS: [RegExp, string][] = [
  // i18n-ignore：匹配服务端 run_notice 的固定前缀
  [/服务升级期间，排队的消息没有发出，请重新发送：\n(?<messages>[\s\S]*)$/, msg("服务升级期间，排队的消息没有发出，请重新发送：\n{messages}")],
  // i18n-ignore：匹配服务端 run_notice 的固定前缀
  [/沙箱不可用，本次运行的 bash \/ read \/ write \/ edit 工具无法执行：(?<error>[\s\S]*)$/, msg("沙箱不可用，本次运行的 bash / read / write / edit 工具无法执行：{error}")],
  // i18n-ignore：匹配服务端 run_notice 的固定句式
  [/MCP 服务器「(?<name>[^」]*)」连接失败，本次运行无法使用它的工具：(?<reason>[\s\S]*)$/, msg("MCP 服务器「{name}」连接失败，本次运行无法使用它的工具：{reason}")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句式
  [/服务在上次运行执行工具(?<tools>.*?)期间退出，这些调用的结果未知，系统不会自动重试；请先核实它们是否已经生效。/, msg("服务在上次运行执行工具{tools}期间退出，这些调用的结果未知，系统不会自动重试；请先核实它们是否已经生效。")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句式
  [/另有等待审批的(?<names>.*?)尚未执行，审批已失效。/, msg("另有等待审批的{names}尚未执行，审批已失效。")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句式
  [/服务在上次运行等待审批的(?<names>.*?)时退出；尚未执行，审批已失效。/, msg("服务在上次运行等待审批的{names}时退出；尚未执行，审批已失效。")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句子
  [/服务在上次运行期间退出；运行已中止，外部动作不会自动重试，请核实执行记录。/, msg("服务在上次运行期间退出；运行已中止，外部动作不会自动重试，请核实执行记录。")],
  // i18n-ignore：匹配服务端中断收尾说明（recovery.ts）的固定句式
  [/运行中止时还有 (?<n>\d+) 条插话消息没有送达，如仍需要请重新发送。/, msg("运行中止时还有 {n} 条插话消息没有送达，如仍需要请重新发送。")],
];

/** 把服务端产出的固定提示翻译成当前语言；认不出的文本原样返回 */
export function serverText(text: string): string {
  if (!text || locale() === "zh") return text;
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
