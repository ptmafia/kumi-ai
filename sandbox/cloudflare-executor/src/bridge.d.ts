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
