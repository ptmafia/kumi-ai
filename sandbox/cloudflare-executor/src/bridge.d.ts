export declare const HOME: string;
export declare function sandboxIdOf(key: unknown): string | null;
export type SandboxAdapter = {
  exec(cmd: string, o?: { cwd?: string; env?: Record<string, string>; timeout?: number }): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  readFile(path: string, o?: { encoding?: "base64" }): Promise<{ content: string; encoding?: string }>;
  writeFile(path: string, base64: string, o?: { encoding?: "base64" }): Promise<void>;
  destroy?(): Promise<void>;
};
export declare function handleEnvRequest(
  request: Request,
  deps: { token?: string; getSandbox(id: string): SandboxAdapter; previewUrl?(id: string, port: number): string },
): Promise<Response | null>;
export declare function previewTargetOf(url: URL, referer: string | null): { id: string; port: number; path: string | null } | undefined;
/** 预览 HTML 响应上追加的 CSP（安全复审 O） */
export declare const PREVIEW_CSP: string;
/** 给预览的 HTML 响应追加 CSP connect-src 'self'；101 与非 HTML 原样返回 */
export declare function withPreviewPolicy(res: Response): Response;
