/**
 * F5 输入框草稿持久化：按 `${workspaceId}:${sessionId}`（首页用 home）防抖写进 localStorage，
 * 打开时恢复、发送成功（草稿清空）后删除。附件不持久化。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DRAFT_SAVE_DELAY_MS, createDraftSaver, draftKey, loadDraft, saveDraft } from "../src/features/conversation/drafts.ts";

function withStorage(fn: (m: Map<string, string>) => void) {
  const g = globalThis as any;
  const saved = g.localStorage;
  const m = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  try {
    fn(m);
  } finally {
    if (saved === undefined) delete g.localStorage;
    else g.localStorage = saved;
  }
}

test("draftKey：按工作空间 + 会话区分；首页单独一个", () => {
  assert.equal(draftKey("w1", "s1"), "kumi-draft:w1:s1");
  assert.equal(draftKey("w1", "home"), "kumi-draft:w1:home");
  assert.notEqual(draftKey("w1", "s1"), draftKey("w2", "s1"));
});

test("saveDraft / loadDraft：存了就能读回；空白草稿直接删除，不留空键", () => {
  withStorage((m) => {
    saveDraft("k", "写到一半的问题");
    assert.equal(loadDraft("k"), "写到一半的问题");
    saveDraft("k", "   ");
    assert.equal(m.has("k"), false);
    assert.equal(loadDraft("k"), "");
  });
});

test("没有 localStorage 时读到空串、写入不报错", () => {
  const g = globalThis as any;
  const saved = g.localStorage;
  delete g.localStorage;
  try {
    assert.equal(loadDraft("k"), "");
    saveDraft("k", "x");
  } finally {
    if (saved !== undefined) g.localStorage = saved;
  }
});

test("createDraftSaver：连续输入只在停顿后写一次；flush 立即写入最新值；cancel 丢弃待写", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  withStorage((m) => {
    const saver = createDraftSaver("k");
    saver.schedule("你");
    saver.schedule("你好");
    assert.equal(m.has("k"), false, "防抖期间还没写");
    t.mock.timers.tick(DRAFT_SAVE_DELAY_MS);
    assert.equal(m.get("k"), "你好");

    saver.schedule("你好呀");
    saver.flush();
    assert.equal(m.get("k"), "你好呀", "卸载 / 离开页面时立即写入");
    t.mock.timers.tick(DRAFT_SAVE_DELAY_MS);
    assert.equal(m.get("k"), "你好呀");

    saver.schedule("");
    t.mock.timers.tick(DRAFT_SAVE_DELAY_MS);
    assert.equal(m.has("k"), false, "发送成功后草稿清空 → 删除");

    saver.schedule("不要了");
    saver.cancel();
    t.mock.timers.tick(DRAFT_SAVE_DELAY_MS);
    assert.equal(m.has("k"), false);
  });
});
