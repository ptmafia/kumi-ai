// MCP Apps 确认卡的入口（ui://kumi/confirm.html，MCP 服务端设计 §7.2）：用官方 App（app 端）和宿主通信。
// 构建：npm run build:mcp-app（scripts/build-mcp-app.mjs）把这里打成一个内联了 JS / CSS 的单文件 HTML，嵌进 server/mcp-server/confirm-app.generated.ts。
//
// 数据流：宿主把写工具的结果交给卡片（ui/notifications/tool-result）→ 卡片调只给界面的 kumi_confirm_view 拿完整视图（不含凭据）
// → 人点「允许 / 拒绝」时调 kumi_confirm_decide（带一次性凭据）→ 用 ui/update-model-context 告诉模型状态与结果（不含凭据）。
// 凭据只在下面的 token 变量里：不进 React 状态、DOM、localStorage，也不发给模型。
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import { normalizeLocale } from "../../../shared/i18n/index.ts";
import { setLocaleInPlace, t } from "@/lib/i18n";
import { McpConfirmCard } from "./ConfirmCard";
import { confirmTokenOf, confirmViewOf, decideOutcome, toolResultInfo, type CardState, type ConfirmCardView, type ToolResultInfo } from "./model";
import "./app.css";

let token: string | null = null;
let state: CardState = { kind: "waiting" };
let message: string | null = null;
const listeners = new Set<() => void>();
const set = (next: CardState, msg: string | null = message) => {
  state = next;
  message = msg;
  listeners.forEach((l) => l());
};

const app = new App({ name: "Kumi confirmation card", version: "1.0.0" }, {}, { autoResize: true });

function applyHostContext(ctx: { theme?: string; locale?: string } | undefined) {
  if (!ctx) return;
  if (ctx.theme === "dark" || ctx.theme === "light") document.documentElement.dataset.theme = ctx.theme;
  const l = normalizeLocale(ctx.locale ?? "");
  if (l) setLocaleInPlace(l);
  listeners.forEach((f) => f());
}

async function loadView(info: ToolResultInfo): Promise<void> {
  set({ kind: "loading", info });
  try {
    const r = await app.callServerTool({ name: "kumi_confirm_view", arguments: { actionId: info.actionId } });
    const v = confirmViewOf(r);
    if ("error" in v) set({ kind: "unavailable", info, message: v.error });
    else set({ kind: "ready", info, view: v.view });
  } catch (e) {
    set({ kind: "unavailable", info, message: (e as Error).message });
  }
}

/** 告诉模型这张卡片上发生了什么（只有状态与结果一句话） */
async function tellModel(view: ConfirmCardView, status: string, outcome: string | null) {
  const what =
    status === "executed" || status === "approved"
      ? t("用户在确认卡上允许了「{name}」。", { name: view.name })
      : status === "rejected"
        ? t("用户在确认卡上拒绝了「{name}」，没有执行。", { name: view.name })
        : status === "failed"
          ? t("用户允许了「{name}」，但执行失败了（没有重试）。", { name: view.name })
          : t("「{name}」的确认状态：{status}。", { name: view.name, status });
  const text = [what, outcome ? t("结果：{text}", { text: outcome }) : ""].filter(Boolean).join("\n");
  await app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => undefined);
}

async function decide(d: { approved: boolean; reason: string; args?: Record<string, unknown> }): Promise<void> {
  if (state.kind !== "ready" || !token) return;
  const { info, view } = state;
  const used = token;
  try {
    const r = await app.callServerTool({ name: "kumi_confirm_decide", arguments: { actionId: view.actionId, confirmToken: used, approved: d.approved, ...(d.reason ? { reason: d.reason } : {}), ...(d.args ? { args: d.args } : {}) } });
    // 凭据只能用一次：不论结果如何都丢掉
    token = null;
    const out = decideOutcome(r);
    if (out.error) {
      set({ kind: "noPermission", info, view, message: out.error });
      return;
    }
    const status = (out.status ?? (d.approved ? "approved" : "rejected")) as ConfirmCardView["status"];
    set({ kind: "ready", info, view: { ...view, status, outcome: out.message ? { status, message: out.message } : view.outcome } }, out.message);
    await tellModel(view, status, out.message);
  } catch (e) {
    token = null;
    set({ kind: "noPermission", info, view, message: (e as Error).message });
  }
}

async function openKumi() {
  const url = state.kind === "ready" || state.kind === "noPermission" ? state.view.confirmUrl : state.kind === "loading" || state.kind === "unavailable" ? state.info?.confirmUrl : null;
  if (url) await app.openLink({ url }).catch(() => undefined);
}

app.ontoolresult = (params) => {
  const info = toolResultInfo(params);
  if (!info) {
    set({ kind: "unavailable", info: null, message: t("这次结果里没有要确认的内容。") });
    return;
  }
  token = confirmTokenOf(params);
  void loadView(info);
};
app.onhostcontextchanged = (ctx) => applyHostContext(ctx);

function Root() {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  // 焦点从「允许」开始——只在卡片本来就有焦点时（用户点进了卡片），不从宿主的输入框里抢焦点：抢过来后用户继续打字按空格会误批
  const focus = typeof document !== "undefined" && document.hasFocus();
  return (
    <div className="p-0.5">
      <McpConfirmCard state={state} hasToken={!!token} message={message} autoFocusAllow={focus} onDecide={decide} onOpenKumi={() => void openKumi()} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

void app
  .connect()
  .then(() => applyHostContext(app.getHostContext()))
  .catch(() => set({ kind: "unavailable", info: null, message: t("没能连上对话窗口。请在 Kumi 里确认。") }));
