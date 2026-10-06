export declare function appTargetOf(url: URL, referer: string | null): { name: string; path: string | null } | undefined;
declare const worker: { fetch(request: Request, env: Record<string, unknown>): Promise<Response> };
export default worker;
