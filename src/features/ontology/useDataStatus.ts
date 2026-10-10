/**
 * 页面上用的数据状态（dataStatus.ts 的判断 + 取数）：集成列表来自页面数据（bootstrap 的 resources），连接状态按 id 批量取
 * （窗口回到前台、授权完成时自动刷新），人工维护的类型各查一条看有没有实例。
 */
import { useEffect, useMemo, useState } from "react";
import { useIntegrationConnections } from "@/features/connections/integrations/api";
import type { IntegrationConfig, Resource } from "../../../shared/types";
import type { Layer, OntologyDef } from "../../../shared/ontology/types.ts";
import { queryObjects } from "./api";
import type { IntegrationLite, StatusEnv } from "./dataStatus";
import { fullTypeName } from "./objectsModel";

export function integrationsOf(resources: Resource[]): IntegrationLite[] {
  return resources
    .filter((r) => r.kind === "integration")
    .map((r) => {
      const c = (r.data ?? {}) as Partial<IntegrationConfig>;
      return { id: r.id, slug: c.slug ?? "", ready: c.status === "ready", actions: (c.actions ?? []).map((a) => a.name) };
    })
    .filter((x) => x.slug);
}

export function useDataStatus(o: { resources: Resource[]; layer: Layer; slug: string; published: OntologyDef | null; settings: Record<string, string> }): StatusEnv {
  const integrations = useMemo(() => integrationsOf(o.resources), [o.resources]);
  const conns = useIntegrationConnections(integrations.map((x) => x.id));
  const natives = useMemo(() => (o.published?.types ?? []).filter((x) => x.origin === "native" && !x.retired).map((x) => fullTypeName(o.layer, o.slug, x.name)), [o.published, o.layer, o.slug]);
  const [has, setHas] = useState<Record<string, boolean>>({});
  const key = natives.join(",");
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
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo<StatusEnv>(
    () => ({
      integrations: conns.loaded || !integrations.length ? integrations : null,
      connections: conns.map,
      settings: o.settings,
      // 没发布过的类型还没有实例
      hasData: (type) => (natives.includes(type) ? has[type] : false),
    }),
    [integrations, conns.loaded, conns.map, o.settings, has, natives],
  );
}
