// 资产接口（docs/superpowers/specs/2026-10-07-asset-model-design.md §4）：资产库的列表、目录、分享、回收站，
// 以及把会话消息存成资产、查看数据表的行、分享选人用的成员列表。权限全部在资产层（repo.ts）检查。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetGrants, AssetMessages, Assets, Memberships, Sessions, Users, Workspaces } from "../db/entities.ts";
import { hiddenAgentIdsOf, isKumiConfig } from "../../shared/assistant.ts";
import { NEW_SESSION_NAMES } from "../../shared/i18n/index.ts";
import { audit, fail, parse, requireEdit, requireRun, transaction, type Context } from "../store";
import { lockTree } from "./paths";
import { ASSET_KINDS, stripInlineMarkdown, type AssetKind } from "./codecs";
import { transferAsset } from "./ownership";
import { createLink, exposureOf, listLinks, revokeLink, type Exposure } from "./links";
import { permissionsOf } from "./acl";
import { LIST_SORTS, type ListSort } from "./query";
import { listNotifications, markRead, notify, unreadCount } from "./notifications";
import { assertNotPlatformManaged, createAsset, getAsset, listAssets, pageAssets, patchAsset, purgeAsset, restoreAsset, shareAsset, sharingOf, trashAsset, TRASH_DAYS, type AssetMeta, previewMove } from "./repo";

/** Agent 上不能被删掉的引用列表（子 Agent 不在其中） */
const BLOCKING_REF_LISTS = ["skillIds", "toolIds", "mcpIds", "integrationIds"] as const;

/**
 * 被 Agent 引用（模型连接、技能、工具、MCP、系统集成）的资产不能删；子 Agent 可以删，引用它的 Agent 下次保存时自动去掉绑定。
 * 提示里只写调用者看得到的 Agent 名字，其余只给数量（资产终审 M10：不泄露看不到的 Agent）。
 */
export async function assertUnreferenced(ctx: Context, id: string): Promise<void> {
  const agents = await listAssets({ ...ctx, trusted: true }, { kinds: ["agent"], withData: true });
  // Kumi 不算引用（稳定性反馈 I8）：它的模型按「Kumi 助手」设置现算，行上的 providerId 不作数；删掉它在用的连接后
  // 设置里的选择由 onPurge("provider")（server/assets/hooks.ts）清掉，Kumi 改用工作空间默认（删除确认框里写明改用哪条）
  const refs = agents.filter(
    (a) => a.id !== id && !isKumiConfig(a.data) && (a.data?.providerId === id || BLOCKING_REF_LISTS.some((key) => Array.isArray(a.data?.[key]) && a.data[key].includes(id))),
  );
  if (!refs.length) return;
  const perms = await permissionsOf(ctx, refs);
  const seen = refs.filter((a) => (perms.get(a.id) ?? "none") !== "none").map((a) => a.name);
  const hidden = refs.length - seen.length;
  if (!seen.length) fail(409, "有 {n} 个你无权查看的 Agent 正在使用它，请联系它们的所有者解除绑定", { n: hidden });
  if (hidden) fail(409, "请先在 {names} 中解除绑定（另有 {n} 个你无权查看的 Agent 也在使用它）", { names: seen.join("、"), n: hidden });
  fail(409, "请先在 {names} 中解除绑定", { names: seen.join("、") });
}

/** 消息的默认名字：第一行非空文字，去掉 Markdown 记号（标题、强调、代码、链接、列表符号），截到 60 字 */
export function plainTitle(markdown: string): string {
  const line = markdown.split("\n").map((l) => l.trim()).find((l) => l && !/^(```|---|\|)/.test(l)) ?? "";
  return Array.from(stripInlineMarkdown(line)).slice(0, 60).join("");
}

/** 日期 YYYY/MM/DD（服务器本地时区） */
export function ymd(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 存消息的默认名字：「会话标题（YYYY/MM/DD）」（日文评审 #3：不用正文前 60 字）；标题里没有中日文字时用半角括号（只看排版，不判断语言）。
 * 会话还没有名字（仍是「新会话」）时退回正文第一行。
 */
export function messageAssetName(sessionName: string, content: string, at: number): string {
  const title = (sessionName || "").trim();
  if (!title || NEW_SESSION_NAMES.includes(title)) return plainTitle(content);
  const date = ymd(at);
  return Array.from(title).slice(0, 180).join("") + (/[\u3040-\u30ff\u3400-\u9fff]/.test(title) ? `（${date}）` : ` (${date})`);
}

/** 「清空回收站」的范围：调用者自己的、在 before（打开确认框时）之前进回收站的。别人放进回收站的内容
 * （工作空间所有者能管理的同事内容）不在其中——同事还指望 30 天内恢复。 */
async function ownTrash(ctx: Context, before: number) {
  return (await listAssets(ctx, { scope: "trash" })).filter((a) => a.ownerId === ctx.userId && Number(a.deletedAt) <= before);
}

export async function trashCount(ctx: Context, before: number): Promise<number> {
  return (await ownTrash(ctx, before)).length;
}

/**
 * 清空回收站：只删自己的、确认时已经在回收站里的；只删「顶层」条目（上级目录不在这批里的），目录由 purgeAsset 连同内容一起删；
 * 单个失败（并发已被删、清理钩子报错……）跳过、计数，不影响其余。purged = 实际消失的条目数（含目录里的内容）。
 */
export async function emptyTrash(ctx: Context, before: number): Promise<{ purged: number; skipped: number }> {
  if (ctx.apiKeyId) fail(403, "API Key 不能清空回收站");
  const all = await ownTrash(ctx, before);
  const ids = new Set(all.map((a) => a.id));
  const roots = all.filter((a) => !a.parentId || !ids.has(a.parentId));
  let skipped = 0;
  for (const a of roots) {
    try {
      await purgeAsset(ctx, a.id);
    } catch (e) {
      skipped++;
      console.warn("[assets] 清空回收站时跳过", a.id, (e as Error).message);
    }
  }
  let left = 0;
  const list = [...ids];
  for (let i = 0; i < list.length; i += 500) left += await repo(Assets).count({ where: { workspaceId: ctx.workspaceId, id: In(list.slice(i, i + 500)) } });
  return { purged: list.length - left, skipped };
}

type Helpers = { send: (res: ServerResponse, body: unknown, status?: number) => void; json: (req: IncomingMessage, max: number) => Promise<unknown> };

/** 回收站里可以恢复的类型；其余类型删除即彻底删除（有引用或外部副作用：发布的应用、Agent 的会话……） */
export const TRASHABLE = new Set<AssetKind>(["folder", "page", "file", "message", "conversation", "ontology", "form", "landing_page", "lp_component", "plan", "design_spec", "ptengine_profile", "domain", "ab_test", "onsite_message"]);

async function ownerNames(ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Map();
  const rows = await repo(Users).find({ where: { id: In(uniq) }, select: { id: true, name: true } });
  return new Map(rows.map((u) => [u.id, u.name]));
}

const DAY = 86_400_000;

/** 每个资产单独分享给了几位成员（K-09：列表「分享」列写「分享给 2 位成员」而不是「私有」）；不含资产所有者自己 */
async function grantCounts(list: { id: string; ownerId: string }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const owner = new Map(list.map((a) => [a.id, a.ownerId]));
  const ids = [...owner.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await repo(AssetGrants).find({ where: { assetId: In(ids.slice(i, i + 500)) }, select: { assetId: true, userId: true } });
    for (const g of rows) if (g.userId !== owner.get(g.assetId)) out.set(g.assetId, (out.get(g.assetId) ?? 0) + 1);
  }
  return out;
}

function item(a: AssetMeta & { permission: string }, names: Map<string, string>, exposure: Map<string, Exposure>, grants: Map<string, number>) {
  return {
    id: a.id,
    kind: a.kind,
    wireKind: a.wireKind,
    name: a.name,
    description: a.description,
    ownerId: a.ownerId,
    ownerName: names.get(a.ownerId) ?? "",
    visibility: a.visibility,
    parentId: a.parentId,
    summary: a.summary,
    size: Number(a.size) || 0,
    permission: a.permission,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    deletedAt: a.deletedAt ?? null,
    // 回收站里的条目：哪天被保留期清理彻底删除
    purgeAt: a.deletedAt ? Number(a.deletedAt) + TRASH_DAYS * DAY : null,
    exposure: exposure.get(a.id) ?? (a.visibility === "private" ? "private" : "members"),
    grants: grants.get(a.id) ?? 0,
  };
}

/** 一批资产 → 对外形状：所有者名字与链接暴露程度各一次批量查询 */
export async function present(ctx: Context, list: (AssetMeta & { permission: string })[]) {
  const [names, exposure, grants] = await Promise.all([ownerNames(list.map((a) => a.ownerId)), exposureOf(ctx.workspaceId, list), grantCounts(list)]);
  return list.map((a) => item(a, names, exposure, grants));
}
const presentOne = async (ctx: Context, a: AssetMeta & { permission: string }) => (await present(ctx, [a]))[0];

/** 面包屑：从根目录到这个资产所在的目录（看不到的上级目录不显示名字） */
async function ancestors(ctx: Context, parentId: string | null) {
  const out: { id: string; name: string }[] = [];
  let cur = parentId;
  for (let depth = 0; cur && depth < 64; depth++) {
    try {
      const f = await getAsset(ctx, cur, { withData: false });
      out.unshift({ id: f.id, name: f.name });
      cur = f.parentId;
    } catch {
      break;
    }
  }
  return out;
}

const visibilitySchema = z.enum(["private", "view", "edit"]);

export async function handleAssetsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  // GET /workspace/people：本空间成员（分享选人用，所有成员可读）
  if (parts[0] === "workspace" && parts[1] === "people" && method === "GET") {
    // 给分享选人用的：只对登录用户开放（API Key 不需要、也不该拿到成员邮箱）
    if (ctx.apiKeyId) fail(403, "这个接口只对登录用户开放");
    const rows = await repo(Memberships).createQueryBuilder("m").innerJoin("users", "u", "m.userId = u.id").select(["u.id AS id", "u.name AS name", "u.email AS email", "m.role AS role"]).where("m.workspaceId = :ws", { ws: ctx.workspaceId }).getRawMany();
    h.send(res, rows);
    return true;
  }
  // 站内通知（§9.5）
  if (parts[0] === "notifications") {
    if (method === "GET" && parts.length === 1) {
      h.send(res, await listNotifications(ctx, { cursor: url.searchParams.get("cursor"), limit: Number(url.searchParams.get("limit")) || 30 }));
      return true;
    }
    if (method === "GET" && parts[1] === "unread-count" && parts.length === 2) {
      h.send(res, { count: await unreadCount(ctx) });
      return true;
    }
    if (method === "POST" && parts[1] === "read" && parts.length === 2) {
      const b = parse(z.object({ ids: z.array(z.string().min(1)).max(500).optional() }), await h.json(req, 50000));
      h.send(res, { updated: await markRead(ctx, b.ids) });
      return true;
    }
    return false;
  }
  if (parts[0] !== "assets") return false;

  // GET /assets?parentId=&kind=&q=&scope=&cursor=&limit=：一页（目录在前），nextCursor 为 null 表示没有更多
  if (method === "GET" && parts.length === 1) {
    const kinds = (url.searchParams.get("kind") || "").split(",").filter((k) => (ASSET_KINDS as readonly string[]).includes(k)) as AssetKind[];
    const scope = (["all", "mine", "shared", "trash"].includes(url.searchParams.get("scope") || "") ? url.searchParams.get("scope") : "all") as "all" | "mine" | "shared" | "trash";
    const parentParam = url.searchParams.get("parentId");
    // 搜索、「我的 / 共享给我 / 回收站」、flat=1 时不按目录过滤（看全部）；否则 parentId 缺省 = 根目录。kind 两种情况下都可以叠加
    const q = (url.searchParams.get("q") || "").slice(0, 200);
    // ids=a,b,c：只看这几项里当前用户看得到的（会话里的引用标签据此显示「已删除或无权查看」），最多 200 个
    const ids = (url.searchParams.get("ids") || "").split(",").filter((x) => /^[A-Za-z0-9_-]{1,64}$/.test(x)).slice(0, 200);
    const flat = !!q.trim() || scope !== "all" || url.searchParams.get("flat") === "1" || ids.length > 0;
    const sortParam = url.searchParams.get("sort") || "updated";
    if (!(LIST_SORTS as readonly string[]).includes(sortParam)) fail(400, "排序方式无效");
    // 资产库不列 Kumi 系统 Agent、工具（在技能里管）与内置技能（附录 A-1 / A-24）；按 id 查引用时照常返回
    // 浏览目录：目录不存在、在回收站里、不是目录或看不到时说清楚（不是一个空列表，稳定性 M20）；看不到与不存在同样 404，不暴露存在与否
    if (!flat && parentParam) {
      await getAsset(ctx, parentParam, { kinds: ["folder"], withData: false }).catch((e) => {
        if ((e as { status?: number }).status === 404) fail(404, "找不到这个目录", undefined, { code: "folder_not_found" });
        throw e;
      });
    }
    const hideSystem = ids.length ? undefined : { agentIds: hiddenAgentIdsOf((await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } }))?.settings) };
    const page = await pageAssets(ctx, {
      ...(ids.length ? { ids } : {}),
      ...(hideSystem ? { hideSystem } : {}),
      // 「所有类型」默认不列自动入库的图片（页面外链、Figma、AI 生成、迁移；设计 2026-11-19 §10-2），在「图片」视图里看；回收站照常列。
      // 资产库界面的「所有类型」是把各类型连起来传的（kind=page,file,…），它显式带 hideAuto=1（src/features/assets/library.ts listPath）
      ...((!kinds.length || url.searchParams.get("hideAuto") === "1") && !ids.length && scope !== "trash" ? { hideAutoImages: true } : {}),
      sort: sortParam as ListSort,
      ...(kinds.length ? { kinds } : {}),
      ...(flat ? {} : { parentId: parentParam || null }),
      scope,
      q: q || undefined,
      // 新建应用「选素材」：只要我能编辑的、能发布成应用的（HTML 页面、zip 项目包），规模化审查 S-48
      ...(url.searchParams.get("need") === "edit" ? { need: "edit" as const } : {}),
      ...(url.searchParams.get("publishable") === "1" ? { publishable: true } : {}),
      cursor: url.searchParams.get("cursor"),
      limit: Number(url.searchParams.get("limit")) || 50,
    });
    // 面包屑只在第一页给（翻页时不变）
    const first = !url.searchParams.get("cursor");
    h.send(res, { items: await present(ctx, page.items), ancestors: flat || !first ? [] : await ancestors(ctx, parentParam || null), nextCursor: page.nextCursor, ...(page.total !== undefined ? { total: page.total } : {}) });
    return true;
  }

  // GET /assets/folder-options?q=：能编辑的目录，带路径（移动对话框选目标）
  if (method === "GET" && parts[1] === "folder-options" && parts.length === 2) {
    const { folderOptions } = await import("./folder-options");
    h.send(res, await folderOptions(ctx, (url.searchParams.get("q") || "").slice(0, 200)));
    return true;
  }

  // POST /assets/folders {name, parentId?}
  if (method === "POST" && parts[1] === "folders" && parts.length === 2) {
    requireRun(ctx);
    const b = parse(z.object({ name: z.string().trim().min(1).max(200), parentId: z.string().nullable().optional() }), await h.json(req, 5000));
    const f = await createAsset(ctx, "folder", b.name, {}, { parentId: b.parentId ?? null });
    await audit(ctx, "asset.folder.create", f.id, { name: b.name });
    h.send(res, await presentOne(ctx, f), 201);
    return true;
  }

  // POST /assets/messages {sessionId, entryId}：把会话里的一条消息存成资产
  if (method === "POST" && parts[1] === "messages" && parts.length === 2) {
    requireRun(ctx);
    const b = parse(z.object({ sessionId: z.string().min(1), entryId: z.string().min(1), name: z.string().trim().max(200).optional(), parentId: z.string().nullable().optional() }), await h.json(req, 5000));
    const { ownSession } = await import("../store");
    const s = await ownSession(ctx, b.sessionId);
    const { readSessionDetail } = await import("../engine/session-read");
    const detail = await readSessionDetail(ctx, s);
    const m = detail.messages.find((x) => x.id === b.entryId);
    if (!m) fail(404, "找不到这条消息");
    // 交互卡片（show_card 的结果条目）：正文存卡片的文字版，卡片本身存进 card，资产详情用同一套卡片组件渲染
    const { cardDetailsOf } = await import("../engine/cards/actions");
    const card = cardDetailsOf(m);
    const { cardToMarkdown } = await import("../../shared/cards/text.ts");
    // 正文按界面同一口径重建（稳定性反馈 C4）：只取这条消息里属于最终回答的文字（取数前的过程话不存），过「给人看的文字」
    // 去掉调用标记 / 思考 / 步骤标记，再按工作空间的密钥脱敏（存进资产库后可能被公开分享）
    const { finalAnswerByMessage } = await import("../../shared/final-answer.ts");
    const { humanText } = await import("../../shared/human-text.ts");
    const { workspaceRedactor } = await import("../redact");
    const hide = await workspaceRedactor(ctx.workspaceId);
    const answer = card ? "" : finalAnswerByMessage(detail.messages as never).get(m!.id) || String(m!.content || "");
    const content = String(hide(card ? cardToMarkdown(card.card) : humanText(answer).trim()));
    if (!content) fail(400, "这条消息没有文字内容");
    const name = b.name || (card ? card.card.title : messageAssetName(s.name, content, Date.now())) || "保存的消息";
    // 来源 Agent 是实际回答这条的那个（会话里 @ 点名时不是主 Agent）：按这条消息所属运行的 runs.agentId
    const answeredBy = (detail.runs as { id: string; agentId?: string | null }[]).find((r) => r.id === m!.runId)?.agentId || s.agentId;
    // 同一条消息只存一份（产品稳定性审查 M5：重复点「存到资产库」、并发两次都不再生成重复）：这个人存过、还不在回收站的那份直接返回。
    // 查重与新建在同一事务、同一把工作空间锁下（sqlite 的事务本身串行）
    const out = await transaction(async () => {
      await lockTree(ctx.workspaceId);
      const existing = await repo(Assets)
        .createQueryBuilder("a")
        .innerJoin("asset_messages", "m", "m.id = a.locatorId")
        .where("a.workspaceId = :ws AND a.kind = 'message' AND a.deletedAt IS NULL AND a.ownerId = :me", { ws: ctx.workspaceId, me: ctx.userId })
        .andWhere("m.sessionId = :sid AND m.entryId = :eid", { sid: s.id, eid: b.entryId })
        .orderBy("a.createdAt", "ASC")
        .getOne();
      if (existing) return { a: await getAsset(ctx, existing.id), fresh: false };
      return { a: await createAsset(ctx, "message", name, { content, sessionId: s.id, entryId: b.entryId, agentId: answeredBy, ...(card ? { card: { card: card.card, verification: card.verification } } : {}) }, { parentId: b.parentId ?? null }), fresh: true };
    });
    if (out.fresh) await audit(ctx, "asset.message.save", out.a.id, { sessionId: s.id });
    h.send(res, await presentOne(ctx, out.a), out.fresh ? 201 : 200);
    return true;
  }

  // GET /assets/messages?sessionId=：这个会话里哪些消息已经存进资产库（调用者看得到的），[{entryId, assetId}]
  if (method === "GET" && parts[1] === "messages" && parts.length === 2) {
    const sessionId = url.searchParams.get("sessionId") || "";
    if (!sessionId) fail(400, "缺少会话信息，刷新页面后再试");
    const rows = await repo(Assets)
      .createQueryBuilder("a")
      .innerJoin("asset_messages", "m", "m.id = a.locatorId")
      .where("a.workspaceId = :ws AND a.kind = 'message' AND a.deletedAt IS NULL AND m.sessionId = :sid", { ws: ctx.workspaceId, sid: sessionId })
      .getMany();
    const perms = await permissionsOf(ctx, rows);
    const seen = rows.filter((a) => (perms.get(a.id) ?? "none") !== "none" && a.locatorId);
    const details = seen.length ? await repo(AssetMessages).find({ where: { id: In(seen.map((a) => a.locatorId!)) }, select: { id: true, entryId: true } }) : [];
    const entryOf = new Map(details.map((d) => [d.id, d.entryId]));
    h.send(res, seen.map((a) => ({ entryId: entryOf.get(a.locatorId!) ?? "", assetId: a.id })).filter((x) => x.entryId));
    return true;
  }

  // GET /assets/trash/count?before= 与 DELETE /assets/trash?before=：清空回收站——只删自己的、确认时已经在回收站里的（逐个走 purgeAsset，失败的跳过并计数）
  if (method === "GET" && parts[1] === "trash" && parts[2] === "count" && parts.length === 3) {
    h.send(res, { count: await trashCount(ctx, Number(url.searchParams.get("before")) || Date.now()) });
    return true;
  }
  if (method === "DELETE" && parts[1] === "trash" && parts.length === 2) {
    const r = await emptyTrash(ctx, Number(url.searchParams.get("before")) || Date.now());
    await audit(ctx, "asset.trash.empty", "", r);
    h.send(res, r);
    return true;
  }

  const id = parts[1];
  if (!id) return false;

  // GET /assets/:id/rows：数据表的行
  if (method === "GET" && parts[2] === "rows" && parts.length === 3) {
    const a = await getAsset(ctx, id, { kinds: ["table"], withData: false });
    const { tableRows } = await import("../engine/apps/app-data");
    h.send(res, await tableRows(a.locatorId!, { offset: Number(url.searchParams.get("offset")) || 0, limit: Number(url.searchParams.get("limit")) || 100 }));
    return true;
  }

  // /assets/:id/table/…：结构化数据表（server/engine/tables/api.ts）
  if (parts[2] === "table") {
    const { handleTableApi } = await import("../engine/tables/api");
    return handleTableApi(req, res, ctx, id, parts.slice(3), method, url, h);
  }

  // GET / PUT /assets/:id/sharing
  if (parts[2] === "sharing" && parts.length === 3) {
    if (method === "GET") {
      await getAsset(ctx, id, { need: "manage", withData: false });
      h.send(res, await sharingOf(ctx, id));
      return true;
    }
    if (method === "PUT") {
      const b = parse(
        z.object({
          visibility: visibilitySchema.optional(),
          grants: z.array(z.object({ userId: z.string().min(1), permission: z.enum(["view", "edit", "manage"]) })).max(200).optional(),
          /** K-39：分享到工作空间时通知全体成员（应用分享对话框里的勾选） */
          notifyMembers: z.boolean().optional(),
        }),
        await h.json(req, 20000),
      );
      const { notifyMembers, ...change } = b;
      const before = notifyMembers ? await getAsset(ctx, id, { need: "manage", withData: false }) : null;
      const out = await shareAsset(ctx, id, change);
      // 从「不对全员开放」变成对全员开放，且勾了通知：给除自己以外的每位成员发一条
      if (notifyMembers && before && before.visibility === "private" && b.visibility && b.visibility !== "private") {
        const members = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId }, select: { userId: true } });
        for (const m of members)
          await notify({ workspaceId: ctx.workspaceId, userId: m.userId, actorId: ctx.userId, kind: "share", assetId: id, data: { name: before.name, assetKind: before.kind, permission: b.visibility, workspace: true } });
      }
      await audit(ctx, "asset.share", id, { visibility: b.visibility, grants: b.grants?.length ?? undefined });
      h.send(res, out);
      return true;
    }
  }

  // 分享链接：GET 列表 / POST 新建 {audience, expiresInDays?} / DELETE /assets/:id/links/:linkId 撤销
  if (parts[2] === "links") {
    if (method === "GET" && parts.length === 3) {
      h.send(res, await listLinks(ctx, id));
      return true;
    }
    if (method === "POST" && parts.length === 3) {
      const b = parse(z.object({ audience: z.enum(["workspace", "public"]), expiresInDays: z.number().int().min(1).max(365).nullable().optional() }), await h.json(req, 2000));
      const link = await createLink(ctx, id, b);
      await audit(ctx, "asset.link.create", id, { link: link.id, audience: b.audience, expiresInDays: b.expiresInDays ?? null });
      h.send(res, link, 201);
      return true;
    }
    if (method === "DELETE" && parts[3] && parts.length === 4) {
      await revokeLink(ctx, id, parts[3]);
      await audit(ctx, "asset.link.revoke", id, { link: parts[3] });
      h.send(res, { ok: true });
      return true;
    }
  }

  // POST /assets/:id/transfer {toUserId, keepAccess?, includeContents?}
  if (method === "POST" && parts[2] === "transfer" && parts.length === 3) {
    const b = parse(z.object({ toUserId: z.string().min(1), keepAccess: z.boolean().optional(), includeContents: z.boolean().optional() }), await h.json(req, 5000));
    const r = await transferAsset(ctx, id, b);
    await audit(ctx, "asset.transfer", id, { to: b.toUserId, count: r.transferred });
    h.send(res, r);
    return true;
  }

  // POST /assets/:id/restore
  if (method === "POST" && parts[2] === "restore" && parts.length === 3) {
    const a = await restoreAsset(ctx, id);
    await audit(ctx, "asset.restore", id, {});
    h.send(res, await presentOne(ctx, a));
    return true;
  }

  if (parts.length !== 2) return false;

  // GET /assets/:id：资产 + 明细 + 面包屑（+ manage 时的分享设置）
  if (method === "GET") {
    // 回收站里的内容：能恢复 / 彻底删除的人（manage）才能看
    const inTrash = url.searchParams.get("trash") === "1";
    // meta=1：只要资产本身（页头的公开范围等），不读明细（页面正文最大 1MB）
    const metaOnly = url.searchParams.get("meta") === "1";
    const a = await getAsset(ctx, id, { includeDeleted: inTrash, ...(inTrash ? { need: "manage" as const } : {}), ...(metaOnly ? { withData: false } : {}) });
    // 沿用别的空间的模型：不给原始引用（来源 id、授权人），给和列表一样的人话形状（安全复核 3）
    if (!metaOnly && a.kind === "provider") a.data = await (await import("../provider-inherit.ts")).publicInheritData(ctx.workspaceId, a.data);
    h.send(res, {
      asset: await presentOne(ctx, a),
      // 模型连接的接口地址只给所有者（界面扫描 M3，与 bootstrap / GET /resources 一致）
      ...(metaOnly ? {} : { data: a.kind === "provider" && ctx.role !== "owner" && !ctx.system && a.data && typeof a.data === "object" ? (({ baseUrl: _b, ...rest }) => rest)(a.data as Record<string, unknown>) : a.data }),
      ancestors: await ancestors(ctx, a.parentId),
      ...(a.permission === "manage" ? { sharing: await sharingOf(ctx, id) } : {}),
    });
    return true;
  }

  // PATCH /assets/:id {name?, description?, parentId?}
  if (method === "PATCH") {
    const b = parse(
      z.object({
        name: z.string().optional(),
        description: z.string().max(2000).optional(),
        parentId: z.string().nullable().optional(),
        // 移动时的分享：follow = 跟随目标目录（默认）；keep = 保持资产自己的分享
        sharing: z.enum(["follow", "keep"]).optional(),
        // 只算移动对权限的影响，不移动（移动对话框据此说明、需要时确认）
        dryRun: z.boolean().optional(),
      }),
      await h.json(req, 10000),
    );
    if (b.dryRun) {
      if (b.parentId === undefined) fail(400, "请选择目标目录");
      h.send(res, await previewMove(ctx, id, b.parentId ?? null, b.sharing ?? "follow"));
      return true;
    }
    const a = await patchAsset(ctx, id, b);
    // 会话的名字同时在会话表里（侧栏、会话页显示的是它）
    if (a.kind === "conversation" && b.name) await repo(Sessions).update({ id, workspaceId: ctx.workspaceId }, { name: a.name });
    // Ptengine 档案改名：本体里落地页对象的「所属站点」名字跟着变（后台重写，可恢复；server/landing-pages/ontology.ts）
    if (a.kind === "ptengine_profile" && b.name) await (await import("../landing-pages/ontology.ts")).scheduleRewrite(ctx.workspaceId, { profileId: id });
    await audit(ctx, "asset.update", id, { ...(b.parentId !== undefined ? { moved: true, sharing: b.sharing ?? "follow" } : {}), ...(b.name ? { name: b.name } : {}) });
    h.send(res, await presentOne(ctx, a));
    return true;
  }

  // DELETE /assets/:id：可恢复的类型进回收站，?purge=1 或其他类型彻底删除。
  // 已经在回收站里的，普通 DELETE 是无操作（双击、过期列表、并发两次都不会变成彻底删除）——彻底删除只经 ?purge=1（产品稳定性审查 I1）
  if (method === "DELETE") {
    const a = await getAsset(ctx, id, { need: "manage", includeDeleted: true, withData: false });
    assertNotPlatformManaged(ctx, a, { removing: true });
    const purge = url.searchParams.get("purge") === "1" || !TRASHABLE.has(a.kind);
    if (!purge && a.deletedAt) {
      h.send(res, { ok: true, purged: false });
      return true;
    }
    if (!TRASHABLE.has(a.kind)) await assertUnreferenced(ctx, id);
    if (purge) await purgeAsset(ctx, id);
    else await trashAsset(ctx, id);
    await audit(ctx, purge ? "asset.purge" : "asset.trash", id, { kind: a.kind, name: a.name });
    h.send(res, { ok: true, purged: purge });
    return true;
  }
  return false;
}
