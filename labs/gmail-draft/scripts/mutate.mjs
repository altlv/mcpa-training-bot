#!/usr/bin/env node
/**
 * Mutation check for the gmail-draft lab.
 *
 * "A green suite proves the tests run, not that they would notice a fault."
 * Each mutation breaks one behaviour; the suite MUST fail. A mutation that
 * survives - or an anchor that no longer matches - fails this run.
 *
 * Anchors are single-line on purpose: multi-line anchors broke silently on this
 * repo's CRLF files before.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const isWindows = process.platform === "win32";

const MUTATIONS = [
  {
    name: "blast radius (rename the tool so a sending-sounding capability appears)",
    file: "src/server.ts",
    find: '"create_draft",',
    replace: '"send_message",',
  },
  {
    name: "template choice (offer only the first template in the elicitation)",
    file: "src/server.ts",
    find: "enum: Object.keys(TEMPLATES),",
    replace: "enum: [Object.keys(TEMPLATES)[0]],",
  },
  {
    name: "sealed state (forget which template was chosen between rounds)",
    file: "src/server.ts",
    find: "requestState: await stateCodec.mint({ stage: 2, to: recipient, template: chosen.template }),",
    replace: "requestState: await stateCodec.mint({ stage: 2, to: recipient }),",
  },
  {
    name: "honesty (stop reporting that nothing was sent)",
    file: "src/server.ts",
    find: '"Draft created (id " + draft.draftId + "). Nothing was sent."',
    replace: '"Draft created (id " + draft.draftId + ")."',
  },
  {
    name: "stdout discipline (log to stdout in the stdio entry)",
    file: "src/tests/fake-stdio.ts",
    find: "console.error(",
    replace: "console.log(",
  },
  {
    name: "prompt inventory (rename one of the two email prompts)",
    file: "src/server.ts",
    find: '"intro_email",',
    replace: '"intro_email_renamed",',
  },
  {
    name: "account resource (rename the gmail://account URI)",
    file: "src/server.ts",
    find: '"gmail://account",',
    replace: '"gmail://account-renamed",',
  },
];

function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: "utf8", shell: isWindows, maxBuffer: 32 * 1024 * 1024 });
}

// Detail is deliberately the exit status: parsing the reporter output proved fragile
// (it depends on glyphs and colour codes). The verdict itself is the exit code.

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
  const tests = run(process.execPath, ["--test", "--test-reporter=dot"], path.join(root, "build"));
  const caught = tests.status !== 0;
  results.push({
    name: mutation.name,
    verdict: caught ? "CAUGHT" : "SURVIVED",
    detail: caught ? "suite failed as required (exit " + tests.status + ")" : "the suite still passed - assertion hole",
  });
  writeFileSync(target, original);
  run("npm", ["run", "build"], root);
}

console.log("\nMutation check");
console.log("==============");
for (const r of results) console.log(r.verdict.padEnd(9) + r.name + "\n          -> " + r.detail);
const survived = results.filter((r) => r.verdict === "SURVIVED").length;
const skipped = results.filter((r) => r.verdict === "SKIPPED").length;
console.log("\ncaught " + (results.length - survived - skipped) + "/" + results.length + (skipped ? ", skipped " + skipped : ""));
process.exit(survived > 0 || skipped > 0 ? 1 : 0);