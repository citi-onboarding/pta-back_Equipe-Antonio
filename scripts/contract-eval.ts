// Offline evaluation of the contract readings (IA-04). It calls no model and
// uses no database or key: it compares recorded extraction answers, with the
// portal's own date rules, with an answer sheet written by a person, printing
// labels, field names and counts only.
//
//   $env:CONTRACT_EVAL_ANSWERS = "analysis\data\contract-eval\answers.json"
//   $env:CONTRACT_EVAL_READINGS = "analysis\data\contract-eval\readings.json"
//   pnpm triage:contracts-eval
//
// The formats are those of scripts/contract-eval-*.example.json. Keep real
// files under analysis/data/ (ignored by Git): they quote the client's PDFs.
// A paid run that records readings needs Antonio's approval and a cost ceiling.
import { readFile } from "node:fs/promises";

import { runContractEval } from "../src/app/run-contract-eval.js";

const file = (variable: string) => () =>
  readFile(process.env[variable] ?? "", "utf8");

process.exitCode = await runContractEval({
  answers: file("CONTRACT_EVAL_ANSWERS"),
  readings: file("CONTRACT_EVAL_READINGS"),
  write: (line) => process.stdout.write(`${line}\n`),
  writeError: (line) => process.stderr.write(`${line}\n`),
});
