export const DEFAULT_ALLOWED_DOMAINS: string[];
export const UNSAFE_WARNING: string;
export function unsafeAllowed(env?: Record<string, string | undefined>): boolean;
export function installHint(): string;
/** 初始化 sandbox-runtime（每进程一次）；不可用时抛错，消息里带安装提示 */
export function ensureIsolation(env?: Record<string, string | undefined>): Promise<{ warnings: string[] }>;
export function filesystemPolicy(o: { rootDir: string; root: string; env?: Record<string, string | undefined> }): {
  denyRead: string[];
  allowRead: string[];
  allowWrite: string[];
  denyWrite: string[];
};
export function wrapCommand(o: { command?: string; argv?: string[]; root: string; rootDir: string; tmp: string; env?: Record<string, string | undefined> }): Promise<string>;
