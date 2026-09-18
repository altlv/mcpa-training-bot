/**
 * Shared configuration for the two processes of the OAuth lab.
 *
 * Both processes read the same environment, so a test (or the labs page) can move them to
 * other ports and they still agree on who issues tokens and who the audience is.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const AS_PORT = Number(process.env.AS_PORT ?? 3004);
export const RS_PORT = Number(process.env.RS_PORT ?? 3003);
export const ISSUER = process.env.AS_ISSUER ?? `http://127.0.0.1:${AS_PORT}`;

/** Canonical URI of the protected MCP server (RFC 8707): the audience every token must name. */
export const RESOURCE_URL = process.env.RESOURCE_URL ?? `http://127.0.0.1:${RS_PORT}/mcp`;

/**
 * A second MCP server this AS also issues tokens for. Nothing listens there: it exists so
 * "a valid token, but for a different server" is reproducible on demand.
 */
export const OTHER_RESOURCE_URL = "http://127.0.0.1:3999/mcp";

export const SCOPE_READ = "weather:read";
export const SCOPE_ALERTS = "weather:alerts";
export const SCOPES = [SCOPE_READ, SCOPE_ALERTS];

export const TOKEN_TTL_SECONDS = Number(process.env.TOKEN_TTL_SECONDS ?? 300);

/**
 * LAB ONLY: one HMAC key shared by the AS (signs) and the RS (verifies). A real deployment
 * signs with a private key and publishes a JWKS, so a resource server never holds signing power.
 */
const SIGNING_KEY = process.env.LAB_SIGNING_KEY ?? "oauth-lab-only-signing-key-change-me-0123456789";

export type AccessTokenClaims = {
  iss: string;
  sub: string;
  aud: string;
  client_id: string;
  scope: string;
  iat: number;
  exp: number;
  jti: string;
};

const b64url = (input: string) => Buffer.from(input).toString("base64url");

export function signJwt(claims: AccessTokenClaims): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "at+jwt" }));
  const payload = b64url(JSON.stringify(claims));
  const signature = createHmac("sha256", SIGNING_KEY).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

/**
 * Signature and algorithm only. Issuer, audience and expiry are checked by the resource
 * server's verifier - kept apart so each check is one visible line there.
 */
export function decodeSignedJwt(token: string): AccessTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  try {
    const parsedHeader = JSON.parse(Buffer.from(header, "base64url").toString()) as { alg?: string };
    // Never accept "none" or any algorithm we did not choose ourselves.
    if (parsedHeader.alg !== "HS256") return null;
  } catch {
    return null;
  }
  const expected = createHmac("sha256", SIGNING_KEY).update(`${header}.${payload}`).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString()) as AccessTokenClaims;
  } catch {
    return null;
  }
}

/** RFC 8414 metadata. The resource server re-serves it verbatim for clients that probe its origin. */
export function authorizationServerMetadata() {
  return {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    registration_endpoint: `${ISSUER}/register`,
    scopes_supported: SCOPES,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  };
}

/** Clients registered ahead of time - the simplest of the three registration mechanisms. */
export const PRE_REGISTERED_CLIENTS: Record<string, { client_name: string; redirect_uris: string[] }> = {
  "wire-view": {
    client_name: "Protocol Lab wire view",
    redirect_uris: ["http://localhost:3000/api/labs/oauth/callback", "http://127.0.0.1:3000/api/labs/oauth/callback"],
  },
  "mcp-inspector": {
    client_name: "MCP Inspector",
    redirect_uris: ["http://127.0.0.1:6276/oauth/callback", "http://localhost:6276/oauth/callback"],
  },
};
