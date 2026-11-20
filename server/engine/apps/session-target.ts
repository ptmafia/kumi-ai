// 应用搭建的「这个对话的目标」（2026-10-14 晚复测 P0）：应用会话里说「图谱是空白的，修一下」，会话自己的应用从没建成（目标没有 id），
// Kumi 按名字去资产库搜到用户另一个应用「Ontology Atlas」，没问就 open_app_project、在沙箱里装依赖 / 构建 / 预览了 5 分钟。
//
// 规则：open_app_project 打开的应用只能是
//   1. 这个对话关联的应用：会话搭建目标的 id、这个对话发布过的应用（应用数据 / 发布历史里记的 sessionId）、「制作中」登记的应用；或
//   2. 这一轮用户明确点名的应用：这次运行的用户消息（含运行中的插话）里写了它的名字 / 地址标识 / id，或用户在这次运行的提问卡上选了它。
// 都不是时不打开，退回说明：先用 ask_user 问用户是不是要改它（带候选），用户选了再打开。
import { inflateRows } from "../../blobs/payload.ts";
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Actions, AppBuilds, Events } from "../../db/entities.ts";
import type { Resource } from "../../../shared/types.ts";
import type { AppAssetData } from "../cloudflare-publish";
import type { ToolContext } from "../tools";
import { readSessionBuild } from "../build-modes.ts";
import { rootRunOf } from "../run-tree.ts";

const norm = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

/** 这段话有没有点到这个应用：名字（≥2 字）、地址标识、manifest 名或 id 出现在里面 */
export function mentionsApp(text: string, app: Pick<Resource<AppAssetData>, "id" | "name" | "data">): boolean {
  const t = norm(text);
  if (!t) return false;
  const keys = [app.id, app.name, app.data?.nameKey ?? "", app.data?.manifest?.name ?? ""].map((k) => norm(String(k ?? ""))).filter((k) => k.length >= 2);
  return keys.some((k) => t.includes(k));
}

/** 这个对话关联的应用 id：搭建目标、这个对话发布过的、「制作中」登记的 */
export async function sessionAppIds(tc: Pick<ToolContext, "ctx" | "sessionId" | "build">): Promise<Set<string>> {
  const ids = new Set<string>();
  const b = tc.build ?? (await readSessionBuild(tc.ctx.workspaceId, tc.sessionId).catch(() => null));
  if (b?.kind === "app" && b.target?.id) ids.add(b.target.id);
  const row = await repo(AppBuilds).findOne({ where: { sessionId: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { sessionId: true, appId: true } });
  if (row?.appId) ids.add(row.appId);
  return ids;
}

/** 这个应用是不是这个对话做的（发布记录里的会话） */
const builtHere = (app: Resource<AppAssetData>, sessionId: string): boolean =>
  app.data?.sessionId === sessionId || (app.data?.history ?? []).some((h) => h.sessionId === sessionId);

/** 这次运行里用户说的话：运行开始的那条（tc.userText）+ 运行中的插话（steered 事件） */
export async function userTextsOfRun(tc: Pick<ToolContext, "ctx" | "runId" | "userText">): Promise<string[]> {
  const runs = [...new Set([tc.runId, rootRunOf(tc.runId)])];
  const rows = await inflateRows(tc.ctx.workspaceId, await repo(Events).find({ where: { workspaceId: tc.ctx.workspaceId, runId: In(runs), type: "steered" }, select: { id: true, data: true } }), "data");
  const texts = tc.userText ? [tc.userText] : [];
  for (const r of rows) {
    try {
      const d = JSON.parse(String(r.data));
      if (typeof d?.input === "string") texts.push(d.input);
    } catch {
      /* 坏数据跳过 */
    }
  }
  return texts;
}

/** 用户在这次运行的提问卡上选了这个应用：回答的值、或选中选项的标题里有它 */
async function answeredForApp(tc: Pick<ToolContext, "ctx" | "runId">, app: Resource<AppAssetData>): Promise<boolean> {
  return answeredMatching(tc, (s) => mentionsApp(s, app));
}

/** 用户在这次运行的提问卡上的回答（值、或选中选项的标题）有一个满足 hit（应用、Agent 的「用户选了它」共用） */
export async function answeredMatching(tc: Pick<ToolContext, "ctx" | "runId">, hit: (text: string) => boolean): Promise<boolean> {
  const runs = [...new Set([tc.runId, rootRunOf(tc.runId)])];
  const rows = await repo(Actions).find({ where: { workspaceId: tc.ctx.workspaceId, runId: In(runs), kind: "question", status: "answered" }, select: { id: true, args: true, answer: true } });
  for (const r of rows) {
    let values: Record<string, unknown> = {};
    let form: { properties?: Record<string, { oneOf?: { const?: unknown; title?: string }[]; items?: { oneOf?: { const?: unknown; title?: string }[] } }> } = {};
    try {
      values = JSON.parse(r.answer || "{}") ?? {};
      form = (JSON.parse(r.args || "{}") as { form?: typeof form }).form ?? {};
    } catch {
      continue;
    }
    for (const [key, v] of Object.entries(values)) {
      const chosen = (Array.isArray(v) ? v : [v]).filter((x) => typeof x === "string" || typeof x === "number").map(String);
      const prop = form.properties?.[key];
      const options = prop?.oneOf ?? prop?.items?.oneOf ?? [];
      for (const c of chosen) {
        // 自由填写的回答、或选项的值本身写了应用名 / id
        if (hit(c)) return true;
        const title = options.find((o) => String(o.const) === c)?.title;
        if (title && hit(title)) return true;
      }
    }
  }
  return false;
}

export type AppTargetVerdict = { ok: true; why: "session" | "named" | "answered" } | { ok: false; note: string };

/** open_app_project 能不能打开这个应用（见文件头的规则） */
export async function checkAppTarget(tc: Pick<ToolContext, "ctx" | "sessionId" | "runId" | "userText" | "build">, app: Resource<AppAssetData>): Promise<AppTargetVerdict> {
  if ((await sessionAppIds(tc)).has(app.id) || builtHere(app, tc.sessionId)) return { ok: true, why: "session" };
  if ((await userTextsOfRun(tc)).some((t) => mentionsApp(t, app))) return { ok: true, why: "named" };
  if (await answeredForApp(tc, app)) return { ok: true, why: "answered" };
  // i18n-ignore：给模型看的说明（工具结果）
  return {
    ok: false,
    note:
      `没有打开「${app.name}」：它不是这个对话在做的应用，用户这一轮也没有点名要改它。` +
      `不要按名字猜着去改别的应用——先用 ask_user 问一次（单选），例如「是要改「${app.name}」吗？」，选项写「改「${app.name}」」和「不是，在这个对话里接着做」（有别的候选也列上），` +
      `用户选了「${app.name}」后再调用 open_app_project；用户没选它就不要打开、不要构建或修改它。`,
  };
}

/** 这个对话的应用还没建成（搭建目标只有名字、没有 id）而 open_app_project 按这个名字找不到时，给模型的说明 */
export function unbuiltTargetNote(name: string): string {
  // i18n-ignore：给模型看的说明（工具结果）
  return (
    `这个对话的应用「${name}」还没有发布过，没有源码可以恢复。不要去资产库按名字找别的应用来改。` +
    `用户说的问题如果对应另一个已有的应用，先用 ask_user 问用户是不是要改那个应用（带候选），选了再打开；否则就在这个对话里接着做这个应用（沙箱里的项目目录还在就直接改，不在了就从模板重新做）。`
  );
}
