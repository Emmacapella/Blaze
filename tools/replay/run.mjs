// Blaze million-round replay harness — Phases 1 + 2 runner.
//
//   node tools/replay/run.mjs [--fast] [--selftest] [--named-only]
//
// Compiles the repo's own wager engine libs with the repo's TypeScript,
// then replays fixed-seed rounds through them: all 12 staking games,
// each against an independently derived theoretical RTP with an
// exact-variance z-test (fail at |z| > 4), plus deterministic named
// cases (known-answer vectors, the Crash tie rule, the Hi-Lo C2 draw
// sequence, and the MAXWIN cap cases in maxwin.mjs, which execute
// server.ts against a fake Supabase client). Writes
// tools/replay/report.json. Exit code 1 on any FAIL.
//
// --fast       scale every simulation line down 10x (pre-push smoke).
// --selftest   additionally proves the harness can FAIL: it replays
//              the Hi-Lo skip line under the pre-fix C2 draw rule and
//              requires the run to flag the resulting ~100% win rate.
// --named-only run only the named cases (no simulation lines).

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { buildLines, namedCases, playHiLo } from "./games.mjs";
import { buildLines2, namedCases2 } from "./games2.mjs";
import { maxWinCases } from "./maxwin.mjs";
import { chainCases } from "./chain.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const buildDir = path.join(here, ".build");
const FAST = process.argv.includes("--fast");
const SELFTEST = process.argv.includes("--selftest");
const NAMED_ONLY = process.argv.includes("--named-only");
const Z_FAIL = 4;

// ---- compile the engine libs with the repo's own tsc ----------------
fs.rmSync(buildDir, { recursive: true, force: true });
const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
const LIB_NAMES = ["fair", "dice", "limbo", "crash", "rounds", "hilo",
  "wheel", "plinko", "mines", "keno", "coinflip", "hashdice", "double",
  "double-rounds", "tower", "seed-chain"];
const libFiles = LIB_NAMES
  .map((n) => path.join(root, "src", "lib", "wager", `${n}.ts`));
execFileSync(process.execPath, [tsc, ...libFiles,
  "--outDir", buildDir, "--module", "commonjs", "--target", "es2021",
  "--moduleResolution", "node", "--skipLibCheck",
], { stdio: "inherit" });
const require = createRequire(import.meta.url);
const libs = {};
for (const n of LIB_NAMES) libs[n] = require(path.join(buildDir, `${n}.js`));

// The MAXWIN named cases execute server.ts itself. It is transpiled
// (not type-checked — the app build owns that) into the same build
// dir so its relative lib imports resolve to the compiled libs above.
// Its app-level imports (@/lib/supabase, @/lib/accounts, next/server)
// are stubbed: the cases pass a fake Supabase client in explicitly
// and never touch those modules' real implementations.
const ts = require(path.join(root, "node_modules", "typescript"));
const serverSource = fs.readFileSync(path.join(root, "src", "lib", "wager", "server.ts"), "utf8");
const transpiled = ts.transpileModule(serverSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021, esModuleInterop: true },
  fileName: "server.ts",
  reportDiagnostics: true,
});
if (transpiled.diagnostics?.length) {
  throw new Error(`server.ts transpile failed: ${transpiled.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")).join("; ")}`);
}
fs.writeFileSync(path.join(buildDir, "server.js"), transpiled.outputText);
fs.mkdirSync(path.join(buildDir, "node_modules", "@", "lib"), { recursive: true });
fs.writeFileSync(path.join(buildDir, "node_modules", "@", "lib", "supabase.js"),
  "exports.createServiceSupabase = () => null;\n");
fs.writeFileSync(path.join(buildDir, "node_modules", "@", "lib", "accounts.js"),
  "exports.pointsSummary = async () => { throw new Error('stubbed in replay harness'); };\n"
  + "exports.userFromToken = async () => { throw new Error('stubbed in replay harness'); };\n");
fs.mkdirSync(path.join(buildDir, "node_modules", "next"), { recursive: true });
fs.writeFileSync(path.join(buildDir, "node_modules", "next", "server.js"),
  "exports.NextResponse = { json: (body, init) => ({ body, status: init?.status ?? 200 }) };\n");
libs.server = require(path.join(buildDir, "server.js"));

// The chain cases execute verifyClient.ts (browser WebCrypto code;
// Node's global crypto provides the same subtle API).
const vcSource = fs.readFileSync(path.join(root, "src", "lib", "wager", "verifyClient.ts"), "utf8");
const vcTranspiled = ts.transpileModule(vcSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021, esModuleInterop: true },
  fileName: "verifyClient.ts",
  reportDiagnostics: true,
});
if (vcTranspiled.diagnostics?.length) {
  throw new Error(`verifyClient.ts transpile failed: ${vcTranspiled.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")).join("; ")}`);
}
fs.writeFileSync(path.join(buildDir, "verifyClient.js"), vcTranspiled.outputText);
libs.verifyClient = require(path.join(buildDir, "verifyClient.js"));

// ---- statistics ------------------------------------------------------
function runLine(line, server, n) {
  let sum = 0, wins = 0;
  for (let i = 0; i < n; i++) {
    const payout = line.play(server, CLIENT, i);
    sum += payout;
    if (payout > 0) wins++;
  }
  const mean = sum / n;
  const sd = Math.sqrt(line.theory.variance / n);
  const z = (mean - line.theory.mean) / sd;
  return { n, mean, z, winRate: wins / n, pass: Math.abs(z) <= Z_FAIL };
}

const CLIENT = "replay-client";
const MASTERS = ["blaze-replay-master-a", "blaze-replay-master-b", "blaze-replay-master-c"];
// Per-line round counts (line.rounds) are set by variance need in the
// game files; --fast scales every line down 10x.
const repsFor = (line) => {
  const base = line.rounds ?? [1000000, 250000, 250000];
  return FAST ? base.map((n) => Math.ceil(n / 10)) : base;
};

let failures = 0;
const report = { generatedAt: new Date().toISOString(), fast: FAST, namedOnly: NAMED_ONLY, named: [], lines: [], selftest: null };

// ---- named cases -----------------------------------------------------
console.log("Named cases:");
for (const c of [...namedCases(libs), ...namedCases2(libs), ...(await maxWinCases(libs)), ...(await chainCases(libs))]) {
  report.named.push(c);
  if (!c.ok) failures++;
  console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.id} — ${c.detail}`);
}

// ---- simulation lines -------------------------------------------------
const lines = NAMED_ONLY ? [] : [...buildLines(libs), ...buildLines2(libs)];
console.log(NAMED_ONLY
  ? "\nSimulation lines skipped (--named-only)."
  : `\nSimulation lines (stake 100, cap 10000, fail at |z| > ${Z_FAIL}):`);
for (const line of lines) {
  const t0 = Date.now();
  const lineReps = repsFor(line);
  const repResults = MASTERS.map((master, i) => runLine(line, master, lineReps[i]));
  const ms = Date.now() - t0;
  const pass = repResults.every((r) => r.pass);
  if (!pass) failures++;
  const main = repResults[0];
  report.lines.push({
    id: line.id, game: line.game, desc: line.desc,
    theoryMean: line.theory.mean, theoryWinRate: line.theory.winRate,
    reps: repResults, ms, pass,
  });
  console.log(
    `  ${pass ? "PASS" : "FAIL"}  ${line.id.padEnd(22)} theory RTP ${(line.theory.mean).toFixed(2)} ` +
    `sim RTP ${main.mean.toFixed(2)} z=${main.z.toFixed(2)} win ${(main.winRate * 100).toFixed(2)}% ` +
    `(reps z: ${repResults.map((r) => r.z.toFixed(2)).join(", ")}) ${(ms / 1000).toFixed(1)}s`,
  );
}

// ---- self-test: the harness must be able to fail ----------------------
if (SELFTEST) {
  const n = 50000;
  let sum = 0, wins = 0;
  for (let i = 0; i < n; i++) {
    const r = playHiLo(libs, MASTERS[0], CLIENT, i, { skips: 1, guess: "optimal" }, true);
    sum += r.payout;
    if (r.win) wins++;
  }
  const rtp = sum / n;
  const winRate = wins / n;
  // Judge the mutant by the harness's own gate: the skip line's theory
  // (win rate ~78.6%, RTP ~96.82). The bug makes the guess unlosable, so
  // the win rate goes to ~100% and the z-score explodes.
  const skipLine = buildLines(libs).find((l) => l.id === "hilo-skip1-optimal-1");
  const z = (rtp - skipLine.theory.mean) / Math.sqrt(skipLine.theory.variance / n);
  const caught = winRate > 0.99 && Math.abs(z) > Z_FAIL;
  report.selftest = { bug: "C2 draw-at-cards.length", n, rtp, winRate, z, caught };
  if (!caught) failures++;
  console.log(`\nSelf-test (C2 mutant): win rate ${(winRate * 100).toFixed(2)}%, RTP ${rtp.toFixed(2)}, z=${z.toFixed(1)} — ${caught ? "CAUGHT (harness flags the exploit)" : "NOT CAUGHT (harness is blind!)"}`);
}

fs.writeFileSync(path.join(here, "report.json"), JSON.stringify(report, null, 2));
console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILURE(S)`} — report written to tools/replay/report.json`);
process.exit(failures === 0 ? 0 : 1);
