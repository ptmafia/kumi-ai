/**
 * 输入框里的斜杠命令（spec §4 Phase 3）：`/模板名 参数…` 调用 Agent 的提示词模板，`/技能名 补充要求`
 * 显式调用已绑定的技能。纯函数，不依赖 React（tests/slash.test.ts）。
 * 参数按 shell 风格切分（支持双引号 / 单引号包住含空格的参数），与 harness 的 parseCommandArgs 同一约定。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import { builtinCommandDescription, skillDescription } from "@/features/connections/skills/builtin";

export type SlashCommand = { kind: "template" | "skill"; name: string; description: string };
export type ParsedSlash = { name: string; rest: string; args: string[] };

const SLASH = /^\/(\S+)(?:\s+([\s\S]*))?$/;

export function parseSlash(draft: string): ParsedSlash | null {
  const m = SLASH.exec(draft);
  if (!m) return null;
  const rest = (m[2] ?? "").trim();
  return { name: m[1], rest, args: splitArgs(rest) };
}

/** shell 风格切参：空白分隔，双引号 / 单引号内的空白保留。 */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
      continue;
    }
    cur += ch;
    has = true;
  }
  if (has || cur) out.push(cur);
  return out;
}

/** 草稿以 `/` 开头时，按名字前缀匹配命令；已经输入完整名字（后面带空格）时只剩精确项。 */
export function matchCommands(draft: string, commands: SlashCommand[]): SlashCommand[] {
  if (!draft.startsWith("/")) return [];
  if (draft === "/") return commands;
  const p = parseSlash(draft);
  if (!p) return [];
  const typed = p.name.toLowerCase();
  const exact = commands.filter((c) => c.name.toLowerCase() === typed);
  // 名字后面有空白 = 命令已选定（从菜单选中会填成「/名字 」）：菜单收起，输入框把命令显示成标签
  if (/\s/.test(draft)) return [];
  // 精确项排最前（评审 M1）：默认高亮第 0 项，/foo 不能选中 foobar
  const prefix = commands.filter((c) => c.name.toLowerCase().startsWith(typed) && c.name.toLowerCase() !== typed);
  return [...exact, ...prefix];
}

/** 草稿是否长得像一条命令：`/名字`（小写字母数字 - _），后面是空白或结尾。`/usr/bin`、`//x` 都不算，
 * 照普通消息发（评审 I7）。 */
export function looksLikeCommand(draft: string): boolean {
  return /^\/[a-z0-9][a-z0-9_-]*(?:\s|$)/i.test(draft);
}

/** 草稿是「/名字 补充」且名字精确命中某个命令：拆成命令与补充文本（输入框把命令显示成标签）。还在输入名字时返回 null。 */
export function selectedCommand(draft: string, commands: SlashCommand[]): { command: SlashCommand; rest: string } | null {
  const m = /^\/(\S+)\s([\s\S]*)$/.exec(draft);
  if (!m) return null;
  const command = commands.find((c) => c.name.toLowerCase() === m[1].toLowerCase());
  return command ? { command, rest: m[2] } : null;
}

/** Agent 当前可用的命令：模板来自配置，技能来自已绑定的技能资源（已删除的技能自然不出现）。
 * builtin：服务端按 Agent 配置算出的可用内置技能（会话详情的 builtinSkills），不在 skillIds 里 */
export function commandsFor(agent: Resource<AgentConfig> | undefined, resources: Resource[], builtin: { name: string; description: string }[] = []): SlashCommand[] {
  if (!agent) return [];
  const templates = (agent.data.promptTemplates ?? []).map((t) => ({ kind: "template" as const, name: t.name, description: t.description ?? "" }));
  const skills = (agent.data.skillIds ?? [])
    .map((id) => resources.find((r) => r.kind === "skill" && r.id === id))
    .filter((r): r is Resource => !!r)
    .map((r) => ({ kind: "skill" as const, name: r.name, description: skillDescription(r) }));
  // 内置技能的说明按界面语言（走查 K-21）；命令名仍是标识，输入时要用它
  const extra = builtin.filter((b) => !skills.some((s) => s.name === b.name)).map((b) => ({ kind: "skill" as const, name: b.name, description: builtinCommandDescription(b.name, b.description) }));
  return [...templates, ...skills, ...extra];
}

/** 草稿精确命中一条命令时，转成运行请求体；否则 null（按普通消息发送）。 */
export function commandRequest(draft: string, commands: SlashCommand[]): { template: string; args: string[] } | { skill: string; input?: string } | null {
  const p = parseSlash(draft);
  if (!p) return null;
  const hit = commands.find((c) => c.name.toLowerCase() === p.name.toLowerCase());
  if (!hit) return null;
  if (hit.kind === "template") return { template: hit.name, args: p.args };
  return { skill: hit.name, ...(p.rest ? { input: p.rest } : {}) };
}
