import { useEffect, useId, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { IMAGE_ASPECTS, IMAGE_PROMPT_MAX, OG_SIZE, type ImageAspect } from "../../../../shared/images-gen.ts";
import { CandidateGrid, NoImageGen } from "./CandidateGrid";
import { useImageGenCapability, useImageGeneration, type GeneratedImage, type ImageAspectInput } from "./useImageGeneration";

export type GeneratePreset = {
  /** 预填的描述（分享图：按页面标题与描述拼好） */
  prompt?: string;
  /** 固定比例（分享图 og = 1200×630）；不给时让用户选 */
  aspect?: ImageAspectInput;
  /** 在哪份资产里用（落地页…）：只用于权限与计量来源；出的图归发起人，用上时才登记为那份资产的引用 */
  ownerAssetId?: string | null;
  /** 有设计规范时可以用它的品牌色 */
  designSpecId?: string | null;
};

export const ASPECT_LABEL: Record<ImageAspect, string> = {
  "1:1": t("1:1 方图"),
  "4:3": t("4:3 横图"),
  "3:4": t("3:4 竖图"),
  "16:9": t("16:9 宽屏"),
  "9:16": t("9:16 竖屏"),
};

/** 提示词框的键位：回车生成、Shift+回车换行（输入法组字中不算） */
export const submitOnEnter = (e: React.KeyboardEvent, run: () => void) => {
  if (e.key === "Enter" && !e.shiftKey && !(e.nativeEvent as { isComposing?: boolean }).isComposing) {
    e.preventDefault();
    run();
  }
};

/** 人像规则（设计 §6）：界面上说清楚 */
export const PEOPLE_HINT = () => t("画面里有人物时只做构图与氛围（背影、剪影、局部），不合成真人脸；要用真人照片，请从图片资产里选。");

/**
 * 统一选图器的「生成」页签（设计 §6「同一能力也用于」）：写描述 → 比例 / 张数 /（有设计规范时）品牌色 → 生成 → 逐张出来 → 点选 → 「使用这张图片」。
 * 生成的图已经存进图片资产（标「AI 生成」），选中后由选图器的底栏按钮用上。没有能出图的连接时是说明 + 去设置。
 */
export function GenerateTab({ open, preset, onChosen, onNavigate }: { open: boolean; preset?: GeneratePreset; onChosen: (img: GeneratedImage | null) => void; onNavigate: () => void }) {
  const cap = useImageGenCapability(open);
  const gen = useImageGeneration();
  const [prompt, setPrompt] = useState(preset?.prompt ?? "");
  const [aspect, setAspect] = useState<ImageAspect>("4:3");
  const [count, setCount] = useState<"1" | "2" | "3">(preset?.aspect === "og" ? "2" : "3");
  const [useSpec, setUseSpec] = useState(!!preset?.designSpecId);
  const [active, setActive] = useState(-1);
  const ids = { prompt: useId(), aspect: useId(), spec: useId() };
  useEffect(() => setPrompt(preset?.prompt ?? ""), [preset?.prompt]);
  // 选中的那张（已出图的）告诉选图器；换一轮 / 那格重试时取消选中
  const chosen = active >= 0 && gen.candidates[active]?.status === "done" ? (gen.candidates[active] as { image: GeneratedImage }).image : null;
  useEffect(() => onChosen(chosen), [chosen?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps
  // 每一轮第一张出来时选上它（画布 / 底栏直接可用）；之后用户自己切（包括切回原图）不再改
  const autoPicked = useRef(false);
  useEffect(() => {
    if (gen.busy && !gen.candidates.some((c) => c.status === "done")) autoPicked.current = false;
    if (autoPicked.current) return;
    const first = gen.candidates.findIndex((c) => c.status === "done");
    if (first < 0) return;
    autoPicked.current = true;
    setActive(first);
  }, [gen.busy, gen.candidates]);

  if (cap.available === null)
    return (
      <div className="flex justify-center py-8">
        <Spinner label={t("正在加载…")} />
      </div>
    );
  if (!cap.available) return <NoImageGen onNavigate={onNavigate} canConfigure={cap.canConfigure} />;

  const fixed = preset?.aspect === "og";
  const run = () => {
    if (!prompt.trim() || gen.busy) return;
    setActive(-1);
    void gen.generate({ prompt: prompt.trim(), aspect: fixed ? "og" : aspect, ownerAssetId: preset?.ownerAssetId ?? null, designSpecId: useSpec ? (preset?.designSpecId ?? null) : null }, Number(count));
  };
  return (
    <div className="flex flex-col gap-3" data-image-gen-tab>
      <label htmlFor={ids.prompt} className="sr-only">
        {t("想要什么样的图")}
      </label>
      <Textarea
        id={ids.prompt}
        value={prompt}
        maxLength={IMAGE_PROMPT_MAX}
        rows={3}
        disabled={gen.busy}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => submitOnEnter(e, run)}
        placeholder={t("描述想要的画面：主体、场景、光线、构图，例如「浅金色背景上的精华瓶，柔和晨光，左侧留白」")}
        data-image-gen-prompt
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {fixed ? (
          <span className="text-caption text-ink-3">{t("分享图 {w}×{h}", { w: OG_SIZE.width, h: OG_SIZE.height })}</span>
        ) : (
          <Select value={aspect} onValueChange={(v) => setAspect(v as ImageAspect)} disabled={gen.busy}>
            <SelectTrigger size="sm" className="w-auto" aria-label={t("比例")} id={ids.aspect}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {IMAGE_ASPECTS.map((a) => (
                <SelectItem key={a} value={a}>
                  {ASPECT_LABEL[a]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Segmented
          aria-label={t("出几张")}
          value={count}
          onChange={setCount}
          options={[
            { value: "1", label: t("1 张") },
            { value: "2", label: t("2 张") },
            { value: "3", label: t("3 张") },
          ]}
        />
        {preset?.designSpecId && (
          <label htmlFor={ids.spec} className="flex items-center gap-1.5 text-caption text-ink-2">
            <Checkbox id={ids.spec} checked={useSpec} onCheckedChange={(v) => setUseSpec(!!v)} disabled={gen.busy} />
            {t("用设计规范的颜色")}
          </label>
        )}
        <Button size="sm" className="ml-auto" disabled={!prompt.trim() || gen.busy} onClick={run} data-image-gen-run>
          {gen.busy ? <Spinner className="size-3.5" /> : <Sparkles />}
          {gen.busy ? t("正在生成…") : gen.candidates.length ? t("再生成一轮") : t("生成")}
        </Button>
      </div>
      <p className="m-0 text-micro text-ink-3">{PEOPLE_HINT()}</p>
      {gen.failure && (
        <p role="alert" className="m-0 rounded-md bg-err-surface px-3 py-2 text-caption text-err-fg">
          {gen.failure.message}
        </p>
      )}
      {gen.candidates.length > 0 && (
        <CandidateGrid candidates={gen.candidates} active={active} onActive={setActive} onRetry={(i) => (i === active && setActive(-1), void gen.retry(i))} aspect={fixed ? "1200/630" : aspect.replace(":", "/")} />
      )}
      {gen.candidates.some((c) => c.status === "done") && <p className="m-0 text-micro text-ink-3">{t("生成的图都已存进图片资产（来源「AI 生成」），没用上的也能以后再用。")}</p>}
    </div>
  );
}
