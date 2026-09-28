import { useEffect, useMemo, useState } from "react";
import type { Resource } from "../../../shared/types";
import { buildMcpNameMap, createLabeler, type Labeler } from "./labels";

/** MCP 工具名需要异步算 SHA-256；算出来之前先按内部名显示，算完自动刷新。 */
export function useToolLabeler(resources: Resource[]): Labeler {
  const [mcp, setMcp] = useState<Map<string, string>>(() => new Map());
  const key = resources
    .filter((r) => r.kind === "mcp")
    .map((r) => `${r.id}:${r.updatedAt}`)
    .join("|");
  useEffect(() => {
    let live = true;
    void buildMcpNameMap(resources).then((m) => live && setMcp(m));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 MCP 资源变化时重算
  }, [key]);
  return useMemo(() => createLabeler(resources, mcp), [resources, mcp]);
}
