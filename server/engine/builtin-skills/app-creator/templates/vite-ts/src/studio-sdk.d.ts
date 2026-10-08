// Pi Studio 应用 SDK 的类型（实现见 studio-sdk.js）
export declare const PROTOCOL: 1;
export declare class StudioError extends Error {
  status: number;
  /** 给程序判断的错误代码；"integration_not_connected"：使用者还没连接这个系统集成（或授权已失效），提示对方去「连接与能力 → 系统集成」连接 */
  code?: string;
  constructor(status: number, message: string, code?: string);
}
export type ChatEvent =
  | { kind: "delta"; text: string }
  | { kind: "tool"; name: string; status: "started" | "finished"; isError?: boolean }
  | { kind: "approval_pending"; actionId: string; name: string }
  | { kind: "approval_decided"; actionId: string; approved: boolean };
export type ChatResult = { sessionId: string; runId: string; status: "completed" | "failed" | "cancelled" | string; text: string; error?: string };
export type AssetSummary = { id: string; name: string; format: "html" | "file" | "app"; mimeType?: string; size?: number; url?: string; updatedAt: number };
export type AssetContent =
  | { id: string; name: string; format: "html"; content: string }
  | { id: string; name: string; format: "file"; fileName: string; mimeType: string; base64: string }
  | { id: string; name: string; format: "app"; url: string };
/** 系统集成一次调用的结果：平台返回的 HTTP 状态与响应（JSON 能解析就是对象，否则是文本；超过 256 KB 截断） */
export type IntegrationCallResult<T = unknown> = { ok: boolean; status: number; data: T; truncated: boolean };
type DataApi = {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<null>;
  list(prefix?: string): Promise<{ key: string; size: number }[]>;
  delete(key: string): Promise<null>;
};
export type Studio = {
  ready(): Promise<{ protocol: number; appRef: string; version: number }>;
  invoke<T = unknown>(capability: string, args?: unknown, o?: { onChunk?: (chunk: unknown) => void; signal?: AbortSignal }): Promise<T>;
  user: { get(): Promise<{ user: { id: string; name: string }; workspace: { id: string; name: string }; role: "owner" | "editor" | "viewer" }> };
  agents: {
    chat(slot: string, input: string, o?: { sessionId?: string; onDelta?: (text: string) => void; onEvent?: (e: ChatEvent) => void; signal?: AbortSignal }): Promise<ChatResult>;
  };
  data: { user: DataApi; shared: DataApi };
  assets: {
    list(): Promise<AssetSummary[]>;
    read(id: string): Promise<AssetContent>;
    save(asset: { name: string; description?: string; html: string } | { name: string; description?: string; file: { mimeType: string; base64: string; fileName?: string } }): Promise<{ id: string; name: string }>;
  };
  integrations: {
    /** 以使用者的身份与凭据调用系统集成的一个动作；需要权限 integrations.call:<integration> */
    call<T = unknown>(integration: string, action: string, input?: Record<string, unknown>): Promise<IntegrationCallResult<T>>;
  };
};
export type Transport = { start(onMessage: (m: any) => void): void; send(m: any): void; stop?(): void };
export declare function postMessageTransport(o?: { self?: Window; target?: Window }): Transport;
export declare function createStudio(o?: { transport?: Transport; self?: Window; target?: Window; timeoutMs?: number }): Studio;
export declare const studio: Studio | undefined;
