import { useCallback, useEffect, useState } from "react";
import { LayoutPanelTop, RotateCcw, Save } from "lucide-react";
import { toast } from "sonner";
import type { ResourceVersion } from "../../../../shared/types";
import { api } from "@/api";
import { go } from "@/app/useRoute";
import { AssetFrame } from "@/components/AssetFrame";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { getLpComponent, updateLpComponent, type LpComponentRecord } from "../api";

type Code = { html: string; css: string; js: string };

/** 组件预览文档：HTML + 样式 + 脚本（跑在 AssetFrame 的沙箱里，和落地页画布里的组件沙箱一样拿不到登录态） */
export function componentPreviewHtml(c: Code): string {
  const js = c.js.replace(/<\/script/gi, "<\\/script");
  const css = c.css.replace(/<\/style/gi, "<\\/style");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0}${css}</style></head><body>${c.html}<script>${js}</script></body></html>`;
}

/**
 * 落地页组件（资产类型 lp_component，设计 §16）的详情：预览、HTML / CSS / JS（能编辑的人可以改，改了存成新版本）、
 * 被哪些落地页用着、以前的版本（可以回到某一版 = 用那一版的内容再存一次）。分享、重命名、删除在资产页头上（OtherAssetPage）。
 * 已发布的落地页用的是发布那一刻的组件内容，改组件后重新发布才会更新。
 */
export function LpComponentView({ assetId, onChanged }: { assetId: string; onChanged: () => void }) {
  const [rec, setRec] = useState<LpComponentRecord | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Code | null>(null);
  const [part, setPart] = useState<keyof Code>("html");
  const [saving, setSaving] = useState(false);
  const [versions, setVersions] = useState<ResourceVersion<Code & { settings?: unknown; defaultSettings?: unknown }>[] | null>(null);
  const [restoring, setRestoring] = useState<ResourceVersion<Code & { settings?: unknown; defaultSettings?: unknown }> | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await getLpComponent(assetId);
      setRec(r);
      setDraft({ html: r.html, css: r.css, js: r.js });
      setVersions(await api<ResourceVersion<Code>[]>(`/resources/${encodeURIComponent(assetId)}/versions`).catch(() => []));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [assetId]);
  useEffect(() => void load(), [load]);
  if (error) return <p role="alert" className="m-0 text-ui text-err-fg">{error}</p>;
  if (!rec || !draft) return <Skeleton className="h-64 w-full" />;
  const canEdit = rec.permission === "edit" || rec.permission === "manage";
  const dirty = draft.html !== rec.html || draft.css !== rec.css || draft.js !== rec.js;
  const save = async (code: Code, settings = rec.settings, defaults: unknown = rec.defaultSettings) => {
    setSaving(true);
    try {
      await updateLpComponent(assetId, { name: rec.name, ...code, settings, defaultSettings: defaults });
      toast.success(t("组件已保存"));
      await load();
      onChanged();
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mx-auto flex max-w-[1040px] flex-col gap-6" data-lp-component-view>
      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-ui font-medium text-ink">{t("预览")}</h2>
        <div className="h-[360px] overflow-hidden rounded-md border border-border-soft bg-paper">
          <AssetFrame title={t("组件预览")} content={componentPreviewHtml(draft)} />
        </div>
        <p className="m-0 text-caption text-ink-3">{t("已发布的落地页用的是发布那一刻的组件内容；改了组件，落地页重新发布才会更新。")}</p>
      </section>
      <section className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h2 className="m-0 flex-1 text-ui font-medium text-ink">{t("代码")}</h2>
          <Segmented
            aria-label={t("代码")}
            value={part}
            onChange={setPart}
            options={[
              { value: "html", label: "HTML" },
              { value: "css", label: "CSS" },
              { value: "js", label: "JS" },
            ]}
          />
        </div>
        <Textarea
          value={draft[part]}
          readOnly={!canEdit}
          onChange={(e) => setDraft({ ...draft, [part]: e.target.value })}
          spellCheck={false}
          rows={14}
          className="font-mono text-caption"
          aria-label={part.toUpperCase()}
          data-lp-component-code={part}
        />
        {canEdit && (
          <div className="flex items-center justify-end gap-2">
            {dirty && (
              <Button variant="ghost" onClick={() => setDraft({ html: rec.html, css: rec.css, js: rec.js })} disabled={saving}>
                {t("放弃改动")}
              </Button>
            )}
            <Button onClick={() => void save(draft).catch((e) => toast.error(t("没保存上：{error}", { error: (e as Error).message })))} disabled={!dirty || saving} data-lp-component-save-code>
              {saving ? <Spinner className="size-3.5" /> : <Save />}
              {t("保存")}
            </Button>
          </div>
        )}
        {rec.settings.length > 0 && <p className="m-0 text-caption text-ink-3">{t("设置项：{list}", { list: rec.settings.map((s) => s.id).join("、") })}</p>}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-ui font-medium text-ink">{t("被这些落地页用着")}</h2>
        {rec.usedBy.length === 0 ? (
          <p className="m-0 text-caption text-ink-3">{t("还没有落地页用它。在落地页编辑器左栏「组件」里点它就能插入。")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {rec.usedBy.map((p) => (
              <li key={p.id}>
                <button type="button" className="relative hit-area flex items-center gap-2 rounded-md px-2 py-1 text-ui text-ink hover:bg-hover" onClick={() => go({ name: "landingPageEdit", id: p.id })}>
                  <LayoutPanelTop aria-hidden className="size-4 text-ink-3" />
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-ui font-medium text-ink">{t("以前的版本")}</h2>
        {!versions ? (
          <Skeleton className="h-12 w-full" />
        ) : versions.length === 0 ? (
          <p className="m-0 text-caption text-ink-3">{t("还没有改过。每次保存都会留一版。")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {versions.map((v) => (
              <li key={v.id} className="flex items-center gap-2 rounded-md border border-border-soft px-3 py-1.5 text-caption text-ink-2">
                <span className="tabular-nums">{t("第 {v} 版", { v: v.version })}</span>
                <span className="flex-1 text-ink-3">{formatFullTime(v.createdAt)}</span>
                {canEdit && (
                  <Button variant="ghost" size="sm" onClick={() => setRestoring(v)}>
                    <RotateCcw />
                    {t("回到这一版")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <ConfirmDialog
        open={!!restoring}
        onClose={() => setRestoring(null)}
        title={t("回到第 {v} 版？", { v: restoring?.version ?? 0 })}
        description={t("用第 {v} 版的内容再存一次（现在的内容也会留成一版）。已发布的落地页要重新发布才会用上。", { v: restoring?.version ?? 0 })}
        confirmLabel={t("回到这一版")}
        tone="primary"
        errorPrefix={t("没能回到这一版：")}
        onConfirm={async () => {
          if (!restoring) return;
          const d = restoring.data;
          await save({ html: d.html ?? "", css: d.css ?? "", js: d.js ?? "" }, (d.settings as never) ?? rec.settings, d.defaultSettings ?? rec.defaultSettings);
        }}
      />
    </div>
  );
}
