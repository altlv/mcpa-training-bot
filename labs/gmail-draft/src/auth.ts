/**
 * Google OAuth 2.1 with PKCE, loopback redirect - the flow a local lab can run.
 *
 * The token file is gitignored and never printed. `accessToken()` refreshes when
 * the stored token is within a minute of expiry.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./env.js";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

export type Tokens = {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  scope?: string;
  token_type?: string;
  /** Present because we request the `openid` scope: carries the consented account's email. */
  id_token?: string;
};

export function base64url(input: Buffer): string {
  return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) };
}

export function buildAuthUrl(challenge: string): string {
  const c = config();
  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("client_id", c.clientId);
  url.searchParams.set("redirect_uri", c.redirectUri);
  url.searchParams.set("response_type", "code");
  // `openid email` lets us learn WHICH account consented - from the id_token, with no
  // extra API call and no config. The lab then works with whatever account you sign in as.
  url.searchParams.set("scope", c.scope + " openid email");
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  // Pre-select the throwaway account, so consent cannot silently happen as the wrong user.
  if (c.mailbox) url.searchParams.set("login_hint", c.mailbox);
  return url.toString();
}

async function postForm(body: Record<string, string>): Promise<Tokens> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error("token endpoint refused: " + response.status + " " + text.slice(0, 180));
  }
  const json = JSON.parse(text) as Record<string, unknown>;
  const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;
  return {
    access_token: String(json.access_token),
    refresh_token: json.refresh_token ? String(json.refresh_token) : undefined,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    scope: json.scope ? String(json.scope) : undefined,
    token_type: json.token_type ? String(json.token_type) : "Bearer",
    id_token: json.id_token ? String(json.id_token) : undefined,
  };
}

export async function exchangeCode(code: string, verifier: string): Promise<Tokens> {
  const c = config();
  return postForm({
    client_id: c.clientId,
    client_secret: c.clientSecret,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: c.redirectUri,
  });
}

function tokenPath(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".tokens.json");
}

export function saveTokens(tokens: Tokens): void {
  writeFileSync(tokenPath(), JSON.stringify(tokens, null, 2), "utf8");
}

/**
 * Which account consented - read from the id_token we ask for with the `openid` scope.
 *
 * NOTE: the payload is DECODED, not signature-verified. This is for display and for the
 * From header only, never for an authorization decision - trusting an unverified token is
 * exactly the kind of mistake the security domain warns about.
 */
export function accountFromIdToken(tokens?: Tokens): string {
  const jwt = tokens?.id_token;
  const payload = jwt ? jwt.split(".")[1] : undefined;
  if (!payload) return "";
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { email?: string };
    return decoded.email ?? "";
  } catch {
    return "";
  }
}

export function loadTokens(): Tokens | undefined {
  if (!existsSync(tokenPath())) return undefined;
  try {
    return JSON.parse(readFileSync(tokenPath(), "utf8")) as Tokens;
  } catch {
    return undefined;
  }
}

export async function accessToken(): Promise<string> {
  const tokens = loadTokens();
  if (!tokens) throw new Error("no tokens yet - run `npm run auth` once (browser consent)");
  if (tokens.expires_at - 60 > Math.floor(Date.now() / 1000)) return tokens.access_token;
  if (!tokens.refresh_token) throw new Error("token expired and no refresh_token stored - run `npm run auth`");
  const c = config();
  const refreshed = await postForm({
    client_id: c.clientId,
    client_secret: c.clientSecret,
    refresh_token: tokens.refresh_token,
    grant_type: "refresh_token",
  });
  const merged: Tokens = { ...tokens, ...refreshed, refresh_token: tokens.refresh_token };
  saveTokens(merged);
  return merged.access_token;
}