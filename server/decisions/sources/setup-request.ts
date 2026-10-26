/**
 * 「等你处理」· 成员请你开通（setup_request 通知，只给所有者）：系统集成要先登记凭据、应用发布没开、导入含个人信息要所有者同意。
 * 开通本身要在对应的页面里填（凭据、授权、同意书），所以主按钮是「去开通」（导航）；「不开」把这条请求标成已读、不再列出。
 * 同一个人对同一件事只列一条（通知本身已去重）。
 */
import { In, IsNull } from "typeorm";
import { msg } from "../../../shared/i18n/index.ts";
import { dt, type DecisionItem, type DecisionRoute } from "../../../shared/decisions.ts";
import { repo } from "../../db/data-source.ts";
import { Notifications, Users } from "../../db/entities.ts";
import { fail } from "../../store.ts";
import { registerDecisionSource } from "../registry.ts";
import { json } from "./common.ts";

type Data = { topic?: string; name?: string; assetKind?: string; type?: string };

function whatOf(d: Data, assetId: string | null): { what: string; route: DecisionRoute; kind: "integration" | "apps" | "consent" } | null {
  if (d.topic === "apps") return { what: "apps", route: { name: "settings", tab: "publish" }, kind: "apps" };
  if (d.topic === "ontology_consent" && assetId) return { what: d.type || d.name || "", route: { name: "ontology", ontologyId: assetId, tab: "pending" }, kind: "consent" };
  if (d.assetKind === "integration" && assetId) return { what: d.name || "", route: { name: "connections", integrationId: assetId }, kind: "integration" };
  return null;
}

registerDecisionSource({
  kind: "setup_request",
  async list(ctx) {
    if (ctx.role !== "owner") return [];
    const rows = await repo(Notifications).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, kind: "setup_request", readAt: IsNull() }, order: { createdAt: "ASC" }, take: 50 });
    if (!rows.length) return [];
    const who = new Map((await repo(Users).find({ where: { id: In([...new Set(rows.map((r) => r.actorId))]) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const out: DecisionItem[] = [];
    for (const r of rows) {
      const w = whatOf(json<Data>(r.data, {}), r.assetId ?? null);
      if (!w) continue;
      const name = who.get(r.actorId) ?? "";
      const title =
        w.kind === "apps" ? dt(msg("decisions::{who}想发布应用，要你先开通应用发布"), { who: name }) : w.kind === "consent" ? dt(msg("decisions::{who}要导入「{what}」，里面有个人信息，要你同意"), { who: name, what: w.what }) : dt(msg("decisions::{who}想用「{what}」，要你先开通"), { who: name, what: w.what });
      const reason =
        w.kind === "consent"
          ? dt(msg("decisions::个人信息只有所有者能同意保存；同意后{who}的导入接着做"), { who: name })
          : w.kind === "apps"
            ? dt(msg("decisions::{who}在等你打开应用发布才能发布；这个开关只有所有者能改"), { who: name })
            : dt(msg("decisions::{who}在等「{what}」才能接着做；凭据和授权只有所有者能填"), { who: name, what: w.what });
      out.push({
        id: `setup_request:${r.id}`,
        kind: "setup_request",
        urgency: "blocking",
        title,
        blocker: dt(msg("decisions::{who}卡在要所有者开通"), { who: name }),
        since: Number(r.createdAt),
        score: 70,
        recommendation: { text: dt(msg("decisions::去开通")), reason, actionId: "open" },
        actions: [
          { id: "open", label: dt(msg("decisions::去开通")), undo: "none", open: w.route },
          { id: "dismiss", label: dt(msg("decisions::不开")), undo: "none" },
        ],
      });
    }
    return out;
  },
  // 成员这边：自己请所有者开通、还在等的（只给进展，不是要他拍板的事）
  async waiting(ctx) {
    if (ctx.role === "owner") return [];
    const rows = await repo(Notifications).find({ where: { workspaceId: ctx.workspaceId, actorId: ctx.userId, kind: "setup_request", readAt: IsNull() }, order: { createdAt: "ASC" }, take: 50 });
    const owners = new Map((rows.length ? await repo(Users).find({ where: { id: In([...new Set(rows.map((r) => r.userId))]) }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name]));
    const seen = new Set<string>();
    const out: { text: ReturnType<typeof dt>; since: number }[] = [];
    for (const r of rows) {
      const d = json<Data>(r.data, {});
      const key = `${r.assetId ?? ""}:${d.topic ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const w = whatOf(d, r.assetId ?? null);
      if (!w) continue;
      const owner = owners.get(r.userId) ?? "";
      out.push({ text: w.kind === "apps" ? dt(msg("decisions::你请{owner}打开应用发布 · 在等他"), { owner }) : dt(msg("decisions::你请{owner}开通「{what}」· 在等他"), { owner, what: w.what }), since: Number(r.createdAt) });
    }
    return out;
  },
  async decide(ctx, { item }) {
    const id = item.id.slice("setup_request:".length);
    const r = await repo(Notifications).update({ id, workspaceId: ctx.workspaceId, userId: ctx.userId, readAt: IsNull() }, { readAt: Date.now() });
    if (!r.affected) fail(409, "这件事已经处理过了，或者已经不需要你定了");
    return { done: dt(msg("decisions::不开了，这条请求不再列出")), revert: { label: dt(msg("decisions::撤回")), data: { id } } };
  },
  async revert(ctx, { data }) {
    await repo(Notifications).update({ id: String((data as { id?: string })?.id ?? ""), workspaceId: ctx.workspaceId, userId: ctx.userId }, { readAt: null });
    return { done: dt(msg("decisions::这条请求回到清单里了")) };
  },
});
