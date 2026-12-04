// Evaluation of the document triage on the client's real PDFs (S2-13). Run it
// by hand, in a terminal where the key was set for that window only (no .env
// file). The PDFs and the answers file stay outside Git (analysis/data/ is
// ignored):
//
//   $env:TRIAGE_EVAL_DIR = "C:\...\PTA-2026.2"
//   pnpm triage:eval --estimate        # no key, no call, no answers file
//   $env:TRIAGE_EVAL_ANSWERS = "analysis\data\triage-eval-answers.json"
//   pnpm triage:eval --check           # no key, no call: checks the files
//   $env:ANTHROPIC_API_KEY = "<key from the password manager>"
//   $env:TRIAGE_EVAL_SPEND_LIMIT_MICROS = "1500000"
//   pnpm --silent triage:eval --run > analysis\data\triage-eval-report.md
//
// Only --run calls the model; no mode, a misspelled one or two modes are
// refused with exit code 2. --run requires TRIAGE_EVAL_SPEND_LIMIT_MICROS, at
// most 3000000 (US$ 3); it must also fit the credit left in the Console (see
// MAX_EVAL_SPEND_LIMIT_MICROS). By default only claude-opus-5-5:low, the
// production configuration, runs; TRIAGE_EVAL_ONLY=all runs the four, and a
// list (for example "claude-sonnet-5-5:low,claude-opus-5-5:low") runs each
// combination once, in the order of EVAL_COMBINATIONS.
// The answers file has the format of scripts/triage-eval-answers.example.json.
// It uses no database and prints labels, numbers and categories only.
import Anthropic from "@anthropic-ai/sdk";

import { runEvalCommand } from "../src/app/run-triage-eval.js";

const TIMEOUT_MS = 120_000;

process.exitCode = await runEvalCommand({
  environment: process.env,
  args: process.argv.slice(2),
  createClient: (apiKey) =>
    new Anthropic({ apiKey, maxRetries: 0, timeout: TIMEOUT_MS }),
  write: (line) => process.stdout.write(`${line}\n`),
  writeError: (line) => process.stderr.write(`${line}\n`),
  timeoutMs: TIMEOUT_MS,
});
