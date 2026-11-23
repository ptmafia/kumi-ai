// 数据保留期清理（生产加固 2026-10-07，审查 D2）：事件 / 追踪 / 运行命令 / 幂等记录随运行无限增长，过期令牌也从不删除。
//   - 结束了且早于 RETENTION_DAYS（默认 90 天）的运行：删它的 events、spans、run_commands、idempotency；runs 行保留作历史统计；
//   - 过期的登录会话、OAuth state、应用令牌、过期 30 天以上的邀请；
//   - 回收站里超过 30 天的资产彻底删除（走各类型的清理钩子；在跑的会话跳过，下次再试）；
//   - 对象存储里的内容（server/blobs/store.ts：文件正文、应用包）没有任何引用（当前、历史版本、回收站都算）且超过 7 天的删除；
//   - 首页附件（还没有会话时上传的）超过 24 小时没认领的删除；
//   - 本体对象：软删 30 天、到期的对象及其关系 / 扩展 / 历史 / 违反（server/ontology/retention.ts）；
//   - 审计日志不删。
// 按批次删（每批 500 个运行），游标记在 system_meta，下次从上次停下的地方继续，不会每次重扫全表。
// 多个对象同时跑也安全（删除幂等）；默认每 6 小时一次（带抖动），由 server/index.ts 在就绪后启动。
import { In, IsNull, LessThan, Like, MoreThan, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AbTests, Actions, AssetDesignSpecs, AssetOntologies, Messages, OntoVersions, SessionCommits, AppTokens, AssetApps, AssetFiles, AssetMcps, AssetPages, AssetSkills, AssetTemplates, Assets, AssetVersions, EvalResults, AuthSessions, EmailVerifications, Events, Forms, FormVersions, Idempotency, Invites, LandingPages, LandingPageBlockConfigs, LandingPageVersions, LpComponents, ModuleMedia, ModuleRevisions, OAuthStates, OnsiteMessages, PlanCandidates, Plans, OntoSyncRuns, RunCommands, Runs, SessionUploads, Spans, SystemMeta } from "../db/entities.ts";
import { now, type Context } from "../store";
import { blobMtime, deleteBlob, deleteBlobKey, listBlobs } from "../blobs/store.ts";
import { PAYLOAD_PREFIX, payloadSha } from "../blobs/payload.ts";
import { expiredTrash, purgeAsset } from "../assets/repo";
import { forgetBlob } from "../assets/blobs";
import { pruneNotifications } from "../assets/notifications";
import { pruneLinks } from "../assets/links";
import { pruneEvalResults } from "../evals/service";
import "../assets/hooks";
import { RUNNING_STATUSES } from "./instance";

const CURSOR = "retention_runs_cursor";
const DAY = 86_400_000;

export async function runRetention(o: { days?: number; batch?: number } = {}): Promise<{ runs: number; expired: number; trash: number; blobs: number }> {
  const days = o.days ?? (Number(process.env.RETENTION_DAYS) || 90);
  const batch = o.batch ?? 500;
  const cutoff = now() - days * DAY;
  // 游标是 (createdAt, id)：同一毫秒创建的多个运行跨批次也不会被跳过
  const saved = String((await repo(SystemMeta).findOneBy({ key: CURSOR }))?.value || "0|");
  let cursor = Number(saved.split("|")[0]) || 0;
  let cursorId = saved.split("|")[1] ?? "";
  let runs = 0;
  for (;;) {
    // 按创建时间顺序往前推；遇到还在跑的运行就停在它前面（它结束后下次再清，不会被游标跳过）
    const rows = await repo(Runs).find({
      where: [{ createdAt: MoreThan(cursor) as never }, { createdAt: cursor as never, id: MoreThan(cursorId) }],
      select: { id: true, createdAt: true, status: true },
      order: { createdAt: "ASC", id: "ASC" },
      take: batch,
    });
    const due: typeof rows = [];
    let blocked = false;
    for (const r of rows) {
      if (Number(r.createdAt) >= cutoff || RUNNING_STATUSES.includes(r.status)) {
        blocked = true;
        break;
      }
      due.push(r);
    }
    if (due.length) {
      const ids = due.map((r) => r.id);
      await repo(Events).delete({ runId: In(ids) });
      await repo(Spans).delete({ runId: In(ids) });
      await repo(RunCommands).delete({ runId: In(ids) });
      await repo(Idempotency).delete({ runId: In(ids) });
      runs += ids.length;
      cursor = Number(due[due.length - 1].createdAt);
      cursorId = due[due.length - 1].id;
      await repo(SystemMeta).upsert({ key: CURSOR, value: `${cursor}|${cursorId}`, updatedAt: now() }, ["key"]);
    }
    if (blocked || rows.length < batch) break;
  }
  const t = now();
  let expired = 0;
  expired += (await repo(AuthSessions).delete({ expiresAt: LessThan(t) })).affected ?? 0;
  expired += (await repo(OAuthStates).delete({ expiresAt: LessThan(t) })).affected ?? 0;
  expired += (await repo(AppTokens).delete({ expiresAt: LessThan(t) })).affected ?? 0;
  expired += (await repo(Invites).delete({ expiresAt: LessThan(t - 30 * DAY), acceptedAt: IsNull() })).affected ?? 0;
  // 邮箱验证链接：过期 30 天后删（重新发送的限频只看最近 24 小时）
  expired += (await repo(EmailVerifications).delete({ expiresAt: LessThan(t - 30 * DAY) })).affected ?? 0;
  // 站内通知：已读 90 天、未读 180 天
  expired += await pruneNotifications(t);
  // 撤销或过期 30 天以上的分享链接
  expired += await pruneLinks(t);
  // Agent 评估的结果（存有对话内容的副本）：与运行明细同一保留期
  expired += await pruneEvalResults(cutoff);
  // 评审单：关掉过了截止时间的，补写没写进来源会话的结论（server/engine/reviews.ts）
  const { sweepReviews } = await import("./reviews");
  expired += await sweepReviews(t).catch(() => 0);
  // 本体对象：软删 30 天、expiresAt 到期的对象（连同关系、扩展、历史、违反），软删 30 天的关系，隔离区 7 天（server/ontology/retention.ts）
  const { pruneOntology } = await import("../ontology/retention");
  expired += await pruneOntology({ now: t, batch }).catch(() => 0);
  // 首页附件（还没有会话时上传、24 小时内没认领的）：server/engine/uploads.ts
  const { pruneHomeUploads } = await import("./uploads");
  expired += await pruneHomeUploads(t).catch(() => 0);
  // 首页「今天」：90 天没打开首页的人的检测结果与偏好
  expired += await (await import("../today/service.ts")).pruneToday(t).catch(() => 0);
  // 起运行前就中断留下的幂等空占位
  expired += (await repo(Idempotency).delete({ runId: IsNull(), createdAt: LessThan(t - 3600_000) })).affected ?? 0;
  return { runs, expired, trash: await purgeExpiredTrash(), blobs: await collectBlobs() };
}

const systemCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });

/** 回收站过期的资产：逐个彻底删除；一个失败（在跑的会话 409、外部服务不可用）不影响其他，下次再试 */
async function purgeExpiredTrash(): Promise<number> {
  let n = 0;
  for (const a of await expiredTrash()) {
    // 目录先删时，里面的内容已经跟着删了
    if (!(await repo(Assets).existsBy({ id: a.id }))) continue;
    try {
      await purgeAsset(systemCtx(a.workspaceId), a.id);
      n++;
    } catch (e) {
      console.warn(`[retention] 回收站资产 ${a.id} 暂时删不掉：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  return n;
}

const SHA = /[a-f0-9]{64}/g;
const BLOB_GRACE_MS = 7 * DAY;

/**
 * 文件正文回收：内容寻址存储，资产删了（或更新出新版本后旧版本也删了）正文不会自动删。
 * 引用 = 本空间文件 / 应用 / 团队模板资产（含回收站里的）当前明细与全部历史版本里出现的 sha（应用的发布历史在明细里，每一版的构建产物与源码快照都算引用），
 * 以及官方模块登记在用的图片（module_media）、官方模块存在对象存储里的内容（草稿、版本、修订快照、组件代码）、
 * 资产版本快照、HTML 资产正文、技能正文、MCP 工具清单、本体定义与发布版本，以及超阈值转存的载荷（评测结果、对话引擎的事件 / 会话提交 / 动作结果 / 旧消息，payloadColumns）。
 * 只删最后写入超过 7 天的：先写对象存储、再登记引用，刚写入的可能还没有引用（多节点下也以数据库引用为准）。商店快照（__store__）不在这里管。
 */
async function collectBlobs(): Promise<number> {
  let removed = 0;
  const cutoff = Date.now() - BLOB_GRACE_MS;
  // 先按工作空间收集「最后写入超过宽限期」的内容，再逐个空间对照数据库里的引用
  const old = new Map<string, string[]>();
  for await (const b of listBlobs()) {
    if (b.workspaceId.startsWith("__")) continue;
    // 写到一半中断留下的临时文件（fs 驱动）：超过一天就删
    if (b.temp) {
      if (b.mtimeMs < Date.now() - DAY && (await deleteBlobKey(b.key).then(() => true, () => false))) removed++;
      continue;
    }
    if (b.mtimeMs < cutoff) old.set(b.workspaceId, [...(old.get(b.workspaceId) ?? []), b.sha]);
  }
  // 超阈值转存的载荷引用（事件、评测结果等大表，没有按工作空间的索引）：全表按前缀筛一次，各空间共用
  const payloads = old.size ? await payloadShas() : new Map<string, Set<string>>();
  for (const [ws, shas] of old) {
    const referenced = await referencedShas(ws, payloads);
    for (const sha of shas) {
      if (referenced.has(sha)) continue;
      // 删之前再看一次最后写入时间：扫描引用期间可能刚有人存了同样的内容（putBlob 会刷新）
      const again = await blobMtime(ws, sha).catch(() => null);
      if (again === null || again >= cutoff) continue;
      if (await deleteBlob(ws, sha).then(() => true, () => false)) {
        removed++;
        // 正文没了，持有记录一并删（server/assets/blobs.ts）；之后再存同样内容会重新登记
        await forgetBlob(ws, sha).catch(() => undefined);
      }
    }
  }
  return removed;
}

async function referencedShas(workspaceId: string, payloads?: Map<string, Set<string>>): Promise<Set<string>> {
  const out = new Set<string>();
  const add = (text: string | null | undefined) => {
    for (const m of String(text ?? "").match(SHA) ?? []) out.add(m);
  };
  const assets = await repo(Assets).find({ where: { workspaceId, kind: In(["file", "app", "template", "page", "skill", "mcp", "design_spec"]) }, select: { id: true, kind: true, locatorId: true } });
  const locators = (kind: string) => assets.filter((a) => a.kind === kind && a.locatorId).map((a) => a.locatorId!);
  // 历史版本：本空间全部资产的（文件可能后来变成了页面，旧版本里的 sha 仍然可以回滚、下载——资产终审 I4）。
  // 快照本身在对象存储里（snapshotSha），快照里出现的 sha 写入时记在 refs，不用逐份读快照
  for (let skip = 0; ; skip += 500) {
    const versions = await repo(AssetVersions).find({ where: { workspaceId }, select: { id: true, snapshotSha: true, refs: true }, order: { id: "ASC" }, skip, take: 500 });
    for (const v of versions) {
      add(v.snapshotSha);
      add(v.refs);
    }
    if (versions.length < 500) break;
  }
  // HTML 资产正文、技能正文（config 里的 bodySha）、MCP 工具清单（config 里的 toolsSha）
  const pages = locators("page");
  for (let i = 0; i < pages.length; i += 500) for (const p of await repo(AssetPages).find({ where: { id: In(pages.slice(i, i + 500)) }, select: { id: true, contentSha: true } })) add(p.contentSha);
  for (const [kind, entity] of [["skill", AssetSkills], ["mcp", AssetMcps]] as const) {
    const ids = locators(kind);
    for (let i = 0; i < ids.length; i += 500) for (const c of await repo(entity).find({ where: { id: In(ids.slice(i, i + 500)) }, select: { id: true, config: true } })) add(c.config);
  }
  for (const sha of (payloads ?? (await payloadShas(workspaceId))).get(workspaceId) ?? []) out.add(sha);
  const files = locators("file");
  for (let i = 0; i < files.length; i += 500) for (const f of await repo(AssetFiles).find({ where: { id: In(files.slice(i, i + 500)) }, select: { id: true, sha: true } })) add(f.sha);
  const apps = locators("app");
  for (let i = 0; i < apps.length; i += 500) for (const a of await repo(AssetApps).find({ where: { id: In(apps.slice(i, i + 500)) }, select: { id: true, data: true } })) add(a.data);
  // 设计规范：品牌手册解析时抽出的文字（data.source.textSha，重新解析要用）
  const specs = locators("design_spec");
  for (let i = 0; i < specs.length; i += 500) for (const d of await repo(AssetDesignSpecs).find({ where: { id: In(specs.slice(i, i + 500)) }, select: { id: true, data: true } })) add(d.data);
  const templates = locators("template");
  for (let i = 0; i < templates.length; i += 500) for (const t of await repo(AssetTemplates).find({ where: { id: In(templates.slice(i, i + 500)) }, select: { id: true, sourceSha: true } })) add(t.sourceSha);
  // 官方模块的图片（落地页 / 表单，module_media）：页面还登记着就是在用；彻底删除资产时登记随之删掉，正文按上面的规则回收
  for (let skip = 0; ; skip += 1000) {
    const media = await repo(ModuleMedia).find({ where: { workspaceId }, select: { id: true, sha256: true }, order: { id: "ASC" }, skip, take: 1000 });
    for (const m of media) out.add(m.sha256);
    if (media.length < 1000) break;
  }
  // 官方模块存在对象存储里的内容（落地页草稿 / 版本源与成品、表单草稿 / 版本定义、修订快照、组件代码）：库里还登记着 sha 就是在用
  for (const [entity, cols, pk] of moduleContentShas()) {
    for (let skip = 0; ; skip += 1000) {
      const rows = (await repo(entity as never).find({ where: { workspaceId }, select: Object.fromEntries([...cols, ...pk].map((c) => [c, true])) as never, order: Object.fromEntries(pk.map((c) => [c, "ASC"])) as never, skip, take: 1000 })) as Record<string, unknown>[];
      for (const r of rows) for (const c of cols) if (typeof r[c] === "string" && r[c]) out.add(r[c] as string);
      if (rows.length < 1000) break;
    }
  }
  // 落地页版本发布时子集化的字体（landing_page_versions.fonts，迁移 1758000081800）：清单里的子集与回退的整字体
  for (let skip = 0; ; skip += 1000) {
    const rows = await repo(LandingPageVersions).find({ where: { workspaceId, fonts: Not(IsNull()) }, select: { pageId: true, version: true, fonts: true }, order: { pageId: "ASC", version: "ASC" }, skip, take: 1000 });
    for (const r of rows) add(r.fonts);
    if (rows.length < 1000) break;
  }
  // 落地页 settings 里指向对象存储的小指针：AI 体检结果（aiCheck.seo / geo.sha）、页面体检缓存（auditCache.sha）、待兑付的开场指令（plan.kickoffSha、import.kickoffSha）、导入的原页结构（import.structureSha）
  for (let skip = 0; ; skip += 1000) {
    const rows = await repo(LandingPages).find({ where: { workspaceId }, select: { id: true, settings: true }, order: { id: "ASC" }, skip, take: 1000 });
    for (const r of rows) {
      try {
        const st = JSON.parse(r.settings || "{}") as { aiCheck?: Record<string, { sha?: unknown }>; auditCache?: { sha?: unknown }; plan?: { kickoffSha?: unknown; copySha?: unknown; prevCopySha?: unknown; pendingCopySha?: unknown }; import?: { structureSha?: unknown; kickoffSha?: unknown } };
        for (const ref of Object.values(st.aiCheck ?? {})) if (typeof ref?.sha === "string") out.add(ref.sha);
        if (typeof st.auditCache?.sha === "string") out.add(st.auditCache.sha);
        // 从企划做成的页面还没兑付的开场指令（server/plans/handoff.ts）
        for (const v of [st.plan?.kickoffSha, st.plan?.copySha, st.plan?.prevCopySha, st.plan?.pendingCopySha]) if (typeof v === "string") out.add(v);
        // 导入网页建的页（server/landing-pages/import.ts）：原页精简结构（import_page 读）、还没兑付的开场指令
        for (const v of [st.import?.structureSha, st.import?.kickoffSha]) if (typeof v === "string") out.add(v);
      } catch {
        /* 坏数据当没有 */
      }
    }
    if (rows.length < 1000) break;
  }
  // 文件夹上的代码标签（server/landing-pages/code.ts）：整份列表在对象存储里，文件夹 summary.code.sha 指着（回收站里的文件夹也算）
  const { folderCodeSha } = await import("../landing-pages/code.ts");
  for (const r of await repo(Assets).find({ where: { workspaceId, kind: "folder", summary: Like('%"code":%') }, select: { id: true, summary: true } })) {
    const sha = folderCodeSha(r.summary);
    if (sha) out.add(sha);
  }
  // 本体上传导入：等所有者同意、导入中、中断待续传的，文件转存在这里（server/ontology/import.ts），还要用
  for (const r of await repo(OntoSyncRuns).find({ where: { workspaceId, status: In(LIVE_IMPORT_STATUSES) }, select: { id: true, source: true, counts: true } })) if (r.source.startsWith("import:")) add(r.counts);
  return out;
}

/**
 * 官方模块与本体各表里指向对象存储的 sha 列（迁移 1758000080700、1758000080900）与主键（分页排序用）。
 * 写成函数：实体是 entities.ts 里 initDb() 时才赋值的 `export let`，模块顶层就取会拿到 undefined
 *（本模块会被 ontology/import.ts 等在 initDb 之前静态 import）。
 */
const moduleContentShas = (): [unknown, string[], string[]][] => [
  [LandingPages, ["draftSha"], ["id"]],
  [LandingPageVersions, ["sourceSha", "compiledSha", "settingsSha", "icon32Sha", "icon180Sha", "blocksSha", "blockMetricsSha"], ["pageId", "version"]],
  // 落地页的 Ptengine 区块配置快照（迁移 1758000082500，server/landing-pages/blocks.ts）
  [LandingPageBlockConfigs, ["configSha", "writtenConfigSha"], ["pageId"]],
  [ModuleRevisions, ["snapshotSha"], ["assetId", "rev"]],
  [Forms, ["draftSha"], ["id"]],
  [FormVersions, ["defSha"], ["formId", "version"]],
  [LpComponents, ["htmlSha", "cssSha", "jsSha"], ["id"]],
  // 本体草稿 / 已发布定义、发布版本的定义（迁移 1758000080900）
  [AssetOntologies, ["draftSha", "publishedSha"], ["id"]],
  [OntoVersions, ["definitionSha"], ["id"]],
  // 会话附件与首页附件的字节（迁移 1758000081100，server/engine/uploads.ts）
  [SessionUploads, ["sha"], ["id"]],
  // 企划草稿与待采用候选（迁移 1758000081500，server/plans/service.ts）
  [Plans, ["draftSha"], ["id"]],
  [PlanCandidates, ["contentSha"], ["planId", "act"]],
  // A/B 测试的版本 B 草稿（迁移 1758000083500，server/abtests/variant.ts）；它的修订快照在 module_revisions；
  // 版本 B 在 Ptengine 里的区块配置快照（迁移 1758000083900，server/landing-pages/blocks.ts）
  [AbTests, ["variantDraftSha", "variantBlocksSha"], ["id"]],
  // 站内触达的创意（弹窗画布文档，计划 2026-11-22-ptengine-native Task 27，server/onsite/creative.ts）；它的修订快照在 module_revisions；
  // 上一次写进 Ptengine 并生效的完整内容（迁移 1758000085500，Task 29：放弃更新时原样恢复，server/onsite/publish.ts）
  [OnsiteMessages, ["creativeSha", "publishedInputSha"], ["id"]],
];

/** 单条超过阈值、正文转存进对象存储的载荷列（server/blobs/payload.ts）：库里那一格是 {"$blob":"<sha>",…} */
const payloadColumns = (): [unknown, string][] => [
  [EvalResults, "data"],
  [Events, "data"],
  [SessionCommits, "writes"],
  [Actions, "result"],
  [Messages, "content"],
  [Messages, "data"],
];

/** 载荷引用里的 sha，按工作空间分组（ws 给了就只查这个空间） */
async function payloadShas(workspaceId?: string): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const [entity, col] of payloadColumns()) {
    const qb = repo(entity as never)
      .createQueryBuilder("t")
      .select('"t"."workspaceId"', "ws")
      .addSelect(`"t"."${col}"`, "v")
      // 只比开头几个字（pg 对压缩存放的长文本只解开开头一段，不用整条解压），引用一定以这个前缀开头
      .where(`SUBSTR("t"."${col}", 1, ${PAYLOAD_PREFIX.length}) = :p`, { p: PAYLOAD_PREFIX });
    if (workspaceId) qb.andWhere('"t"."workspaceId" = :ws', { ws: workspaceId });
    for (const r of (await qb.getRawMany()) as { ws: string; v: string }[]) {
      const sha = payloadSha(r.v);
      if (!sha) continue;
      if (!out.has(r.ws)) out.set(r.ws, new Set());
      out.get(r.ws)!.add(sha);
    }
  }
  return out;
}

/** 还要用转存文件的导入状态 */
const LIVE_IMPORT_STATUSES = ["pending_consent", "running", "failed"];

/**
 * 立即删掉一份不再有人引用的文件正文（本体上传导入同意 / 拒绝后清理转存的文件）。还被资产或别的导入引用时不删，返回 false。
 */
export async function releaseBlob(workspaceId: string, sha: string): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/.test(sha)) return false;
  // 用户请求路径上：不做载荷引用的全表扫描（传空表）。要放掉的是导入转存的上传文件，和引擎载荷（JSON 正文）按内容寻址不会是同一份
  if ((await referencedShas(workspaceId, new Map())).has(sha)) return false;
  return deleteBlob(workspaceId, sha).then(
    () => true,
    () => false,
  );
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** 定期清理（就绪后调用一次）。第一次在启动后 5–15 分钟，之后每 6 小时左右。 */
export function startRetention(): () => void {
  const schedule = (ms: number) => {
    timer = setTimeout(() => {
      void runRetention()
        .then((r) => r.runs + r.expired + r.trash + r.blobs > 0 && console.log(`[retention] 清理了 ${r.runs} 个过期运行的明细、${r.expired} 条过期令牌 / 会话、${r.trash} 个回收站资产、${r.blobs} 个无人引用的文件`))
        .catch((e) => console.warn("[retention] 清理失败：" + (e instanceof Error ? e.message : String(e))))
        .finally(() => schedule(6 * 3600_000 + Math.random() * 1800_000));
    }, ms);
    timer.unref();
  };
  if (!timer) schedule(5 * 60_000 + Math.random() * 600_000);
  return () => timer && clearTimeout(timer);
}
