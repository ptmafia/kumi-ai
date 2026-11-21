import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, Images, Sparkles, Undo2, X } from "lucide-react";
import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import {
  lengthHint, mergeKeywords, preflightOf, scoreBand, SEO_DESCRIPTION_MAX, SEO_DESCRIPTION_SUGGEST, SEO_TITLE_MAX, SEO_TITLE_SUGGEST,
  type PreflightKey, type SeoPatch,
} from "../../../../shared/landing-pages/seo.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Section } from "@/features/forms/publish/ui";
import { ImagePicker } from "@/features/images/ImagePicker";
import { Thumb } from "@/features/images/ImageTile";
import { updateLandingSettings } from "../api";
import { AiCheck, undoableRevs, undoAiChange, useSeoAi, type SeoAi } from "./AiCheck";
import { SerpPreview } from "./SerpPreview";
import { ShareCard } from "./ShareCard";

const FIELD_ID: Record<PreflightKey, string> = { title: "lp-seo-title", description: "lp-seo-description", keywords: "lp-seo-keywords", favicon: "lp-seo-favicon", ogImage: "lp-seo-og-image" };

/**
 * 发布页的「SEO 与分享」页签（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §2，静态稿 01）：
 * 左边 预检（分数、缺项、可跳过的提醒）· 搜索结果与浏览器标签（标题、描述、关键词、网站图标、收录、规范地址；「AI 按页面内容写」）· 分享卡片；
 * 右边 搜索结果与分享卡的实时预览 · AI 体检（关闭收录时不显示）。改了立即保存（失焦 / 回车 / 选完图），随下一次发布进版本。
 */
export function SeoSection({ record, canEdit, onRecord }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void }) {
  const seo = record.settings.seo;
  const [skipped, setSkipped] = useState<Set<PreflightKey>>(new Set());
  const pf = preflightOf(seo, { defaultFavicon: !!record.defaultFaviconUrl, skipped });
  const url = record.url ?? record.planned.url;
  const favicon = seo.faviconUrl || record.defaultFaviconUrl;
  // AI 写 / AI 体检 / 一键优化的后台任务状态（两块共用一份轮询）
  const ai = useSeoAi(record, onRecord);
  const save = async (patch: SeoPatch, ok?: string) => {
    try {
      onRecord(await updateLandingSettings(record.id, { seo: patch }));
      if (ok) toast.success(ok);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };
  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]" data-lp-seo>
      <div className="flex min-w-0 flex-col gap-4">
        <PreflightCard pf={pf} skipped={skipped} onSkip={(k) => setSkipped((s) => new Set(s.has(k) ? [...s].filter((x) => x !== k) : [...s, k]))} />
        <SearchCard record={record} canEdit={canEdit} onRecord={onRecord} save={save} ai={ai} />
        <ShareSettingsCard record={record} canEdit={canEdit} save={save} />
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <h3 className="m-0 text-caption font-medium text-ink-3">{t("预览")}</h3>
        {/* 宽屏在右栏上下排；窄时两张预览并排，分享卡不至于撑满整行 */}
        <div className="grid min-w-0 grid-cols-1 items-start gap-3 md:grid-cols-2 xl:grid-cols-1">
          <SerpPreview seo={seo} url={url} favicon={favicon} />
          <ShareCard seo={seo} url={url} />
        </div>
        {!seo.noIndex && <AiCheck record={record} canEdit={canEdit} onRecord={onRecord} ai={ai} />}
      </div>
    </div>
  );
}

const PF_LABEL: Record<PreflightKey, () => string> = {
  title: () => t("页面标题"),
  description: () => t("描述"),
  keywords: () => t("关键词"),
  favicon: () => t("网站图标"),
  ogImage: () => t("分享图"),
};

/** 预检：分数 = 100 − 没跳过的缺项权重（标题 20，其余各 5）；标题是阻止项、不能跳过 */
function PreflightCard({ pf, skipped, onSkip }: { pf: ReturnType<typeof preflightOf>; skipped: Set<PreflightKey>; onSkip: (k: PreflightKey) => void }) {
  const band = scoreBand(pf.score);
  const tone = band === "good" ? "text-ok-fg" : band === "mid" ? "text-warn-fg" : "text-err-fg";
  return (
    <Section
      title={t("发布前预检")}
      description={pf.blocked ? t("页面标题没填，填上才能发布；其余缺项只是提醒，可以跳过。") : pf.failed ? t("缺的几项不挡发布，补上搜索结果和分享时更好看。") : t("都填好了。")}
      actions={
        <span className={cn("text-title-sm font-semibold tabular-nums", tone)} data-lp-preflight-score={pf.score} aria-label={t("预检分数 {n}", { n: pf.score })}>
          {pf.score}
          <span className="ml-0.5 text-caption font-normal text-ink-3">/100</span>
        </span>
      }
    >
      <ul className="m-0 flex list-none flex-col p-0" data-lp-preflight>
        {pf.items.map((i) => (
          <li key={i.key} className="flex min-h-10 min-w-0 items-center gap-2 border-t border-divider py-1 first:border-t-0" data-lp-preflight-item={i.key} data-ok={i.ok || undefined}>
            {i.ok ? <CircleCheck aria-hidden className="size-4 shrink-0 text-ok-fg" /> : <CircleAlert aria-hidden className={cn("size-4 shrink-0", i.blocking ? "text-err-fg" : i.skipped ? "text-ink-4" : "text-warn-fg")} />}
            <span className={cn("min-w-0 flex-1 text-ui", i.skipped ? "text-ink-3 line-through" : "text-ink")}>{PF_LABEL[i.key]()}</span>
            <span className="shrink-0 text-caption text-ink-3">{i.ok ? t("已填") : i.blocking ? t("没填，不能发布") : i.skipped ? t("已跳过") : t("没填（−{n}）", { n: i.weight })}</span>
            {!i.ok && (
              <Button variant="ghost" size="sm" onClick={() => document.getElementById(FIELD_ID[i.key])?.focus()}>
                {t("去填")}
              </Button>
            )}
            {!i.ok && !i.blocking && (
              <Button variant="ghost" size="sm" onClick={() => onSkip(i.key)} data-lp-preflight-skip={i.key}>
                {skipped.has(i.key) ? t("不跳过") : t("跳过")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** 长度提示：「32 / 建议 30–60 字符 · 偏短」 */
function Counter({ n, max, suggest }: { n: number; max: number; suggest: [number, number] }) {
  const h = lengthHint(n, suggest);
  return (
    <span className={cn("text-micro tabular-nums", h === "short" || h === "long" ? "text-warn-fg" : "text-ink-3")}>
      {t("{n} / 建议 {min}–{max} 字符", { n, min: suggest[0], max: suggest[1] })}
      {h === "short" && <span> · {t("偏短")}</span>}
      {h === "long" && <span> · {t("偏长")}</span>}
      {n >= max && <span> · {t("最多 {max}", { max })}</span>}
    </span>
  );
}

/** 一行：左边名字，右边控件（窄时上下排） */
function Row({ label, htmlFor, children, hint }: { label: ReactNode; htmlFor?: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-1 border-t border-divider pt-3 first:border-t-0 first:pt-0 sm:grid-cols-[6rem_minmax(0,1fr)]">
      <Label htmlFor={htmlFor} className="pt-1.5 text-ui text-ink-3">
        {label}
      </Label>
      <div className="flex min-w-0 flex-col gap-1">
        {children}
        {hint}
      </div>
    </div>
  );
}

/** 文字字段：本地编辑，失焦或回车（单行）保存；服务端的值变了（AI 写、撤回）跟着换 */
function useField(value: string) {
  const [v, setV] = useState(value);
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setV(value);
    }
  }, [value]);
  return [v, setV] as const;
}

type Save = (patch: SeoPatch, ok?: string) => Promise<boolean>;

function SearchCard({ record, canEdit, onRecord, save, ai }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void; save: Save; ai: SeoAi }) {
  const seo = record.settings.seo;
  const [title, setTitle] = useField(seo.title);
  const [desc, setDesc] = useField(seo.description);
  const [canonical, setCanonical] = useField(seo.canonical);
  const [kw, setKw] = useState("");
  const [picker, setPicker] = useState(false);
  const ids = { canonical: useId(), index: useId() };
  // 在后台跑：发起后按钮显示进行中，离开再回来仍看得到；做完了留一行结果与「撤回」（直到之后有别的改动）
  const busy = ai.running("write");
  const writeTask = ai.state?.tasks.write;
  const writeRevs = undoableRevs(writeTask, record);
  const addKeywords = async (input: string) => {
    const next = mergeKeywords(seo.keywords, input);
    setKw("");
    if (next.length !== seo.keywords.length) await save({ keywords: next });
  };
  const titleEmpty = !title.trim();
  return (
    <Section
      title={t("搜索结果与浏览器标签")}
      description={t("搜索结果、浏览器标签和收藏夹里显示的内容。")}
      actions={
        canEdit && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void ai.start("write")} data-lp-seo-ai-write title={t("读当前草稿，一次写好标题、描述和关键词；写完可以撤回")}>
            {busy ? <Spinner className="size-3.5" /> : <Sparkles />}
            {busy ? t("AI 正在读页面…") : t("AI 按页面内容写")}
          </Button>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-3">
        {canEdit && (writeRevs || writeTask?.status === "failed" || (writeTask?.status === "done" && !!writeTask.notes?.length)) && (
          <div className={cn("flex flex-wrap items-center gap-2 rounded-md px-3 py-1.5 text-caption", writeTask?.status === "failed" ? "bg-err-bg text-err-fg" : "bg-surface-2 text-ink-2")} data-lp-seo-ai-result>
            <span className="min-w-0 flex-1">
              {writeTask?.status === "failed" ? t("AI 没写成：{error}", { error: writeTask.error ?? "" }) : writeRevs ? t("AI 写好了标题、描述和关键词") : ""}
              {writeTask?.status === "done" && !!writeTask.notes?.length && <span className="ml-1 text-warn-fg">{writeTask.notes.join(" ")}</span>}
            </span>
            {writeRevs && (
              <Button variant="ghost" size="sm" onClick={() => void undoAiChange(record, writeRevs, onRecord)} data-lp-seo-ai-undo>
                <Undo2 />
                {t("撤回")}
              </Button>
            )}
          </div>
        )}
        <Row label={t("页面标题")} htmlFor={FIELD_ID.title} hint={<div className="flex flex-wrap justify-between gap-2">{titleEmpty ? <span className="text-micro text-err-fg">{t("必填：没填不能发布")}</span> : <span />}<Counter n={[...title].length} max={SEO_TITLE_MAX} suggest={SEO_TITLE_SUGGEST} /></div>}>
          <Input
            id={FIELD_ID.title}
            value={title}
            maxLength={SEO_TITLE_MAX}
            disabled={!canEdit}
            aria-invalid={titleEmpty || undefined}
            placeholder={t("例如：CICA 7 日修护精华 | 敏感肌也能用的舒缓试用装")}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() !== seo.title && void save({ title })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            data-lp-seo-field="title"
          />
        </Row>
        <Row label={t("描述")} htmlFor={FIELD_ID.description} hint={<div className="flex justify-end"><Counter n={[...desc].length} max={SEO_DESCRIPTION_MAX} suggest={SEO_DESCRIPTION_SUGGEST} /></div>}>
          <Textarea
            id={FIELD_ID.description}
            value={desc}
            maxLength={SEO_DESCRIPTION_MAX}
            disabled={!canEdit}
            rows={3}
            placeholder={t("谁用、多久见效、价格与承诺，一两句说清")}
            onChange={(e) => setDesc(e.target.value.replace(/\n/g, " "))}
            onBlur={() => desc.trim() !== seo.description && void save({ description: desc })}
            data-lp-seo-field="description"
          />
        </Row>
        <Row label={t("关键词")} htmlFor={FIELD_ID.keywords} hint={<span className="text-micro text-ink-3">{t("逗号分隔，回车添加；按原样保留大小写与顺序")}</span>}>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-border-strong bg-surface px-1.5 py-1 focus-within:shadow-focus" data-lp-seo-keywords>
            {seo.keywords.map((k) => (
              <span key={k} className="inline-flex max-w-full items-center gap-1 rounded-xs bg-surface-2 py-0.5 pr-0.5 pl-2 text-caption text-ink">
                <span className="truncate">{k}</span>
                {canEdit && (
                  <button type="button" className="hit-area relative rounded-xs p-0.5 text-ink-3 hover:bg-hover hover:text-ink" aria-label={t("去掉 {k}", { k })} onClick={() => void save({ keywords: seo.keywords.filter((x) => x !== k) })}>
                    <X className="size-3" aria-hidden />
                  </button>
                )}
              </span>
            ))}
            <input
              id={FIELD_ID.keywords}
              className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-ui text-ink outline-none placeholder:text-ink-4 disabled:opacity-60"
              value={kw}
              disabled={!canEdit}
              placeholder={seo.keywords.length ? t("再加一个") : t("例如：积雪草精华, 敏感肌, 试用装")}
              onChange={(e) => {
                const v = e.target.value;
                if (/[,，]/.test(v)) void addKeywords(v);
                else setKw(v);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && kw.trim()) {
                  e.preventDefault();
                  void addKeywords(kw);
                } else if (e.key === "Backspace" && !kw && seo.keywords.length) void save({ keywords: seo.keywords.slice(0, -1) });
              }}
              onBlur={() => kw.trim() && void addKeywords(kw)}
            />
          </div>
        </Row>
        <Row
          label={t("网站图标")}
          htmlFor={FIELD_ID.favicon}
          hint={
            <span className="text-micro text-ink-3">
              {seo.faviconUrl ? t("发布时生成 32 / 180 两档") : record.defaultFaviconUrl ? t("用设计规范里的 Logo，发布时生成 32 / 180 两档") : t("建议用方形图；发布时生成 32 / 180 两档")}
            </span>
          }
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {(seo.faviconUrl || record.defaultFaviconUrl) && <Thumb src={(seo.faviconUrl || record.defaultFaviconUrl)!} alt={t("网站图标")} className="size-8 shrink-0 rounded-md border border-border-soft" />}
            {canEdit && (
              <Button id={FIELD_ID.favicon} variant="secondary" size="sm" onClick={() => setPicker(true)} data-lp-seo-favicon-pick>
                <Images />
                {seo.faviconUrl || record.defaultFaviconUrl ? t("换一张") : t("从图片资产选")}
              </Button>
            )}
            {canEdit && seo.faviconUrl && (
              <Button variant="ghost" size="sm" onClick={() => void save({ faviconUrl: "" })}>
                {record.defaultFaviconUrl ? t("改回设计规范 Logo") : t("移除")}
              </Button>
            )}
          </div>
          <ImagePicker open={picker} onClose={() => setPicker(false)} title={t("选网站图标")} description={t("建议用方形、背景干净的 Logo；发布时生成 32 / 180 两档。")} onPick={(img) => void save({ faviconUrl: img.url }, t("网站图标已更换"))} />
        </Row>
        <Row label={t("搜索引擎")} htmlFor={ids.index} hint={<span className="text-micro text-ink-3">{t("投放专用页可以关掉，避免和官网抢排名；关掉后不做 AI 体检。")}</span>}>
          <div className="flex items-center gap-2 pt-1">
            <Switch id={ids.index} checked={!seo.noIndex} disabled={!canEdit} onCheckedChange={(v) => void save({ noIndex: !v })} data-lp-seo-index />
            <span className="text-ui text-ink">{seo.noIndex ? t("不让搜索引擎收录") : t("允许收录")}</span>
          </div>
        </Row>
        <Row label={t("规范地址")} htmlFor={ids.canonical} hint={<span className="text-micro text-ink-3">{t("留空就是页面自己的地址；同样的内容放在几个地址时，填你希望被收录的那个。")}</span>}>
          <Input
            id={ids.canonical}
            value={canonical}
            disabled={!canEdit}
            inputMode="url"
            placeholder={record.url ?? record.planned.url}
            onChange={(e) => setCanonical(e.target.value.trim())}
            onBlur={async () => {
              if (canonical === seo.canonical) return;
              if (canonical && !/^https?:\/\/\S+$/i.test(canonical)) {
                toast.error(t("规范地址要以 https:// 开头"));
                setCanonical(seo.canonical);
                return;
              }
              await save({ canonical });
            }}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            className="font-mono text-caption"
          />
        </Row>
      </div>
    </Section>
  );
}

/** AI 生成分享图的预填描述：分享标题 / 描述（留空用页面的标题 / 描述、页面名称）；画面不放文字（卡片下方本来就显示标题） */
function sharePrompt(record: LandingPageRecord): string {
  const seo = record.settings.seo;
  const title = (seo.og.title || seo.title || record.name).trim();
  // 去掉描述末尾的句号等（预填句里自己再接句号）
  // i18n-ignore：结构 · 去掉末尾标点（与语言无关；没命中只是多一个句号）
  const desc = (seo.og.description || seo.description).trim().replace(/[。．.!！?？、,，\s]+$/u, "");
  return desc
    ? t("为「{title}」做一张社交分享横图：{description}。主体居中、背景干净，画面里不放文字。", { title, description: desc })
    : t("为「{title}」做一张社交分享横图。主体居中、背景干净，画面里不放文字。", { title });
}

function ShareSettingsCard({ record, canEdit, save }: { record: LandingPageRecord; canEdit: boolean; save: Save }) {
  const seo = record.settings.seo;
  const [title, setTitle] = useField(seo.og.title);
  const [desc, setDesc] = useField(seo.og.description);
  const [picker, setPicker] = useState<false | "library" | "generate">(false);
  const ids = { title: useId(), desc: useId() };
  return (
    <Section title={t("分享卡片")} description={t("链接发到 LINE、X、微信、Slack 时显示。")}>
      <div className="flex min-w-0 flex-col gap-3">
        <Row label={t("分享标题")} htmlFor={ids.title}>
          <Input
            id={ids.title}
            value={title}
            maxLength={SEO_TITLE_MAX}
            disabled={!canEdit}
            placeholder={seo.title || t("留空用页面标题")}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() !== seo.og.title && void save({ og: { title } })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
        </Row>
        <Row label={t("分享描述")} htmlFor={ids.desc}>
          <Input
            id={ids.desc}
            value={desc}
            maxLength={SEO_DESCRIPTION_MAX}
            disabled={!canEdit}
            placeholder={seo.description || t("留空用描述")}
            onChange={(e) => setDesc(e.target.value)}
            onBlur={() => desc.trim() !== seo.og.description && void save({ og: { description: desc } })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
        </Row>
        <Row label={t("分享图")} htmlFor={FIELD_ID.ogImage} hint={<span className="text-micro text-ink-3">{t("建议 1200×630；各应用会按自己的比例裁切")}</span>}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {seo.og.imageUrl && <Thumb src={seo.og.imageUrl} alt={t("分享图")} fit="cover" className="aspect-[1.91/1] w-24 shrink-0 rounded-md border border-border-soft" />}
            {canEdit && (
              <Button id={FIELD_ID.ogImage} variant="secondary" size="sm" onClick={() => setPicker("library")} data-lp-seo-og-pick>
                <Images />
                {seo.og.imageUrl ? t("换一张") : t("从图片资产选")}
              </Button>
            )}
            {canEdit && (
              <Button variant="secondary" size="sm" onClick={() => setPicker("generate")} data-lp-seo-og-generate>
                <Sparkles />
                {t("AI 生成分享图")}
              </Button>
            )}
            {canEdit && seo.og.imageUrl && (
              <Button variant="ghost" size="sm" onClick={() => void save({ og: { imageUrl: "" } })}>
                {t("移除")}
              </Button>
            )}
          </div>
          <ImagePicker
            open={!!picker}
            onClose={() => setPicker(false)}
            title={picker === "generate" ? t("AI 生成分享图") : t("选分享图")}
            description={picker === "generate" ? t("按页面的标题和描述出 1200×630 的分享图（不截首屏）；可以先改描述再生成。") : t("建议 1200×630 的横图，主体放在中间。")}
            initialMode={picker === "generate" ? "generate" : "library"}
            generate={{ ownerAssetId: record.id, aspect: "og", designSpecId: record.settings.designSpecId ?? null, prompt: sharePrompt(record) }}
            onPick={(img) => void save({ og: { imageUrl: img.url } }, t("分享图已更换"))}
          />
        </Row>
      </div>
    </Section>
  );
}
