/**
 * 页面上用的数据状态（dataStatus.ts 的判断 + 取数）：集成列表来自页面数据（bootstrap 的 resources），连接状态按 id 批量取
 * （窗口回到前台、授权完成时自动刷新），团队维护的类型各查一条看有没有对象。
 */
import { useEffect, useMemo, useState } from "react";
import { useIntegrationConnections } from "@/features/connections/integrations/api";
import type { IntegrationConfig, Resource } from "../../../shared/types";
import type { Layer, OntologyDef } from "../../../shared/ontology/types.ts";
import { api } from "@/api";
import { loadSyncs, queryObjects } from "./api";
import type { IntegrationLite, StatusEnv } from "./dataStatus";
import { STANDARD_ACTIONS, STANDARD_PLATFORMS, STANDARD_WRITE_ACTIONS, hasStandardWriteAction, mcpPlatformOf, writeScopeGranted } from "../../../shared/ontology/standard-actions.ts";
import { mcpDeclaredReadOnly } from "../../../shared/mcp-tools.ts";
import { mcpAuthState } from "@/app/mcpStatus";
import { fullTypeName } from "./objectsModel";
import { ONTOLOGY_DATA_EVENT } from "./importModel";

/**
 * 走 MCP 的平台（Ptengine）：地址对得上的 MCP 连接当成这个平台的集成（与服务端 server/ontology/mcp-source.ts 同一条规则）——
 * 工具清单就是动作，没声明只读、又不是数据包读工具的算写能力；已连接 = 授权过（OAuth 拿到过令牌并连接测试成功）
 */
export function mcpIntegrationsOf(resources: Resource[]): (IntegrationLite & { connected: boolean })[] {
  return resources.flatMap((r) => {
    if (r.kind !== "mcp") return [];
    const d = (r.data ?? {}) as { url?: string; tools?: { name: string; annotations?: { readOnlyHint?: unknown; destructiveHint?: unknown } }[] };
    const p = mcpPlatformOf(d);
    if (!p) return [];
    const reads = new Set(STANDARD_ACTIONS.filter((a) => a.platform === p && a.method === "MCP").map((a) => a.name));
    const tools = Array.isArray(d.tools) ? d.tools : [];
    const auth = mcpAuthState(r);
    return [
      {
        id: r.id,
        slug: STANDARD_PLATFORMS[p].slug,
        ready: r.data?.status !== "error",
        actions: tools.map((x) => x.name),
        writes: tools.filter((x) => !reads.has(x.name) && !mcpDeclaredReadOnly(x.annotations)).map((x) => `${p}.${x.name}`),
        mcp: true,
        connected: auth !== "pending",
      },
    ];
  });
}

export function integrationsOf(resources: Resource[]): IntegrationLite[] {
  const integs = resources
    .filter((r) => r.kind === "integration")
    .map((r) => {
      const c = (r.data ?? {}) as Partial<IntegrationConfig>;
      // 按约定建好、授权范围也够的标准写动作（P1 N3「能读，不能改」）
      // 列表里的是摘要（动作的参数定义去掉了）：建好了哪些标准写动作用服务端算好的 standardWrites；全文时自己判断
      const built = (c as { standardWrites?: unknown }).standardWrites;
      const has = (w: (typeof STANDARD_WRITE_ACTIONS)[number]) => (Array.isArray(built) ? built.includes(`${w.platform}.${w.name}`) : hasStandardWriteAction(w, c.actions ?? []));
      const writes = STANDARD_WRITE_ACTIONS.filter((w) => has(w) && writeScopeGranted(w, c.auth ?? { type: "none" })).map((w) => `${w.platform}.${w.name}`);
      return { id: r.id, slug: c.slug ?? "", ready: c.status === "ready", actions: (c.actions ?? []).map((a) => a.name), writes };
    })
    .filter((x) => x.slug);
  // 同一个标识系统集成优先
  const seen = new Set(integs.map((x) => x.slug));
  return [...integs, ...mcpIntegrationsOf(resources).filter((x) => !seen.has(x.slug)).map(({ connected: _c, ...x }) => x)];
}

export function useDataStatus(o: {
  resources: Resource[];
  layer: Layer;
  slug: string;
  published: OntologyDef | null;
  settings: Record<string, string>;
  /** 正在用的集成动作（GET /ontology/:id 的 actionsInUse） */
  actionsInUse?: string[];
  /** 场景页：公共本体的已发布定义（引用的团队维护类型也查有没有数据；走查 11 X3：引用的类型显示「空」） */
  core?: OntologyDef | null;
}): StatusEnv {
  // 页面数据里的集成可能是旧的（刚在 Kumi 会话里建好）：打开时和窗口回到前台时重新取一次
  const [fresh, setFresh] = useState<Resource[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      api<Resource[]>("/resources").then(
        (r) => live && setFresh(r.filter((x) => x.kind === "integration" || x.kind === "mcp")),
        () => {},
      );
    void load();
    const onFocus = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      live = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, []);
  const integrations = useMemo(() => integrationsOf(fresh ?? o.resources), [fresh, o.resources]);
  // 连接状态按 id 批量取的只有系统集成；MCP 连接（Ptengine）的授权状态就在资源上
  const conns = useIntegrationConnections(integrations.filter((x) => !x.mcp).map((x) => x.id));
  const mcpConns = useMemo(() => Object.fromEntries(mcpIntegrationsOf(fresh ?? o.resources).map((x) => [x.id, { connected: x.connected }])), [fresh, o.resources]);
  const natives = useMemo(() => {
    const own = (o.published?.types ?? []).filter((x) => x.origin === "native" && !x.retired).map((x) => fullTypeName(o.layer, o.slug, x.name));
    const uses = new Set(o.layer === "scenario" ? (o.published?.uses ?? []) : []);
    const used = (o.core?.types ?? []).filter((x) => uses.has(x.name) && x.origin === "native" && !x.retired).map((x) => x.name);
    return [...new Set([...own, ...used])];
  }, [o.published, o.layer, o.slug, o.core]);
  const [has, setHas] = useState<Record<string, boolean>>({});
  const key = natives.join(",");
  // 上传导入、所有者同意后（ConsentsPanel 的 ONTOLOGY_DATA_EVENT）重新查一次有没有对象
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((n) => n + 1);
    window.addEventListener(ONTOLOGY_DATA_EVENT, on);
    return () => window.removeEventListener(ONTOLOGY_DATA_EVENT, on);
  }, []);
  useEffect(() => {
    let live = true;
    for (const n of natives)
      queryObjects(n, { limit: 1 }).then(
        (r) => live && setHas((h) => ({ ...h, [n]: r.rows.length > 0 })),
        () => live && setHas((h) => ({ ...h, [n]: false })),
      );
    return () => {
      live = false;
    };
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  // 已同步到 Kumi 的来源类型（S 按需同步）：要先同步才能算的指标同步后按「可以计算」显示
  const [synced, setSynced] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    loadSyncs().then(
      (r) => live && setSynced(r.syncs.filter((v) => v.coveredFrom || v.kind === "snapshot").filter((v) => v.status !== "error" || v.rows > 0).map((v) => v.type)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [tick]);
  return useMemo<StatusEnv>(
    () => ({
      synced,
      integrations: fresh && (conns.loaded || !integrations.length) ? integrations : null,
      connections: { ...conns.map, ...mcpConns },
      settings: o.settings,
      actions: o.published?.actions ?? [],
      inUse: o.actionsInUse ?? [],
      // 没发布过的类型还没有对象
      hasData: (type) => (natives.includes(type) ? has[type] : false),
    }),
    [integrations, conns.loaded, conns.map, mcpConns, o.settings, has, natives, o.published, o.actionsInUse, synced],
  );
}
