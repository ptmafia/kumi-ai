// 发布页「发布到我的域名」→ 地址行展开域名下拉（src/features/landing-pages/publish/usePickRequest.ts；Task 14 评审 I2）：
// 请求处理一次就清零；切分区（地址区卸载再挂载）不会再自动展开；再点一次照常展开。jsdom 里真实挂载。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { act, createElement as h, useCallback, useState } from "react";

test("pick request runs once, is cleared, and does not replay on remount", async () => {
  const dom = new JSDOM("<!doctype html><div id=root></div>", { url: "http://localhost/" });
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document, IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT };
  g.window = dom.window;
  g.document = dom.window.document;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    const { createRoot } = await import("react-dom/client");
    const { usePickRequest } = await import("../src/features/landing-pages/publish/usePickRequest.ts");
    let runs = 0;
    let api: { ask: () => void; toggle: () => void; request: () => number } = null!;
    function Address({ request, onHandled }: { request: number; onHandled: () => void }) {
      usePickRequest(request, onHandled, () => runs++);
      return h("div", null, "address");
    }
    function Page() {
      const [request, setRequest] = useState(0);
      const [section, setSection] = useState<"main" | "seo">("main");
      const clear = useCallback(() => setRequest(0), []);
      api = { ask: () => setRequest((n) => n + 1), toggle: () => setSection((s) => (s === "main" ? "seo" : "main")), request: () => request };
      return section === "main" ? h(Address, { request, onHandled: clear }) : h("div", null, "seo");
    }
    const root = createRoot(dom.window.document.getElementById("root")!);
    await act(async () => root.render(h(Page)));
    assert.equal(runs, 0, "打开发布页不自动展开");
    await act(async () => api.ask());
    assert.equal(runs, 1, "点一次展开一次");
    assert.equal(api.request(), 0, "处理完清零");
    await act(async () => api.toggle());
    await act(async () => api.toggle());
    assert.equal(runs, 1, "切到别的分区再回来，不再自动展开");
    await act(async () => api.ask());
    assert.equal(runs, 2, "再点一次照常展开");
    await act(async () => root.unmount());
  } finally {
    Object.assign(g, saved);
  }
});
