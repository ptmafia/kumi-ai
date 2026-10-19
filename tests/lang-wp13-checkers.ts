// WP13（意图判断与常驻信息）的 E-repro 判法：tests/fixtures/lang-repro/wp13.json 的 check.kind → 判法，由 tests/lang-wp2-repro.test.ts 登记调用。
// 每个判法把审计例句原文当用户的话，只按结构判：意图判断的结论（check.intent，真实召回 / 精确率见 E-decide-intent 与 intent-gate.ts）、
// 平台的专名写法、常驻的接入状态。例句是什么语言不应影响结果；端到端的覆盖见 tests/lang-wp13-intent.test.ts。
import { connectFirstPlatform } from "../shared/connect-first.ts";
import { namedPlatforms, PLATFORM_NAMES } from "../shared/platform-names.ts";
import { intentKindsOf } from "../server/engine/intent-hints.ts";
import { buildIntentHint } from "../server/engine/build-modes.ts";
import { automationHintPlan } from "../shared/automation-intent.ts";
import { subtaskIntentHint } from "../shared/subtasks.ts";
import { copyIntent } from "../server/engine/workspace-assets.ts";
import { notAskingData } from "../server/engine/connect-first.ts";
import { compileTodayTool } from "../server/engine/today-answer.ts";

type C = Record<string, any>;
const keys = (text: string) => namedPlatforms(text).map((p) => p.key);
const allMissing = PLATFORM_NAMES;

export const WP13_CHECKERS: Record<string, (c: C) => string[] | Promise<string[]>> = {
  /** #18：先接后答看意图判断（问数 + 按专名点名了一个标准平台，或 connect_platform ≥ 0.85）；没有结论时不代答，普通词的 meta 不算点名 */
  wp13_connect: (c) => {
    const out: string[] = [];
    const input = String(c.input);
    const got = connectFirstPlatform(c.intent ?? null, input)?.platform ?? null;
    if (got !== (c.platform ?? null)) out.push(`意图 ${JSON.stringify(c.intent)} 下代答 ${String(got)}，期望 ${String(c.platform ?? null)}`);
    if (connectFirstPlatform(null, input)) out.push("没有意图判断也代答了");
    if (connectFirstPlatform({ value: "connect_platform:meta", p: 0.84 }, input)) out.push("p < 0.85 也代答了");
    if (c.named && JSON.stringify(keys(String(c.input))) !== JSON.stringify(c.named)) out.push(`点名的平台是 ${JSON.stringify(keys(String(c.input)))}，期望 ${JSON.stringify(c.named)}`);
    return out;
  },
  /** #44 #45 #129 #130：意图判断判出这一类就给第一步的强提示；没有结论（关着、拿不准）时不给（例句不在中英日快路里） */
  wp13_hint: (c) => {
    const out: string[] = [];
    const input = String(c.input);
    const k = intentKindsOf(input, c.intent, { missing: allMissing });
    const off = intentKindsOf(input, null, { missing: allMissing });
    if (c.build) {
      const h = buildIntentHint(input, { role: "owner", kind: k.build });
      if (!h?.includes(`kind: "${c.build}"`)) out.push(`搭建提示是 ${String(h)}`);
      if (off.build) out.push(`没有意图判断时也判成 ${off.build}`);
    }
    if (c.automation) {
      const plan = automationHintPlan(input, { kind: k.automation, explicitBuild: k.build, hasRuleTools: true });
      const tool = c.automation === "condition" ? "create_rule" : "create_automation";
      if (!plan.automation?.includes(tool)) out.push(`自动化提示是 ${String(plan.automation)}`);
      if (automationHintPlan(input, { kind: off.automation, explicitBuild: off.build, hasRuleTools: true }).automation) out.push("没有意图判断时也给了自动化提示");
    }
    if (c.subtask) {
      if (!k.subtask || !subtaskIntentHint(k.subtask).includes("run_subtasks")) out.push("没有子任务提示");
      if (off.subtask) out.push("没有意图判断时也给了子任务提示");
    }
    if (c.wish) {
      const h = buildIntentHint(input, { role: "owner", kind: k.build, wish: k.wish });
      if (!h?.includes("ask_user") || !h.includes(`"x-kumi-recommended":true`)) out.push(`愿望的提问是 ${String(h)}`);
      if (buildIntentHint(input, { role: "owner", kind: off.build, wish: off.wish })) out.push("没有意图判断时也出了提问");
    }
    return out;
  },
  /** #46 #108：只认平台的专名写法（任何语言的音译也算）；同时是普通词的 meta / x / line 不算 */
  wp13_named: (c) => {
    const got = keys(String(c.input));
    const out = JSON.stringify(got) === JSON.stringify(c.named) ? [] : [`点名的平台是 ${JSON.stringify(got)}，期望 ${JSON.stringify(c.named)}`];
    // 意图判断判成在问数 / 拿不准时照给那一行；判成问定义、写文案时不给
    if (notAskingData({ value: "ask_data", p: 0.95 }) || notAskingData(null)) out.push("问数 / 拿不准时不给缺平台的那一行");
    if (!notAskingData({ value: "ask_definition", p: 0.95 })) out.push("问定义也给缺平台的那一行");
    return out;
  },
  /** #53：写文案按意图判断的 copywriting 认（任何语言），中英日说法只是快路 */
  wp13_copy: (c) => {
    const out: string[] = [];
    const k = intentKindsOf(String(c.input), c.intent);
    if (!copyIntent(String(c.input), c.intent?.value === "copywriting")) out.push("意图判断判出写文案也没认");
    if (copyIntent(String(c.input)) !== !!c.fast) out.push(`快路期望 ${String(!!c.fast)}`);
    if (k.build || k.automation) out.push("写文案被当成搭建 / 自动化");
    return out;
  },
  /** #89：today_brief 一直提供（不看这句话怎么问） */
  wp13_today_tool: async (c) => {
    const tc = { effectiveCfg: { system: "kumi" }, ctx: { workspaceId: "ws", userId: "u", role: "editor" }, labels: new Map(), approvalPolicy: new Map(), userText: String(c.input) };
    const kit = { check: async () => {}, markReadOnly: () => {}, markIdempotent: () => {}, textResult: (v: unknown) => ({ content: [{ type: "text", text: JSON.stringify(v) }], details: {} }) };
    const t = await compileTodayTool(tc as never, kit as never);
    const out = t?.name === "today_brief" ? [] : ["没有 today_brief"];
    if (c.intent && !intentKindsOf(String(c.input), c.intent).today) out.push("意图判断判出今天也没提示先看 today_brief");
    return out;
  },
};
