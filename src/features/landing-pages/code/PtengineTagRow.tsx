import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { getDomain, type DomainView } from "@/features/domains/api";
import { useDomainList } from "@/features/domains/DomainList";
import { displayHost } from "@/features/domains/model";
import { ptengineProfile } from "@/features/ptengine/api";

/** 代码里有没有这个档案的 Ptengine 追踪代码（地址里带 /<sid>.js 的 ptengine 脚本，或旧版 setAccount,<sid>）；与服务端去重同一个口径的简化版，只用来写提示 */
export function hasSameTag(codes: string[], sid: string): boolean {
  const esc = sid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tag = new RegExp(`ptengine[^"'\\s>]*/${esc}\\.js\\b`, "i");
  const legacy = new RegExp(`setAccount\\s*,\\s*['"]?${esc}(?![A-Za-z0-9_])`, "i");
  return codes.some((c) => {
    const bare = c.replace(/<!--[\s\S]*?-->/g, "");
    return tag.test(bare) || legacy.test(bare);
  });
}

/**
 * 代码标签里只读的一行「Ptengine 追踪代码 · 来自档案『英国站』」（设计 2026-11-22-domains.md §7 F-1；静态稿 p1-06）：
 * 页面发在绑了档案的客户域名上时，发布时自动带上那个档案的追踪代码，不用在这里加；代码标签里已经手动加了同一档案的代码就不重复加。
 * 文件夹（folder）只写一句规则。平台没配齐自定义域名时不显示。
 */
export function PtengineTagRow({ domainId, codes, folder = false }: { domainId?: string | null; codes: string[]; folder?: boolean }) {
  const domains = useDomainList(false);
  const [view, setView] = useState<DomainView | null>(null);
  const [sid, setSid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    setView(null);
    setSid(null);
    setError(null);
    if (!domainId) return;
    let live = true;
    void getDomain(domainId).then(
      (v) => {
        if (!live) return;
        setView(v);
        if (v.profile) void ptengineProfile(v.profile.id).then((p) => live && setSid(p.sid), () => undefined);
      },
      (e) => live && setError((e as Error).message),
    );
    return () => void (live = false);
  }, [domainId, nonce]);
  if (!domains.enabled && !domainId) return null;
  const host = view ? displayHost(view.host, view.unicode).primary : "";
  const dup = !!sid && hasSameTag(codes, sid);
  let line: string;
  if (folder || !domainId) line = folder ? t("这个文件夹里的页面发到绑了 Ptengine 档案的域名时，自动带上那个档案的追踪代码，不用在这里添加") : t("页面发到绑了 Ptengine 档案的域名后自动带上，不用在这里添加");
  else if (error)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-border-soft bg-surface-2 px-2.5 py-2 text-micro text-err-fg" data-lp-ptengine-tag="error">
        <span className="min-w-0 flex-1">{t("Ptengine 追踪代码的情况没取到：{error}", { error })}</span>
        <Button size="sm" variant="secondary" onClick={() => setNonce((n) => n + 1)}>
          {t("重试")}
        </Button>
      </div>
    );
  else if (!view) line = t("正在读取…");
  else if (!view.profile) line = t("{host} 没绑 Ptengine 档案：不会自动带追踪代码", { host });
  else line = t("来自档案「{name}」· 发到 {host} 时自动带上", { name: view.profile.name ?? t("看不到的档案"), host });
  return (
    <div className="flex items-start gap-2 rounded-md border border-border-soft bg-surface-2 px-2.5 py-2" data-lp-ptengine-tag={dup ? "dup" : view?.profile ? "auto" : "rule"}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-caption font-medium text-ink">{t("Ptengine 追踪代码")}</span>
        <span className="text-micro [overflow-wrap:anywhere] text-ink-3">{line}</span>
        {dup && <span className="text-micro text-ink-3">{t("代码标签里已有你手动加的同一档案的代码，发布时不重复加")}</span>}
      </div>
      {/* 域名没绑档案时不会自动带，不挂「自动」 */}
      {!(domainId && view && !view.profile) && (
        <Badge variant="neutral" className="shrink-0 text-micro">
          {t("自动")}
        </Badge>
      )}
    </div>
  );
}
