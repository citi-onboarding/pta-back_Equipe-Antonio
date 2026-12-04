// Evaluation of the document triage on the client's real PDFs (S2-13). Run it
// by hand, in PowerShell. It uses no database and prints labels ("pedido 01"),
// numbers and categories only.
//
// 1. Copy the 18 PDFs (the folders "Pedidos em PDF" and "Contratos em PDF" of
//    PTA-2026.2, not the PDFs at its root) into one flat folder outside Git
//    (analysis/data/ is ignored), and write the answers file there, in the
//    format of scripts/triage-eval-answers.example.json. "file" is the bare
//    file name, with the same upper and lower case as the file.
//
//   $env:TRIAGE_EVAL_DIR = "analysis\data\triage-eval\pdfs"
//   $env:TRIAGE_EVAL_ANSWERS = "analysis\data\triage-eval\answers.json"
//   pnpm triage:eval --estimate        # no key, no call, no answers file
//   pnpm triage:eval --check           # no key, no call: checks the files
//
// 2. Only --run calls the model, and only with all of these in this terminal
//    window (never a .env file):
//    - TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED=yes: DistriLux and Antonio
//      authorized sending the real PDFs to Anthropic (ADR-0010);
//    - TRIAGE_EVAL_SPEND_LIMIT_MICROS, at most 3000000 (US$ 3). For one run of
//      Opus low, 1200000 to 1500000. The worst case is the limit plus one
//      answer (about US$ 0.40). It must fit the credit left in the Console:
//      limit + 0.40 <= remaining credit - (application limit - what agent_runs
//      counts) - 0.80;
//    - ANTHROPIC_API_KEY, and no ANTHROPIC_BASE_URL.
//    By default only claude-opus-5-5:low, the production configuration, runs;
//    TRIAGE_EVAL_ONLY=all runs the four, and a list (for example
//    "claude-sonnet-5-5:low,claude-opus-5-5:low") runs each combination once,
//    in the order of EVAL_COMBINATIONS. The reserve of each analysis (one
//    maximum answer for the largest PDF) is also its own limit.
//
//   $env:TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED = "yes"
//   $env:TRIAGE_EVAL_SPEND_LIMIT_MICROS = "1500000"
//   $env:ANTHROPIC_API_KEY = "<key from the password manager>"
//   pnpm --silent triage:eval --run | Out-File -Encoding utf8 analysis\data\triage-eval-report.md
//
// 3. Subtract the amount of the report's last lines from the remaining credit,
//    and delete the copy of the PDFs (LGPD: keep no more than needed).
//
// No mode, a misspelled one or two modes are refused with exit code 2.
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
