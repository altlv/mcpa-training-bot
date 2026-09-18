/**
 * One-off consent run: prints the URL, receives the loopback callback, stores tokens.
 * It binds the REDIRECT port, so do not run the HTTP entry at the same time.
 */
import { createServer } from "node:http";
import { buildAuthUrl, createPkce, exchangeCode, saveTokens } from "./auth.js";
import { config } from "./env.js";

const { verifier, challenge } = createPkce();
const c = config();
const port = Number(new URL(c.redirectUri).port || 80);

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", c.redirectUri);
  if (url.pathname !== "/callback") {
    res.writeHead(404).end("not the callback");
    return;
  }
  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  if (error || !code) {
    res.writeHead(400).end("consent failed: " + (error ?? "no code"));
    console.error("consent failed:", error ?? "no code returned");
    server.close();
    return;
  }
  try {
    const tokens = await exchangeCode(code, verifier);
    saveTokens(tokens);
    res.writeHead(200, { "content-type": "text/plain" }).end("Tokens stored. You can close this tab.");
    console.error("tokens stored. granted scope: " + (tokens.scope ?? "(not reported)"));
    console.error("refresh token present: " + Boolean(tokens.refresh_token));
  } catch (e) {
    res.writeHead(500).end("token exchange failed - see the terminal");
    console.error("token exchange failed:", e instanceof Error ? e.message : e);
  } finally {
    server.close();
  }
});

server.listen(port, () => {
  console.error("1) open this URL in a browser signed in as the throwaway account:");
  console.error("   " + buildAuthUrl(challenge));
  console.error("2) waiting for the callback on " + c.redirectUri);
});