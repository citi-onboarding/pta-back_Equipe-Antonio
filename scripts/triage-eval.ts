// Evaluation of the document triage on the client's real PDFs (S2-13). Run it
// by hand, in a terminal where the key was set for that window only (no .env
// file). The PDFs and the answers file stay outside Git (analysis/data/ is
// ignored):
//
//   $env:TRIAGE_EVAL_DIR = "C:\...\PTA-2026.2"
//   $env:TRIAGE_EVAL_ANSWERS = "analysis\data\triage-eval-answers.json"
//   pnpm triage:eval --check           # no key, no call: checks the files
//   $env:ANTHROPIC_API_KEY = "<key from the password manager>"
//   pnpm --silent triage:eval > analysis\data\triage-eval-report.md
//
// Optional: TRIAGE_EVAL_SPEND_LIMIT_MICROS (default 10000000, US$ 10) and
// TRIAGE_EVAL_ONLY (for example "claude-sonnet-5-5:low"). The answers file has
// the format of scripts/triage-eval-answers.example.json. It uses no database
// and prints labels, numbers and categories only.
import Anthropic from "@anthropic-ai/sdk";

import {
  checkEvalEnvironment,
  formatEvalReport,
  formatPlanCheck,
  loadEvalPlan,
  runTriageEval,
} from "../src/app/run-triage-eval.js";

const TIMEOUT_MS = 120_000;

const checked = checkEvalEnvironment(process.env, process.argv.slice(2));

if (!checked.ok) {
  process.stderr.write(`${checked.message}\n`);
  process.exitCode = 2;
} else {
  const loaded = await loadEvalPlan(checked);
  if (!loaded.ok) {
    process.stderr.write(`${loaded.message}\n`);
    process.exitCode = 2;
  } else if (checked.mode === "check") {
    for (const line of formatPlanCheck(loaded.plan)) {
      process.stdout.write(`${line}\n`);
    }
  } else {
    const client = new Anthropic({
      apiKey: checked.apiKey,
      maxRetries: 0,
      timeout: TIMEOUT_MS,
    });
    const report = await runTriageEval({
      plan: loaded.plan,
      client,
      combinations: checked.combinations,
      spendLimitMicros: checked.spendLimitMicros,
      timeoutMs: TIMEOUT_MS,
    });
    for (const line of formatEvalReport(report)) {
      process.stdout.write(`${line}\n`);
    }
  }
}
