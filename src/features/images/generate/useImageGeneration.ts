/**
 * 出图的前端状态（server/images/generate.ts 的后台任务）：发起 → 轮询任务 → 逐格拿到候选；单格重试 = 同样参数再要一张，只替换那一格。
 * 编辑器的快捷出图、选图器的「生成」页签、AI 生成分享图共用。卸载 / 重新生成时作废在途的任务（结果不再写进界面）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, post } from "@/api";
import type { GeneratedImage, ImageAspectInput, ImageGenCapability, ImageGenItem, ImageGenTask, ImageStyle } from "../../../../shared/images-gen.ts";

export type { GeneratedImage, ImageAspectInput };
export type ImageRefInput = { assetId: string } | { url: string };
export type GenerateParams = {
  prompt: string;
  aspect: ImageAspectInput;
  reference?: ImageRefInput | null;
  products?: ImageRefInput[];
  style?: ImageStyle;
  /** 线框配图的画法（style wireframe 时）：场景示意 draw / 界面示意 ui，由调用方声明 */
  wireframeKind?: "ui" | "draw";
  designSpecId?: string | null;
  ownerAssetId?: string | null;
};
/** 一格候选：key 每次重试都换（React 用它换掉整格） */
export type Candidate = { key: string } & ImageGenItem;

const POLL_MS = 1500;

export const imageGenCapability = () => api<ImageGenCapability>("/images/generate");
const startTask = (p: GenerateParams, count: number) =>
  post<ImageGenTask>("/images/generate", {
    prompt: p.prompt,
    count,
    aspect: p.aspect,
    ...(p.reference ? { reference: p.reference } : {}),
    ...(p.products?.length ? { products: p.products } : {}),
    ...(p.style ? { style: p.style } : {}),
    ...(p.wireframeKind ? { wireframeKind: p.wireframeKind } : {}),
    ...(p.designSpecId ? { designSpecId: p.designSpecId } : {}),
    ...(p.ownerAssetId ? { ownerAssetId: p.ownerAssetId } : {}),
  });
const taskOf = (id: string) => api<ImageGenTask>(`/images/generate/${encodeURIComponent(id)}`);

/** 有没有能出图的连接（打开入口时问一次；null = 还在问） */
export function useImageGenCapability(open = true): { available: boolean | null; canConfigure: boolean; error: string } {
  const [state, setState] = useState<{ available: boolean | null; canConfigure: boolean; error: string }>({ available: null, canConfigure: false, error: "" });
  useEffect(() => {
    if (!open) return;
    let live = true;
    setState({ available: null, canConfigure: false, error: "" });
    imageGenCapability().then(
      (r) => live && setState({ available: r.available, canConfigure: !!r.canConfigure, error: "" }),
      (e: Error) => live && setState({ available: false, canConfigure: false, error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [open]);
  return state;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const newKey = () => `c${++seq}`;

/** 跑一个任务直到不再进行中；每次拿到新状态回调 onTask。alive() 为假时停下（不再回调） */
async function follow(id: string, onTask: (t: ImageGenTask) => void, alive: () => boolean): Promise<ImageGenTask | null> {
  for (;;) {
    await sleep(POLL_MS);
    if (!alive()) return null;
    let t: ImageGenTask;
    try {
      t = await taskOf(id);
    } catch (e) {
      // 网络抖动：下一轮再问；404（过期 / 不见了）当失败
      if ((e as { status?: number }).status === 404) throw e;
      continue;
    }
    if (!alive()) return null;
    onTask(t);
    if (t.status !== "running") return t;
  }
}

/** 一轮的任务状态合进候选：本轮的格（key 没变）按任务更新；单格重试过的格（key 换了）保留重试的状态 */
export function mergeRound(list: Candidate[], keys: string[], items: ImageGenItem[]): Candidate[] {
  return items.map((it, i) => {
    const cur = list[i];
    return cur && cur.key !== keys[i] ? cur : { key: keys[i] ?? newKey(), ...it };
  });
}

export function useImageGeneration() {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  /** 整轮失败（一张都没有）的说明与代码（reference_unusable / product_image_unusable / image_gen_unavailable …） */
  const [failure, setFailure] = useState<{ message: string; code?: string } | null>(null);
  const round = useRef(0);
  const last = useRef<GenerateParams | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      round.current++;
    };
  }, []);

  const generate = useCallback(async (params: GenerateParams, count: number) => {
    const mine = ++round.current;
    const alive = () => mounted.current && round.current === mine;
    last.current = params;
    setFailure(null);
    setBusy(true);
    const keys = Array.from({ length: count }, newKey);
    setCandidates(keys.map((key) => ({ key, status: "pending" })));
    try {
      const start = await startTask(params, count);
      if (!alive()) return;
      // 已经单格重试过的格（key 换了）归重试那边管，这一轮的结果不再覆盖它
      const done = await follow(start.id, (t) => setCandidates((list) => mergeRound(list, keys, t.items)), alive);
      if (done && done.status === "failed" && !done.items.some((i) => i.status === "done")) {
        setFailure({ message: done.error ?? "", ...(done.code ? { code: done.code } : {}) });
        setCandidates((list) => list.filter((c, i) => c.key !== keys[i]));
      }
    } catch (e) {
      if (!alive()) return;
      const err = e as Error & { code?: string };
      setFailure({ message: err.message, ...(err.code ? { code: err.code } : {}) });
      setCandidates([]);
    } finally {
      if (alive()) setBusy(false);
    }
  }, []);

  /** 单格重试：同样的参数再要一张（count 1），只换这一格；别的格不动 */
  const retry = useCallback(async (index: number) => {
    const params = last.current;
    if (!params) return;
    const mine = round.current;
    const key = newKey();
    const alive = () => mounted.current && round.current === mine;
    setCandidates((list) => list.map((c, i) => (i === index ? { key, status: "pending" } : c)));
    const put = (item: ImageGenItem) => setCandidates((list) => list.map((c) => (c.key === key ? { key, ...item } : c)));
    try {
      const start = await startTask(params, 1);
      if (!alive()) return;
      await follow(start.id, (t) => t.items[0] && t.items[0].status !== "pending" && put(t.items[0]), alive);
    } catch (e) {
      if (alive()) put({ status: "failed", error: (e as Error).message });
    }
  }, []);

  /** 放弃这一轮（重新写提示词前）：作废在途的任务，清空候选 */
  const reset = useCallback(() => {
    round.current++;
    setCandidates([]);
    setFailure(null);
    setBusy(false);
  }, []);

  return { candidates, busy, failure, generate, retry, reset, hasRun: !!last.current };
}
