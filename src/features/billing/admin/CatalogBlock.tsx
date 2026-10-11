import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Drawer } from "@/components/Drawer";
import { StatusPill } from "@/components/StatusPill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import { msg } from "../../../../shared/i18n/index.ts";
import type { CatalogProblem } from "../../../../shared/billing/catalog";
import { PLAN_LABEL, type PlanDef } from "../../../../shared/billing/plans";
import type { CreditPackDef, Currency, Entitlements, PlanId, PriceSnapshot } from "../../../../shared/billing/types";
import { adminApi, type CatalogGroup, type CatalogListing, type CatalogVersionItem } from "./api";
import { EntitlementsEditor } from "./EntitlementsEditor";
import { ActionForm, CURRENCIES, CURRENCY_LABEL, Row, money, moneyInput, num, parseMoney, parsePositive } from "./parts";

const VERSION_STATUS: Record<string, { label: string; tone: "ok" | "neutral" | "info" }> = {
  active: { label: msg("上架中"), tone: "ok" },
  draft: { label: msg("草稿"), tone: "info" },
  retired: { label: msg("已下架"), tone: "neutral" },
};
/** 有自助价格的套餐：新建版本时可以改价格（企业版询价、免费版与内部不收费） */
const PRICED: PlanId[] = ["starter", "pro", "agency_client"];

const isPlan = (r: PlanDef | CreditPackDef): r is PlanDef => "entitlements" in r;

/** 版本的一句概要：套餐 = 各币种月付价 + 每月积分；积分包 = 积分数、价格、有效期 */
function summary(item: CatalogVersionItem): string {
  const r = item.resolved;
  if (isPlan(r)) {
    const prices = CURRENCIES.map((c) => r.prices[c]?.month).filter((p): p is PriceSnapshot => !!p).map((p) => t("{amount} / 月", { amount: money(p.base, p.currency) }));
    const credits = r.entitlements.monthlyCredits === null ? t("积分不限") : t("每月 {n} 积分", { n: num(r.entitlements.monthlyCredits) });
    return [...prices, credits].join(" · ");
  }
  const prices = CURRENCIES.filter((c) => r.prices[c] != null).map((c) => money(r.prices[c]!, c));
  return [t("{n} 积分", { n: num(r.credits) }), ...prices, t("{n} 天有效", { n: r.validDays })].join(" · ");
}

const groupTitle = (g: CatalogGroup): string => {
  if (g.kind === "plan") return t(PLAN_LABEL[g.key as PlanId]);
  const cur = g.versions.find((v) => v.current) ?? g.versions[0];
  return cur ? t("{n} 积分", { n: num((cur.resolved as CreditPackDef).credits) }) : g.key;
};

/**
 * 「订阅」分区的第二块「价目」（不另开分区，设计 7.4）：套餐与积分包的版本列表（代码默认标「默认」）、从当前版本复制新建、上架 / 下架（原因必填）。
 * 内部套餐的权益也在这里改：新建「内部」的版本并上架，立即生效。
 */
export function CatalogBlock() {
  const [list, setList] = useState<CatalogListing | null>(null);
  const [editing, setEditing] = useState<{ kind: "plan" | "pack"; key: string | null; from: CatalogVersionItem | null } | null>(null);
  const [acting, setActing] = useState<{ id: string; status: "active" | "retired" } | null>(null);
  const load = useCallback(async () => {
    try {
      setList(await adminApi.catalog());
    } catch (e) {
      toast.error(t("价目加载失败：{error}", { error: (e as Error).message }));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const group = (g: CatalogGroup) => {
    const current = g.versions.find((v) => v.current) ?? null;
    return (
      <li key={`${g.kind}:${g.key}`} data-catalog-group={g.key} className="flex flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="m-0 min-w-0 flex-1 text-ui font-medium text-ink">
            {groupTitle(g)}
            {g.kind === "pack" && !current && <span className="ml-2 text-caption font-normal text-ink-3">{t("已停售")}</span>}
          </p>
          <Button size="sm" variant="secondary" onClick={() => setEditing({ kind: g.kind, key: g.key, from: current ?? g.versions[0] ?? null })}>
            {t("新建版本")}
          </Button>
        </div>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {g.versions.map((v) => {
            // 套餐的默认版本在上架时没有可以退回的版本，不给「下架」
            const canRetire = v.status === "active" && !(g.kind === "plan" && v.isDefault);
            return (
              <li key={v.id} data-catalog-version={`${g.key}@${v.version}`} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
                  <span className="font-mono text-ink-2">{v.version}</span>
                  {v.isDefault && <Badge variant="outline">{t("默认")}</Badge>}
                  <StatusPill tone={VERSION_STATUS[v.status]!.tone}>{t(VERSION_STATUS[v.status]!.label)}</StatusPill>
                  <span className="min-w-0 flex-1 text-ink-3">{summary(v)}</span>
                  {v.note && <span className="text-ink-3">{v.note}</span>}
                  {acting?.id !== v.id &&
                    (canRetire ? (
                      <Button size="sm" variant="ghost" onClick={() => setActing({ id: v.id, status: "retired" })}>
                        {t("下架")}
                      </Button>
                    ) : v.status !== "active" ? (
                      <Button size="sm" variant="ghost" onClick={() => setActing({ id: v.id, status: "active" })}>
                        {t("上架")}
                      </Button>
                    ) : null)}
                </div>
                {acting?.id === v.id && (
                  <ActionForm
                    id={`status-${v.id}`}
                    title={
                      acting.status === "active"
                        ? g.kind === "plan"
                          ? t("上架 {name} {version}？之后新购买按这个版本，原来上架的版本自动下架。", { name: groupTitle(g), version: v.version })
                          : t("上架 {name} {version}？之后购买按这个版本。", { name: groupTitle(g), version: v.version })
                        : g.kind === "plan"
                          ? t("下架 {name} {version}？之后新购买回到默认版本。", { name: groupTitle(g), version: v.version })
                          : t("下架 {name} {version}？之后不能再买这个积分包，已买的照常可用。", { name: groupTitle(g), version: v.version })
                    }
                    confirmLabel={acting.status === "active" ? t("上架") : t("下架")}
                    tone={acting.status === "active" ? "primary" : "danger"}
                    onCancel={() => setActing(null)}
                    onSubmit={async (reason) => {
                      await adminApi.setStatus(v.id, acting.status, reason);
                      setActing(null);
                      toast.success(acting.status === "active" ? t("已上架，立即生效") : t("已下架"));
                      await load();
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </li>
    );
  };

  return (
    <section data-admin-section="catalog" aria-labelledby="catalog-title" className="mx-4 mb-10 flex flex-col gap-3 md:mx-8">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <h2 id="catalog-title" className="m-0 font-serif text-title-sm font-semibold text-ink">
            {t("价目")}
          </h2>
          <p className="mt-1 mb-0 text-ui text-ink-3">{t("新版本只影响新购买，已订阅的按原价到续约。「内部」和「免费版」的权益改了立即生效。")}</p>
        </div>
        <Button variant="secondary" onClick={() => setEditing({ kind: "pack", key: null, from: null })}>
          <Plus />
          {t("新建积分包")}
        </Button>
      </div>
      {!list ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <h3 className="m-0 text-ui font-semibold text-ink-2">{t("套餐")}</h3>
          <ul className="m-0 list-none divide-y divide-divider overflow-hidden rounded-lg border border-border-soft bg-surface p-0">{list.plans.map(group)}</ul>
          <h3 className="m-0 text-ui font-semibold text-ink-2">{t("积分包")}</h3>
          <ul className="m-0 list-none divide-y divide-divider overflow-hidden rounded-lg border border-border-soft bg-surface p-0">{list.packs.map(group)}</ul>
        </>
      )}
      {editing && list && (
        <VersionDrawer
          {...editing}
          taken={(key) => [...list.plans, ...list.packs].filter((g) => g.key === key).flatMap((g) => g.versions.map((v) => v.version))}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </section>
  );
}

/** 建议的版本号：本月（2026-12），被占了就加 -b、-c… */
function suggestVersion(taken: string[]): string {
  const d = new Date();
  const base = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  if (!taken.includes(base)) return base;
  for (const s of "bcdefghijklmnopqrstuvwxyz") if (!taken.includes(`${base}-${s}`)) return `${base}-${s}`;
  return `${base}-${Date.now() % 1000}`;
}

type PriceForm = Record<Currency, { month: string; year: string; seat: string }>;

/** 新建版本的抽屉：从当前版本复制，改价格、权益（套餐）或积分数、价格、有效期（积分包）；保存为草稿，或填原因直接上架 */
function VersionDrawer({ kind, key: groupKey, from, taken, onClose, onSaved }: { kind: "plan" | "pack"; key: string | null; from: CatalogVersionItem | null; taken: (key: string) => string[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const plan = kind === "plan" ? (from?.resolved as PlanDef | undefined) : undefined;
  const pack = kind === "pack" ? (from?.resolved as CreditPackDef | undefined) : undefined;
  const [key, setKey] = useState(groupKey ?? "pack_");
  const [version, setVersion] = useState(() => suggestVersion(groupKey ? taken(groupKey) : []));
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<CatalogProblem[]>([]);
  const [ent, setEnt] = useState<Partial<Entitlements>>({});
  const [trial, setTrial] = useState(plan?.trialCredits != null ? String(plan.trialCredits) : "");
  const [prices, setPrices] = useState<PriceForm>(() =>
    Object.fromEntries(
      CURRENCIES.map((c) => [
        c,
        {
          month: moneyInput(plan?.prices[c]?.month?.base, c),
          year: moneyInput(plan?.prices[c]?.year?.base, c),
          seat: moneyInput(plan?.prices[c]?.month?.extraSeat, c),
        },
      ]),
    ) as PriceForm,
  );
  const [credits, setCredits] = useState(pack ? String(pack.credits) : "");
  const [days, setDays] = useState(pack ? String(pack.validDays) : "365");
  const [packPrices, setPackPrices] = useState<Record<Currency, string>>(() => Object.fromEntries(CURRENCIES.map((c) => [c, moneyInput(pack?.prices[c], c)])) as Record<Currency, string>);
  const priced = kind === "plan" && PRICED.includes(groupKey as PlanId);

  const build = (): unknown => {
    if (kind === "pack") {
      const p: Partial<Record<Currency, number>> = {};
      for (const c of CURRENCIES) {
        const v = parseMoney(packPrices[c], c);
        if (v != null) p[c] = v;
      }
      return { credits: parsePositive(credits) ?? -1, validDays: parsePositive(days) ?? -1, prices: p };
    }
    const data: Record<string, unknown> = { entitlements: { ...plan!.entitlements, ...ent } };
    if (priced) {
      const out: Record<string, unknown> = {};
      for (const c of CURRENCIES) {
        const m = parseMoney(prices[c].month, c);
        const y = parseMoney(prices[c].year, c);
        const s = parseMoney(prices[c].seat, c);
        if (m == null && y == null) continue;
        out[c] = {
          ...(m != null ? { month: { currency: c, base: m, extraSeat: s ?? null } } : {}),
          ...(y != null ? { year: { currency: c, base: y, extraSeat: s == null ? null : s * 12 } } : {}),
        };
      }
      data.prices = out;
    }
    if (groupKey === "pro" && trial.trim()) data.trialCredits = parsePositive(trial) ?? -1;
    return data;
  };

  const save = async (activate: boolean) => {
    if (busy) return;
    if (activate && !reason.trim()) return toast.error(t("上架要填写原因"));
    setBusy(true);
    setProblems([]);
    try {
      const entry = await adminApi.saveVersion({ kind, key: key.trim(), version: version.trim(), data: build(), ...(note.trim() ? { note: note.trim() } : {}) });
      if (activate) await adminApi.setStatus(entry.id, "active", reason.trim());
      toast.success(activate ? t("已保存并上架，立即生效") : t("已保存为草稿，上架后生效"));
      await onSaved();
    } catch (e) {
      const err = e as ApiError;
      const list = (err.details?.problems as CatalogProblem[] | undefined) ?? [];
      setProblems(list);
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const title = kind === "plan" ? t("新建版本 · {name}", { name: t(PLAN_LABEL[groupKey as PlanId]) }) : groupKey ? t("新建版本 · {name}", { name: t("{n} 积分", { n: num(pack?.credits ?? 0) }) }) : t("新建积分包");
  return (
    <Drawer
      open
      onClose={onClose}
      busy={busy}
      width={640}
      title={title}
      description={from ? t("从 {version} 复制。新版本只影响新购买，已订阅的按原价到续约。", { version: from.version }) : t("新积分包上架后，所有者在「套餐与账单」里就能买到。")}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => void save(false)}>
            {t("保存为草稿")}
          </Button>
          <Button disabled={busy} onClick={() => void save(true)}>
            {t("保存并上架")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {problems.length > 0 && (
          <ul role="alert" className="m-0 flex list-disc flex-col gap-1 rounded-md bg-err-surface py-2 pr-3 pl-7 text-ui text-err-fg">
            {problems.map((p, i) => (
              <li key={i}>{t(p.message, p.params)}</li>
            ))}
          </ul>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {kind === "pack" && !groupKey && (
            <Row id="ver-key" label={t("积分包标识")} hint={t("以 pack_ 开头，只用小写字母、数字和下划线，例如 pack_50k")}>
              <Input id="ver-key" value={key} maxLength={40} onChange={(e) => setKey(e.target.value)} />
            </Row>
          )}
          <Row id="ver-version" label={t("版本号")} hint={t("例如 2026-12；同一个套餐或积分包里不能重复")}>
            <Input id="ver-version" value={version} maxLength={32} onChange={(e) => setVersion(e.target.value)} />
          </Row>
          <Row id="ver-note" label={t("备注")}>
            <Input id="ver-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          </Row>
        </div>
        {kind === "pack" && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Row id="ver-credits" label={t("积分数")}>
                <Input id="ver-credits" inputMode="numeric" value={credits} onChange={(e) => setCredits(e.target.value)} />
              </Row>
              <Row id="ver-days" label={t("有效期（天）")} hint={t("从购买那天算，到期没用完的作废")}>
                <Input id="ver-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
              </Row>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {CURRENCIES.map((c) => (
                <Row key={c} id={`ver-pack-${c}`} label={t("价格（{currency}）", { currency: t(CURRENCY_LABEL[c]) })} hint={c === "JPY" ? t("不含消费税") : t("空 = 这个币种不卖")}>
                  <Input id={`ver-pack-${c}`} inputMode="decimal" value={packPrices[c]} onChange={(e) => setPackPrices({ ...packPrices, [c]: e.target.value })} />
                </Row>
              ))}
            </div>
          </>
        )}
        {kind === "plan" && priced && (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-ui font-medium text-ink">{t("价格")}</p>
            <p className="m-0 text-caption text-ink-3">{t("年付填全年总价；额外编辑者填每人每月（年付按 12 个月算）。日元不含消费税。空 = 这个币种不卖。")}</p>
            {CURRENCIES.map((c) => (
              <div key={c} className="grid grid-cols-1 gap-3 sm:grid-cols-[5rem_1fr_1fr_1fr] sm:items-end">
                <p className="m-0 pb-2 text-ui text-ink-2">{t(CURRENCY_LABEL[c])}</p>
                {(["month", "year", "seat"] as const).map((f) => (
                  <Row key={f} id={`ver-${c}-${f}`} label={f === "month" ? t("按月付") : f === "year" ? t("按年付（全年）") : t("额外编辑者（每月）")}>
                    <Input id={`ver-${c}-${f}`} inputMode="decimal" value={prices[c][f]} onChange={(e) => setPrices({ ...prices, [c]: { ...prices[c], [f]: e.target.value } })} />
                  </Row>
                ))}
              </div>
            ))}
          </div>
        )}
        {kind === "plan" && groupKey === "pro" && (
          <Row id="ver-trial" label={t("试用积分")}>
            <Input id="ver-trial" inputMode="numeric" value={trial} onChange={(e) => setTrial(e.target.value)} />
          </Row>
        )}
        {kind === "plan" && plan && (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-ui font-medium text-ink">{t("权益")}</p>
            <p className="m-0 text-caption text-ink-3">{groupKey === "internal" ? t("「内部」不收费；数量留空沿用当前版本，勾「不限」就不设上限。上架后所有内部工作空间立即生效。") : t("不填的项沿用当前版本。")}</p>
            <EntitlementsEditor idPrefix="version" base={plan.entitlements} value={ent} onChange={setEnt} />
          </div>
        )}
        <Row id="ver-reason" label={t("上架原因")} hint={t("「保存并上架」时必填；只保存为草稿可以不填")}>
          <Input id="ver-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </Row>
      </div>
    </Drawer>
  );
}
