/**
 * Agent 的域名工具（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 9；设计 2026-11-22-domains.md §3.3、§3.5）：
 *   domain_add     添加客户自定义域名（写，走确认卡 domain_add：预填主机名与档案、两条 DNS 记录、Ptengine 登记情况；确认后才添加）
 *   domain_status  查看域名（读，免确认）：不写 id 列出域名与能绑定的 Ptengine 档案；写 id / 主机名给这个域名的详情（记录、检测、登记）
 * 发到域名不在这里：module_publish 带 domainId / path（server/modules/tools.ts，确认卡在 tc.forced 里，Solo 与免确认名单都不放行）。
 *
 * 什么时候有：落地页搭建里（compileModuleTools 的 lpTools），且平台配齐了自定义域名；日常问答里不挂（首轮工具数上限）。
 * 权限与界面同一套：添加 = server/domains/service.ts checkAddDomain + addDomain（编辑者以上、选了档案要对档案有 edit）；
 * 查看 = listDomains / domainView（按资产权限）。一律以运行用户本人的权限操作（去掉运行内部的 trusted）。
 * 工具的详细用法在内置技能 lp-generation 的 references/domains.md（按需加载），系统提示词不加说明。
 */
import { Type } from "typebox";
import type { KumiTool, ChordContext, AgentToolResult } from "../engine/agent-types.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import type { DomainAddPreviewData } from "../../shared/domains/agent-card.ts";
import { CallRefused } from "../engine/approval.ts";
import { ApiError, type Context } from "../store";
import { translate } from "../../shared/i18n/index.ts";

/** 服务端步骤名（审批、事件用；会话里的步骤名由前端 conversation/labels.ts 生成） */
export const DOMAIN_TOOL_LABELS = { domain_add: "添加域名", domain_status: "查看域名" } as const;

type Kit = {
  check(tc: ToolContext, context: ChordContext): Promise<void>;
  markIdempotent(tc: ToolContext, name: string, value: boolean): void;
  textResult(value: unknown): AgentToolResult<Record<string, never>>;
};

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (e: ApiError) => translate("zh", e.source, e.params as never);
const apiErrorJson = (e: ApiError) => JSON.stringify({ ok: false, ...(e.code ? { error: e.code } : {}), ...(e.details ?? {}), message: zh(e) });

type AddP = { host: string; profileAssetId?: string };
type StatusP = { id?: string };

/** 主机名或域名 id → 本空间的域名 id（看不到的由 domainView 按权限 404） */
async function resolveDomainId(ctx: Context, ref: string): Promise<string | null> {
  const S = await import("./service.ts");
  if (S.isDomainId(ref)) return ref;
  const { normalizeHostStrict } = await import("./host.ts");
  const { isHostError } = await import("../../shared/domains/host.ts");
  const n = normalizeHostStrict(ref, { reserved: [], allowLocalhost: true });
  if (isHostError(n)) return null;
  const { repo } = await import("../db/data-source.ts");
  const { Domains } = await import("../db/entities.ts");
  return (await repo(Domains).findOne({ where: { workspaceId: ctx.workspaceId, host: n.ascii }, select: { id: true } }))?.id ?? null;
}

// i18n-ignore：给模型看的参数说明
const addParams = Type.Object({
  host: Type.String({ minLength: 1, maxLength: 260, description: "完整的域名，例如 lp.brand.com（不带 https:// 和路径）" }),
  profileAssetId: Type.Optional(Type.String({ maxLength: 80, description: "绑定的 Ptengine 档案 id（domain_status 列出的 profiles 里 permission 为 edit / manage 的）；绑了发布时自动装这个档案的追踪代码" })),
});

export async function compileDomainTools(tc: ToolContext, kit: Kit): Promise<KumiTool<ToolContext>[]> {
  const { platformDomainsConfig } = await import("../engine/cloudflare-platform.ts");
  if (!platformDomainsConfig()) return [];
  for (const name of Object.keys(DOMAIN_TOOL_LABELS) as (keyof typeof DOMAIN_TOOL_LABELS)[]) {
    tc.labels.set(name, DOMAIN_TOOL_LABELS[name]);
    tc.approvalPolicy.set(name, () => name === "domain_add");
    kit.markIdempotent(tc, name, name === "domain_status");
  }

  /** 确认卡：同添加前的检查（checkAddDomain），不满足时不出卡、原因直接交给模型 */
  (tc.previews ??= new Map()).set("domain_add", async (raw: unknown): Promise<PreviewView> => {
    const p = (raw ?? {}) as AddP;
    let c;
    try {
      c = await (await import("./service.ts")).checkAddDomain(asUser(tc.ctx), { host: String(p.host ?? ""), profileAssetId: p.profileAssetId || null });
    } catch (e) {
      if (e instanceof ApiError) throw new CallRefused(apiErrorJson(e));
      throw e;
    }
    const data: DomainAddPreviewData = {
      host: c.host,
      unicode: c.unicode,
      isApex: c.isApex,
      profile: c.profileAssetId ? { id: c.profileAssetId, name: c.profileName ?? "" } : null,
      records: c.records,
      registration: { state: c.calc.reg, domain: c.calc.regDomain },
    };
    // 卡上可以「换一个」档案（只这一项可改；改后执行时 addDomain 照样核档案的编辑权限）
    return { component: "domain_add", data: data as unknown as Record<string, unknown>, impact: [], editable: ["/profileAssetId"], schema: addParams as unknown as Record<string, unknown>, fields: {}, warnings: [] };
  });

  const ok = (v: unknown) => kit.textResult({ ok: true, ...(v as object) });
  const refused = (message: string, extra: Record<string, unknown> = {}) => ({ ...kit.textResult({ ok: false, ...extra, message }), isError: true }) as AgentToolResult<Record<string, never>>;
  const guarded =
    <P,>(fn: (p: P, t: ToolContext) => Promise<AgentToolResult<Record<string, never>>>) =>
    async (_id: string, p: P, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) => {
      await kit.check(t, context);
      try {
        return await fn(p, t);
      } catch (e) {
        if (e instanceof ApiError) return refused(zh(e), { ...(e.code ? { error: e.code } : {}), ...(e.details ?? {}) });
        throw e;
      }
    };

  // i18n-ignore：给模型看的工具说明与参数说明（详细做法在 lp-generation 的 references/domains.md）
  const add = {
    name: "domain_add",
    label: DOMAIN_TOOL_LABELS.domain_add,
    description: "添加客户自己的域名（如 lp.brand.com），之后落地页可以发到它上面。会出确认卡（主机名、绑定的 Ptengine 档案、要加的两条 DNS 记录），用户确认后才添加。做法见 lp-generation 的 references/domains.md。",
    parameters: addParams,
    executionMode: "sequential",
    execute: guarded<AddP>(async (p, t) => {
      const S = await import("./service.ts");
      const v = await S.addDomain(asUser(t.ctx), { host: p.host, profileAssetId: p.profileAssetId || null });
      return ok({
        id: v.id,
        host: v.host,
        unicode: v.unicode,
        status: v.status,
        records: v.records,
        profile: v.profile,
        ptengineReg: v.ptengineReg,
        ptengineRegDomain: v.ptengineRegDomain,
        ptengineSettingsUrl: v.ptengine.settingsUrl,
        expiresAt: v.expiresAt,
        next: "对话里这一步下面已经原地显示了这个域名的接入指引卡（两条 DNS 记录可直接复制、实时检测状态、Ptengine 登记提醒）。回复里不要再复述记录，用一两句话说下一步：去域名的 DNS 服务商那里照卡片加好两条记录，Kumi 会自动检测并签发 HTTPS 证书，连上后（domain_status 的 status 为 active）就能发布到这个域名。绑的档案和用户说的不一样时提一句。",
      });
    }),
  };

  const status = {
    name: "domain_status",
    label: DOMAIN_TOOL_LABELS.domain_status,
    description: "查看客户域名：不写 id 列出工作空间的域名（状态、页面数）与能绑定的 Ptengine 档案；写 id（或主机名）给这个域名的 DNS 记录、检测结果、Ptengine 登记情况和下一步。",
    parameters: Type.Object({ id: Type.Optional(Type.String({ maxLength: 260, description: "域名 id 或主机名；不写列出全部" })) }),
    executionMode: "sequential",
    execute: guarded<StatusP>(async (p, t) => {
      const ctx = asUser(t.ctx);
      const S = await import("./service.ts");
      if (p.id) {
        // 不存在与看不到同一句（不泄露别人的域名在不在）
        // i18n-ignore：给模型看的拒绝原因
        const notFound = () => refused(`工作空间里没有你能看到的 ${p.id} 这个域名：用 domain_status 不带 id 看有哪些，或用 domain_add 添加。`, { error: "not_found" });
        const id = await resolveDomainId(ctx, String(p.id));
        if (!id) return notFound();
        let v;
        try {
          v = await S.domainView(ctx, id);
        } catch (e) {
          if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return notFound();
          throw e;
        }
        return ok({
          domain: {
            id: v.id,
            host: v.host,
            unicode: v.unicode,
            status: v.status,
            nextAction: v.nextAction,
            records: v.records,
            check: { at: v.check.at, code: v.check.code },
            profile: v.profile,
            ptengineReg: v.ptengineReg,
            ptengineRegDomain: v.ptengineRegDomain,
            ptengineSettingsUrl: v.ptengine.settingsUrl,
            pages: v.pages.map((x) => ({ id: x.id, name: x.name, url: x.url })),
            expiresAt: v.expiresAt,
          },
        });
      }
      const list = await S.listDomains(ctx);
      const { visibleProfiles, domainsOf } = await import("../integrations/ptengine/profiles.ts");
      // permission：绑定档案要对档案有 edit（与添加同一条规则），只有 view 的不能选
      const profiles = (await visibleProfiles(ctx)).map((x) => ({ id: x.row.id, name: x.asset.name, domains: domainsOf(x.row).slice(0, 20), status: x.row.status === "reconnect" ? "reconnect" : "connected", permission: x.asset.permission }));
      return ok({
        used: list.used,
        limit: list.limit,
        domains: list.items.map((x) => ({ id: x.id, host: x.host, unicode: x.unicode, status: x.status, pages: x.pages, profileAssetId: x.profileAssetId, ptengineReg: x.ptengineReg })),
        profiles,
      });
    }),
  };

  return [add, status] as unknown as KumiTool<ToolContext>[];
}
