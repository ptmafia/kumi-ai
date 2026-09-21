import { randomBytes } from "node:crypto";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  db,
  now,
  encrypt,
  decrypt,
  resource,
  fail,
  type Context,
} from "./store";

type StoredAuth = {
  tokens?: OAuthTokens;
  clientInformation?: OAuthClientInformationMixed;
  codeVerifier?: string;
};

/**
 * Pending authorizations, keyed by the OAuth `state` parameter.
 * Persisted rather than held in memory: the operator spends a while on the
 * provider's consent screen, and a server restart in that window must not
 * invalidate the callback.
 */
export type PendingAuth = {
  workspaceId: string;
  resourceId: string;
  userId: string;
};
const STATE_TTL = 10 * 60 * 1000;

function sweep() {
  db.prepare("DELETE FROM oauth_states WHERE expiresAt<=?").run(now());
}
export function rememberPendingAuth(
  state: string,
  entry: PendingAuth,
  ttl = STATE_TTL,
) {
  sweep();
  db.prepare(
    "INSERT OR REPLACE INTO oauth_states(state,workspaceId,resourceId,userId,expiresAt) VALUES(?,?,?,?,?)",
  ).run(state, entry.workspaceId, entry.resourceId, entry.userId, now() + ttl);
}
export function takePendingAuth(state: string): PendingAuth | null {
  sweep();
  const row = db
    .prepare("SELECT * FROM oauth_states WHERE state=?")
    .get(state) as any;
  if (!row) return null;
  db.prepare("DELETE FROM oauth_states WHERE state=?").run(state);
  return {
    workspaceId: row.workspaceId,
    resourceId: row.resourceId,
    userId: row.userId,
  };
}
export function pendingAuthCount() {
  sweep();
  return Number(
    (db.prepare("SELECT count(*) AS n FROM oauth_states").get() as any)?.n || 0,
  );
}

function readAuth(rid: string): StoredAuth {
  const row = db
    .prepare("SELECT secret FROM resources WHERE id=?")
    .get(rid) as any;
  if (!row?.secret) return {};
  try {
    const raw = decrypt(row.secret);
    // A bearer-auth resource stores the raw token, not a JSON envelope.
    return raw.startsWith("{") ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
function writeAuth(rid: string, value: StoredAuth) {
  db.prepare("UPDATE resources SET secret=?,updatedAt=? WHERE id=?").run(
    encrypt(JSON.stringify(value)),
    now(),
    rid,
  );
}

export class StudioOAuthProvider implements OAuthClientProvider {
  private captured: URL | null = null;
  private stateValue = "";

  constructor(
    private ctx: Context,
    private resourceId: string,
    private baseUrl: string,
  ) {}

  get redirectUrl() {
    return `${this.baseUrl}/api/mcp/oauth/callback`;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Pi Agent Studio",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state() {
    if (!this.stateValue) {
      this.stateValue = randomBytes(24).toString("base64url");
      rememberPendingAuth(this.stateValue, {
        workspaceId: this.ctx.workspaceId,
        resourceId: this.resourceId,
        userId: this.ctx.userId,
      });
    }
    return this.stateValue;
  }

  clientInformation() {
    return readAuth(this.resourceId).clientInformation;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    writeAuth(this.resourceId, {
      ...readAuth(this.resourceId),
      clientInformation: info,
    });
  }
  tokens() {
    return readAuth(this.resourceId).tokens;
  }
  saveTokens(tokens: OAuthTokens) {
    writeAuth(this.resourceId, { ...readAuth(this.resourceId), tokens });
  }
  saveCodeVerifier(codeVerifier: string) {
    writeAuth(this.resourceId, {
      ...readAuth(this.resourceId),
      codeVerifier,
    });
  }
  codeVerifier() {
    const stored = readAuth(this.resourceId).codeVerifier;
    if (!stored) fail(409, "授权流程已失效，请重新发起授权");
    return stored!;
  }
  redirectToAuthorization(authorizationUrl: URL) {
    // Server-side flow: capture the URL instead of issuing a redirect.
    this.captured = authorizationUrl;
  }
  get authorizationUrl() {
    return this.captured;
  }
}

export function oauthProviderFor(
  ctx: Context,
  resourceId: string,
  baseUrl: string,
) {
  const r = resource(ctx, resourceId, "mcp");
  if (r.data.auth !== "oauth") fail(400, "该 MCP 连接未启用 OAuth");
  return new StudioOAuthProvider(ctx, resourceId, baseUrl);
}
