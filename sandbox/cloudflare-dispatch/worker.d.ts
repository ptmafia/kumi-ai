export declare function appTargetOf(url: URL, referer: string | null): { name: string; path: string | null } | undefined;
export declare function isCustomHost(host: string, appsDomain: string, hasDomains: boolean): boolean;
export declare function matchRoute(routes: unknown, pathname: string): { prefix: string; script: string; path: string | null } | undefined;
declare const worker: { fetch(request: Request, env: Record<string, unknown>): Promise<Response> };
export default worker;
