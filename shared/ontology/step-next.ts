/**
 * 本体工具结果里的「下一步」（计划 M1-13；修 M1-12 遗留：会话步骤的「去填写」以前靠匹配服务端的中文句子判断）。
 * - 成功的结果是 JSON：顶层 next 数组、sourceErrors[].next 里放结构化的下一步；
 * - 失败的结果只有一段文字（框架把异常的 message 当结果）：在文字末尾另起一行「[next] [...]」放同样的 JSON。
 * 界面只认 kind 和它的字段，不看句子。前后端共用、纯函数。
 */

/**
 * 与 server/ontology/live.ts 的 LiveNext 同一个形状。
 * - build_integration：还没有这个平台的集成 → 打开接入数据（Kumi）新建（actions = 要建的标准读动作，预填用）；
 * - add_actions：集成已经有了，只是少了（或写得不对）标准读动作 → 打开接入数据（Kumi）给这个集成补上，不另建（M2-2）。
 * - write：要补的是标准写动作（本体的集成动作，P1 N3）；预填按写动作的约定写。actionTitle：被拦下的本体动作的显示名
 *   （会话里回答下面「X 现在只能读，还不能<动作>」，fix/pause-readonly）。
 * - build_mcp：走 MCP 的平台（Ptengine）还没接 → 打开接入 MCP（Kumi）接平台官方的 MCP 服务（OAuth 授权一次）。
 * - connect / fix_integration 的 integrationId 是 MCP 连接（mcp_ 开头）时去 MCP 连接页（授权、连接测试刷新工具）。
 * - skill_env：技能声明的环境变量还没填（run_skill_script，feat/skill-env）→ 回答下面「这个技能需要 X」+ 填写（src/features/conversation/SkillEnvBar.tsx）。
 */
export type StepNext =
  | { kind: "build_integration"; integration: string; platform?: string; actions?: string[]; write?: boolean }
  | { kind: "add_actions"; integrationId: string; integration: string; name?: string; platform?: string; actions: string[]; write?: boolean; actionTitle?: string }
  | { kind: "build_mcp"; integration: string; platform: string }
  | { kind: "connect"; integrationId: string; connectUrl: string }
  | { kind: "fix_integration"; integrationId: string; integration: string; action: string }
  | { kind: "settings"; setting: string }
  | { kind: "skill_env"; skillId: string; skill: string; title?: string; missing: string[] }
  | { kind: "retry" };

export const NEXT_MARK = "[next] ";

const str = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 200;
const strList = (v: unknown) => Array.isArray(v) && v.length <= 40 && v.every(str);

/** 是不是一个认得的下一步（字段齐全） */
export function isStepNext(v: unknown): v is StepNext {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  switch (o.kind) {
    case "build_integration":
      return str(o.integration) && (o.actions === undefined || strList(o.actions));
    case "add_actions":
      return str(o.integrationId) && str(o.integration) && strList(o.actions) && (o.actions as string[]).length > 0;
    case "build_mcp":
      return str(o.integration) && str(o.platform);
    case "connect":
      return str(o.integrationId) && typeof o.connectUrl === "string";
    case "fix_integration":
      return str(o.integrationId) && str(o.integration) && typeof o.action === "string";
    case "settings":
      return str(o.setting);
    case "skill_env":
      return str(o.skillId) && str(o.skill) && (o.title === undefined || str(o.title)) && strList(o.missing) && (o.missing as string[]).length > 0;
    case "retry":
      return true;
    default:
      return false;
  }
}

const keyOf = (n: StepNext) => JSON.stringify(n);

/** 去重、去掉不认得的 */
export function uniqueNexts(list: unknown[]): StepNext[] {
  const seen = new Set<string>();
  const out: StepNext[] = [];
  for (const n of list) {
    if (!isStepNext(n)) continue;
    const k = keyOf(n);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(n);
  }
  return out;
}

/** 失败结果末尾的那一行（没有下一步时是空串） */
export function nextTrailer(list: unknown[]): string {
  const n = uniqueNexts(list);
  return n.length ? `\n${NEXT_MARK}${JSON.stringify(n)}` : "";
}

/** 从结果里收集全部下一步：JSON 里任意位置的 next（对象或数组），以及文字里「[next] [...]」那一行 */
export function nextsInResult(result: unknown): StepNext[] {
  const found: unknown[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v.slice(0, 200)) walk(x, depth + 1);
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (k === "next") found.push(...(Array.isArray(x) ? x : [x]));
      else walk(x, depth + 1);
    }
  };
  if (typeof result === "string") {
    for (const line of result.split("\n")) {
      const i = line.indexOf(NEXT_MARK);
      if (i < 0) continue;
      try {
        const v = JSON.parse(line.slice(i + NEXT_MARK.length));
        found.push(...(Array.isArray(v) ? v : [v]));
      } catch {
        /* 不是 JSON：跳过 */
      }
    }
    const body = result.replace(/^\[step:[^\]]+\]\s*/, "").trim();
    if (body.startsWith("{")) {
      try {
        walk(JSON.parse(body), 0);
      } catch {
        /* 不是 JSON */
      }
    }
  } else walk(result, 0);
  return uniqueNexts(found);
}
