import { useState } from "react";
import { toast } from "sonner";
import { ExternalLink, RefreshCw } from "lucide-react";
import type { AbPrereqAction, AbTestPrereq } from "../../../shared/abtests/api.ts";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { ChangeProfileDialog } from "@/features/domains/DomainActions";
import { getDomain, listProfiles, recheckPtengine } from "@/features/domains/api";
import type { ProfileOption } from "@/features/domains/model";
import { displayHost } from "@/features/domains/model";
import { ptengineProfile } from "@/features/ptengine/api";
import { PtengineLoginDialog } from "@/features/ptengine/PtengineLoginDialog";
import { recheckLandingAnalysis } from "@/features/landing-pages/api";
import { abTestPrereq, recheckAbTestPrereq } from "./api";
import { prereqView, type PrereqButton } from "./model";

/** 页面里前提动作要用到的那几样：域名（选档案、重新检查登记）、现在的地址（正文里写出来） */
export type PrereqPage = { id: string; url: string | null; domain: { id: string; host: string } | null };

/**
 * 新建 A/B 测试的前提不满足时（静态稿 p3-01「前提不满足」三张）：入口不隐藏，点开这里说明原因并给同一个按钮——
 * 和「先接上 Ptengine」前提卡同一套动作与叫法（发布、发布到我的域名、选择档案、重新连接、重新检查……），另加套餐的「到 Ptengine 升级 ↗」「重新检查」。
 * 不能做的写找谁。做完一步（重新检查、选好档案、重新连接）就重新检查前提：满足了 onResolved(prereq) 交回去（入口接着新建），
 * 还不满足就换成新的原因。「发布 / 发布到我的域名」交给宿主（数据 / 优化页签切到发布页签打开发布框、滚到地址行；编辑器跳到发布页）。
 */
export function PrereqDialog({
  prereq,
  page,
  onClose,
  onResolved,
  onPublish,
  onPickDomain,
}: {
  prereq: AbTestPrereq | null;
  page: PrereqPage;
  onClose: () => void;
  onResolved: (p: AbTestPrereq) => void;
  onPublish: () => void;
  onPickDomain: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [reconnect, setReconnect] = useState<{ profileId: string; name: string; sid: string; email: string } | null>(null);
  const [choose, setChoose] = useState<{ domain: { id: string; host: string; unicode: string; profileAssetId: string | null }; profiles: ProfileOption[] } | null>(null);
  const view = prereq ? prereqView(prereq, { host: page.domain ? displayHost(page.domain.host).primary : null, url: page.url }) : null;

  /** 重新检查一次前提：满足了交回去，不满足就换成新的原因 */
  const recheck = async (next?: AbTestPrereq) => {
    const p = next ?? (await abTestPrereq(page.id));
    onResolved(p);
    return p;
  };

  const act = async (b: PrereqButton) => {
    const a: AbPrereqAction = b.action;
    switch (a.kind) {
      case "publish":
        onClose();
        return onPublish();
      case "publish_to_domain":
        onClose();
        return onPickDomain();
      case "open_domain":
        onClose();
        return page.domain && go({ name: "asset", assetId: page.domain.id });
    }
    setBusy(a.kind);
    try {
      if (a.kind === "choose_profile" && page.domain) {
        const [d, profiles] = await Promise.all([getDomain(page.domain.id), listProfiles()]);
        setChoose({ domain: { id: d.id, host: d.host, unicode: d.unicode, profileAssetId: d.profile?.id ?? null }, profiles });
      } else if (a.kind === "reconnect" && prereq?.profile) {
        const p = await ptengineProfile(prereq.profile.id);
        setReconnect({ profileId: p.id, name: p.name, sid: p.sid, email: p.account.email });
      } else if (a.kind === "recheck_registration" && page.domain) {
        const r = await recheckPtengine(page.domain.id);
        const p = await recheck();
        if (!p.ok && p.code === "abtest_awaiting_registration") toast.info(r.recheck.message);
      } else if (a.kind === "recheck_v5") {
        await recheckLandingAnalysis(page.id);
        const p = await recheck();
        if (!p.ok && p.code === "abtest_profile_cannot_publish") toast.info(t("档案还没开通新版分析。在 Ptengine 开通后再检查一次。"));
      } else if (a.kind === "recheck_plan") {
        const p = await recheck(await recheckAbTestPrereq(a.api));
        if (!p.ok && (p.code === "abtest_plan_excludes_ab" || p.code === "abtest_plan_unchecked")) toast.info(t("档案的套餐还是不含 A/B 测试，或这次仍没确认到。"));
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const button = (b: PrereqButton, primary: boolean) =>
    b.external && "href" in b.action && b.action.href ? (
      <Button key={b.action.kind} variant={primary ? "primary" : "secondary"} asChild>
        <a href={b.action.href} target="_blank" rel="noreferrer noopener" data-abtest-prereq-action={b.action.kind}>
          {b.label}
          <ExternalLink aria-hidden />
        </a>
      </Button>
    ) : (
      <Button key={b.action.kind} variant={primary ? "primary" : "secondary"} disabled={busy !== null} onClick={() => void act(b)} data-abtest-prereq-action={b.action.kind}>
        {busy === b.action.kind ? <Spinner className="size-3.5" /> : b.action.kind.startsWith("recheck") ? <RefreshCw /> : null}
        {b.label}
      </Button>
    );

  return (
    <>
      <Dialog open={!!view && !reconnect && !choose} onOpenChange={(v) => !v && busy === null && onClose()}>
        <DialogContent size="md" data-abtest-prereq={prereq?.code ?? ""}>
          <DialogHeader>
            <DialogTitle>{view?.title}</DialogTitle>
            <DialogDescription>{view?.body}</DialogDescription>
          </DialogHeader>
          {(view?.blocked || prereq?.profile) && (
            <DialogBody className="flex flex-col gap-2">
              {prereq?.profile && page.domain && (
                <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-abtest-prereq-profile>
                  {t("档案「{profile}」· {host}", { profile: prereq.profile.name, host: displayHost(page.domain.host).primary })}
                </p>
              )}
              {view?.blocked && (
                <p className="m-0 text-caption text-ink-3" data-abtest-prereq-blocked>
                  {view.blocked}
                </p>
              )}
            </DialogBody>
          )}
          <DialogFooter>
            <Button variant="secondary" disabled={busy !== null} onClick={onClose}>
              {view?.primary ? t("取消") : t("知道了")}
            </Button>
            {view?.secondary.map((b) => button(b, false))}
            {view?.primary && button(view.primary, true)}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {reconnect && (
        <PtengineLoginDialog
          open
          mode={{ kind: "reconnect", profileId: reconnect.profileId, name: reconnect.name, sid: reconnect.sid, email: reconnect.email }}
          onClose={() => setReconnect(null)}
          onDone={() => void recheck().catch((e: Error) => toast.error(e.message))}
        />
      )}
      {choose && <ChangeProfileDialog domain={choose.domain} profiles={choose.profiles} onClose={() => setChoose(null)} onDone={() => void recheck().catch((e: Error) => toast.error(e.message))} />}
    </>
  );
}
