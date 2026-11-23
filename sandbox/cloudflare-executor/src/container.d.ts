export declare const INACTIVITY_MS: number;
export declare class ContainerControl {
  constructor(getContainer: () => any, o?: { inactivityMs?: number; log?: { error(...a: unknown[]): void }; internet?: boolean });
  get timeoutApplied(): boolean;
  applyTimeout(): Promise<boolean>;
  ensureRunning(): Promise<any>;
  keepalive(): Promise<{ status: "alive" | "gone"; timeoutApplied: boolean }>;
}
