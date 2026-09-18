/**
 * Minimal .env loader - keeps this lab dependency-free.
 * Values loaded here are never printed; auth-status reports key NAMES only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function loadEnv(): Record<string, string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, "..", ".env");
  const parsed: Record<string, string> = {};
  try {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const at = trimmed.indexOf("=");
      if (at < 0) continue;
      // Tolerate how people actually write .env files:
      //   KEY="value"      -> the quotes are not part of the value
      //   KEY=value # note -> an unquoted trailing comment is not part of the value
      // Getting this wrong silently produces "client not found" at Google, where the
      // browser shows the error and our callback never fires.
      let value = trimmed.slice(at + 1).trim();
      if (/^(".*"|'.*')$/.test(value)) {
        value = value.slice(1, -1).trim();
      } else {
        const commentAt = value.indexOf(" #");
        if (commentAt >= 0) value = value.slice(0, commentAt).trim();
      }
      parsed[trimmed.slice(0, at).trim()] = value;
    }
  } catch {
    // no .env yet - callers report what is missing by name
  }
  return { ...parsed, ...(process.env as Record<string, string>) };
}

export function config() {
  const env = loadEnv();
  return {
    clientId: env.GOOGLE_CLIENT_ID ?? "",
    clientSecret: env.GOOGLE_CLIENT_SECRET ?? "",
    redirectUri: env.GOOGLE_REDIRECT_URI ?? "http://127.0.0.1:3002/callback",
    // The mailbox this lab acts as. Not a secret, and not learned from any API call:
    // we never read the profile, so it has to be declared here.
    mailbox: (env.LAB_MAILBOX ?? "").trim(),
    scope: env.GOOGLE_SCOPE ?? "https://www.googleapis.com/auth/gmail.compose",
    // The Google Cloud project you configure in the console, by its ID (e.g. my-project-12345).
    // Not a secret and not used in any request: the client id carries the project NUMBER, and
    // the console addresses the same project by ID, so preflight can name both and catch the
    // mismatch that produces "access_denied" while the settings look right.
    projectId: (env.GOOGLE_PROJECT_ID ?? "").trim(),
  };
}