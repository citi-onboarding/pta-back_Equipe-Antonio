// Offline evaluation of the PDF order lines (IA-04). It calls no model and uses
// no database or key: it runs the portal's own classification over recorded
// readings and compares the result with an answer sheet written by a person,
// printing labels and counts only.
//
//   $env:LINES_EVAL_ANSWERS = "analysis\data\lines-eval\answers.json"
//   $env:LINES_EVAL_READINGS = "analysis\data\lines-eval\readings.json"
//   pnpm triage:lines-eval
//
// The formats are those of scripts/order-lines-eval-*.example.json. Keep real
// files under analysis/data/ (ignored by Git): they quote the client's PDFs.
// A label is printed in the report and in errors: never a customer name, only
// a neutral one such as "pedido 01". A document marked "(misaligned)" has a
// different number of lines than its answer sheet, so its counts are shifted.
// A paid run that records readings needs Antonio's approval and a cost ceiling.
import { readFile } from "node:fs/promises";

import { runOrderLinesEval } from "../src/app/run-order-lines-eval.js";

const file = (variable: string) => () =>
  readFile(process.env[variable] ?? "", "utf8");

process.exitCode = await runOrderLinesEval({
  answers: file("LINES_EVAL_ANSWERS"),
  readings: file("LINES_EVAL_READINGS"),
  write: (line) => process.stdout.write(`${line}\n`),
  writeError: (line) => process.stderr.write(`${line}\n`),
});
