#!/usr/bin/env node
/**
 * Mutation check for the weather lab.
 *
 * "A green suite proves the tests run. It does not prove they would notice a
 * fault." (cc-pw-qe-harness, definition of done #9 / "a spec must notice its
 * server failing")
 *
 * Each mutation below breaks ONE behaviour on purpose. The suite MUST fail;
 * a mutation that survives is a hole in the assertions, and this script exits
 * non-zero so a hole cannot pass as progress.
 *
 * Source files are restored after every mutation, including after a failure.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const isWindows = process.platform === "win32";

const MUTATIONS = [
  {
    name: "stdout discipline (log a line to stdout in the stdio entry)",
    file: "src/index.ts",
    find: 'console.error("weather-modern (stdio) running',
    replace: 'console.log("weather-modern (stdio) running',
  },
  {
    name: "tool inventory (rename a registered tool)",
    file: "src/server.ts",
    find: '"get_alerts",',
    replace: '"get_alerts_renamed",',
  },
  {
    name: "output contract (declare outputSchema but stop returning structuredContent)",
    file: "src/server.ts",
    find: "...(result.data && !result.isError ? { structuredContent: result.data } : {}),",
    replace: "",
  },
  {
    name: "tool annotations (drop the readOnlyHint a client shows)",
    file: "src/server.ts",
    find: '      annotations: {"readOnlyHint":true,"openWorldHint":true},',
    replace: "",
  },
  {
    name: "upstream failures (report an NWS error as a normal result instead of isError)",
    file: "src/server.ts",
    find: "const upstreamFailure = (reason: string): WeatherText => ({ text: reason, isError: true });",
    replace: "const upstreamFailure = (reason: string): WeatherText => ({ text: reason });",
  },
  {
    name: "error semantics (stop throwing in throws_unexpected)",
    file: "src/server.ts",
    find: 'throw new Error("Simulated internal bug in the weather lab server");',
    replace: 'return { content: [{ type: "text" as const, text: "no longer throws" }] };',
  },
  {
    name: "strict modern entry (drop legacy: reject, so 2025 traffic is served again)",
    file: "src/http.ts",
    find: 'createMcpHandler(() => createWeatherServer(), { legacy: "reject" })',
    replace: 'createMcpHandler(() => createWeatherServer())',
  },
  {
    name: "prompt inventory (rename a registered prompt)",
    file: "src/server.ts",
    find: '"plan_outdoor_activity",',
    replace: '"plan_outdoor_renamed",',
  },
  {
    name: "resource inventory (rename a resource URI)",
    file: "src/server.ts",
    find: '"weather://alert-severity",',
    replace: '"weather://severity-renamed",',
  },
  {
    name: "paging: the end (drop nextCursor, so a client believes page one is everything)",
    file: "src/paging.ts",
    find: "...(more && last !== undefined ? { nextCursor: encode(keyOf(last)) } : {})",
    replace: "...(more && last !== undefined ? {} : {})",
  },
  {
    name: "paging: an empty cursor (test it for truth, so it silently means page one)",
    file: "src/paging.ts",
    find: "if (cursor !== undefined) {",
    replace: "if (cursor) {",
  },
  {
    name: "paging: an unknown cursor (start again instead of refusing it)",
    file: "src/paging.ts",
    find: "if (at === -1) {",
    replace: "if (at === -2) {",
  },
  {
    name: "paging: altered cursors (accept whatever the lenient decoder makes of them)",
    file: "src/paging.ts",
    find: " || encode(text.slice(PREFIX.length)) !== cursor",
    replace: "",
  },
  {
    name: "paging: the boundary (repeat the last item of a page on the next one)",
    file: "src/paging.ts",
    find: "start = at + 1;",
    replace: "start = at;",
  },
  {
    name: "paging: the last page (offer one more cursor when the list has ended)",
    file: "src/paging.ts",
    find: "start + size < all.length",
    replace: "start < all.length",
  },
];

function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: "utf8", shell: isWindows });
}

function stripAnsi(text) {
  return String(text).replace(/\u001b\[[0-9;]*m/g, "");
}

function firstFailure(output) {
  const line = stripAnsi(output)
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^(?:\u2716|not ok)/.test(l) && !/failing/.test(l));
  return line ? line.replace(/^not ok \d+\s*-\s*/, "").replace(/^[\u2716]\s*/, "").replace(/\s*\(.*$/, "") : "(no failing line captured)";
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

  const build = run("npm", ["run", "build"], root);
  if (build.status !== 0) {
    writeFileSync(target, original);
    results.push({ name: mutation.name, verdict: "SKIPPED", detail: "mutated source did not compile" });
    continue;
  }

  const tests = run(process.execPath, ["--test"], path.join(root, "build"));
  const caught = tests.status !== 0;
  results.push({
    name: mutation.name,
    verdict: caught ? "CAUGHT" : "SURVIVED",
    detail: caught ? "suite failed as required (exit " + tests.status + ")" : "the suite still passed - assertion hole",
  });

  writeFileSync(target, original);
  run("npm", ["run", "build"], root); // restore the build output too
}

console.log("\nMutation check");
console.log("==============");
for (const r of results) console.log(`${r.verdict.padEnd(9)} ${r.name}\n          -> ${r.detail}`);

const survived = results.filter((r) => r.verdict === "SURVIVED").length;
const skipped = results.filter((r) => r.verdict === "SKIPPED").length;
console.log(`\ncaught ${results.length - survived - skipped}/${results.length}${skipped ? `, skipped ${skipped}` : ""}`);
process.exit(survived > 0 || skipped > 0 ? 1 : 0); // a skipped anchor is a hole too