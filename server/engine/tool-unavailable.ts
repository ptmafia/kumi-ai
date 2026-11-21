// 调到这次请求里没有的工具（pi-durable 回 `<harness>\n[error] Tool x is not available\n</harness>`）：给模型换成能照着做的人话。
//
// 3008 走查（2026-10-14，tests/build-tool-unavailable.test.ts 文件头）：运行中有人点了「结束搭建」，搭建工具被撤掉，模型接着调
// save_benchmark_questions，只拿到一句英文的「not available」，于是说「搭建工具都还没开放」。pi-durable 在工具任务 / 工具轮开始时
// 直接写这条结果（不经过 beforeTool / afterTool），所以在每次请求前（kumi-run 的 beforeRequest）把它换成说明——只改这次请求，
// durable 记录不变；说明只看工具名与会话现在的搭建标记，同一条结果每次换出来的一样（前缀稳定、不打掉缓存）。
import { buildKindsOfTool } from "../../shared/build-tools.ts";
import { OFFICIAL_MODULES, moduleOf, type ModuleId } from "../../shared/modules/registry.ts";
import type { SessionBuild, SessionBuildKind } from "../../shared/types.ts";

const UNAVAILABLE = /^\s*<harness>\s*\[error\] Tool (\S+) is not available\s*<\/harness>\s*$/;

/** 工具结果文本是不是「这个工具不可用」；是的话返回工具名 */
export function unavailableToolOf(text: string): string | null {
  return UNAVAILABLE.exec(text)?.[1] ?? null;
}

// i18n-ignore：给模型看的说明（中文；回复语言由 language-reminder 提醒）
const KIND_TITLE: Record<SessionBuildKind, string> = { ontology: "本体", integration: "接入数据", app: "应用", mcp: "接入 MCP", skill: "创建技能", agent: "新建 Agent", ...(Object.fromEntries(OFFICIAL_MODULES.map((m) => [m.buildKind, m.toolLabel])) as Record<ModuleId, string>) };

/** 给模型的说明：这是哪种搭建的工具、现在为什么用不了、该怎么做 */
// i18n-ignore：给模型看的说明
export function unavailableToolText(name: string, build: SessionBuild | null | undefined, runStartedAt?: number, modules?: Partial<Record<ModuleId, boolean>> | null): string {
  // Kumi 自带模块里工作空间关掉的不算（不引模型去进关掉的搭建）
  const kinds = buildKindsOfTool(name).filter((k) => {
    const mod = moduleOf(k);
    return !mod || modules?.[mod] !== false;
  });
  if (!kinds.length)
    return `工具 ${name} 这次对话里没有（没有装上，或者已经撤掉了），这次调用没有执行。不要编造它的结果，也不要再调它；用现在能用的工具接着做，做不到就如实告诉用户缺什么。`;
  // 这个会话的同一种搭建已经结束（用户点了「结束搭建」、调过 end_build，或发布收尾）
  if (build && !build.active && kinds.includes(build.kind)) {
    const title = KIND_TITLE[build.kind];
    // 用户就在这次运行中途点了「结束搭建」：尊重刚做的决定，不自己重新进入
    if (build.endedBy === "user" && (build.endedAt ?? 0) >= (runStartedAt ?? Infinity))
      return `${name} 是${title}搭建的工具。用户刚在这次对话中途点了「结束搭建」，搭建工具已撤掉，这次调用没有执行。不要再调搭建工具，也不要自己重新进入搭建；用一两句话告诉用户已经做到哪一步、还差什么，用户想接着搭时说一声或在输入框「+」里选就行。`;
    // 之前已经结束（发布收尾、上一轮结束）：用户这一轮要改 / 修 / 调整它，或在说它的问题，就直接重新进入接着改，不用用户再说一遍
    const again = `start_build（kind: "${build.kind}"${build.target?.id ? `, id: "${build.target.id}"` : ""}）`;
    const app = build.kind === "app" ? "已发布的应用进入后先用 open_app_project 恢复源码，在原基础上改好再发布新版本。" : "";
    return `${name} 是${title}搭建的工具。这个对话的${title}搭建${build.outcome === "published" ? "已经发布并结束" : "之前已经结束"}，搭建工具已撤掉，这次调用没有执行。用户这一轮要修改、修复、调整它（包括在描述它的问题让你处理）时，现在就调用 ${again} 重新进入，进入后接着改，不要请用户再说一遍；${app}用户只是在问问题、不需要改时照常回答。`;
  }
  // Kumi 自带模块共用的工具（module_* 属于每个开着的模块的搭建）：列出来，按用户要做的东西选，不替模型挑第一个。
  // 别的跨搭建工具（save_integration 也在本体搭建里有）第一个就是它本来属于的那种，照旧
  if (kinds.length > 1 && kinds.every((k) => moduleOf(k)) && !(build?.active && kinds.includes(build.kind))) {
    const list = kinds.map((k) => `${k} = ${KIND_TITLE[k]}`).join(" / ");
    return `${name} 是搭建里的工具，只在进入对应的搭建后能用；这个对话现在不在这类搭建里，这次调用没有执行。要用它先调用 start_build 进入对应搭建（kind：${list}，按用户要做的东西选），进入后就能调；用户没有要搭建时不要调它。`;
  }
  const kind = build?.active && kinds.includes(build.kind) ? build.kind : kinds[0];
  const title = KIND_TITLE[kind];
  return `${name} 是${title}搭建的工具，只在${title}搭建里能用；这个对话现在不在${title}搭建里，这次调用没有执行。要用它先调用 start_build（kind: "${kind}"）进入${title}搭建，进入后就能调；用户没有要搭建时不要调它。`;
}

type Block = { type?: string; text?: string };
type Msg = { role: string; content?: unknown; toolName?: string };

/** 请求里所有「工具不可用」的结果换成说明；没有可换的原样返回同一个数组 */
export function explainUnavailableTools<M extends Msg>(messages: readonly M[], build: SessionBuild | null | undefined, runStartedAt?: number, modules?: Partial<Record<ModuleId, boolean>> | null): readonly M[] {
  let out: M[] | null = null;
  messages.forEach((m, i) => {
    if (m.role !== "toolResult" || !Array.isArray(m.content)) return;
    const blocks = m.content as Block[];
    let changed = false;
    const next = blocks.map((b) => {
      const name = b?.type === "text" && typeof b.text === "string" ? unavailableToolOf(b.text) : null;
      if (!name) return b;
      changed = true;
      return { ...b, text: unavailableToolText(name, build, runStartedAt, modules) };
    });
    if (!changed) return;
    out ??= [...messages];
    out[i] = { ...m, content: next };
  });
  return out ?? messages;
}
