import { useEffect, useState } from "react";
import { api } from "@/api";
import type { Resource } from "../../shared/types";
import { isSummary, pickFull } from "./fullResource";

/**
 * 编辑页、抽屉要全文时用：传入 bootstrap 里的那一份（可能是摘要），摘要时按需 GET /resources/:id，
 * 它的 updatedAt 变了（保存、别人改过、刷新）就重取。返回全文（还没取回时 undefined）与取失败的原因。
 */
export function useFullResource<T extends Resource>(r: T | undefined): { resource: T | undefined; error: string | null } {
  const [full, setFull] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const summary = isSummary(r);
  const key = r && summary ? `${r.id}@${r.updatedAt}` : "";
  useEffect(() => {
    if (!key || !r) return;
    let alive = true;
    setError(null);
    api<T>(`/resources/${r.id}`).then(
      (x) => alive && setFull(x),
      (e) => alive && setError((e as Error).message),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key 已经包含 id 与 updatedAt
  }, [key]);
  return { resource: pickFull(r, full), error };
}

/** 一次性取全文（复制、批量改模型这类「读最新再写」的操作）：本来就是全文就直接用 */
export const fetchFullResource = <T extends Resource>(r: T): Promise<T> => (isSummary(r) ? api<T>(`/resources/${r.id}`) : Promise.resolve(r));
