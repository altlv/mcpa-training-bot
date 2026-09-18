/**
 * Consent preflight - checks what makes `npm run auth` fail, BEFORE the browser dance.
 *
 * Diagnostic only: prints findings, fixes nothing, never prints a secret (key NAMES and
 * URL shapes, never values). Not covered by the automated suite - it is a human-facing
 * check that talks to the network, declared in the README's "Not covered".
 */
import { createServer } from "node:net";
import { accountFromIdToken, loadTokens } from "./auth.js";
import { config, loadEnv } from "./env.js";

const REQUIRED = ["GOOGLE_CLIENT_ID", "GOOGLE_REDIRECT_URI", "GOOGLE_SCOPE"];

async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

async function reachable(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return "HTTP " + response.status;
  } catch (error) {
    return "FAILED: " + (error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
  }
}

const env = loadEnv();
const c = config();
const problems: string[] = [];

console.log("consent preflight");
console.log("=================");

console.log("required:");
for (const name of REQUIRED) console.log((env[name] ? "  ok      " : "  MISSING ") + name);

console.log("optional:");
console.log(
  "  " + (env.GOOGLE_CLIENT_SECRET ? "set     " : "blank   ") + "GOOGLE_CLIENT_SECRET" +
    "  (a Web-application client needs one; a Desktop-app client + PKCE does not)",
);
console.log(
  "  " + (c.mailbox ? "set     " : "blank   ") + "LAB_MAILBOX" +
    "  (not required: with `openid email` the account is learned from the id_token)",
);

let redirect: URL | undefined;
try {
  redirect = new URL(c.redirectUri);
} catch {
  problems.push("GOOGLE_REDIRECT_URI is not a valid URL");
}

if (redirect) {
  const isLoopback = ["127.0.0.1", "localhost"].includes(redirect.hostname);
  console.log("  " + (isLoopback ? "ok      " : "FAIL    ") + "redirect host is loopback (" + redirect.hostname + ")");
  if (!isLoopback) problems.push("Google requires a loopback redirect (127.0.0.1 or localhost) for a local lab");
  console.log("  note    this EXACT string must be registered on the OAuth client, character for character:");
  console.log("          " + c.redirectUri);
  console.log("          (trailing slash, http vs https, and the port all have to match)");
}

// Shape checks: these catch failures that happen AT GOOGLE, where the browser shows the error
// itself and our callback never fires - so nothing at all reaches this terminal.
if (c.clientId && !c.clientId.endsWith(".apps.googleusercontent.com")) {
  console.log("  warn    GOOGLE_CLIENT_ID does not end in .apps.googleusercontent.com - a different kind of ID?");
}
if (c.clientId && /[\s"']/.test(c.clientId)) {
  console.log("  warn    GOOGLE_CLIENT_ID contains whitespace or a quote - check the .env line");
}
if (c.clientSecret && (c.clientSecret.length < 20 || /\s/.test(c.clientSecret))) {
  console.log("  warn    GOOGLE_CLIENT_SECRET looks wrong (too short, or contains whitespace)");
}

// The project that issued this client: Google puts its NUMBER in front of the client id.
// Everything in the console - test users, scopes, enabled APIs - must be done in THAT project.
const projectNumber = c.clientId ? c.clientId.split("-")[0] : "";
const consoleProject = c.projectId || projectNumber;
if (/^\d+$/.test(projectNumber)) {
  console.log("  note    the client in .env was issued by project NUMBER " + projectNumber);
}
console.log(
  "  " + (c.projectId ? "set     " : "blank   ") + "GOOGLE_PROJECT_ID" +
    (c.projectId ? " = " + c.projectId : "  (optional: the project ID you configure in the console)"),
);
if (consoleProject) {
  console.log("          configure THIS project - test users, scope and Gmail API:");
  console.log("          test users: https://console.cloud.google.com/auth/audience?project=" + consoleProject);
  console.log("          scopes:     https://console.cloud.google.com/auth/scopes?project=" + consoleProject);
  console.log("          gmail api:  https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=" + consoleProject);
  console.log("          clients:    https://console.cloud.google.com/auth/clients?project=" + consoleProject);
}
if (c.projectId && /^\d+$/.test(projectNumber)) {
  console.log("  note    project ID and project number name the same project only if that project's");
  console.log("          info page shows number " + projectNumber + " - otherwise the client belongs elsewhere,");
  console.log("          and consent will fail with access_denied no matter what you configure.");
}

/**
 * Does Google still have this client? A deliberately bogus code at the token endpoint answers
 * `invalid_client` when the id/secret are wrong or the client was deleted, and `invalid_grant`
 * when they are fine and only the code is bad. No consent, no user data: the only thing sent is
 * the client's own credentials, to the issuer that minted them.
 */
async function clientStillExists(): Promise<{ ok: boolean; line: string; problem?: string }> {
  if (!c.clientId || !c.clientSecret) return { ok: true, line: "skip    live client check needs both id and secret" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: "preflight-probe-not-a-real-code",
        client_id: c.clientId,
        client_secret: c.clientSecret,
        redirect_uri: c.redirectUri,
      }),
      signal: controller.signal,
    });
    const body = (await response.json()) as { error?: string; error_description?: string };
    if (body.error === "invalid_grant") return { ok: true, line: "ok      Google still has this client (id + secret accepted)" };
    // `deleted_client` is Google's own wording when the client was removed from the project.
    if (body.error === "invalid_client" || body.error === "deleted_client") {
      return {
        ok: false,
        line: "FAIL    Google rejects this client (" + body.error + "): deleted, or the id/secret do not match",
        problem: "the OAuth client in .env does not exist at Google any more (or the secret is wrong) - create one in the project you are configuring and paste its id + secret into .env",
      };
    }
    return { ok: true, line: "note    token endpoint answered " + (body.error || response.status) + " - unexpected, but not a dead client" };
  } catch (error) {
    return { ok: true, line: "note    could not reach the token endpoint (" + (error instanceof Error ? error.message : String(error)) + ")" };
  } finally {
    clearTimeout(timer);
  }
}

const liveClient = await clientStillExists();
console.log("  " + liveClient.line);
if (liveClient.problem) problems.push(liveClient.problem);

const port = redirect ? Number(redirect.port || (redirect.protocol === "https:" ? 443 : 80)) : 3002;
const free = await portFree(port);
console.log("  " + (free ? "ok      " : "FAIL    ") + "port " + port + " is free for the callback listener");
if (!free) problems.push("port " + port + " is busy - stop whatever holds it (e.g. npm run start:http) and retry");

const discovery = await reachable("https://accounts.google.com/.well-known/openid-configuration");
console.log("  " + (discovery.startsWith("HTTP 200") ? "ok      " : "FAIL    ") + "accounts.google.com reachable (" + discovery + ")");
if (!discovery.startsWith("HTTP 200")) problems.push("cannot reach Google's authorization server from this machine");

const consented = accountFromIdToken(loadTokens());
console.log("  " + (consented ? "ok      " : "note    ") + "account that consented so far: " + (consented || "none yet - run npm run auth"));

console.log("");
if (problems.length === 0) {
  console.log("preflight clean - `npm run auth` should reach the consent screen.");
} else {
  console.log("fix these first:");
  for (const problem of problems) console.log("  - " + problem);
  process.exit(1);
}