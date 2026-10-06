import { useEffect, useState } from "react";
import { FileCode } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import { toHash } from "@/app/routes";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { AppAssetThumb, FileAssetThumb } from "./FileAsset";
import { AssetThumb } from "./AssetThumb";
import { assetCardMeta, assetSourceOptions, assetSourceOptionsKey, filterAssets, type Asset, type AssetSource } from "./model";

/** 资产库 #/assets（spec §11.1）：搜索、按来源 Agent 筛选、4 列缩略图网格。这一页没有写操作。 */
export function AssetsPage({ data }: { data: Bootstrap }) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<AssetSource>("all");
  const assets = data.resources.filter((r) => r.kind === "artifact") as Asset[];
  const options = assetSourceOptions(assets, data.resources);
  // 选中的来源已经没有资产了：回到"全部"。依赖用按内容算的 key，不直接放每次渲染都新建的 options（终审 M6）
  const optionsKey = assetSourceOptionsKey(options);
  useEffect(() => {
    if (!options.some((o) => o.value === source)) setSource("all");
  }, [optionsKey, source]);
  const list = filterAssets(assets, source, query, data.resources);

  return (
    <div data-thumb-root className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title="资产库"
        description="Agent 在会话里产出的 HTML 页面，以及沙箱里生成的文件与项目（pdf、图片、代码、项目 zip……）。"
        actions={assets.length > 0 ? <SearchInput value={query} onChange={setQuery} placeholder="搜索资产" className="w-56" /> : undefined}
      >
        {assets.length > 0 && <FilterChips aria-label="按来源筛选" value={source} onChange={setSource} options={options} />}
      </PageHeader>
      {assets.length === 0 ? (
        <EmptyState className="flex-none" icon={FileCode} title="还没有资产" description="在会话里让 Agent 产出 HTML 页面并保存，或让开了沙箱工具的 Agent 把生成的文件、写好的项目保存到资产库，就会留存在这里。" />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          className="flex-none"
          title={query.trim() ? `没有匹配"${query.trim()}"的资产` : "这个来源下还没有资产"}
          description={query.trim() ? "换个关键词，或者清空搜索查看全部。" : undefined}
          action={
            query.trim() ? (
              <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                清空搜索
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul aria-label="资产" className="mx-8 mt-1 mb-8 grid list-none grid-cols-4 gap-3.5 p-0">
          {list.map((a) => (
            <li key={a.id}>
              <a
                href={toHash(a.data.format === "app" ? { name: "app", ref: `res:${a.id}` } : { name: "asset", assetId: a.id })}
                className="flex flex-col overflow-hidden rounded-lg border border-border-soft bg-surface text-ink no-underline outline-none transition-colors duration-120 hover:border-border-strong focus-visible:shadow-focus"
              >
                {a.data.format === "app" ? <AppAssetThumb asset={a} /> : a.data.format === "file" ? <FileAssetThumb asset={a} /> : <AssetThumb title={a.name} content={a.data.content} />}
                <span className="flex flex-col px-3 py-2.5">
                  <span className="truncate text-ui font-semibold">{a.name}</span>
                  <span className="truncate text-caption text-ink-3">{assetCardMeta(a, data.resources)}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
