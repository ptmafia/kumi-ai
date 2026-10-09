import { useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUpRight, Blocks, BookOpen, Bot, Plug, Plus, Server, Sparkles, TriangleAlert, Wrench, X } from "lucide-react";
import type { Bootstrap } from "../../../../shared/types";
import { capabilityKey, type CapabilityKind, type CapabilityOption, type CapabilityRef } from "../../../../shared/agent-draft.ts";
import { normalize } from "../../../../shared/match.ts";
import { Pick } from "@/components/Field";
import { SearchInput } from "@/components/SearchInput";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { go } from "@/app/useRoute";
import { useIntegrationConnections } from "@/features/connections/integrations/api";
import { connectionState } from "@/features/connections/integrations/model";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AvatarPicker } from "../avatar/AvatarPicker";
import { LIMITS } from "../model";
import { providerOptions } from "../runtime";
import { capabilityName, hasCapability, toggleCapability, type CardErrors, type CardState } from "./createModel";

const KIND_ICON: Record<CapabilityKind, ComponentType<{ className?: string }>> = { skill: BookOpen, tool: Wrench, mcp: Server, integration: Plug, agent: Bot, builtin: Sparkles };
const KIND_TITLE: Record<CapabilityKind, string> = {
  skill: t("kind::技能"),
  tool: t("kind::工具"),
  mcp: t("MCP 服务"),
  integration: t("系统集成"),
  agent: t("其他 Agent"),
  builtin: t("内置能力"),
};
const KIND_ORDER: CapabilityKind[] = ["builtin", "skill", "tool", "integration", "mcp", "agent"];

export const cardFieldId = (f: string) => `agent-create-${f}`;

/**
 * 摘要卡（spec 2026-10-09-agent-create §2.2）：起草的结果或手动填写，每一项原地改。
 * 能力芯片只来自 options（允许用的，与起草目录同一套规则）；没接入的只出现在「建议连接」里。
 */
export function DraftCard({
  card,
  onChange,
  errors,
  options,
  data,
  promptOpen,
  onPromptOpen,
}: {
  card: CardState;
  onChange: (c: CardState) => void;
  errors: CardErrors;
  options: CapabilityOption[];
  data: Bootstrap;
  promptOpen: boolean;
  onPromptOpen: (open: boolean) => void;
}) {
  const set = <K extends keyof CardState>(k: K, v: CardState[K]) => onChange({ ...card, [k]: v });
  const chips = card.capabilities.map((ref) => ({ ref, name: capabilityName(ref, options) })).filter((x): x is { ref: CapabilityRef; name: string } => !!x.name);
  const integrationIds = chips.filter((c) => c.ref.kind === "integration").map((c) => c.ref.id);
  const conns = useIntegrationConnections(integrationIds);
  const needConnect = chips.filter((c) => c.ref.kind === "integration" && connectionState(conns.map[c.ref.id]) === "disconnected" && conns.map[c.ref.id]?.scope === "user");
  return (
    <article aria-label={t("Agent 草稿")} className="flex flex-col rounded-lg border border-border-soft bg-surface" data-draft-card>
      <header className="flex items-start gap-3 border-b border-divider p-4">
        <AvatarPicker id={cardFieldId("avatar")} name={card.name} value={{ color: card.color, avatar: card.avatar }} onChange={(v) => onChange({ ...card, color: v.color, avatar: v.avatar })} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Input
            id={cardFieldId("name")}
            aria-label={t("名称")}
            aria-invalid={errors.name ? true : undefined}
            value={card.name}
            maxLength={LIMITS.name}
            placeholder={t("给它起个名字，例如：活动策划助手")}
            className="h-9 border-transparent bg-transparent px-1.5 font-serif text-heading font-semibold shadow-none hover:border-border-soft focus-visible:border-border-strong"
            onChange={(e) => set("name", e.target.value)}
          />
          {errors.name && <FieldError className="px-1.5">{errors.name}</FieldError>}
          <Input
            id={cardFieldId("description")}
            aria-label={t("一句话介绍")}
            value={card.description}
            maxLength={LIMITS.description}
            placeholder={t("一句话介绍（可选）")}
            className="h-7 border-transparent bg-transparent px-1.5 text-caption text-ink-2 shadow-none hover:border-border-soft focus-visible:border-border-strong"
            onChange={(e) => set("description", e.target.value)}
          />
        </div>
        <StatusPill tone="neutral" icon={null} className="shrink-0">
          {card.source === "draft" ? t("起草稿") : t("手动填写")}
        </StatusPill>
      </header>
      <Row label={t("它负责做什么")} htmlFor={cardFieldId("prompt")}>
        {promptOpen ? (
          <div className="flex flex-col gap-1.5">
            <Textarea
              id={cardFieldId("prompt")}
              autoFocus
              rows={10}
              value={card.prompt}
              maxLength={LIMITS.prompt}
              aria-invalid={errors.prompt ? true : undefined}
              aria-describedby={errors.prompt ? `${cardFieldId("prompt")}-error` : undefined}
              placeholder={t("写一句话说明它要做的事；越具体，结果越好。")}
              onChange={(e) => set("prompt", e.target.value)}
            />
            {errors.prompt && <FieldError id={`${cardFieldId("prompt")}-error`}>{errors.prompt}</FieldError>}
            <Button variant="link" size="sm" className="self-start" onClick={() => onPromptOpen(false)}>
              {t("收起")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-1">
            {card.prompt.trim() ? (
              <p className="m-0 line-clamp-3 whitespace-pre-line text-ui text-ink-2" data-prompt-preview>
                {card.prompt}
              </p>
            ) : (
              <p className="m-0 text-ui text-ink-3">{t("还没写。")}</p>
            )}
            {errors.prompt && <FieldError>{errors.prompt}</FieldError>}
            <Button id={cardFieldId("prompt")} variant="link" size="sm" onClick={() => onPromptOpen(true)}>
              {card.prompt.trim() ? t("展开修改") : t("写指令")}
            </Button>
          </div>
        )}
      </Row>
      <Row label={t("tab::能力")}>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5" data-capability-chips>
            {chips.map(({ ref, name }) => {
              const Icon = KIND_ICON[ref.kind];
              const reason = card.reasons[capabilityKey(ref)];
              return (
                <span
                  key={capabilityKey(ref)}
                  title={reason ? `${KIND_TITLE[ref.kind]} · ${reason}` : KIND_TITLE[ref.kind]}
                  className={cn(
                    "inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-full border pr-0.5 pl-2.5 text-caption",
                    ref.kind === "builtin" ? "border-border-soft bg-surface-2 text-ink-2" : "border-transparent bg-accent-soft text-accent-ink",
                  )}
                >
                  <Icon aria-hidden className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate">{name}</span>
                  <button
                    type="button"
                    aria-label={t("移除「{name}」", { name })}
                    onClick={() => onChange(toggleCapability(card, ref))}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-none hover:bg-hover focus-visible:shadow-focus"
                  >
                    <X aria-hidden className="size-3" />
                  </button>
                </span>
              );
            })}
            <CapabilityAdder card={card} options={options} onChange={onChange} />
          </div>
          {needConnect.map((c) => (
            <p key={c.ref.id} className="m-0 flex items-start gap-1.5 text-caption text-warn-fg">
              <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t("「{name}」需要连接你的账号，第一次用到时会提示你。", { name: c.name })}
            </p>
          ))}
          {card.suggestions.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0" data-suggestions>
              {card.suggestions.map((s) => (
                <li key={s.name} className="flex flex-wrap items-center gap-x-1.5 text-caption text-ink-3">
                  <Blocks aria-hidden className="size-3.5 shrink-0" />
                  <span>{s.reason ? t("建议连接 {name}：{reason}", { name: s.name, reason: s.reason }) : t("建议连接 {name}", { name: s.name })}</span>
                  <Button variant="link" size="sm" onClick={() => go({ name: "connections", tab: "integrations" })}>
                    {t("去连接")}
                    <ArrowUpRight />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Row>
      <Row label={t("开场问题")}>
        <StarterChips starters={card.starters} onChange={(s) => set("starters", s)} error={errors.starters} />
      </Row>
      <Row label={t("模型")} htmlFor={cardFieldId("model")} last>
        <div className="max-w-sm">
          <Pick id={cardFieldId("model")} label={t("模型")} value={card.providerId} onChange={(v) => set("providerId", v)} options={providerOptions(data.resources, card.providerId, data.settings.defaultProviderId)} />
        </div>
      </Row>
    </article>
  );
}

function Row({ label, htmlFor, last, children }: { label: string; htmlFor?: string; last?: boolean; children: ReactNode }) {
  return (
    <div className={cn("grid grid-cols-1 gap-1.5 px-4 py-3 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-3", !last && "border-b border-divider")}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="pt-1 text-caption font-medium text-ink-3">
          {label}
        </label>
      ) : (
        <span className="pt-1 text-caption font-medium text-ink-3">{label}</span>
      )}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** 「+ 添加」：按类型分组、可搜索的勾选列表；只有允许用的（与起草目录同一套规则） */
function CapabilityAdder({ card, options, onChange }: { card: CardState; options: CapabilityOption[]; onChange: (c: CardState) => void }) {
  const [q, setQ] = useState("");
  const n = normalize(q);
  const shown = options.filter((o) => !n || normalize(`${o.kind === "builtin" ? t(o.name) : o.name} ${o.kind === "builtin" ? t(o.description) : o.description}`).includes(n));
  return (
    <Popover onOpenChange={(o) => !o && setQ("")}>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm" className="h-7 rounded-full border-dashed">
          <Plus />
          {t("添加")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-[min(360px,calc(100vw-16px))] flex-col gap-2 p-2" aria-label={t("添加能力")}>
        {options.length > 8 && <SearchInput value={q} onChange={setQ} autoFocus placeholder={t("搜索能力")} />}
        <div className="flex max-h-80 flex-col overflow-y-auto" data-capability-options>
          {KIND_ORDER.map((kind) => {
            const list = shown.filter((o) => o.kind === kind);
            if (!list.length) return null;
            return (
              <div key={kind} role="group" aria-label={KIND_TITLE[kind]} className="flex flex-col py-1">
                <span className="px-2 py-1 text-caption font-medium text-ink-3">{KIND_TITLE[kind]}</span>
                {list.map((o) => {
                  const ref = { kind: o.kind, id: o.id };
                  const on = hasCapability(card, ref);
                  const name = o.kind === "builtin" ? t(o.name) : o.name;
                  const desc = o.kind === "builtin" ? t(o.description) : o.description;
                  return (
                    <label key={o.id} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                      <Checkbox className="mt-0.5" checked={on} onCheckedChange={() => onChange(toggleCapability(card, ref))} aria-label={name} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui text-ink">{name}</span>
                        {desc && <span className="line-clamp-2 text-caption text-ink-3">{desc}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
            );
          })}
          {!shown.length && <p className="m-0 px-2 py-3 text-caption text-ink-3">{q ? t("没有匹配「{q}」的能力", { q }) : t("这个工作空间还没有可以添加的能力。")}</p>}
        </div>
        <Button variant="link" size="sm" className="self-start px-2" onClick={() => go({ name: "connections", tab: "integrations" })}>
          {t("连接与能力")}
          <ArrowUpRight />
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** 开场问题芯片：点一下改字、× 删除、「+ 添加」；最多 4 条 */
function StarterChips({ starters, onChange, error }: { starters: string[]; onChange: (s: string[]) => void; error?: string }) {
  const [editing, setEditing] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const commit = (i: number, v: string) => {
    const next = starters.map((s, j) => (j === i ? v.trim() : s)).filter(Boolean);
    onChange(next);
    setEditing(null);
  };
  const onKey = (i: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit(i, e.currentTarget.value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!starters[i]) onChange(starters.filter((_, j) => j !== i));
      setEditing(null);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5" data-starter-chips>
        {starters.map((s, i) =>
          editing === i ? (
            <Input
              key={i}
              ref={input}
              autoFocus
              defaultValue={s}
              maxLength={LIMITS.starter}
              aria-label={t("开场问题 {n}", { n: i + 1 })}
              className="h-7 w-64 max-w-full"
              onKeyDown={onKey(i)}
              onBlur={(e) => commit(i, e.target.value)}
            />
          ) : (
            <span key={i} className="inline-flex h-7 max-w-full min-w-0 items-center rounded-full border border-border-strong bg-surface text-caption text-ink-2">
              <button type="button" title={t("点一下修改")} onClick={() => setEditing(i)} className="min-w-0 truncate rounded-full py-1 pr-1 pl-2.5 text-left outline-none focus-visible:shadow-focus">
                {s}
              </button>
              <button
                type="button"
                aria-label={t("删除开场问题 {n}", { n: i + 1 })}
                onClick={() => onChange(starters.filter((_, j) => j !== i))}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-none hover:bg-hover focus-visible:shadow-focus"
              >
                <X aria-hidden className="size-3" />
              </button>
            </span>
          ),
        )}
        {starters.length < LIMITS.starters && editing === null && (
          <Button
            variant="secondary"
            size="sm"
            className="h-7 rounded-full border-dashed"
            onClick={() => {
              onChange([...starters, ""]);
              setEditing(starters.length);
            }}
          >
            <Plus />
            {t("添加")}
          </Button>
        )}
      </div>
      {!starters.length && editing === null && <p className="m-0 text-caption text-ink-3">{t("首页输入框下方的几个问题，点一下填进输入框。")}</p>}
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}
