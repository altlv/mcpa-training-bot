#!/usr/bin/env node
/**
 * Mutation check for the OAuth lab.
 *
 * Each mutation removes ONE security check on purpose. The suite MUST fail; a mutation that
 * survives means a check nobody would notice losing, and this script exits non-zero.
 * A skipped anchor is a hole too. Source files are restored after every mutation.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const isWindows = process.platform === "win32";

// A check is disabled by AND-ing it with an env var nobody sets. `if (false && …)` would be
// shorter, but TypeScript rejects a constant condition, and a mutant that does not compile
// proves nothing (it is reported as SKIPPED).
const NEVER = "process.env.LAB_MUTANT_NEVER_SET";

const MUTATIONS = [
  { name: "audience binding (accept tokens for any MCP server)", file: "src/resource-server.ts", find: "if (claims.aud !== RESOURCE_URL)", replace: `if (claims.aud !== RESOURCE_URL && ${NEVER})` },
  { name: "issuer check (accept tokens from any issuer)", file: "src/resource-server.ts", find: "if (claims.iss !== ISSUER)", replace: `if (claims.iss !== ISSUER && ${NEVER})` },
  { name: "per-tool scope (get_alerts no longer needs weather:alerts)", file: "src/resource-server.ts", find: 'if (mcpMethod === "tools/call" && (mcpName === "get_alerts" || mcpName === "confirm_and_fetch_alerts")) scopes.push(SCOPE_ALERTS);', replace: "" },
  { name: "discovery hint (drop resource_metadata from the challenge)", file: "src/resource-server.ts", find: "resourceMetadataUrl: RESOURCE_METADATA_URL,", replace: "" },
  { name: "scope gate misses the asking tool (it could ask, then fetch, without weather:alerts)", file: "src/resource-server.ts", find: '(mcpName === "get_alerts" || mcpName === "confirm_and_fetch_alerts")', replace: '(mcpName === "get_alerts")' },
  { name: "PKCE (skip the code_verifier comparison)", file: "src/authorization-server.ts", find: "if (computed !== grant.codeChallenge)", replace: `if (computed !== grant.codeChallenge && ${NEVER})` },
  { name: "single-use codes (allow a replayed code)", file: "src/authorization-server.ts", find: "if (grant.used) return", replace: `if (grant.used && ${NEVER}) return` },
  { name: "redirect_uri registration (open redirector)", file: "src/authorization-server.ts", find: "if (!client.redirect_uris.includes(redirectUri))", replace: `if (!client.redirect_uris.includes(redirectUri) && ${NEVER})` },
  { name: "iss on the authorization response (RFC 9207)", file: "src/authorization-server.ts", find: 'target.searchParams.set("iss", ISSUER); // RFC 9207: lets the client', replace: '// removed iss // RFC 9207: lets the client' },
];

function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: "utf8", shell: isWindows });
}

const results = [];
for (const mutation of MUTATIONS) {
  const target = path.join(root, mutation.file);
  const original = readFileSync(target, "utf8");
  if (!original.includes(mutation.find)) {
    results.push({ name: mutation.name, verdict: "SKIPPED", detail: "anchor not found - update this mutation" });
    continue;
  }
  writeFileSync(target, original.replace(mutation.find, mutation.replace));
  try {
    const build = run("npm", ["run", "build"], root);
    if (build.status !== 0) {
      results.push({ name: mutation.name, verdict: "SKIPPED", detail: "mutated source did not compile" });
      continue;
    }
    const tests = run(process.execPath, ["--test"], path.join(root, "build"));
    const caught = tests.status !== 0;
    results.push({ name: mutation.name, verdict: caught ? "CAUGHT" : "SURVIVED", detail: caught ? "suite failed as required" : "the suite still passed - assertion hole" });
  } finally {
    writeFileSync(target, original);
  }
}
run("npm", ["run", "build"], root); // restore the build output

console.log("\nMutation check (OAuth lab)");
console.log("==========================");
for (const r of results) console.log(`${r.verdict.padEnd(9)} ${r.name}\n          -> ${r.detail}`);
const holes = results.filter((r) => r.verdict !== "CAUGHT").length;
console.log(`\ncaught ${results.length - holes}/${results.length}`);
process.exit(holes > 0 ? 1 : 0);
