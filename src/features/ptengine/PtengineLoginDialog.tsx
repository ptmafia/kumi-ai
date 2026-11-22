import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { SearchInput } from "@/components/SearchInput";
import { StatusPill } from "@/components/StatusPill";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ptengineImport, ptengineLogin, ptengineReconnect, ptengineVerify, type ImportableProfile, type PtengineImportResult, type PtengineLoginStep } from "./api";
import { InitGroups, InitSummary, initTotals, useInitViews } from "./InitChecklist";

type Mode = { kind: "import"; parentId: string | null } | { kind: "reconnect"; profileId: string; name: string; sid: string; email: string };
type Step = { s: "login" } | { s: "verify"; ticket: string; email: string } | { s: "pick"; ticket: string; email: string; profiles: ImportableProfile[] } | { s: "done"; result: PtengineImportResult; names: Map<string, string> };

/** 档案多于这么多个时给搜索框 */
const SEARCH_FROM = 8;
/** 还没导入的不超过这么多个时默认全勾上 */
const DEFAULT_PICK_MAX = 3;

/**
 * 登录 Ptengine（设计 2026-11-19 §15-1、§15-4）：导入档案（资产库「新建 → 导入 Ptengine 档案」，新建档案目前只能这样建），
 * 或给一个档案重新连接（档案详情）。邮箱 + 密码 → 开了二次验证时填验证码 → 选档案导入 / 直接换上新的连接凭证。
 * 密码只随登录这一次请求发出，不存；两步之间的登录票据只在这个对话框的内存里。
 */
export function PtengineLoginDialog({ open, mode, onClose, onDone }: { open: boolean; mode: Mode; onClose: () => void; onDone?: (r?: PtengineImportResult) => void }) {
  const [step, setStep] = useState<Step>({ s: "login" });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [code, setCode] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  // 登录失败后把光标放回密码框（等这一轮渲染把输入框解除禁用之后）
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus) passwordRef.current?.focus();
  }, [refocus]);

  useEffect(() => {
    if (!open) return;
    setStep({ s: "login" });
    // 重新连接只能用导入时的同一个账号：邮箱预先填好
    if (mode.kind === "reconnect") setEmail(mode.email);
    setPassword("");
    setCode("");
    setPicked(new Set());
    setQ("");
    setBusy(null);
    setError("");
    setReveal(false);
  }, [open]);
  useEffect(() => {
    if (step.s === "verify") codeRef.current?.focus();
  }, [step.s]);

  const close = () => {
    if (busy) return;
    // 密码与票据不留在内存里
    setPassword("");
    setStep({ s: "login" });
    onClose();
  };

  const afterLogin = async (next: PtengineLoginStep) => {
    setPassword("");
    if (next.step === "verify") return setStep({ s: "verify", ticket: next.ticket, email: next.email });
    if (mode.kind === "reconnect") {
      setBusy(t("正在重新连接…"));
      await ptengineReconnect(mode.profileId, next.ticket);
      setBusy(null);
      toast.success(t("「{name}」已重新连接", { name: mode.name }));
      onDone?.();
      onClose();
      return;
    }
    // 默认勾选：还没导入的不多（≤ 3 个，例如英国站 + 日本站）时全勾上；多了（代理商管着一批）不替人选，让人自己挑
    const fresh = next.profiles.filter((p) => !p.imported);
    setPicked(new Set(fresh.length <= DEFAULT_PICK_MAX ? fresh.map((p) => p.sid) : []));
    setStep({ s: "pick", ticket: next.ticket, email: next.email, profiles: next.profiles });
  };

  const login = async () => {
    if (!email.trim() || !password) return setError(t("请填写 Ptengine 的邮箱和密码"));
    setError("");
    setBusy(t("正在登录 Ptengine…"));
    try {
      const next = await ptengineLogin(email.trim(), password);
      setBusy(null);
      await afterLogin(next);
    } catch (e) {
      setBusy(null);
      setError((e as Error).message);
      // 邮箱或密码不对：清掉密码、光标回到密码框，直接重输
      if ((e as { code?: string }).code === "ptengine_login_failed") {
        setPassword("");
        setRefocus((n) => n + 1);
      }
    }
  };

  const verify = async () => {
    if (step.s !== "verify") return;
    if (!/^\d{6}$/.test(code.trim())) return setError(t("验证码是 6 位数字"));
    setError("");
    setBusy(t("正在验证…"));
    try {
      const next = await ptengineVerify(step.ticket, code.trim());
      setBusy(null);
      await afterLogin(next);
    } catch (e) {
      setBusy(null);
      const err = e as { message: string; code?: string };
      // 票据过期 / 错太多次：回到登录
      if (err.code === "ptengine_login_expired") setStep({ s: "login" });
      setError(err.message);
      setCode("");
    }
  };

  const importNow = async () => {
    if (step.s !== "pick" || !picked.size) return;
    setError("");
    setBusy(t("正在导入…"));
    try {
      const result = await ptengineImport(step.ticket, [...picked], mode.kind === "import" ? mode.parentId : null);
      setBusy(null);
      setStep({ s: "done", result, names: new Map(step.profiles.map((p) => [p.sid, p.name])) });
      onDone?.(result);
    } catch (e) {
      setBusy(null);
      const err = e as { message: string; code?: string };
      if (err.code === "ptengine_login_expired") setStep({ s: "login" });
      setError(err.message);
    }
  };

  // 完成页：导入的档案的初始化清单（后台步骤在跑时自动刷新）
  const doneIds = useMemo(() => (step.s === "done" ? step.result.imported.map((p) => p.assetId) : []), [step]);
  const init = useInitViews(doneIds);
  const totals = initTotals(init.views);

  const profiles = step.s === "pick" ? step.profiles : [];
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return profiles;
    return profiles.filter((p) => p.name.toLowerCase().includes(k) || p.sid.includes(k) || p.domains.some((d) => d.toLowerCase().includes(k)));
  }, [profiles, q]);
  const importable = profiles.filter((p) => !p.imported);
  const allPicked = importable.length > 0 && importable.every((p) => picked.has(p.sid));

  const doneTitle = () => {
    if (step.s !== "done") return "";
    const list = step.result.imported;
    if (!list.length) return t("导入完成");
    const preparing = totals.running > 0;
    if (!preparing && totals.failed > 0)
      return list.length === 1 ? t("「{name}」已导入，有 {m} 项没完成，可以重试", { name: list[0].name, m: totals.failed }) : t("{n} 个档案已导入，有 {m} 项没完成，可以重试", { n: list.length, m: totals.failed });
    if (list.length === 1) return preparing ? t("「{name}」已导入，Kumi 正在把能做的准备好", { name: list[0].name }) : t("「{name}」已导入，Kumi 把能做的都准备好了", { name: list[0].name });
    return preparing ? t("{n} 个档案已导入，Kumi 正在把能做的准备好", { n: list.length }) : t("{n} 个档案已导入，Kumi 把能做的都准备好了", { n: list.length });
  };
  const title = mode.kind === "reconnect" ? t("重新连接 Ptengine 档案") : step.s === "done" ? doneTitle() : step.s === "pick" ? t("选择要导入的档案") : t("导入 Ptengine 档案");
  const description =
    mode.kind === "reconnect"
      ? t("用导入「{name}」（{sid}）时的 Ptengine 账号 {email} 登录一次，就换上新的连接凭证；本体、Agent 立即恢复取数。", { name: mode.name, sid: mode.sid, email: mode.email })
      : step.s === "pick"
        ? t("登录的账号：{email}。导入后档案出现在资产库，工作空间成员按档案的分享范围使用它的数据；密码不保存，Kumi 只保存档案的连接凭证并自动续期。", { email: step.email })
        : step.s === "done"
          ? ""
          : t("登录 Ptengine，把它的档案（被采集的网站）导入成 Kumi 的资产：本体、Agent 直接用上访问、来源、落地页和转化数据。");

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent size={step.s === "pick" || (step.s === "done" && step.result.imported.length > 0) ? "lg" : "md"} data-ptengine-login aria-busy={!!busy || undefined}>
        <DialogHeader>
          {step.s === "done" && step.result.imported.length > 0 && <ImportSteps />}
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
          {step.s === "done" && step.result.imported.length > 0 && <InitSummary state={init} />}
        </DialogHeader>
        <DialogBody>
          {step.s === "login" && (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void login();
              }}
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="pt-email">{t("Ptengine 邮箱")}</Label>
                <Input id="pt-email" ref={emailRef} type="email" autoComplete="username" autoFocus={mode.kind !== "reconnect"} value={email} disabled={!!busy} onChange={(e) => setEmail(e.target.value)} data-pt-email />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="pt-password">{t("密码")}</Label>
                <div className="relative">
                  <Input id="pt-password" ref={passwordRef} autoFocus={mode.kind === "reconnect"} type={reveal ? "text" : "password"} autoComplete="current-password" value={password} disabled={!!busy} className="pr-9" onChange={(e) => setPassword(e.target.value)} data-pt-password />
                  <Button type="button" variant="ghost" size="icon-sm" className="absolute top-1/2 right-1 -translate-y-1/2" aria-label={reveal ? t("隐藏密码") : t("显示密码")} aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
                    {reveal ? <EyeOff /> : <Eye />}
                  </Button>
                </div>
                <p className="m-0 text-caption text-ink-3">{t("用 Google 登录 Ptengine 的账号，请先在 Ptengine 里设好密码。旧版 Ptengine Insight 的账号用不了。")}</p>
              </div>
              {/* 回车提交：隐藏的提交按钮，不可见也不可点 */}
              <button type="submit" hidden aria-hidden tabIndex={-1} data-hit-exempt="hidden-submit" />
            </form>
          )}
          {step.s === "verify" && (
            <form
              className="flex flex-col gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void verify();
              }}
            >
              <Label htmlFor="pt-code">{t("二次验证码")}</Label>
              <Input
                id="pt-code"
                ref={codeRef}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                disabled={!!busy}
                className="tabular-nums tracking-[0.3em]"
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                data-pt-code
              />
              <p className="m-0 text-caption text-ink-3">{t("{email} 开了二次验证：输入验证器（Google Authenticator 等）里显示的 6 位数字。", { email: step.email })}</p>
              {/* 回车提交：隐藏的提交按钮，不可见也不可点 */}
              <button type="submit" hidden aria-hidden tabIndex={-1} data-hit-exempt="hidden-submit" />
            </form>
          )}
          {step.s === "pick" && (
            <div className="flex min-h-0 flex-col gap-2">
              {profiles.length > SEARCH_FROM && <SearchInput value={q} onChange={setQ} placeholder={t("按名称、编号或域名找")} />}
              {profiles.length === 0 ? (
                <p className="m-0 rounded-lg bg-surface-2 px-3 py-4 text-ui text-ink-2">{t("这个账号下还没有能用的档案：先在 Ptengine 里建档案，或换一个账号。")}</p>
              ) : (
                <>
                  {importable.length > 1 && (
                    <label className="flex items-center gap-2 px-3 text-caption text-ink-2">
                      <Checkbox checked={allPicked} onCheckedChange={(v) => setPicked(v ? new Set(importable.map((p) => p.sid)) : new Set())} aria-label={t("全选还没导入的")} />
                      {t("全选还没导入的（{n} 个）", { n: importable.length })}
                    </label>
                  )}
                  <ul aria-label={t("档案")} className="m-0 max-h-[min(52vh,420px)] list-none overflow-y-auto rounded-lg border border-border-soft p-0" data-pt-profiles>
                    {shown.map((p) => {
                      const id = `pt-p-${p.sid}`;
                      const done = !!p.imported;
                      return (
                        <li key={p.sid} className="flex items-center gap-3 border-b border-divider px-3 py-2.5 last:border-b-0">
                          <Checkbox
                            id={id}
                            disabled={done || !!busy}
                            checked={done || picked.has(p.sid)}
                            onCheckedChange={(v) => {
                              const next = new Set(picked);
                              if (v) next.add(p.sid);
                              else next.delete(p.sid);
                              setPicked(next);
                            }}
                          />
                          <label htmlFor={id} className={cn("flex min-w-0 flex-1 flex-col", done ? "cursor-default" : "cursor-pointer")}>
                            <span className="truncate text-ui font-medium text-ink" title={p.name}>
                              {p.name}
                            </span>
                            <span className="truncate text-caption text-ink-3" title={p.domains.join(", ")}>
                              {[p.sid, p.domains.slice(0, 2).join(", ") + (p.domains.length > 2 ? t(" 等 {n} 个域名", { n: p.domains.length }) : "")].filter(Boolean).join(" · ")}
                            </span>
                          </label>
                          {p.imported && (
                            <span className="flex shrink-0 items-center gap-2">
                              <StatusPill tone="neutral" icon={null} title={p.imported.trashed ? t("在资产库的「回收站」里恢复就能接着用") : undefined}>
                                {p.imported.trashed ? t("在回收站里") : t("已导入")}
                              </StatusPill>
                              {p.imported.canOpen && !p.imported.trashed && (
                                <Button
                                  variant="link"
                                  size="sm"
                                  className="h-auto p-0"
                                  onClick={() => {
                                    close();
                                    go({ name: "asset", assetId: p.imported!.assetId });
                                  }}
                                >
                                  {t("打开")}
                                </Button>
                              )}
                            </span>
                          )}
                        </li>
                      );
                    })}
                    {shown.length === 0 && <li className="px-3 py-4 text-ui text-ink-3">{t("没有找到对得上的档案")}</li>}
                  </ul>
                </>
              )}
            </div>
          )}
          {step.s === "done" && <DoneBody result={step.result} names={step.names} onOpen={(id) => (close(), go({ name: "asset", assetId: id }))} />}
          {step.s === "done" && doneIds.length > 0 && <InitGroups ids={doneIds} state={init} mode="import" onLeave={close} />}
          {error && (
            <p role="alert" className="m-0 text-caption text-err-fg" data-pt-error>
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter
          start={
            busy ? (
              <span className="inline-flex items-center gap-1.5 text-caption text-ink-3">
                <Spinner className="size-3.5" />
                {busy}
              </span>
            ) : step.s === "done" && doneIds.length > 0 ? (
              <span className="text-caption text-ink-3">{t("关掉不影响后台进行中的项目")}</span>
            ) : step.s === "verify" || step.s === "pick" ? (
              <Button variant="link" size="sm" className="h-auto p-0" onClick={() => (setStep({ s: "login" }), setError(""), setTimeout(() => emailRef.current?.focus(), 0))}>
                {t("换个账号")}
              </Button>
            ) : undefined
          }
        >
          {step.s === "done" ? (
            totals.review !== null ? (
              <>
                <Button variant="ghost" onClick={close} data-pt-later>
                  {t("稍后处理")}
                </Button>
                <Button onClick={() => (close(), go({ name: "ontologyCore", open: "publish" }))} data-pt-finish>
                  {t("去本体确认")}
                </Button>
              </>
            ) : (
              <>
                {step.result.imported.length === 1 && totals.todo > 0 && (
                  <Button variant="ghost" onClick={close} data-pt-later>
                    {t("稍后处理")}
                  </Button>
                )}
                <Button onClick={() => (step.result.imported.length === 1 ? (close(), go({ name: "asset", assetId: step.result.imported[0].assetId })) : close())} data-pt-finish>
                  {step.result.imported.length === 1 ? t("打开档案") : t("完成")}
                </Button>
              </>
            )
          ) : (
            <>
              <Button variant="ghost" onClick={close} disabled={!!busy}>
                {t("取消")}
              </Button>
              {step.s === "login" && (
                <Button onClick={() => void login()} disabled={!!busy} data-pt-login>
                  {t("登录")}
                </Button>
              )}
              {step.s === "verify" && (
                <Button onClick={() => void verify()} disabled={!!busy || code.length !== 6} data-pt-verify>
                  {t("验证")}
                </Button>
              )}
              {step.s === "pick" && (
                <Button onClick={() => void importNow()} disabled={!!busy || picked.size === 0} data-pt-import>
                  {picked.size > 0 ? t("导入 {n} 个档案", { n: picked.size }) : t("导入")}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 完成页顶上的三步（登录 → 选档案 → 完成）：步数与原来一样，只是完成页内容变多 */
function ImportSteps() {
  const done = (label: string) => (
    <li className="inline-flex items-center gap-1 rounded-full bg-ok-bg px-2 py-0.5 text-ok-fg">
      <Check aria-hidden className="size-3" />
      {label}
    </li>
  );
  return (
    <ol aria-label={t("导入步骤")} className="m-0 mb-1 flex list-none flex-wrap items-center gap-1.5 p-0 text-caption">
      {done(t("登录"))}
      <li aria-hidden className="text-ink-4">
        —
      </li>
      {done(t("选档案"))}
      <li aria-hidden className="text-ink-4">
        —
      </li>
      <li className="rounded-full bg-accent-soft px-2 py-0.5 text-accent-ink" aria-current="step">
        {t("完成")}
      </li>
    </ol>
  );
}

/** 完成页：之前已导入 / 账号看不到的说明（新导入的档案各自的初始化清单在 InitGroups 里） */
function DoneBody({ result, names, onOpen }: { result: PtengineImportResult; names: Map<string, string>; onOpen: (id: string) => void }) {
  const skipped = result.skipped.filter((s) => s.reason !== "not_visible");
  const lost = result.skipped.filter((s) => s.reason === "not_visible");
  if (!result.imported.length && !skipped.length && !lost.length) return null;
  return (
    <div className="flex flex-col gap-1.5" data-pt-done>
      {result.imported.length === 0 && <p className="m-0 text-ui text-ink-2">{t("这次没有新导入的档案。")}</p>}
      {skipped.length > 0 && (
        <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
          {t("{n} 个之前已经导入过，没有重复导入：{list}", { n: skipped.length, list: skipped.map((s) => names.get(s.sid) ?? s.sid).join("、") })}
          {skipped.length === 1 && skipped[0].assetId && skipped[0].reason === "exists" && (
            <Button variant="link" size="sm" className="h-auto p-0 text-caption" onClick={() => onOpen(skipped[0].assetId!)}>
              {t("打开它")}
            </Button>
          )}
        </p>
      )}
      {lost.length > 0 && <p className="m-0 text-caption text-warn-fg">{t("{n} 个这个账号已经看不到了，没有导入：{list}", { n: lost.length, list: lost.map((s) => names.get(s.sid) ?? s.sid).join("、") })}</p>}
    </div>
  );
}
