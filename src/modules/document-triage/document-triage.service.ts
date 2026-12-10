import { z } from "zod";
import type { Logger } from "pino";

import {
  AiSpendLimitError,
  ClaudeAnalysisError,
} from "../../shared/ai/ai-errors.js";
import { InvalidStructuredOutputError } from "../../shared/ai/structured-output.js";
import type { AiRunEvents } from "../../shared/ai/ai-run-events.js";
import type { AiCustomerLookup } from "../../shared/ai/customer-lookup.js";
import { HttpProblem } from "../../shared/http/problem.js";
import type {
  DocumentTriageRepository,
  TriageReadScope,
} from "./document-triage.repository.js";
import { triageResultSchema } from "./document-triage.schemas.js";
import type { PdfUpload } from "./document-triage.upload.js";

const modelOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unreadable") }),
  z.object({
    kind: z.literal("classified"),
    documentType: z.enum(["order", "contract", "other"]),
    reason: z.string().trim().min(1).max(500),
    customerCnpj: z.string().max(32).nullable(),
    customerSearch: z.string().trim().max(100).nullable(),
    maliciousInstruction: z.boolean().optional(),
    // Optional: answers recorded before the summary existed carry neither.
    summary: z.unknown().optional(),
    forwardTo: z.unknown().optional(),
  }),
]);

type ClassifiedOutcome = Extract<
  z.infer<typeof modelOutcomeSchema>,
  { kind: "classified" }
>;

const forwardingSummarySchema = z
  .string()
  .trim()
  .max(400)
  // Control characters other than the line break, which separates the lines.
  .refine((value) => {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code !== 10 && (code <= 31 || code === 127)) return false;
    }
    return true;
  })
  .refine((value) => {
    const lines = value.split("\n");
    return (
      lines.length <= 3 &&
      lines.every((line) => line.length >= 1 && line.length <= 160)
    );
  })
  // The prompt forbids personal data; the server checks it: an e-mail, or 11
  // or more digits (CPF, CNPJ, phone with area code, account) drops the summary.
  .refine(
    (value) =>
      !/[^\s@]+@[^\s@]+\.[^\s@]+/.test(value) &&
      !/\d(?:[\s.\-/()]*\d){10,}/.test(value),
  );

const destinations = { finance: "FINANCE", manager: "MANAGER" } as const;

/**
 * The summary and suggestion of an `other` document, validated after the
 * model. Undefined when the answer carries neither, null when they break the
 * limits: the classification stays either way, and nothing is forwarded.
 */
function forwardingOf(outcome: ClassifiedOutcome) {
  const { summary, forwardTo } = outcome;
  if (summary === undefined && forwardTo === undefined) return undefined;
  if (outcome.documentType !== "other") {
    return summary == null && forwardTo == null ? undefined : null;
  }
  // Text written from a PDF that gives orders to the assistant must not reach
  // a queue, neither as a summary nor as a suggested destination.
  if (outcome.maliciousInstruction === true) return null;
  const parsed = forwardingSummarySchema.safeParse(summary);
  const destination = z
    .enum(["finance", "manager"])
    .nullable()
    .safeParse(forwardTo);
  if (!parsed.success || !destination.success) return null;
  return {
    summary: parsed.data,
    suggestedDestination:
      destination.data == null ? null : destinations[destination.data],
  };
}

/** The step that tells whether the summary is ready; none without one. */
function forwardingSteps(forwarding: ReturnType<typeof forwardingOf>) {
  if (forwarding === undefined) return [];
  return [
    {
      kind: "forwarding",
      summary:
        forwarding === null
          ? "Resumo indisponível."
          : "Resumo e sugestão de encaminhamento prontos.",
    },
  ];
}

const localCustomerSchema = z.object({
  code: z.string().min(1).max(64),
  companyName: z.string().min(1).max(200),
  cnpj: z.string().min(1).max(32),
});

type LocalCustomer = z.infer<typeof localCustomerSchema>;

export interface DocumentTriageAnalyzer {
  analyze(input: {
    content: Buffer;
    fileName: string;
    scope: TriageReadScope;
    customers: DocumentTriageCustomers;
    events: AiRunEvents;
  }): Promise<unknown>;
}

export interface AiRunGovernance {
  /** Rejects with AiSpendLimitError when no analysis fits the budget now. */
  assertCanStart(context: { userId: string }): Promise<void>;
  execute(
    context: { documentId: string; userId: string },
    operation: (events: AiRunEvents) => Promise<unknown>,
  ): Promise<unknown>;
}

export type DocumentTriageCustomers = AiCustomerLookup;

export interface DocumentTriageExecution {
  analyzer: DocumentTriageAnalyzer;
  governance: AiRunGovernance;
  customers: DocumentTriageCustomers;
}

function uniqueOptions(customers: LocalCustomer[]): LocalCustomer[] {
  const seen = new Set<string>();
  return customers
    .map((customer) => localCustomerSchema.parse(customer))
    .filter((customer) => {
      if (seen.has(customer.code)) return false;
      seen.add(customer.code);
      return true;
    })
    .slice(0, 5);
}

function spendLimitReached(): HttpProblem {
  return new HttpProblem(
    503,
    "Service Unavailable",
    "Limite de uso da IA atingido",
  );
}

/** Formats 14 CNPJ digits as 00.000.000/0000-00. */
function formattedCnpj(digits: string): string {
  return digits.replace(
    /^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,
    "$1.$2.$3/$4-$5",
  );
}

function baseResult(saved: { id: string; fileName: string; createdAt: Date }) {
  return {
    id: saved.id,
    fileName: saved.fileName,
    createdAt: Number.isFinite(saved.createdAt.getTime())
      ? saved.createdAt.toISOString()
      : "",
    customerOptions: [] as LocalCustomer[],
    observations: [] as string[],
    steps: [] as { kind: string; summary: string }[],
  };
}

const resultPathKeys = new Set([
  ...Object.keys(triageResultSchema.shape),
  "code",
  "companyName",
  "cnpj",
  "kind",
  "summary",
  "suggestedDestination",
]);

export async function validateTriageResult(
  repository: Pick<DocumentTriageRepository, "failInvalidResult">,
  logger: Pick<Logger, "warn">,
  documentId: string,
  value: z.input<typeof triageResultSchema>,
): Promise<z.infer<typeof triageResultSchema>> {
  const parsed = triageResultSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  logger.warn(
    {
      code: "TRIAGE_RESULT_SCHEMA_INVALID",
      documentId: z.uuid().safeParse(documentId).data,
      paths: parsed.error.issues.map(({ path }) =>
        path.map((part) =>
          typeof part === "number" ||
          (typeof part === "string" && resultPathKeys.has(part))
            ? part
            : "*",
        ),
      ),
    },
    "Document triage result did not match its schema",
  );
  await repository.failInvalidResult(documentId);
  throw new HttpProblem(
    500,
    "Internal Server Error",
    "An unexpected error occurred.",
  );
}

export function unreadableTriageResult(
  saved: Parameters<typeof baseResult>[0],
) {
  return {
    ...baseResult(saved),
    status: "unreadable" as const,
    documentType: null,
    reason: "Não foi possível ler este arquivo",
    customer: null,
  };
}

export function createDocumentTriageService(
  repository: DocumentTriageRepository,
  execution: DocumentTriageExecution,
  logger: Pick<Logger, "warn">,
) {
  return {
    async classify(upload: PdfUpload, scope: TriageReadScope, at: Date) {
      const startedAt = Date.now();
      const storageFailed = (documentId?: string) => {
        logger.warn(
          {
            code: "TRIAGE_STORAGE_FAILED",
            documentId,
            durationMs: Math.max(0, Date.now() - startedAt),
          },
          "Document triage storage failed",
        );
      };
      // Asked before the PDF is stored: an analysis that cannot happen leaves no
      // copy of the document behind.
      try {
        await execution.governance.assertCanStart({ userId: scope.id });
      } catch (error) {
        if (error instanceof AiSpendLimitError) {
          logger.warn(
            {
              code: "TRIAGE_BUDGET_EXCEEDED",
              durationMs: Math.max(0, Date.now() - startedAt),
            },
            "Document triage was refused",
          );
          throw spendLimitReached();
        }
        storageFailed();
        throw error;
      }
      let saved;
      try {
        saved = await repository.begin(upload, scope.id, at);
      } catch (error) {
        storageFailed();
        throw error;
      }
      const validateResult = (value: z.input<typeof triageResultSchema>) =>
        validateTriageResult(repository, logger, saved.id, value);
      const steps: { kind: string; summary: string }[] = [];
      const fail = async (
        code:
          | "TRIAGE_ANALYSIS_FAILED"
          | "TRIAGE_BUDGET_EXCEEDED"
          | "TRIAGE_CUSTOMER_LOOKUP_FAILED",
        cause?: ClaudeAnalysisError,
      ) => {
        logger.warn(
          {
            code,
            documentId: saved.id,
            // Only the category, the status and the request ID of the provider.
            // Never the message or the error itself: it can quote the request.
            ...(cause === undefined
              ? {}
              : {
                  providerError: cause.kind,
                  httpStatus: cause.status,
                  providerRequestId: cause.requestId,
                }),
            durationMs: Math.max(0, Date.now() - startedAt),
          },
          "Document triage could not finish",
        );
        const result = await validateResult({
          ...baseResult(saved),
          status: "failed",
          documentType: null,
          reason: null,
          customer: null,
          steps: [
            ...steps,
            { kind: "failure", summary: "A análise não pôde ser concluída." },
          ],
        });
        try {
          await repository.finishFailed(saved.id, result);
        } catch (error) {
          storageFailed(saved.id);
          throw error;
        }
        return result;
      };
      let outcome: z.infer<typeof modelOutcomeSchema>;
      const observedCnpjLookups = new Set<string>();
      const observedNameCandidates: LocalCustomer[] = [];
      try {
        const raw = await execution.governance.execute(
          { documentId: saved.id, userId: scope.id },
          async (events) => {
            observedCnpjLookups.clear();
            observedNameCandidates.length = 0;
            // Only the attempt that ends the run is told in the result.
            steps.length = 0;
            steps.push({
              kind: "reading",
              summary: "Leitura do PDF recebido iniciada.",
            });
            let allowedCnpjLookup = false;
            let allowedNameLookup = false;
            const value = await execution.analyzer.analyze({
              content: upload.content,
              fileName: upload.fileName,
              scope,
              customers: {
                ...execution.customers,
                async findByCnpj(cnpj, requestedScope) {
                  steps.push({
                    kind: "query",
                    summary: "Consulta local por CNPJ solicitada.",
                  });
                  const matches = await execution.customers.findByCnpj(
                    cnpj,
                    requestedScope,
                  );
                  if (allowedCnpjLookup)
                    observedCnpjLookups.add(cnpj.replace(/\D/g, ""));
                  return matches;
                },
                async searchByName(name, requestedScope) {
                  steps.push({
                    kind: "query",
                    summary: "Consulta local por nome solicitada.",
                  });
                  const matches = await execution.customers.searchByName(
                    name,
                    requestedScope,
                  );
                  if (allowedNameLookup)
                    observedNameCandidates.push(...matches.slice(0, 5));
                  return matches;
                },
              },
              events: {
                beforeModelCall: () => events.beforeModelCall(),
                recordModelUsage: (usage) => events.recordModelUsage(usage),
                async authorizeTool(name, declared) {
                  const allowed = await events.authorizeTool(name, declared);
                  steps.push({
                    kind: "authorization",
                    summary: allowed
                      ? "Consulta local autorizada."
                      : "Consulta local não autorizada.",
                  });
                  if (name === "findCustomerByCnpj" && allowed)
                    allowedCnpjLookup = true;
                  if (name === "searchCustomers" && allowed)
                    allowedNameLookup = true;
                  return allowed;
                },
              },
            });
            const parsed = modelOutcomeSchema.safeParse(value);
            if (!parsed.success) throw new InvalidStructuredOutputError();
            return parsed.data;
          },
        );
        const parsed = modelOutcomeSchema.safeParse(raw);
        if (!parsed.success) throw new InvalidStructuredOutputError();
        outcome = parsed.data;
      } catch (error) {
        if (error instanceof AiSpendLimitError) {
          await fail("TRIAGE_BUDGET_EXCEEDED");
          throw spendLimitReached();
        }
        // Here after its only retry: it has a category like any other failure.
        const cause =
          error instanceof InvalidStructuredOutputError
            ? new ClaudeAnalysisError("invalid_output")
            : error;
        return fail(
          "TRIAGE_ANALYSIS_FAILED",
          cause instanceof ClaudeAnalysisError ? cause : undefined,
        );
      }

      if (outcome.kind === "unreadable") {
        const result = await validateResult({
          ...unreadableTriageResult(saved),
          steps: [
            ...steps,
            { kind: "conclusion", summary: "O arquivo não pôde ser lido." },
          ],
        });
        try {
          await repository.finishUnreadable(saved.id, result);
        } catch (error) {
          storageFailed(saved.id);
          throw error;
        }
        return result;
      }

      let candidate: z.input<typeof triageResultSchema>;
      try {
        const cnpj = outcome.customerCnpj?.replace(/\D/g, "") ?? "";
        const hasObservedCnpjLookup =
          cnpj.length === 14 && observedCnpjLookups.has(cnpj);
        let cnpjMatches: LocalCustomer[] = [];
        if (cnpj.length === 14) {
          const matches = await execution.customers.findByCnpj(cnpj, scope);
          cnpjMatches = uniqueOptions(
            matches.filter(
              (candidate) => candidate.cnpj.replace(/\D/g, "") === cnpj,
            ),
          );
          // The model answered a CNPJ it did not look up: the server looks it up
          // so a person can choose, and says so. It never selects it below.
          if (!hasObservedCnpjLookup)
            steps.push({
              kind: "query",
              summary: "Consulta local por CNPJ feita pelo sistema.",
            });
        }
        // A CNPJ that matches nothing, or no CNPJ: a person chooses by name.
        // Only a CNPJ match can be selected below, never a name match.
        const unmatchedCnpj = cnpj.length === 14 && cnpjMatches.length === 0;
        const options =
          cnpjMatches.length > 0
            ? cnpjMatches
            : uniqueOptions(
                outcome.customerSearch
                  ? await execution.customers.searchByName(
                      outcome.customerSearch,
                      scope,
                    )
                  : observedNameCandidates,
              );
        const soleCnpjMatch =
          cnpjMatches.length === 1 ? cnpjMatches[0] : undefined;
        const forwarding = forwardingOf(outcome);
        if (forwarding === null) {
          logger.warn(
            { code: "TRIAGE_FORWARDING_INVALID", documentId: saved.id },
            "Document triage summary was discarded",
          );
        }
        const customer =
          hasObservedCnpjLookup && soleCnpjMatch
            ? {
                code: soleCnpjMatch.code,
                companyName: soleCnpjMatch.companyName,
              }
            : null;
        candidate = {
          ...baseResult(saved),
          status: "classified",
          documentType: outcome.documentType,
          reason: outcome.reason,
          customer,
          customerOptions: customer === null ? options : [],
          observations: [
            ...(outcome.maliciousInstruction
              ? ["Instruções dentro do PDF foram ignoradas."]
              : []),
            ...(unmatchedCnpj
              ? [
                  `O CNPJ ${formattedCnpj(cnpj)} impresso no documento não corresponde a nenhum cliente que você pode consultar. Confira antes de escolher.`,
                ]
              : []),
          ],
          steps: [
            ...steps,
            ...forwardingSteps(forwarding),
            {
              kind: "conclusion",
              summary: "Resultado provisório para revisão.",
            },
          ],
          ...(outcome.documentType === "other" && forwarding !== undefined
            ? { forwarding }
            : {}),
        };
      } catch {
        return fail("TRIAGE_CUSTOMER_LOOKUP_FAILED");
      }
      const result = await validateResult(candidate);
      try {
        await repository.finishClassified(
          saved.id,
          outcome.documentType,
          result.customer?.code ?? null,
          result,
        );
      } catch (error) {
        storageFailed(saved.id);
        throw error;
      }
      return result;
    },
  };
}
