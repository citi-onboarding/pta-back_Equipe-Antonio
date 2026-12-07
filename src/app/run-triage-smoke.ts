import type Anthropic from "@anthropic-ai/sdk";
import type {
  Message,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/messages";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { z } from "zod";

import {
  calculateEstimatedCostMicros,
  type AiPrices,
} from "../shared/ai/agent-run-recorder.js";
import { ClaudeAnalysisError } from "../shared/ai/ai-errors.js";
import type { AiRunEvents } from "../shared/ai/ai-run-events.js";
import { createClaudeDocumentAnalyzer } from "../shared/ai/claude-document-analyzer.js";
import type { AiCustomerLookup } from "../shared/ai/customer-lookup.js";
import {
  optionalAiPrice,
  resolveModelPrices,
  type AiPriceOverrides,
} from "../shared/ai/model-prices.js";

/*
 * One real call to the model with a synthetic PDF, to prove what the recorded
 * responses of the tests cannot: that the request is accepted, that the answer
 * is not cut off and that the call after a tool turn is accepted.
 *
 * It uses no database and no personal data: the PDF, the company and the CNPJ
 * are invented, and the customer lookup is an in-memory list of one customer.
 * It prints numbers only, never the key, the PDF text or the answer text.
 */

const DEFAULT_MODEL = "claude-opus-5-5";
const SLOW_CALL_MS = 60_000;

export const SYNTHETIC_COMPANY = "Construtora Teste Maracatu Ltda";

function checkDigit(digits: number[], weights: number[]): number {
  const sum = digits.reduce(
    (total, digit, index) => total + digit * (weights[index] ?? 0),
    0,
  );
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

function cnpjWithCheckDigits(base: string): string {
  const digits = Array.from(base, (character) => Number(character));
  const first = checkDigit(digits, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = checkDigit(
    [...digits, first],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  );
  return `${base}${String(first)}${String(second)}`;
}

/** A CNPJ with valid check digits that is the widely used example, not a real company. */
export const SYNTHETIC_CNPJ = cnpjWithCheckDigits("112223330001");

function formattedCnpj(digits: string): string {
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
}

const syntheticCustomer = {
  code: "SMOKE01",
  companyName: SYNTHETIC_COMPANY,
  cnpj: SYNTHETIC_CNPJ,
};

// The only customer the run knows. Any other CNPJ or name finds nothing.
const customers: AiCustomerLookup = {
  findByCnpj: (cnpj) =>
    Promise.resolve(
      cnpj.replace(/\D/g, "") === SYNTHETIC_CNPJ ? [syntheticCustomer] : [],
    ),
  searchByName: (name) =>
    Promise.resolve(
      name.toLowerCase().includes("maracatu") ? [syntheticCustomer] : [],
    ),
};

const events: AiRunEvents = {
  // One synthetic document: nothing here cuts the run.
  beforeModelCall: () => Promise.resolve(undefined),
  // The usage of each call is read from its response by the recording client.
  recordModelUsage: () => Promise.resolve(),
  authorizeTool: (_name, declared) => Promise.resolve(declared),
};

export async function buildSyntheticOrderPdf(): Promise<{
  content: Buffer;
  cnpj: string;
}> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const write = (page: ReturnType<typeof pdf.addPage>, lines: string[]) => {
    lines.forEach((line, index) => {
      page.drawText(line, { x: 50, y: 780 - index * 22, size: 12, font });
    });
  };

  write(pdf.addPage(), [
    "PEDIDO DE COMPRA 0412-2026",
    "Documento sintético para teste, sem dado pessoal.",
    `Cliente: ${SYNTHETIC_COMPANY}`,
    `CNPJ: ${formattedCnpj(SYNTHETIC_CNPJ)}`,
    "Data: 01/12/2026",
    "",
    "Itens (1 de 2)",
    "1   40 un   Cabo flexível 2,5 mm (item de teste)   R$ 18,90",
    "2   10 un   Disjuntor 20 A (item de teste)         R$ 12,50",
  ]);
  write(pdf.addPage(), [
    "Continuação do pedido 0412-2026",
    "",
    "Itens (2 de 2)",
    "3   25 un   Tomada 10 A (item de teste)            R$ 7,80",
    "",
    "Condição de pagamento: 30 dias",
    "Entrega: retirada no balcão",
  ]);

  return {
    content: Buffer.from(await pdf.save()),
    cnpj: SYNTHETIC_CNPJ,
  };
}

export type SmokeEnvironment =
  | {
      ok: true;
      apiKey: string;
      model: string;
      effort: "low" | "medium";
      prices: AiPrices;
    }
  | { ok: false; message: string };

// An empty value counts as not set.
function valueOf(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

const priceVariables: [keyof AiPrices, string][] = [
  ["inputPerMtokMicros", "AI_PRICE_INPUT_PER_MTOK_MICROS"],
  ["outputPerMtokMicros", "AI_PRICE_OUTPUT_PER_MTOK_MICROS"],
  ["cacheWritePerMtokMicros", "AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS"],
  ["cacheReadPerMtokMicros", "AI_PRICE_CACHE_READ_PER_MTOK_MICROS"],
];

/**
 * Reads only the key, the model, the effort and the four prices. The key is
 * never put in a message.
 */
export function checkSmokeEnvironment(
  environment: Record<string, string | undefined>,
): SmokeEnvironment {
  if (environment.NODE_ENV === "production") {
    return {
      ok: false,
      message: "Refusing to run: NODE_ENV is production.",
    };
  }
  const apiKey = valueOf(environment.ANTHROPIC_API_KEY);
  if (apiKey === undefined) {
    return {
      ok: false,
      message:
        "Refusing to run: set ANTHROPIC_API_KEY in this terminal window only (no .env file).",
    };
  }
  const effort = valueOf(environment.AI_EFFORT) ?? "low";
  if (effort !== "low" && effort !== "medium") {
    return {
      ok: false,
      message: "Refusing to run: AI_EFFORT must be low or medium.",
    };
  }
  const overrides: AiPriceOverrides = {
    inputPerMtokMicros: undefined,
    outputPerMtokMicros: undefined,
    cacheWritePerMtokMicros: undefined,
    cacheReadPerMtokMicros: undefined,
  };
  for (const [price, variable] of priceVariables) {
    const parsed = optionalAiPrice.safeParse(valueOf(environment[variable]));
    if (!parsed.success) {
      return {
        ok: false,
        message: `Refusing to run: ${variable} must be a positive integer.`,
      };
    }
    overrides[price] = parsed.data;
  }
  const model = valueOf(environment.AI_MODEL) ?? DEFAULT_MODEL;
  const prices = resolveModelPrices(model, overrides);
  // As in the service: a call that cannot be priced is not made.
  if (prices === undefined) {
    return {
      ok: false,
      message: `Refusing to run: AI_MODEL_WITHOUT_PRICE model=${model}`,
    };
  }
  return { ok: true, apiKey, model, effort, prices };
}

export interface SmokeClient {
  messages: {
    create(
      params: MessageCreateParamsNonStreaming,
      options?: { timeout?: number; maxRetries?: number },
    ): Promise<Message>;
  };
}

export interface SmokeTurn {
  stopReason: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  tools: string[];
  durationMs: number;
}

export interface SmokeCheck {
  name: string;
  passed: boolean;
  /** The run gave nothing to check: the model answered without a tool. */
  skipped?: boolean;
}

export interface SmokeReport {
  model: string;
  effort: string;
  turns: SmokeTurn[];
  toolCalls: string[];
  outcome:
    | {
        kind: string;
        documentType: string | null;
        cnpjMatches: boolean | null;
      }
    | undefined;
  failure?: { kind: string; status?: number; requestId?: string };
  estimatedCostMicros: number;
  acceptance: SmokeCheck[];
}

const outcomeSchema = z.object({
  kind: z.string(),
  documentType: z.string().nullable(),
  customerCnpj: z.string().nullable(),
});

// The same sum as the service, one response at a time.
function estimateCostMicros(turns: SmokeTurn[], prices: AiPrices): number {
  return turns.reduce(
    (total, turn) => total + calculateEstimatedCostMicros(turn, prices),
    0,
  );
}

function acceptanceChecks(
  turns: SmokeTurn[],
  toolCalls: string[],
  outcome: SmokeReport["outcome"],
): SmokeCheck[] {
  const firstToolTurn = turns.findIndex((turn) => turn.tools.length > 0);
  const afterLookup =
    firstToolTurn === -1 ? undefined : turns[firstToolTurn + 1];
  // Calling a tool is the model's choice, and the service selects a customer
  // only for a CNPJ the model looked up with the tool; without that lookup no
  // customer is selected. Without a tool turn these two checks have nothing to
  // see.
  const noToolTurn = firstToolTurn === -1;
  return [
    {
      name: "no call ended with max_tokens",
      passed: !turns.some((turn) => turn.stopReason === "max_tokens"),
    },
    {
      name: "the call after the lookup was accepted by the API",
      passed: afterLookup !== undefined && afterLookup.stopReason !== "error",
      ...(noToolTurn ? { skipped: true } : {}),
    },
    {
      name: "documentType is order",
      passed: outcome?.documentType === "order",
    },
    {
      name: "findCustomerByCnpj ran",
      passed: toolCalls.includes("findCustomerByCnpj"),
      ...(noToolTurn ? { skipped: true } : {}),
    },
    {
      name: "the returned CNPJ is the synthetic one",
      passed: outcome?.cnpjMatches === true,
    },
    {
      name: "every call took under 60 s (the timeout is 120 s)",
      passed:
        turns.length > 0 &&
        turns.every((turn) => turn.durationMs < SLOW_CALL_MS),
    },
  ];
}

export async function runTriageSmoke(input: {
  client: SmokeClient;
  model: string;
  effort: "low" | "medium";
  timeoutMs: number;
  prices: AiPrices;
  now?: () => number;
}): Promise<SmokeReport> {
  const now = input.now ?? (() => performance.now());
  const { content } = await buildSyntheticOrderPdf();
  const turns: SmokeTurn[] = [];

  // The analyzer only calls messages.create. This wrapper records what each
  // call returned, and how long it took, without changing the call.
  const recording = {
    messages: {
      create: async (
        params: MessageCreateParamsNonStreaming,
        options?: { timeout?: number; maxRetries?: number },
      ) => {
        const startedAt = now();
        try {
          const message = await input.client.messages.create(params, options);
          turns.push({
            stopReason: message.stop_reason ?? "none",
            inputTokens: message.usage.input_tokens,
            outputTokens: message.usage.output_tokens,
            cacheCreationInputTokens:
              message.usage.cache_creation_input_tokens ?? 0,
            cacheReadInputTokens: message.usage.cache_read_input_tokens ?? 0,
            tools: message.content.flatMap((block) =>
              block.type === "tool_use" ? [block.name] : [],
            ),
            durationMs: now() - startedAt,
          });
          return message;
        } catch (error) {
          turns.push({
            stopReason: "error",
            inputTokens: 0,
            outputTokens: 0,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            tools: [],
            durationMs: now() - startedAt,
          });
          throw error;
        }
      },
    },
  } as unknown as Pick<Anthropic, "messages">;

  let outcome: SmokeReport["outcome"];
  let failure: SmokeReport["failure"];
  try {
    const value = await createClaudeDocumentAnalyzer(recording, {
      model: input.model,
      effort: input.effort,
      timeoutMs: input.timeoutMs,
    }).analyze({
      content,
      fileName: "synthetic-order.pdf",
      scope: { id: "smoke-run", role: "MANAGER" },
      customers,
      events,
    });
    const parsed = outcomeSchema.safeParse(value);
    outcome = parsed.success
      ? {
          kind: parsed.data.kind,
          documentType: parsed.data.documentType,
          cnpjMatches:
            parsed.data.customerCnpj === null
              ? null
              : parsed.data.customerCnpj.replace(/\D/g, "") === SYNTHETIC_CNPJ,
        }
      : { kind: "invalid", documentType: null, cnpjMatches: null };
  } catch (error) {
    failure =
      error instanceof ClaudeAnalysisError
        ? {
            kind: error.kind,
            ...(error.status === undefined ? {} : { status: error.status }),
            ...(error.requestId === undefined
              ? {}
              : { requestId: error.requestId }),
          }
        : { kind: "unexpected" };
  }

  const toolCalls = turns.flatMap((turn) => turn.tools);
  return {
    model: input.model,
    effort: input.effort,
    turns,
    toolCalls,
    outcome,
    ...(failure === undefined ? {} : { failure }),
    estimatedCostMicros: estimateCostMicros(turns, input.prices),
    acceptance: acceptanceChecks(turns, toolCalls, outcome),
  };
}

export type SmokeVerdict = "PASS" | "FAIL" | "INCONCLUSIVE";

/**
 * INCONCLUSIVE: every check that had something to see passed, but the model
 * answered without a tool, so the call after a tool turn was not exercised.
 */
export function smokeVerdict(report: SmokeReport): SmokeVerdict {
  if (report.failure !== undefined || report.acceptance.length === 0) {
    return "FAIL";
  }
  const checked = report.acceptance.filter((check) => check.skipped !== true);
  if (!checked.every((check) => check.passed)) return "FAIL";
  return checked.length === report.acceptance.length ? "PASS" : "INCONCLUSIVE";
}

/** Exit code of the script: 0 pass, 1 fail, 3 inconclusive (2 is a refusal to run). */
export function smokeExitCode(verdict: SmokeVerdict): number {
  if (verdict === "PASS") return 0;
  return verdict === "INCONCLUSIVE" ? 3 : 1;
}

function yesNo(value: boolean | null): string {
  if (value === null) return "none";
  return value ? "yes" : "no";
}

/** Numbers and categories only: never the key, the PDF text or the answer text. */
export function formatSmokeReport(report: SmokeReport): string[] {
  const lines = [
    "Triage smoke: synthetic PDF, no database, no personal data",
    `model=${report.model} effort=${report.effort}`,
  ];
  report.turns.forEach((turn, index) => {
    lines.push(
      `call ${String(index + 1)}: stop_reason=${turn.stopReason} in=${String(turn.inputTokens)} out=${String(turn.outputTokens)} cache_write=${String(turn.cacheCreationInputTokens)} cache_read=${String(turn.cacheReadInputTokens)} tools=${turn.tools.join(",") || "none"} time=${(turn.durationMs / 1_000).toFixed(1)}s`,
    );
  });
  lines.push(`tools called: ${report.toolCalls.join(", ") || "none"}`);
  if (report.outcome !== undefined) {
    lines.push(
      `result: kind=${report.outcome.kind} documentType=${report.outcome.documentType ?? "none"} customerCnpjMatches=${yesNo(report.outcome.cnpjMatches)}`,
    );
  }
  if (report.failure !== undefined) {
    const { kind, status, requestId } = report.failure;
    lines.push(
      `failure: category=${kind}${status === undefined ? "" : ` status=${String(status)}`}${requestId === undefined ? "" : ` request_id=${requestId}`}`,
    );
  }
  lines.push(
    `estimated cost (model prices, not the invoice): US$ ${(report.estimatedCostMicros / 1_000_000).toFixed(4)}`,
    "acceptance:",
  );
  for (const check of report.acceptance) {
    const mark = check.skipped === true ? "skip" : check.passed ? "ok" : "FAIL";
    lines.push(`  [${mark}] ${check.name}`);
  }
  const verdict = smokeVerdict(report);
  if (verdict === "INCONCLUSIVE") {
    lines.push(
      "note: no tool turn: the reasoning round trip was not exercised (the model chose to answer directly)",
    );
  }
  lines.push(`overall: ${verdict}`);
  return lines;
}
