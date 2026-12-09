import { randomUUID } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type {
  Message,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/messages";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";

import type { DocumentTriageRepository } from "../modules/document-triage/document-triage.repository.js";
import {
  createDocumentTriageService,
  type DocumentTriageAnalyzer,
} from "../modules/document-triage/document-triage.service.js";
import { MAX_PDF_BYTES } from "../modules/document-triage/document-triage.upload.js";
import {
  calculateEstimatedCostMicros,
  createAiRunGovernance,
  type AgentRunStore,
  type AiPrices,
} from "../shared/ai/agent-run-recorder.js";
import type { AiModelUsage } from "../shared/ai/ai-run-events.js";
import { createClaudeDocumentAnalyzer } from "../shared/ai/claude-document-analyzer.js";
import type {
  AiCustomerLookup,
  AiCustomerMatch,
} from "../shared/ai/customer-lookup.js";
import {
  optionalAiPrice,
  resolveModelPrices,
  type AiPriceOverrides,
} from "../shared/ai/model-prices.js";
import { hasRoomForRun } from "../shared/ai/spend-guard.js";
import { HttpProblem } from "../shared/http/problem.js";

/*
 * Local evaluation of the document triage on the client's real PDFs (S2-13).
 *
 * It runs the same analyzer, the same triage service and the same AI run
 * governance as the route, with every store in memory: no database, no
 * homologation. The expected answers come from a file written and reviewed by a
 * person, never from the model. It prints labels ("pedido 01"), numbers and
 * categories only: never a file name, a customer, a CNPJ, the key, the PDF text
 * or the answer text.
 */

export const EVAL_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5"] as const;
export const EVAL_EFFORTS = ["low", "medium"] as const;

export type EvalModel = (typeof EVAL_MODELS)[number];
export type EvalEffort = (typeof EVAL_EFFORTS)[number];

export interface EvalCombination {
  model: EvalModel;
  effort: EvalEffort;
}

/**
 * The same model is never run twice in a row: the PDF is cached for a few
 * minutes after a call, and a second pass of the same model right away could
 * read it and look cheaper than it is. The first one is the production
 * configuration, the only one run by default.
 */
export const EVAL_COMBINATIONS: readonly EvalCombination[] = [
  { model: "claude-opus-5-5", effort: "low" },
  { model: "claude-sonnet-5-5", effort: "low" },
  { model: "claude-opus-5-5", effort: "medium" },
  { model: "claude-sonnet-5-5", effort: "medium" },
];

/*
 * No default: a paid run states its own limit, at most US$ 3. The evaluation
 * spends outside the application counter (agent_runs), so the limit must also
 * fit the credit left in the Console: limit + US$ 0.40 (one more answer) <=
 * remaining credit - (application limit - what agent_runs already counts) -
 * US$ 0.80 (one large production analysis).
 */
export const MAX_EVAL_SPEND_LIMIT_MICROS = 3_000_000;
// The production default of AI_RUN_RESERVE_MICROS: one run may spend US$ 1.
const PRODUCTION_RESERVE_MICROS = 1_000_000;

/*
 * The fixed input of each call: the prompt, the two tools, the output schema
 * and the system prompt the API adds for tools and a JSON schema. The text in
 * claude-document-analyzer.ts is about 2,000 characters (some 500 tokens at 4
 * characters per token); the added system prompt is not in the code and the
 * two smokes of 2026-12-02 report a total cost only, no tokens. So this is a
 * conservative estimate, not a measure.
 */
export const ESTIMATED_FIXED_INPUT_TOKENS = 2_000;
/** Anthropic: a PDF page usually takes 1,500 to 3,000 tokens. */
export const PDF_TOKENS_PER_PAGE = { floor: 1_500, upper: 3_000 } as const;
/** MAX_OUTPUT_TOKENS of claude-document-analyzer.ts: the most one call answers. */
export const MAX_OUTPUT_TOKENS_PER_CALL = 16_000;
/*
 * The output of one call in the estimate: a guess, not a limit. The smoke at
 * low effort (one call, a one-page synthetic PDF) cost US$ 0.0224 with Opus,
 * close to the floor below; a call may answer up to MAX_OUTPUT_TOKENS_PER_CALL.
 */
export const ESTIMATED_OUTPUT_TOKENS_PER_CALL = {
  floor: 500,
  upper: 1_500,
} as const;

/**
 * The reserve of one analysis: one maximum answer with the largest PDF written
 * to the cache. It is also the limit of each analysis, since the governance
 * refuses the next call once an analysis has spent its reserve.
 */
export function evalReserveMicros(prices: AiPrices, maxPages: number): number {
  return calculateEstimatedCostMicros(
    {
      inputTokens: ESTIMATED_FIXED_INPUT_TOKENS,
      outputTokens: MAX_OUTPUT_TOKENS_PER_CALL,
      cacheCreationInputTokens:
        Math.max(1, maxPages) * PDF_TOKENS_PER_PAGE.upper,
      cacheReadInputTokens: 0,
    },
    prices,
  );
}

/**
 * AI_MODEL and the four AI_PRICE_* read as the API and the smoke read them. The
 * prices apply to the combination whose model is AI_MODEL only; the others use
 * the table.
 */
export interface EvalPricing {
  model: string;
  overrides: AiPriceOverrides;
}

export type EvalEnvironment =
  | { ok: true; mode: "check"; folder: string; answersPath: string }
  | { ok: true; mode: "estimate"; folder: string; pricing: EvalPricing }
  | {
      ok: true;
      mode: "run";
      folder: string;
      answersPath: string;
      apiKey: string;
      spendLimitMicros: number;
      combinations: readonly EvalCombination[];
      pricing: EvalPricing;
    }
  | { ok: false; message: string };

// An empty value counts as not set.
function valueOf(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

function refuse(reason: string): { ok: false; message: string } {
  return { ok: false, message: `Refusing to run: ${reason}` };
}

const DEFAULT_AI_MODEL = "claude-opus-5-5";

const priceVariables: [keyof AiPriceOverrides, string][] = [
  ["inputPerMtokMicros", "AI_PRICE_INPUT_PER_MTOK_MICROS"],
  ["outputPerMtokMicros", "AI_PRICE_OUTPUT_PER_MTOK_MICROS"],
  ["cacheWritePerMtokMicros", "AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS"],
  ["cacheReadPerMtokMicros", "AI_PRICE_CACHE_READ_PER_MTOK_MICROS"],
];

function readPricing(
  environment: Record<string, string | undefined>,
): EvalPricing | { ok: false; message: string } {
  const overrides: AiPriceOverrides = {
    inputPerMtokMicros: undefined,
    outputPerMtokMicros: undefined,
    cacheWritePerMtokMicros: undefined,
    cacheReadPerMtokMicros: undefined,
  };
  for (const [price, variable] of priceVariables) {
    const parsed = optionalAiPrice.safeParse(valueOf(environment[variable]));
    if (!parsed.success)
      return refuse(`${variable} must be a positive integer.`);
    overrides[price] = parsed.data;
  }
  return {
    model: valueOf(environment.AI_MODEL) ?? DEFAULT_AI_MODEL,
    overrides,
  };
}

const DEFAULT_COMBINATIONS: readonly EvalCombination[] =
  EVAL_COMBINATIONS.slice(0, 1);

/**
 * "all", or a list of known combinations, each once. The list always runs in
 * the order of EVAL_COMBINATIONS, whatever order it is written in.
 */
function parseCombinations(
  value: string,
): readonly EvalCombination[] | "unknown" | "repeated" {
  if (value === "all") return EVAL_COMBINATIONS;
  const chosen = new Set<EvalCombination>();
  for (const item of value.split(",")) {
    const [model, effort, ...rest] = item.trim().split(":");
    const known = EVAL_COMBINATIONS.find(
      (combination) =>
        combination.model === model && combination.effort === effort,
    );
    if (known === undefined || rest.length > 0) return "unknown";
    if (chosen.has(known)) return "repeated";
    chosen.add(known);
  }
  return EVAL_COMBINATIONS.filter((combination) => chosen.has(combination));
}

const EVAL_MODES = {
  "--check": "files only, no call",
  "--estimate": "cost estimate, no call, no answers file",
  "--run": "paid calls to the model",
} as const;

type EvalMode = "check" | "estimate" | "run";

function modeList(): string {
  const items = Object.entries(EVAL_MODES).map(
    ([flag, meaning]) => `${flag} (${meaning})`,
  );
  return `${items.slice(0, -1).join(", ")} or ${items.at(-1) ?? ""}`;
}

/**
 * Exactly one mode. A paid run needs --run: a misspelled or missing mode is
 * refused, never taken for a paid run. A lone "--" (pnpm may pass it) is ignored.
 */
function parseMode(args: readonly string[]): EvalMode | undefined {
  const given = args.filter((arg) => arg !== "--");
  if (given.length !== 1) return undefined;
  const [flag] = given;
  if (flag === "--check") return "check";
  if (flag === "--estimate") return "estimate";
  if (flag === "--run") return "run";
  return undefined;
}

/** Reads only the mode, the paths, the key, the limit and the combinations. */
export function checkEvalEnvironment(
  environment: Record<string, string | undefined>,
  args: readonly string[],
): EvalEnvironment {
  if (environment.NODE_ENV === "production") {
    return refuse("NODE_ENV is production.");
  }
  const mode = parseMode(args);
  if (mode === undefined) {
    return refuse(`choose exactly one mode: ${modeList()}.`);
  }
  const folder = valueOf(environment.TRIAGE_EVAL_DIR);
  if (folder === undefined) return refuse("set TRIAGE_EVAL_DIR.");
  if (mode === "estimate") {
    // Before the answers file and the key: neither is read.
    const pricing = readPricing(environment);
    if ("ok" in pricing) return pricing;
    return { ok: true, mode: "estimate", folder, pricing };
  }
  const answersPath = valueOf(environment.TRIAGE_EVAL_ANSWERS);
  if (answersPath === undefined) return refuse("set TRIAGE_EVAL_ANSWERS.");
  if (mode === "check") {
    return { ok: true, mode: "check", folder, answersPath };
  }

  // LGPD: the real PDFs leave the country only after the authorization of
  // DistriLux and Antonio (ADR-0010; add-document-triage task 11.4).
  if (valueOf(environment.TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED) !== "yes") {
    return refuse(
      "set TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED=yes only after DistriLux and Antonio authorized sending the real PDFs to Anthropic (ADR-0010).",
    );
  }
  // The SDK would send the PDFs and the key to that address instead.
  if (valueOf(environment.ANTHROPIC_BASE_URL) !== undefined) {
    return refuse(
      "ANTHROPIC_BASE_URL is set; remove it from this window, the evaluation calls Anthropic directly.",
    );
  }
  const apiKey = valueOf(environment.ANTHROPIC_API_KEY);
  if (apiKey === undefined) {
    return refuse(
      "set ANTHROPIC_API_KEY in this terminal window only (no .env file).",
    );
  }
  const limit = valueOf(environment.TRIAGE_EVAL_SPEND_LIMIT_MICROS);
  const spendLimitMicros = Number(limit);
  if (
    limit !== undefined &&
    (!/^\d+$/.test(limit) ||
      !Number.isSafeInteger(spendLimitMicros) ||
      spendLimitMicros <= 0)
  ) {
    return refuse("TRIAGE_EVAL_SPEND_LIMIT_MICROS must be a positive integer.");
  }
  if (limit === undefined || spendLimitMicros > MAX_EVAL_SPEND_LIMIT_MICROS) {
    return refuse(
      `TRIAGE_EVAL_SPEND_LIMIT_MICROS is required (at most ${String(MAX_EVAL_SPEND_LIMIT_MICROS)}, US$ 3).`,
    );
  }
  const only = valueOf(environment.TRIAGE_EVAL_ONLY);
  const combinations =
    only === undefined ? DEFAULT_COMBINATIONS : parseCombinations(only);
  if (combinations === "unknown") {
    return refuse(
      "TRIAGE_EVAL_ONLY accepts claude-opus-5-5 or claude-sonnet-5-5 with low or medium.",
    );
  }
  if (combinations === "repeated") {
    return refuse("TRIAGE_EVAL_ONLY repeats a combination.");
  }
  const pricing = readPricing(environment);
  if ("ok" in pricing) return pricing;
  return {
    ok: true,
    mode: "run",
    folder,
    answersPath,
    apiKey,
    spendLimitMicros,
    combinations,
    pricing,
  };
}

const labelPattern = /^(pedido|contrato) (\d{2})$/;

const answersSchema = z.object({
  customers: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(64),
        companyName: z.string().trim().min(1).max(200),
        cnpj: z
          .string()
          .refine((value) => value.replace(/\D/g, "").length === 14, {
            message: "a CNPJ has 14 digits",
          }),
      }),
    )
    .min(1),
  documents: z
    .array(
      z.object({
        label: z.string().regex(labelPattern, {
          message: 'use "pedido 01" or "contrato 01"',
        }),
        file: z.string().min(1).max(500),
        expectedType: z.enum(["order", "contract"]),
        expectedCustomerCode: z.string().min(1).max(64).nullable(),
      }),
    )
    .min(1),
});

/** What the route does before it calls the model, applied to the same file. */
export type UploadCheck =
  "accepted" | "too_large" | "not_pdf" | "too_many_pages" | "unreadable";

export interface EvalDocument {
  label: string;
  expectedType: "order" | "contract";
  expectedCustomer: AiCustomerMatch | null;
  content: Buffer;
  pageCount: number | null;
  upload: UploadCheck;
}

export interface EvalPlan {
  documents: EvalDocument[];
  customers: AiCustomerMatch[];
}

async function checkUpload(content: Buffer): Promise<{
  upload: UploadCheck;
  pageCount: number | null;
}> {
  if (content.length > MAX_PDF_BYTES) {
    return { upload: "too_large", pageCount: null };
  }
  if (!content.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    return { upload: "not_pdf", pageCount: null };
  }
  let pageCount: number | null;
  try {
    pageCount = (await PDFDocument.load(content)).getPageCount();
    if (pageCount === 0) pageCount = null;
  } catch {
    pageCount = null;
  }
  // The route stores a PDF without a readable page as unreadable and does not
  // send it to the model.
  if (pageCount === null) return { upload: "unreadable", pageCount };
  if (pageCount > 30) return { upload: "too_many_pages", pageCount };
  return { upload: "accepted", pageCount };
}

async function listPdfs(folder: string, depth = 0): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory() && depth < 2) {
      found.push(...(await listPdfs(full, depth + 1)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".pdf")) {
      found.push(path.resolve(full));
    }
  }
  return found;
}

// Orders first, then contracts, each by its number.
function labelOrder(label: string): number {
  const match = labelPattern.exec(label);
  const kind = match?.[1] === "pedido" ? 0 : 1;
  return kind * 1_000 + Number(match?.[2] ?? 0);
}

function invalidAnswers(error: z.ZodError): string {
  const issue = error.issues[0];
  const where = issue?.path.join(".") ?? "";
  return `Answers file: invalid (${where}: ${issue?.message ?? "unknown"}).`;
}

/**
 * Reads the answers file and every PDF it lists. Messages name a document by
 * its position, never by its file name.
 */
export async function loadEvalPlan(input: {
  folder: string;
  answersPath: string;
}): Promise<{ ok: true; plan: EvalPlan } | { ok: false; message: string }> {
  const fail = (message: string) => ({ ok: false as const, message });
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(input.answersPath, "utf8"));
  } catch {
    return fail("Answers file: it is not valid JSON.");
  }
  const parsed = answersSchema.safeParse(raw);
  if (!parsed.success) return fail(invalidAnswers(parsed.error));
  const { customers, documents } = parsed.data;

  const folder = path.resolve(input.folder);
  const labels = new Set<string>();
  const files = new Set<string>();
  const loaded: EvalDocument[] = [];
  for (const [index, entry] of documents.entries()) {
    const position = `document ${String(index + 1)}`;
    const kind = entry.expectedType === "order" ? "pedido" : "contrato";
    if (!entry.label.startsWith(`${kind} `)) {
      return fail(
        `Answers file: ${position} has a label that does not match its expected type.`,
      );
    }
    const expectedCustomer =
      entry.expectedCustomerCode === null
        ? null
        : customers.find(
            (customer) => customer.code === entry.expectedCustomerCode,
          );
    if (expectedCustomer === undefined) {
      return fail(
        `Answers file: ${position} expects a customer that is not in the customer list.`,
      );
    }
    const file = path.resolve(folder, entry.file);
    if (!file.startsWith(`${folder}${path.sep}`)) {
      return fail(`Answers file: ${position} points outside TRIAGE_EVAL_DIR.`);
    }
    if (labels.has(entry.label) || files.has(file)) {
      return fail(`Answers file: ${position} repeats a label or a file.`);
    }
    labels.add(entry.label);
    files.add(file);
    let content: Buffer;
    try {
      if (!(await stat(file)).isFile()) throw new Error("Not a file.");
      content = await readFile(file);
    } catch {
      return fail(
        `Answers file: ${position} points to a file that does not exist.`,
      );
    }
    loaded.push({
      label: entry.label,
      expectedType: entry.expectedType,
      expectedCustomer,
      content,
      ...(await checkUpload(content)),
    });
  }

  const unlisted = (await listPdfs(folder)).filter((file) => !files.has(file));
  if (unlisted.length > 0) {
    return fail(
      `The answers file does not list ${String(unlisted.length)} PDF of the folder: every PDF must have an answer.`,
    );
  }

  loaded.sort((a, b) => labelOrder(a.label) - labelOrder(b.label));
  return { ok: true, plan: { documents: loaded, customers } };
}

export interface EstimateDocument {
  pageCount: number | null;
  upload: UploadCheck;
  bytes: number;
}

/**
 * Every PDF of the folder with the upload rules of the route, without the
 * answers file. Nothing about a file but its pages and size is kept.
 */
export async function loadEstimate(
  folder: string,
): Promise<
  { ok: true; documents: EstimateDocument[] } | { ok: false; message: string }
> {
  let files: string[];
  try {
    files = (await listPdfs(path.resolve(folder))).sort();
  } catch {
    return {
      ok: false,
      message: "TRIAGE_EVAL_DIR: the folder cannot be read.",
    };
  }
  if (files.length === 0) {
    return { ok: false, message: "TRIAGE_EVAL_DIR has no PDF." };
  }
  const documents: EstimateDocument[] = [];
  for (const file of files) {
    const content = await readFile(file);
    documents.push({ bytes: content.length, ...(await checkUpload(content)) });
  }
  return { ok: true, documents };
}

/**
 * The estimated cost of one analysis: one call at low effort, two at medium
 * (the CNPJ lookup). The first call writes the PDF to the cache and the second
 * reads it, as the analyzer marks the PDF with cache_control.
 */
export function estimateDocumentMicros(
  pages: number,
  effort: EvalEffort,
  prices: AiPrices,
  bound: "floor" | "upper",
): number {
  const pdfTokens = pages * PDF_TOKENS_PER_PAGE[bound];
  const outputTokens = ESTIMATED_OUTPUT_TOKENS_PER_CALL[bound];
  const first = calculateEstimatedCostMicros(
    {
      inputTokens: ESTIMATED_FIXED_INPUT_TOKENS,
      outputTokens,
      cacheCreationInputTokens: pdfTokens,
      cacheReadInputTokens: 0,
    },
    prices,
  );
  if (effort === "low") return first;
  return (
    first +
    calculateEstimatedCostMicros(
      {
        inputTokens: ESTIMATED_FIXED_INPUT_TOKENS,
        outputTokens,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: pdfTokens,
      },
      prices,
    )
  );
}

/** What --estimate prints: pages per document and a range per combination. */
export function formatEstimate(
  documents: EstimateDocument[],
  pricing: EvalPricing,
): string[] {
  const accepted = documents.filter(
    (document) => document.upload === "accepted",
  );
  const pages = accepted.map((document) => document.pageCount ?? 1);
  const totalPages = pages.reduce((total, count) => total + count, 0);
  const largest = Math.max(1, ...pages);
  const lines = [
    "Triage evaluation estimate: no call to the model, no answers file. Every amount is an estimate from the price table, not the invoice.",
    `documents=${String(documents.length)} accepted=${String(accepted.length)} pages=${String(totalPages)}`,
    ...documents.map(
      (document, index) =>
        `documento ${String(index + 1).padStart(2, "0")}: pages=${document.pageCount === null ? "none" : String(document.pageCount)} size=${String(Math.ceil(document.bytes / 1_024))} KB upload=${document.upload}`,
    ),
    "",
    `Assumed per call: ${String(ESTIMATED_FIXED_INPUT_TOKENS)} fixed input tokens (prompt, tools and schema; an estimate, not a measure), ${String(PDF_TOKENS_PER_PAGE.floor)} to ${String(PDF_TOKENS_PER_PAGE.upper)} tokens per PDF page (written to the cache on the first call, read from it on the second) and ${String(ESTIMATED_OUTPUT_TOKENS_PER_CALL.floor)} to ${String(ESTIMATED_OUTPUT_TOKENS_PER_CALL.upper)} output tokens. One call at low effort, two at medium. A call may answer up to ${String(MAX_OUTPUT_TOKENS_PER_CALL)} output tokens, so the upper estimate is not a ceiling: the spending limit and the reserve are.`,
    `Prices: the table of the application; the AI_PRICE_* of the environment apply to ${pricing.model} only.`,
    "",
    "| Combination | Calls per document | Floor estimate (US$) | Upper estimate (US$) | Reserve per analysis (US$) |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const combination of EVAL_COMBINATIONS) {
    const prices = pricesOf(combination.model, pricing);
    const total = (bound: "floor" | "upper") =>
      pages.reduce(
        (sum, count) =>
          sum +
          estimateDocumentMicros(count, combination.effort, prices, bound),
        0,
      );
    const isDefault = combination === DEFAULT_COMBINATIONS[0];
    lines.push(
      `| ${combination.model}:${combination.effort}${isDefault ? " (default)" : ""} | ${combination.effort === "low" ? "1" : "2"} | ${dollars(total("floor"))} | ${dollars(total("upper"))} | ${dollars(evalReserveMicros(prices, largest))} |`,
    );
  }
  return lines;
}

export interface EvalClient {
  messages: {
    create(
      params: MessageCreateParamsNonStreaming,
      options?: { timeout?: number; maxRetries?: number },
    ): Promise<Message>;
  };
}

export type CnpjOutcome = "ok" | "wrong" | "missing" | "n/a";
/** ok: chosen; options: offered for a person to choose; wrong: another one chosen. */
export type CustomerOutcome = "ok" | "options" | "wrong" | "missing" | "n/a";

export interface EvalRun {
  label: string;
  model: EvalModel;
  effort: EvalEffort;
  expectedType: "order" | "contract";
  returned:
    | "order"
    | "contract"
    | "other"
    | "unreadable"
    | "failed"
    | "rejected"
    | "not_run";
  typeCorrect: boolean;
  cnpj: CnpjOutcome;
  customer: CustomerOutcome;
  toolUsed: boolean;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  costMicros: number;
  durationMs: number;
  failure: string | null;
  cacheFromEarlierRun: boolean;
  /** Of a provider failure: to find the call in the Console. Not personal data. */
  httpStatus: number | null;
  providerRequestId: string | null;
  /** Another model answered and the combination's prices were applied. */
  priceMismatch: boolean;
}

export interface EvalReserve {
  model: EvalModel;
  effort: EvalEffort;
  reserveMicros: number;
}

export interface EvalReport {
  documents: number;
  runs: EvalRun[];
  spentMicros: number;
  stoppedByBudget: boolean;
  /** The combinations ("model:effort") in which the limit left a run out. */
  stoppedAt: string[];
  reserves: EvalReserve[];
}

interface MemoryRun {
  costMicros: number;
  reservedMicros: number;
  status: "running" | "completed" | "failed";
  errorKind: string | null;
  usages: (AiModelUsage & { estimatedCostMicros: number })[];
  tools: string[];
}

/** The agent run store of S2-14, in memory, with the same admission rule. */
function createMemoryRunStore() {
  const runs = new Map<string, MemoryRun>();
  let latest: MemoryRun | undefined;
  // Each run's cost, or its reservation while that is larger.
  const committedMicros = () =>
    [...runs.values()].reduce(
      (total, run) => total + Math.max(run.costMicros, run.reservedMicros),
      0,
    );
  const store: AgentRunStore = {
    checkBudget: (input) =>
      Promise.resolve(
        hasRoomForRun(committedMicros(), input.reserveMicros, input.limitMicros)
          ? "fits"
          : "refused",
      ),
    openWithinBudget: (input) => {
      if (
        !hasRoomForRun(
          committedMicros(),
          input.reserveMicros,
          input.limitMicros,
        )
      ) {
        return Promise.resolve({ status: "refused" as const });
      }
      const id = randomUUID();
      latest = {
        costMicros: 0,
        reservedMicros: input.reserveMicros,
        status: "running",
        errorKind: null,
        usages: [],
        tools: [],
      };
      runs.set(id, latest);
      return Promise.resolve({ status: "running" as const, id });
    },
    recordUsage: (id, usage) => {
      const run = runs.get(id);
      if (run) {
        run.usages.push(usage);
        run.costMicros += usage.estimatedCostMicros;
      }
      return Promise.resolve();
    },
    recordStep: (id, step) => {
      const run = runs.get(id);
      if (run && step.kind === "tool" && step.allowed === true) {
        run.tools.push(step.toolName ?? "");
      }
      return Promise.resolve();
    },
    finish: (id, result) => {
      const run = runs.get(id);
      if (run) {
        run.status = result.status;
        run.errorKind = result.errorKind;
        run.reservedMicros = result.heldMicros ?? 0;
      }
      return Promise.resolve();
    },
  };
  return {
    store,
    /** The run opened since the last call, if any. */
    takeLatest: () => {
      const run = latest;
      latest = undefined;
      return run;
    },
    spentMicros: () =>
      [...runs.values()].reduce((total, run) => total + run.costMicros, 0),
  };
}

// The repository of the module, in memory. The evaluation keeps no document.
function createMemoryTriageRepository(): DocumentTriageRepository {
  const notUsed = () =>
    Promise.reject(new Error("Not used by the triage evaluation."));
  return {
    purgeExpired: notUsed,
    saveUnreadable: notUsed,
    begin: (upload, _userId, at) =>
      Promise.resolve({
        id: randomUUID(),
        fileName: upload.fileName,
        createdAt: at,
      }),
    finishClassified: () => Promise.resolve(),
    finishUnreadable: () => Promise.resolve(),
    finishFailed: () => Promise.resolve(),
    failInvalidResult: () => Promise.resolve(),
    list: notUsed,
    detail: notUsed,
    file: notUsed,
  };
}

function normalizeText(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** The customers of the answers file, searched as the portal searches them. */
function createMemoryCustomers(customers: AiCustomerMatch[]): AiCustomerLookup {
  const digitsOf = (text: string) => text.replace(/\D/g, "");
  return {
    findByCnpj: (cnpj) => {
      const digits = digitsOf(cnpj);
      return Promise.resolve(
        digits.length === 0
          ? []
          : customers
              .filter((customer) => digitsOf(customer.cnpj) === digits)
              .slice(0, 5),
      );
    },
    searchByName: (name) => {
      const needle = normalizeText(name);
      return Promise.resolve(
        customers
          .filter((customer) =>
            normalizeText(customer.companyName).includes(needle),
          )
          .slice(0, 5),
      );
    },
  };
}

const rawOutcomeSchema = z.object({ customerCnpj: z.string().nullable() });

const resultSchema = z.object({
  status: z.enum(["classified", "unreadable", "failed"]),
  documentType: z.enum(["order", "contract", "other"]).nullable(),
  customer: z.object({ code: z.string() }).nullable(),
  customerOptions: z.array(z.object({ code: z.string() })),
});

function cnpjOutcome(
  expected: AiCustomerMatch | null,
  returned: string | null,
): CnpjOutcome {
  if (expected === null) return "n/a";
  const digits = returned?.replace(/\D/g, "") ?? "";
  if (digits === "") return "missing";
  return digits === expected.cnpj.replace(/\D/g, "") ? "ok" : "wrong";
}

function customerOutcome(
  expected: AiCustomerMatch | null,
  result: z.infer<typeof resultSchema>,
): CustomerOutcome {
  if (expected === null) {
    if (result.customer !== null) return "wrong";
    // Right only when the model returned a type, not after a failure.
    return result.status === "classified" ? "ok" : "missing";
  }
  if (result.customer !== null) {
    return result.customer.code === expected.code ? "ok" : "wrong";
  }
  return result.customerOptions.some((option) => option.code === expected.code)
    ? "options"
    : "missing";
}

function emptyRun(
  document: EvalDocument,
  combination: EvalCombination,
  returned: EvalRun["returned"],
  failure: string | null,
): EvalRun {
  return {
    label: document.label,
    model: combination.model,
    effort: combination.effort,
    expectedType: document.expectedType,
    returned,
    typeCorrect: false,
    cnpj: document.expectedCustomer === null ? "n/a" : "missing",
    // Unreadable, rejected or not run: never a right customer.
    customer: "missing",
    toolUsed: false,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    costMicros: 0,
    durationMs: 0,
    failure,
    cacheFromEarlierRun: false,
    httpStatus: null,
    providerRequestId: null,
    priceMismatch: false,
  };
}

const evaluator = { id: randomUUID(), role: "MANAGER" as const };

const tablePricing: EvalPricing = {
  model: DEFAULT_AI_MODEL,
  overrides: {
    inputPerMtokMicros: undefined,
    outputPerMtokMicros: undefined,
    cacheWritePerMtokMicros: undefined,
    cacheReadPerMtokMicros: undefined,
  },
};

// As in the API: the configured prices belong to the configured model.
function pricesOf(model: EvalModel, pricing: EvalPricing): AiPrices {
  const prices = resolveModelPrices(
    model,
    pricing.model.startsWith(model)
      ? pricing.overrides
      : tablePricing.overrides,
  );
  if (prices === undefined) {
    throw new Error("An evaluated model has no price.");
  }
  return prices;
}

/** The pages of the largest PDF the route would send to the model. */
function largestPdfPages(plan: EvalPlan): number {
  return Math.max(
    1,
    ...plan.documents
      .filter((document) => document.upload === "accepted")
      .map((document) => document.pageCount ?? 1),
  );
}

/** The reserve of each combination for this plan. */
export function evalReserves(
  plan: EvalPlan,
  combinations: readonly EvalCombination[],
  pricing: EvalPricing = tablePricing,
): EvalReserve[] {
  const pages = largestPdfPages(plan);
  return combinations.map((combination) => ({
    ...combination,
    reserveMicros: evalReserveMicros(
      pricesOf(combination.model, pricing),
      pages,
    ),
  }));
}

const providerLogSchema = z.object({
  httpStatus: z.number().int().optional(),
  // A request ID only; anything else is not kept.
  providerRequestId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .optional()
    .catch(undefined),
});

const mismatchLogSchema = z.object({
  code: z.literal("AI_MODEL_PRICE_MISMATCH"),
});

/** Every document in every combination, one combination after the other. */
export async function runTriageEval(input: {
  plan: EvalPlan;
  client: EvalClient;
  combinations: readonly EvalCombination[];
  spendLimitMicros: number;
  timeoutMs: number;
  pricing?: EvalPricing;
  now?: () => number;
}): Promise<EvalReport> {
  const pricing = input.pricing ?? tablePricing;
  const now = input.now ?? (() => performance.now());
  const memory = createMemoryRunStore();
  const customers = createMemoryCustomers(input.plan.customers);
  const repository = createMemoryTriageRepository();
  const runs: EvalRun[] = [];
  const stoppedAt: string[] = [];
  const reserves = evalReserves(input.plan, input.combinations, pricing);
  // Written by the loggers of the service and of the governance, and cleared
  // before each analysis.
  const diagnostics = {
    httpStatus: null as number | null,
    providerRequestId: null as string | null,
    priceMismatch: false,
  };
  const serviceLogger = {
    warn: (entry: unknown) => {
      const parsed = providerLogSchema.safeParse(entry);
      if (!parsed.success) return;
      diagnostics.httpStatus = parsed.data.httpStatus ?? null;
      diagnostics.providerRequestId = parsed.data.providerRequestId ?? null;
    },
  };
  const governanceLogger = {
    warn: (entry: unknown) => {
      if (mismatchLogSchema.safeParse(entry).success) {
        diagnostics.priceMismatch = true;
      }
    },
  };

  for (const [index, combination] of input.combinations.entries()) {
    const prices = pricesOf(combination.model, pricing);
    const reserveMicros = reserves[index]?.reserveMicros ?? 0;
    const name = `${combination.model}:${combination.effort}`;
    const analyzer = createClaudeDocumentAnalyzer(
      input.client as Parameters<typeof createClaudeDocumentAnalyzer>[0],
      {
        model: combination.model,
        effort: combination.effort,
        timeoutMs: input.timeoutMs,
      },
    );
    // The last raw answer of the model: the CNPJ it read, before the service
    // decides what to do with it.
    let rawCnpj: string | null = null;
    const observedAnalyzer: DocumentTriageAnalyzer = {
      async analyze(request) {
        const value = await analyzer.analyze(request);
        const parsed = rawOutcomeSchema.safeParse(value);
        rawCnpj = parsed.success ? parsed.data.customerCnpj : null;
        return value;
      },
    };
    const service = createDocumentTriageService(
      repository,
      {
        analyzer: observedAnalyzer,
        customers,
        governance: createAiRunGovernance(memory.store, {
          model: combination.model,
          prices,
          spendLimitMicros: input.spendLimitMicros,
          reserveMicros,
          logger: governanceLogger,
        }),
      },
      serviceLogger,
    );

    for (const document of input.plan.documents) {
      if (document.upload === "unreadable") {
        runs.push(emptyRun(document, combination, "unreadable", null));
        continue;
      }
      if (document.upload !== "accepted") {
        runs.push(emptyRun(document, combination, "rejected", document.upload));
        continue;
      }
      rawCnpj = null;
      diagnostics.httpStatus = null;
      diagnostics.providerRequestId = null;
      diagnostics.priceMismatch = false;
      memory.takeLatest();
      const startedAt = now();
      let result: z.infer<typeof resultSchema>;
      try {
        result = resultSchema.parse(
          await service.classify(
            {
              content: document.content,
              fileName: "document.pdf",
              pageCount: document.pageCount,
            },
            evaluator,
            new Date(),
          ),
        );
      } catch (error) {
        if (error instanceof HttpProblem && error.status === 503) {
          if (!stoppedAt.includes(name)) stoppedAt.push(name);
          runs.push(emptyRun(document, combination, "not_run", "spend_limit"));
          continue;
        }
        throw error;
      }
      const durationMs = Math.max(0, now() - startedAt);
      const run = memory.takeLatest();
      const usages = run?.usages ?? [];
      const sum = (pick: (usage: AiModelUsage) => number) =>
        usages.reduce((total, usage) => total + pick(usage), 0);
      const returned =
        result.status === "classified"
          ? (result.documentType ?? "other")
          : result.status;
      runs.push({
        label: document.label,
        model: combination.model,
        effort: combination.effort,
        expectedType: document.expectedType,
        returned,
        typeCorrect: returned === document.expectedType,
        cnpj:
          result.status === "classified"
            ? cnpjOutcome(document.expectedCustomer, rawCnpj)
            : document.expectedCustomer === null
              ? "n/a"
              : "missing",
        customer: customerOutcome(document.expectedCustomer, result),
        toolUsed: run?.tools.includes("findCustomerByCnpj") ?? false,
        calls: usages.length,
        inputTokens: sum((usage) => usage.inputTokens),
        outputTokens: sum((usage) => usage.outputTokens),
        cacheWriteTokens: sum((usage) => usage.cacheCreationInputTokens),
        cacheReadTokens: sum((usage) => usage.cacheReadInputTokens),
        costMicros: run?.costMicros ?? 0,
        durationMs,
        failure:
          result.status === "failed" ? (run?.errorKind ?? "unexpected") : null,
        // Within a run, the second call reads the PDF from the cache, as in
        // production. On the first call, a read comes from an earlier run.
        cacheFromEarlierRun: (usages[0]?.cacheReadInputTokens ?? 0) > 0,
        httpStatus: diagnostics.httpStatus,
        providerRequestId: diagnostics.providerRequestId,
        priceMismatch: diagnostics.priceMismatch,
      });
    }
  }

  return {
    documents: input.plan.documents.length,
    runs,
    spentMicros: memory.spentMicros(),
    stoppedByBudget: stoppedAt.length > 0,
    stoppedAt,
    reserves,
  };
}

export interface EvalSummary {
  model: EvalModel;
  effort: EvalEffort;
  documents: number;
  ran: number;
  typeCorrect: number;
  cnpjCorrect: number;
  cnpjScored: number;
  customerCorrect: number;
  toolSkipped: number;
  failures: number;
  notRun: number;
  averageCostMicros: number;
  averageDurationMs: number;
  totalCostMicros: number;
  cacheFromEarlierRun: number;
}

/** One line per combination. A run counts when the model was called. */
export function summarizeEval(report: EvalReport): EvalSummary[] {
  const summaries: EvalSummary[] = [];
  for (const run of report.runs) {
    let summary = summaries.find(
      (item) => item.model === run.model && item.effort === run.effort,
    );
    if (summary === undefined) {
      summary = {
        model: run.model,
        effort: run.effort,
        documents: 0,
        ran: 0,
        typeCorrect: 0,
        cnpjCorrect: 0,
        cnpjScored: 0,
        customerCorrect: 0,
        toolSkipped: 0,
        failures: 0,
        notRun: 0,
        averageCostMicros: 0,
        averageDurationMs: 0,
        totalCostMicros: 0,
        cacheFromEarlierRun: 0,
      };
      summaries.push(summary);
    }
    summary.documents += 1;
    if (run.returned === "not_run") {
      summary.notRun += 1;
      continue;
    }
    summary.ran += 1;
    if (run.typeCorrect) summary.typeCorrect += 1;
    if (run.cnpj !== "n/a") summary.cnpjScored += 1;
    if (run.cnpj === "ok") summary.cnpjCorrect += 1;
    if (run.customer === "ok") summary.customerCorrect += 1;
    if (run.returned === "failed") summary.failures += 1;
    else if (run.calls > 0 && !run.toolUsed) summary.toolSkipped += 1;
    if (run.cacheFromEarlierRun) summary.cacheFromEarlierRun += 1;
    summary.totalCostMicros += run.costMicros;
    summary.averageDurationMs += run.durationMs;
  }
  for (const summary of summaries) {
    if (summary.ran > 0) {
      summary.averageCostMicros = Math.round(
        summary.totalCostMicros / summary.ran,
      );
      summary.averageDurationMs = Math.round(
        summary.averageDurationMs / summary.ran,
      );
    }
  }
  return summaries;
}

const dollars = (micros: number) => (micros / 1_000_000).toFixed(4);
const seconds = (ms: number) => (ms / 1_000).toFixed(1);

/** Counts, pages and sizes: what --check prints. */
export function formatPlanCheck(plan: EvalPlan): string[] {
  const orders = plan.documents.filter(
    (document) => document.expectedType === "order",
  ).length;
  return [
    "Triage evaluation check: no call to the model",
    `documents=${String(plan.documents.length)} orders=${String(orders)} contracts=${String(plan.documents.length - orders)} customers=${String(plan.customers.length)}`,
    ...plan.documents.map(
      (document) =>
        `${document.label}: pages=${document.pageCount === null ? "none" : String(document.pageCount)} size=${String(Math.ceil(document.content.length / 1_024))} KB upload=${document.upload}`,
    ),
  ];
}

/** The two tables of the pull request, in Markdown. */
export function formatEvalReport(report: EvalReport): string[] {
  const lines = [
    "## Triage evaluation (S2-13)",
    "",
    `Documents: ${String(report.documents)}. Runs: ${String(report.runs.length)}. Estimated cost (model prices, not the invoice): US$ ${dollars(report.spentMicros)}.`,
    "",
    "### Per document",
    "",
    "| Document | Model | Effort | Expected | Returned | CNPJ | Customer | Tool | Calls | In | Out | Cache write | Cache read | Cost (US$) | Time (s) | Failure | HTTP | Request ID |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const run of report.runs) {
    lines.push(
      `| ${run.label} | ${run.model} | ${run.effort} | ${run.expectedType} | ${run.returned} | ${run.cnpj} | ${run.customer} | ${run.toolUsed ? "yes" : "no"} | ${String(run.calls)} | ${String(run.inputTokens)} | ${String(run.outputTokens)} | ${String(run.cacheWriteTokens)} | ${String(run.cacheReadTokens)} | ${dollars(run.costMicros)} | ${seconds(run.durationMs)} | ${run.failure ?? "-"} | ${run.httpStatus === null ? "-" : String(run.httpStatus)} | ${run.providerRequestId ?? "-"} |`,
    );
  }
  lines.push(
    "",
    "### Per combination",
    "",
    "| Model | Effort | Ran | Type correct | CNPJ correct | Customer correct | Tool skipped | Failures | Avg cost/doc (US$) | Avg time (s) | Total (US$) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const summary of summarizeEval(report)) {
    lines.push(
      `| ${summary.model} | ${summary.effort} | ${String(summary.ran)}/${String(summary.documents)} | ${String(summary.typeCorrect)}/${String(summary.ran)} | ${String(summary.cnpjCorrect)}/${String(summary.cnpjScored)} | ${String(summary.customerCorrect)}/${String(summary.ran)} | ${String(summary.toolSkipped)} | ${String(summary.failures)} | ${dollars(summary.averageCostMicros)} | ${seconds(summary.averageDurationMs)} | ${dollars(summary.totalCostMicros)} |`,
    );
  }
  lines.push(
    "",
    "Customer: ok = chosen by the service; options = offered for a person to choose; wrong = another customer chosen; missing = neither. Tool skipped: the model answered without calling findCustomerByCnpj (failures not counted).",
  );
  lines.push(
    `Limit per analysis (the reserve, one maximum answer for the largest PDF): ${report.reserves
      .map(
        (reserve) =>
          `${reserve.model}:${reserve.effort} US$ ${dollars(reserve.reserveMicros)}`,
      )
      .join(
        ", ",
      )}. Production reserves US$ ${dollars(PRODUCTION_RESERVE_MICROS)}, so an analysis may stop here (run_budget_exceeded) where production would finish.`,
  );
  const notRun = report.runs.filter((run) => run.returned === "not_run").length;
  if (report.stoppedByBudget) {
    lines.push(
      `Stopped by the spending limit in ${report.stoppedAt.join(", ")}: ${String(notRun)} run(s) were not made.`,
    );
  }
  // "At least": a call abandoned by a timeout reports no usage and may still
  // be charged (ADR-0016).
  lines.push(
    `Spent outside the application counter: at least US$ ${dollars(report.spentMicros)}. Subtract it from the remaining credit.`,
  );
  const mismatched = report.runs.filter((run) => run.priceMismatch).length;
  if (mismatched > 0) {
    lines.push(
      `Note: ${String(mismatched)} run(s) were answered by another model (AI_MODEL_PRICE_MISMATCH); the prices of the combination were applied.`,
    );
  }
  const crossed = report.runs.filter((run) => run.cacheFromEarlierRun).length;
  if (crossed > 0) {
    lines.push(
      `Note: ${String(crossed)} run(s) read on their first call a cache written by an earlier run, so their cost is lower than a first upload would be.`,
    );
  }
  return lines;
}

/**
 * The whole command, with its dependencies given: the script only wires the
 * real client and the terminal. The client is created in --run mode only, after
 * every check passed. Returns the exit code.
 */
export async function runEvalCommand(input: {
  environment: Record<string, string | undefined>;
  args: readonly string[];
  createClient: (apiKey: string) => EvalClient;
  write: (line: string) => void;
  writeError: (line: string) => void;
  timeoutMs: number;
}): Promise<number> {
  const checked = checkEvalEnvironment(input.environment, input.args);
  if (!checked.ok) {
    input.writeError(checked.message);
    return 2;
  }
  if (checked.mode === "estimate") {
    const estimate = await loadEstimate(checked.folder);
    if (!estimate.ok) {
      input.writeError(estimate.message);
      return 2;
    }
    for (const line of formatEstimate(estimate.documents, checked.pricing)) {
      input.write(line);
    }
    return 0;
  }
  const loaded = await loadEvalPlan(checked);
  if (!loaded.ok) {
    input.writeError(loaded.message);
    return 2;
  }
  if (checked.mode === "check") {
    for (const line of formatPlanCheck(loaded.plan)) input.write(line);
    return 0;
  }
  // The admission rule opens a run when spent + reserve <= limit: a reserve that
  // is not below the limit would leave room for one analysis at most.
  for (const reserve of evalReserves(
    loaded.plan,
    checked.combinations,
    checked.pricing,
  )) {
    if (reserve.reserveMicros >= checked.spendLimitMicros) {
      input.writeError(
        `Refusing to run: one analysis of ${reserve.model}:${reserve.effort} may cost up to US$ ${dollars(reserve.reserveMicros)} (the reserve), which is not below TRIAGE_EVAL_SPEND_LIMIT_MICROS (US$ ${dollars(checked.spendLimitMicros)}).`,
      );
      return 2;
    }
  }
  const report = await runTriageEval({
    plan: loaded.plan,
    client: input.createClient(checked.apiKey),
    combinations: checked.combinations,
    spendLimitMicros: checked.spendLimitMicros,
    timeoutMs: input.timeoutMs,
    pricing: checked.pricing,
  });
  for (const line of formatEvalReport(report)) input.write(line);
  return 0;
}
