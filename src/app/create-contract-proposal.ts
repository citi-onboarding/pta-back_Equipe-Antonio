import type { Logger } from "pino";

import type { AiRunEvents } from "../shared/ai/ai-run-events.js";
import {
  AiSpendLimitError,
  ClaudeAnalysisError,
} from "../shared/ai/ai-errors.js";
import { AiRunExecutionError } from "../shared/ai/agent-run-recorder.js";
import { InvalidStructuredOutputError } from "../shared/ai/structured-output.js";
import { contractExtractionSchema } from "../shared/ai/contract-extraction.js";
import {
  addDays,
  daysBetween,
  isCivilDate,
} from "../shared/time/business-date.js";
import { HttpProblem } from "../shared/http/problem.js";
import {
  ProposalStorageError,
  type createContractProposalsRepository,
} from "../modules/contract-proposals/contract-proposals.repository.js";
import {
  confirmBodySchema,
  proposalProblemTypes,
} from "../modules/contract-proposals/contract-proposals.schemas.js";

type Repository = ReturnType<typeof createContractProposalsRepository>;

interface Execution {
  /** The model call limit; a reservation older than several of them is dead. */
  timeoutMs: number;
  logger: Pick<Logger, "warn">;
  analyzer: {
    analyze(input: { content: Buffer; events: AiRunEvents }): Promise<unknown>;
  };
  governance: {
    assertCanStart(input: { userId: string }): Promise<void>;
    execute(
      input: { documentId: string; userId: string },
      operation: (events: AiRunEvents) => Promise<unknown>,
      checks?: { reportedInstruction?: (result: unknown) => boolean },
    ): Promise<unknown>;
  };
}

function failureCategory(error: unknown): string {
  if (error instanceof ClaudeAnalysisError) return error.kind;
  if (error instanceof InvalidStructuredOutputError) return "invalid_output";
  if (error instanceof AiRunExecutionError)
    return error.runBudgetExceeded ? "run_budget" : "governance";
  if (error instanceof ProposalStorageError) return "storage";
  return "unknown";
}

const conflict = () =>
  new HttpProblem(409, "Conflict", "The proposal has already been decided.");
const inProgress = () =>
  new HttpProblem(
    409,
    "Conflict",
    "This contract is already being read.",
    proposalProblemTypes.inProgress,
  );
const missing = () =>
  new HttpProblem(404, "Not Found", "Contract proposal was not found.");
const invalid = (detail: string) =>
  new HttpProblem(422, "Unprocessable Content", detail);
const unavailable = () =>
  new HttpProblem(
    503,
    "Service Unavailable",
    "Contract extraction is not available.",
  );

export function createContractProposalService(
  repository: Repository,
  execution: Execution | undefined,
  now: () => Date,
) {
  // One proposal request per document at a time (S3-39-A1): the next one finds
  // the stored proposal instead of paying for a second analysis. Per process.
  const queue = new Map<string, Promise<unknown>>();

  async function oneAtATime<T>(key: string, task: () => Promise<T>) {
    const previous = queue.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(task);
    queue.set(key, current);
    try {
      return await current;
    } finally {
      if (queue.get(key) === current) queue.delete(key);
    }
  }

  async function stored(documentId: string, checkedAt: Date) {
    const existing = await repository.findByDocument(documentId, checkedAt);
    if (!existing) return null;
    if (existing.status !== "pending") throw conflict();
    // The route only proposes from an eligible source. A repeated request
    // checks it again from metadata, without reading the PDF bytes.
    if (!(await repository.sourceIsEligible(documentId, checkedAt)))
      throw missing();
    return existing;
  }

  async function propose(
    documentId: string,
    userId: string,
    beforePaidAnalysis: () => Promise<void>,
  ) {
    const checkedAt = now();
    const existing = await stored(documentId, checkedAt);
    if (existing) return existing;
    const source = await repository.source(documentId, checkedAt);
    if (!source?.customerCode) throw missing();
    if (!execution) throw unavailable();
    const takeoverAfterMs = 8 * execution.timeoutMs + 5 * 60_000;
    const claim = await repository.claim(
      documentId,
      checkedAt,
      new Date(checkedAt.getTime() - takeoverAfterMs),
    );
    if (claim.outcome === "busy") throw inProgress();
    try {
      // Another instance may have finished between the lookup and the claim.
      const finished = await stored(documentId, checkedAt);
      if (finished) return finished;
      // Only a request that is about to pay counts in the hourly limit.
      await beforePaidAnalysis();
      return await read(execution, claim.token, documentId, userId, {
        customerCode: source.customerCode,
        content: source.content,
      });
    } finally {
      // A stored proposal already ended the reservation; this frees a failure.
      await repository.release(documentId, claim.token).catch(() => {
        // Without the error: a stuck reservation blocks the document until
        // the takeover, and this is its only trace.
        execution.logger.warn(
          { code: "CONTRACT_PROPOSAL_RELEASE_FAILED", documentId },
          "Contract proposal reservation was not released",
        );
      });
    }
  }

  // Only a category and the provider's identifiers: a failure message can quote
  // the document.
  function logFailure(
    logger: Execution["logger"],
    documentId: string,
    error: unknown,
    startedAt: number,
  ) {
    const failure = error instanceof ClaudeAnalysisError ? error : undefined;
    logger.warn(
      {
        code: "CONTRACT_EXTRACTION_FAILED",
        documentId,
        category: failureCategory(error),
        status: failure?.status,
        requestId: failure?.requestId,
        durationMs: Math.max(0, Date.now() - startedAt),
      },
      "Contract extraction failed",
    );
  }

  async function extract(
    execution: Execution,
    documentId: string,
    userId: string,
    content: Uint8Array,
  ) {
    const startedAt = Date.now();
    try {
      await execution.governance.assertCanStart({ userId });
      const raw = await execution.governance.execute(
        { documentId, userId },
        async (events) => {
          const result = await execution.analyzer.analyze({
            content: Buffer.from(content),
            events,
          });
          const parsed = contractExtractionSchema.safeParse(result);
          if (!parsed.success) throw new InvalidStructuredOutputError();
          return parsed.data;
        },
        {
          reportedInstruction: (result) =>
            contractExtractionSchema.safeParse(result).data
              ?.maliciousInstruction === true,
        },
      );
      const parsed = contractExtractionSchema.safeParse(raw);
      if (!parsed.success) throw new InvalidStructuredOutputError();
      return parsed.data;
    } catch (error) {
      if (error instanceof AiSpendLimitError) {
        execution.logger.warn(
          { code: "CONTRACT_EXTRACTION_BUDGET_EXCEEDED", documentId },
          "Contract extraction was refused",
        );
        throw new HttpProblem(
          503,
          "Service Unavailable",
          "Limite de uso da IA atingido",
        );
      }
      logFailure(execution.logger, documentId, error, startedAt);
      throw unavailable();
    }
  }

  async function read(
    execution: Execution,
    token: string,
    documentId: string,
    userId: string,
    source: { customerCode: string; content: Uint8Array },
  ) {
    const extraction = await extract(
      execution,
      documentId,
      userId,
      source.content,
    );
    const startedAt = Date.now();
    let proposal;
    try {
      proposal = await repository.create({
        token,
        documentId,
        customerCode: source.customerCode,
        userId,
        extraction,
        at: now(),
      });
    } catch (error) {
      logFailure(execution.logger, documentId, error, startedAt);
      throw error;
    }
    if (!proposal) throw inProgress();
    if (proposal.status !== "pending") throw conflict();
    return proposal;
  }

  return {
    create: (
      documentId: string,
      userId: string,
      options: { beforePaidAnalysis: () => Promise<void> },
    ) =>
      oneAtATime(documentId, () =>
        propose(documentId, userId, options.beforePaidAnalysis),
      ),
    async read(id: string) {
      const proposal = await repository.find(id, now());
      if (!proposal) throw missing();
      return proposal;
    },
    async discard(id: string, userId: string) {
      const result = await repository.decide({
        id,
        userId,
        at: now(),
        action: "discard",
      });
      if (result.kind === "missing") throw missing();
      if (result.kind !== "discarded") throw conflict();
    },
    async confirm(id: string, userId: string, body: unknown) {
      const proposal = await repository.find(id, now());
      if (!proposal) throw missing();
      if (proposal.status !== "pending") throw conflict();
      const parsed = confirmBodySchema.safeParse(body);
      if (!parsed.success)
        throw invalid("The final contract fields are invalid.");
      // A notice the AI read is never applied without the manager sending it.
      if (proposal.noticeDays !== null && parsed.data.noticeDays === undefined)
        throw invalid("Confirm the notice days read from the PDF.");
      const fields = {
        ...parsed.data,
        noticeDays: parsed.data.noticeDays ?? 30,
      };
      if (
        !isCivilDate(fields.startsOn) ||
        !isCivilDate(fields.endsOn) ||
        fields.startsOn < "0001-01-01" ||
        fields.endsOn <= fields.startsOn
      )
        throw invalid("The end must be after the start.");
      const durationDays = daysBetween(fields.startsOn, fields.endsOn);
      if (fields.noticeDays >= durationDays)
        throw invalid("Aviso maior que a vigência.");
      const result = await repository.decide({
        id,
        userId,
        at: now(),
        action: "confirm",
        fields,
      });
      if (result.kind === "missing") throw missing();
      if (result.kind === "decided" || result.kind === "duplicate")
        throw new HttpProblem(
          409,
          "Conflict",
          result.kind === "duplicate"
            ? "Contract number already exists."
            : "The proposal has already been decided.",
        );
      if (result.kind === "customer_missing")
        throw invalid("The customer does not exist.");
      if (result.kind !== "confirmed")
        throw new Error("Unexpected proposal decision.");
      return {
        ...fields,
        noticeDeadline: addDays(fields.endsOn, -fields.noticeDays),
      };
    },
  };
}
