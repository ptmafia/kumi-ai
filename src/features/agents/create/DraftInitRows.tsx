/**
 * 摘要卡上按意图初始化的几项（2026-10-10 用户裁定「Agent 创建时，也通过对意图的理解按需初始化内容」）：
 * 提示词模板、运行（推理深度 + 运行限制档位）、评估用例。每一项都显示在卡片上、能改、能去掉，不悄悄加东西。
 * 收起时各占一行（1280×640 放得下）；改模板与评估用例在对话框里。
 */
import { useState } from "react";
import { FlaskConical, Plus, SquareSlash, X } from "lucide-react";
import { RUN_TIERS, RUN_TIER_KEYS, type DraftEvalCase, type DraftTemplate, type RunTier } from "../../../../shared/agent-draft.ts";
import type { AgentConfig } from "../../../../shared/types";
import { Pick } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { FIELD_LABEL, LIMITS, newAgentDraft, validateAgent } from "../model";
import { REASONING_OPTIONS, readableSeconds } from "../runtime";
import { PromptTemplatesEditor } from "../editor/BasicSections";
import type { AgentForm } from "../editor/useAgentForm";

/** 档位的显示名：「分析 · 60 轮 · 1 小时」 */
export const tierLabel = (k: RunTier): string =>
  t("{tier} · {turns} 轮 · {time}", { tier: t(RUN_TIERS[k].label), turns: RUN_TIERS[k].maxTurns, time: readableSeconds(RUN_TIERS[k].timeoutSeconds) });

/** 提示词模板：芯片（/名字，悬停说明）+ ×；「修改」打开与编辑页同一个编辑器 */
export function TemplatesRow({ templates, error, onChange }: { templates: DraftTemplate[]; error?: string; onChange: (v: DraftTemplate[]) => void }) {
  const [open, setOpen] = useState(false);
  // 编辑页的模板编辑器要一个表单：这里只给它模板这一项；错误与编辑页同一套校验（validateAgent），随改随显示
  const shown = Object.fromEntries(Object.entries(validateAgent({ ...newAgentDraft(), prompt: " ", promptTemplates: templates })).filter(([k]) => k.startsWith("promptTemplates")));
  const form = {
    draft: { promptTemplates: templates },
    set: (_k: "promptTemplates", v: DraftTemplate[]) => onChange(v),
    shown,
    touch: () => {},
  } as unknown as AgentForm;
  return (
    <div className="flex flex-col gap-1.5" data-draft-templates>
      <div className="flex flex-wrap items-center gap-1.5">
        {templates.map((tpl, i) => (
          <span key={`${tpl.name}-${i}`} title={tpl.description ? `/${tpl.name} · ${tpl.description}` : `/${tpl.name}`} className="inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-full border border-border-soft bg-surface-2 pr-0.5 pl-2.5 text-caption text-ink-2">
            <SquareSlash aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate font-mono">{`/${tpl.name}`}</span>
            {tpl.description && <span className="hidden min-w-0 truncate text-ink-3 sm:inline">{tpl.description}</span>}
            <button
              type="button"
              aria-label={t("移除「{name}」", { name: `/${tpl.name}` })}
              onClick={() => onChange(templates.filter((_, j) => j !== i))}
              className="relative hit-area inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-none hover:bg-hover focus-visible:shadow-focus"
            >
              <X aria-hidden className="size-3" />
            </button>
          </span>
        ))}
        {!templates.length && <span className="text-caption text-ink-3">{t("没有。反复做、格式固定的事（周报、复盘）可以加一个，会话里输入 / 调用。")}</span>}
        <Button
          variant="link"
          size="sm"
          onClick={() => {
            if (!templates.length) onChange([{ name: "", content: "" }]);
            setOpen(true);
          }}
        >
          {templates.length ? t("修改") : t("添加")}
        </Button>
      </div>
      {error && <FieldError>{error}</FieldError>}
      <Dialog open={open} onOpenChange={(o) => !o && setOpen(false)}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{FIELD_LABEL.promptTemplates}</DialogTitle>
            <DialogDescription>{t("会话里输入 /名字 调用；$1、$2 是使用时填的参数，输入框里显示成表单。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-col gap-3">
              <PromptTemplatesEditor form={form} readOnly={false} />
              {templates.length < LIMITS.promptTemplates && (
                <Button variant="secondary" size="sm" className="self-start" onClick={() => onChange([...templates, { name: "", content: "" }])}>
                  <Plus />
                  {t("添加模板")}
                </Button>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              onClick={() => {
                // 名字与正文都空的行是没填的空行：关掉时丢掉
                onChange(templates.filter((x) => x.name.trim() || x.content.trim()));
                setOpen(false);
              }}
            >
              {t("完成")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** 运行：推理深度（模型连接支持时）+ 运行限制档位；下面一行写起草的理由 */
export function RunRow({
  reasoning,
  showReasoning,
  runLimit,
  onReasoning,
  onTier,
}: {
  reasoning: { level: AgentConfig["reasoningLevel"]; reason: string } | null;
  showReasoning: boolean;
  runLimit: { tier: RunTier; reason: string };
  onReasoning: (level: AgentConfig["reasoningLevel"]) => void;
  onTier: (tier: RunTier) => void;
}) {
  const reasons = [showReasoning && reasoning?.reason, runLimit.reason].filter(Boolean) as string[];
  return (
    <div className="flex flex-col gap-1.5" data-draft-run>
      <div className="flex flex-wrap items-center gap-2">
        {showReasoning && (
          <div className="w-40">
            <Pick
              label={FIELD_LABEL.reasoningLevel}
              aria-label={FIELD_LABEL.reasoningLevel}
              value={reasoning?.level ?? "off"}
              onChange={(v) => onReasoning(v as AgentConfig["reasoningLevel"])}
              options={REASONING_OPTIONS.map((o) => ({ value: o.value, label: t("思考：{level}", { level: o.label }) }))}
            />
          </div>
        )}
        <div className="w-60">
          <Pick label={t("运行设置")} aria-label={t("运行设置")} value={runLimit.tier} onChange={(v) => onTier(v as RunTier)} options={RUN_TIER_KEYS.map((k) => ({ value: k, label: tierLabel(k) }))} />
        </div>
      </div>
      {reasons.length > 0 && <p className="m-0 line-clamp-2 text-caption text-ink-3">{reasons.join(" ")}</p>}
    </div>
  );
}

/** 评估用例：一行摘要（几条 · 起草生成，可修改），「查看与修改」打开对话框逐条改、删、加 */
export function EvalCasesRow({ cases, error, onChange }: { cases: DraftEvalCase[]; error?: string; onChange: (v: DraftEvalCase[]) => void }) {
  const [open, setOpen] = useState(false);
  const update = (i: number, patch: Partial<DraftEvalCase>) => onChange(cases.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div className="flex flex-col gap-1" data-draft-evals>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-2">
        <FlaskConical aria-hidden className="size-3.5 shrink-0 text-ink-3" />
        {cases.length ? (
          <span>{t("{n} 条 · 起草生成，可修改 · 创建后写进这个 Agent 的评估集，马上就能评估", { n: cases.length })}</span>
        ) : (
          <span className="text-ink-3">{t("没有。创建后也可以在「质量」里加。")}</span>
        )}
        <Button variant="link" size="sm" onClick={() => setOpen(true)}>
          {cases.length ? t("查看与修改") : t("添加")}
        </Button>
        {cases.length > 0 && (
          <Button variant="link" size="sm" onClick={() => onChange([])}>
            {t("都不要")}
          </Button>
        )}
      </div>
      {error && <FieldError>{error}</FieldError>}
      <Dialog open={open} onOpenChange={(o) => !o && setOpen(false)}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{t("测试用例")}</DialogTitle>
            <DialogDescription>{t("起草生成，可修改。每条是一个典型输入和好回答该有的要点；创建后写进这个 Agent 的评估集。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ol className="m-0 flex list-none flex-col gap-3 p-0">
              {cases.map((c, i) => (
                <li key={i} className="flex flex-col gap-2 rounded-lg border border-border-soft p-3" data-eval-case>
                  <div className="flex items-start gap-2">
                    <Textarea rows={2} value={c.input} maxLength={2000} aria-label={t("用例 {n} 输入", { n: i + 1 })} placeholder={t("用户会发的话")} onChange={(e) => update(i, { input: e.target.value })} />
                    <Button variant="ghost" size="icon-sm" aria-label={t("删除用例 {n}", { n: i + 1 })} onClick={() => onChange(cases.filter((_, j) => j !== i))}>
                      <X />
                    </Button>
                  </div>
                  <Textarea rows={2} value={c.expected} maxLength={2000} aria-label={t("用例 {n} 期望要点", { n: i + 1 })} placeholder={t("好回答该有的要点（可选）")} className="text-caption" onChange={(e) => update(i, { expected: e.target.value })} />
                </li>
              ))}
            </ol>
            {cases.length < 20 && (
              <Button variant="secondary" size="sm" className="mt-3" onClick={() => onChange([...cases, { input: "", expected: "" }])}>
                <Plus />
                {t("添加一条")}
              </Button>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              onClick={() => {
                onChange(cases.filter((c) => c.input.trim()));
                setOpen(false);
              }}
            >
              {t("完成")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
