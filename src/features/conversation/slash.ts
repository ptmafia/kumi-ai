/**
 * 输入框里的斜杠命令（spec §4 Phase 3；docs/superpowers/specs/2026-10-08-composer-design.md §1）：
 * `/模板名 参数…` 调用 Agent 的提示词模板，`/技能名 补充要求` 显式调用技能——已绑定的技能，或者我看得到、
 * 但没有绑定在这个 Agent 上的技能（只这一条消息临时使用，不改 Agent 配置）。纯函数，不依赖 React（tests/slash.test.ts）。
 * 参数按 shell 风格切分（支持双引号 / 单引号包住含空格的参数），与 harness 的 parseCommandArgs 同一约定。
 */
import type { AgentConfig, PromptTemplateConfig, Resource } from "../../../shared/types";
import { builtinCommandDescription, isBuiltinSkill, skillDescription } from "@/features/connections/skills/builtin";
import { compareNames, searchItems } from "../../../shared/match.ts";
import { locale } from "@/lib/i18n";

/**
 * group：template 模板 · bound 已绑定在 Agent 上的技能（含按开关提供的内置技能）· other 我看得到、没绑定的技能（本次临时使用）。
 * template：模板的配置（参数表单用）
 */
export type SlashCommand = { kind: "template" | "skill"; group: "template" | "bound" | "other"; name: string; description: string; template?: PromptTemplateConfig };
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

/** 按关键词过滤命令（共用匹配函数 shared/match.ts：名称 > 描述；完全相同 > 前缀 > 词首 > 包含）；没有关键词时原样返回 */
export function filterCommands(query: string, commands: SlashCommand[]): SlashCommand[] {
  return searchItems(commands, query, (c) => ({ name: c.name, description: c.description }));
}

/**
 * 光标前的「/查询词」：/ 在开头或空白后，后面到光标为止没有空白和斜杠（最多 40 字）。返回 / 的位置与查询词；不是时 null。
 * 路径（a/b、/usr/bin）不算：第二个斜杠之后不再唤起选择。
 */
export function slashAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const m = /(^|\s)\/([^\s/]{0,40})$/.exec(before);
  if (!m) return null;
  return { start: before.length - m[2].length - 1, query: m[2] };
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

/**
 * Agent 当前可用的命令：模板（来自配置）→ 已绑定的技能（已删除的自然不出现）与按开关提供的内置技能 → 其他我看得到的技能
 * （resources 是 bootstrap 里当前用户能查看的技能；内置技能的资源不在其中，它们只按开关提供）。
 * builtin：服务端按 Agent 配置算出的可用内置技能（会话详情的 builtinSkills），不在 skillIds 里
 */
export function commandsFor(agent: Resource<AgentConfig> | undefined, resources: Resource[], builtin: { name: string; description: string }[] = []): SlashCommand[] {
  if (!agent) return [];
  const templates = (agent.data.promptTemplates ?? []).map((tpl) => ({ kind: "template" as const, group: "template" as const, name: tpl.name, description: tpl.description ?? "", template: tpl }));
  const bound = new Set(agent.data.skillIds ?? []);
  const skills = (agent.data.skillIds ?? [])
    .map((id) => resources.find((r) => r.kind === "skill" && r.id === id))
    .filter((r): r is Resource => !!r)
    .map((r) => ({ kind: "skill" as const, group: "bound" as const, name: r.name, description: skillDescription(r) }));
  // 内置技能的说明按界面语言（走查 K-21）；命令名仍是标识，输入时要用它
  const extra = builtin
    .filter((b) => !skills.some((s) => s.name === b.name))
    .map((b) => ({ kind: "skill" as const, group: "bound" as const, name: b.name, description: builtinCommandDescription(b.name, b.description) }));
  const taken = new Set([...skills, ...extra].map((s) => s.name));
  const lang = locale();
  const others = resources
    .filter((r) => r.kind === "skill" && !bound.has(r.id) && !taken.has(r.name) && !isBuiltinSkill(r))
    .sort((a, b) => compareNames(a.name, b.name, lang))
    .map((r) => ({ kind: "skill" as const, group: "other" as const, name: r.name, description: skillDescription(r) }));
  return [...templates, ...skills, ...extra, ...others];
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
