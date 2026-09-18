/**
 * Prints what is configured - key NAMES only, never values.
 * This is how the setup can be verified without anyone reading the secret.
 */
import { config, loadEnv } from "./env.js";
import { loadTokens } from "./auth.js";

const env = loadEnv();
console.log("env keys (from .env and the process):");
for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "GOOGLE_SCOPE"]) {
  console.log("  " + name + ": " + (env[name] ? "present" : "MISSING"));
}
const c = config();
console.log("redirect: " + c.redirectUri);
console.log("scope: " + c.scope);
console.log(
  "mailbox (LAB_MAILBOX): " +
    (c.mailbox
      ? c.mailbox + "  <- consent is requested for this account and drafts carry it as From"
      : "MISSING - set it, or consent may happen as the wrong Google account and drafts carry no From"),
);

const tokens = loadTokens();
if (!tokens) {
  console.log("tokens: MISSING - run `npm run auth`");
  process.exit(1);
}
console.log("tokens: present");
console.log("  has refresh_token: " + Boolean(tokens.refresh_token));
console.log("  expires_at: " + new Date(tokens.expires_at * 1000).toISOString());
console.log("  granted scope: " + (tokens.scope ?? "(not reported)"));