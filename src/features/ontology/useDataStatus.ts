/**
 * 页面上用的数据状态（dataStatus.ts 的判断 + 取数）：集成列表来自页面数据（bootstrap 的 resources），连接状态按 id 批量取
 * （窗口回到前台、授权完成时自动刷新），团队维护的类型各查一条看有没有对象。
 */
import { useEffect, useMemo, useState } from "react";
import { useIntegrationConnections } from "@/features/connections/integrations/api";
import type { IntegrationConfig, Resource } from "../../../shared/types";
import type { Layer, OntologyDef } from "../../../shared/ontology/types.ts";
import { api } from "@/api";
import { queryObjects } from "./api";
import type { IntegrationLite, StatusEnv } from "./dataStatus";
import { STANDARD_WRITE_ACTIONS, hasStandardWriteAction, writeScopeGranted } from "../../../shared/ontology/standard-actions.ts";
import { fullTypeName } from "./objectsModel";
import { ONTOLOGY_DATA_EVENT } from "./importModel";

export function integrationsOf(resources: Resource[]): IntegrationLite[] {
  return resources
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
        (r) => live && setFresh(r.filter((x) => x.kind === "integration")),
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
  const conns = useIntegrationConnections(integrations.map((x) => x.id));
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
  return useMemo<StatusEnv>(
    () => ({
      integrations: fresh && (conns.loaded || !integrations.length) ? integrations : null,
      connections: conns.map,
      settings: o.settings,
      actions: o.published?.actions ?? [],
      inUse: o.actionsInUse ?? [],
      // 没发布过的类型还没有对象
      hasData: (type) => (natives.includes(type) ? has[type] : false),
    }),
    [integrations, conns.loaded, conns.map, o.settings, has, natives, o.published, o.actionsInUse],
  );
}
