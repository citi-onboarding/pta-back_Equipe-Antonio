// One real call to the model with a synthetic PDF. Run it by hand, in a terminal
// where the key was set for that window only (no .env file):
//
//   $env:ANTHROPIC_API_KEY = "<key from the password manager>"; pnpm triage:smoke
//
// It reads only ANTHROPIC_API_KEY, AI_MODEL, AI_EFFORT and the four AI_PRICE_*
// variables, and it does not load a .env file on purpose. It uses no database
// and prints numbers only. A model without a price is not called.
import Anthropic from "@anthropic-ai/sdk";

import {
  checkSmokeEnvironment,
  formatSmokeReport,
  runTriageSmoke,
  smokeExitCode,
  smokeVerdict,
} from "../src/app/run-triage-smoke.js";

const TIMEOUT_MS = 120_000;

const checked = checkSmokeEnvironment(process.env);

if (!checked.ok) {
  process.stderr.write(`${checked.message}\n`);
  process.exitCode = 2;
} else {
  const client = new Anthropic({
    apiKey: checked.apiKey,
    maxRetries: 0,
    timeout: TIMEOUT_MS,
  });
  const report = await runTriageSmoke({
    client,
    model: checked.model,
    effort: checked.effort,
    timeoutMs: TIMEOUT_MS,
    prices: checked.prices,
  });
  for (const line of formatSmokeReport(report)) {
    process.stdout.write(`${line}\n`);
  }
  process.exitCode = smokeExitCode(smokeVerdict(report));
}
