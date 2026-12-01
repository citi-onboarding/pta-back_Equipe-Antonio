import { z } from "zod";

import { AiSpendLimitError } from "../../shared/ai/ai-errors.js";
import type { AiRunEvents } from "../../shared/ai/ai-run-events.js";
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
  }),
]);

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
  execute(
    context: { documentId: string; userId: string },
    operation: (events: AiRunEvents) => Promise<unknown>,
  ): Promise<unknown>;
}

export interface DocumentTriageCustomers {
  findByCnpj(cnpj: string, scope: TriageReadScope): Promise<LocalCustomer[]>;
  searchByName(name: string, scope: TriageReadScope): Promise<LocalCustomer[]>;
}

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

function baseResult(saved: { id: string; fileName: string; createdAt: Date }) {
  return {
    id: saved.id,
    fileName: saved.fileName,
    createdAt: saved.createdAt.toISOString(),
    customerOptions: [] as LocalCustomer[],
    observations: [] as string[],
    steps: [] as { kind: string; summary: string }[],
  };
}

export function createDocumentTriageService(
  repository: DocumentTriageRepository,
  execution: DocumentTriageExecution,
) {
  return {
    async classify(upload: PdfUpload, scope: TriageReadScope, at: Date) {
      const saved = await repository.begin(upload, scope.id, at);
      const fail = async () => {
        await repository.finishFailed(saved.id);
        return triageResultSchema.parse({
          ...baseResult(saved),
          status: "failed",
          documentType: null,
          reason: null,
          customer: null,
        });
      };
      let outcome: z.infer<typeof modelOutcomeSchema>;
      try {
        const raw = await execution.governance.execute(
          { documentId: saved.id, userId: scope.id },
          async (events) => {
            const value = await execution.analyzer.analyze({
              content: upload.content,
              fileName: upload.fileName,
              scope,
              customers: execution.customers,
              events,
            });
            const parsed = modelOutcomeSchema.safeParse(value);
            if (!parsed.success) throw new Error("Invalid model output.");
            return parsed.data;
          },
        );
        const parsed = modelOutcomeSchema.safeParse(raw);
        if (!parsed.success) throw new Error("Invalid model output.");
        outcome = parsed.data;
      } catch (error) {
        if (error instanceof AiSpendLimitError) {
          await repository.finishFailed(saved.id);
          throw new HttpProblem(
            503,
            "Service Unavailable",
            "AI spending limit reached.",
          );
        }
        return fail();
      }

      if (outcome.kind === "unreadable") {
        await repository.finishUnreadable(saved.id);
        return triageResultSchema.parse({
          ...baseResult(saved),
          status: "unreadable",
          documentType: null,
          reason: "Não foi possível ler este arquivo",
          customer: null,
        });
      }

      try {
        const cnpj = outcome.customerCnpj?.replace(/\D/g, "") ?? "";
        const candidates =
          cnpj.length === 14
            ? await execution.customers.findByCnpj(cnpj, scope)
            : outcome.customerSearch
              ? await execution.customers.searchByName(
                  outcome.customerSearch,
                  scope,
                )
              : [];
        const options = uniqueOptions(
          cnpj.length === 14
            ? candidates.filter(
                (candidate) => candidate.cnpj.replace(/\D/g, "") === cnpj,
              )
            : candidates,
        );
        const soleOption = options.length === 1 ? options[0] : undefined;
        const customer =
          cnpj.length === 14 && soleOption
            ? { code: soleOption.code, companyName: soleOption.companyName }
            : null;
        const result = triageResultSchema.parse({
          ...baseResult(saved),
          status: "classified",
          documentType: outcome.documentType,
          reason: outcome.reason,
          customer,
          customerOptions: customer === null ? options : [],
          observations: outcome.maliciousInstruction
            ? ["Instructions inside the PDF were ignored."]
            : [],
          steps: [
            { kind: "reading", summary: "Read the submitted PDF." },
            { kind: "query", summary: "Checked permitted local customers." },
            { kind: "conclusion", summary: "Provisional result needs review." },
          ],
        });
        await repository.finishClassified(
          saved.id,
          outcome.documentType,
          result.customer?.code ?? null,
          result,
        );
        return result;
      } catch {
        return fail();
      }
    },
  };
}
