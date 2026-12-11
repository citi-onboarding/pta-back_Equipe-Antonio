import { describe, expect, it, vi } from "vitest";

import type { AiRunEvents } from "../shared/ai/ai-run-events.js";
import { ClaudeAnalysisError } from "../shared/ai/ai-errors.js";
import { AiRunExecutionError } from "../shared/ai/agent-run-recorder.js";
import { SpendLimitError } from "../shared/ai/spend-guard.js";
import { InvalidStructuredOutputError } from "../shared/ai/structured-output.js";
import { HttpProblem } from "../shared/http/problem.js";
import { ProposalStorageError } from "../modules/contract-proposals/contract-proposals.repository.js";
import { createContractProposalService } from "./create-contract-proposal.js";

const id = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const at = new Date("2026-12-07T12:00:00.000Z");
const excerpt = (value: unknown, text = "source clause") => ({
  value,
  excerpt: value === null ? null : text,
});
const extraction = {
  customer: excerpt("Example Ltd"),
  number: excerpt("CT-1"),
  signedOn: excerpt("2026-03-05"),
  startsOn: excerpt(null),
  endsOn: excerpt(null),
  durationMonths: excerpt(24, "24 meses"),
  noticeDays: excerpt(null),
  autoRenewal: excerpt(true),
  paymentTermsDays: excerpt(30),
  minimumMonthlyCents: excerpt(3_000_000),
  hasAmendment: excerpt(false),
  maliciousInstruction: false,
};
const proposal = {
  id,
  triageDocumentId: id,
  customerCode: "C001",
  number: "CT-1",
  signedOn: "2026-03-05",
  startsOn: "2026-03-05",
  endsOn: "2028-03-04",
  endsOnCalculated: true,
  noticeDays: null,
  autoRenewal: true,
  paymentTermsDays: 30,
  minimumMonthlyCents: 3_000_000,
  hasAmendment: false,
  evidence: {},
  status: "pending",
  createdByUserId: userId,
  decidedByUserId: null,
  decidedAt: null,
  createdAt: at.toISOString(),
} as const;
const final = {
  customerCode: "C002",
  number: "CT-1",
  startsOn: "2026-03-05",
  endsOn: "2028-03-04",
  autoRenewal: true,
  paymentTermsDays: 30,
  minimumMonthlyCents: 3_500_000,
  hasAmendment: false,
};

function fixture() {
  const repository = {
    findByDocument: vi.fn().mockResolvedValue(null),
    source: vi.fn().mockResolvedValue({
      id,
      customerCode: "C001",
      content: new Uint8Array([37, 80, 68, 70]),
    }),
    sourceIsEligible: vi.fn().mockResolvedValue(true),
    claim: vi.fn().mockResolvedValue({ outcome: "claimed", token: "token-1" }),
    release: vi.fn().mockResolvedValue(undefined),
    create: vi.fn().mockResolvedValue(proposal),
    find: vi.fn().mockResolvedValue(proposal),
    decide: vi.fn().mockResolvedValue({ kind: "confirmed", fields: final }),
    purgeExpiredEvidence: vi.fn().mockResolvedValue(0),
  };
  const analyzer = { analyze: vi.fn().mockResolvedValue(extraction) };
  const governance = {
    assertCanStart: vi.fn().mockResolvedValue(undefined),
    execute: vi
      .fn()
      .mockImplementation(
        (_context, operation: (events: AiRunEvents) => Promise<unknown>) =>
          operation({
            beforeModelCall: vi.fn(),
            recordModelUsage: vi.fn(),
            authorizeTool: vi.fn(),
          }),
      ),
  };
  const logger = { warn: vi.fn() };
  const beforePaidAnalysis = vi.fn().mockResolvedValue(undefined);
  const proposals = createContractProposalService(
    repository,
    { analyzer, governance, timeoutMs: 1_000, logger },
    () => at,
  );
  // The route passes the hourly limit as the check before a paid analysis.
  const service = {
    ...proposals,
    create: (documentId: string, user: string) =>
      proposals.create(documentId, user, { beforePaidAnalysis }),
  };
  return {
    repository,
    analyzer,
    governance,
    service,
    logger,
    beforePaidAnalysis,
  };
}

describe("contract proposal service", () => {
  it("stores only a proposal after governed extraction", async () => {
    const { service, repository, governance, analyzer } = fixture();
    expect(await service.create(id, userId)).toEqual(proposal);
    expect(governance.execute).toHaveBeenCalledOnce();
    expect(analyzer.analyze).toHaveBeenCalledOnce();
    expect(repository.findByDocument).toHaveBeenCalledWith(id, at);
    expect(repository.create).toHaveBeenCalledWith({
      token: "token-1",
      documentId: id,
      customerCode: "C001",
      userId,
      extraction,
      at,
    });
    expect(repository.decide).not.toHaveBeenCalled();
  });

  it("lets the waiting request run its own analysis when the first fails (S3-39 T15)", async () => {
    const { service, analyzer } = fixture();
    let failFirst: () => void = () => undefined;
    analyzer.analyze.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failFirst = () => {
            reject(new Error("synthetic provider failure"));
          };
        }),
    );
    const first = service.create(id, userId);
    const refused = expect(first).rejects.toMatchObject({ status: 503 });
    await vi.waitFor(() => {
      expect(analyzer.analyze).toHaveBeenCalledOnce();
    });
    const waiting = service.create(id, userId);

    // Another document does not wait for this one.
    await expect(
      service.create("00000000-0000-4000-8000-000000000003", userId),
    ).resolves.toEqual(proposal);
    expect(analyzer.analyze).toHaveBeenCalledTimes(2);

    failFirst();
    await refused;
    await expect(waiting).resolves.toEqual(proposal);
    expect(analyzer.analyze).toHaveBeenCalledTimes(3);
    // Nothing stays locked.
    await expect(service.create(id, userId)).resolves.toEqual(proposal);
  });

  it("returns a pending proposal without another model call", async () => {
    const { service, repository, analyzer, governance } = fixture();
    repository.findByDocument.mockResolvedValue(proposal);
    expect(await service.create(id, userId)).toEqual(proposal);
    expect(repository.sourceIsEligible).toHaveBeenCalledWith(id, at);
    expect(repository.source).not.toHaveBeenCalled();
    expect(analyzer.analyze).not.toHaveBeenCalled();
    expect(governance.execute).not.toHaveBeenCalled();
  });

  it("refuses a repeated request once the source is no longer eligible", async () => {
    const { service, repository, analyzer } = fixture();
    repository.findByDocument.mockResolvedValue(proposal);
    repository.sourceIsEligible.mockResolvedValue(false);
    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 404,
    });
    expect(repository.source).not.toHaveBeenCalled();
    expect(analyzer.analyze).not.toHaveBeenCalled();
  });

  it("still reads and decides a proposal by ID after the source expires", async () => {
    const { service, repository } = fixture();
    repository.sourceIsEligible.mockResolvedValue(false);
    expect(await service.read(id)).toEqual(proposal);
    expect(repository.find).toHaveBeenCalledWith(id, at);
    expect(await service.confirm(id, userId, final)).toMatchObject({
      number: "CT-1",
    });
    repository.decide.mockResolvedValue({ kind: "discarded" });
    await service.discard(id, userId);
    expect(repository.sourceIsEligible).not.toHaveBeenCalled();
    expect(repository.source).not.toHaveBeenCalled();
    expect(repository.decide).toHaveBeenCalledWith(
      expect.objectContaining({ id, action: "discard" }),
    );
  });

  it("refuses a non-contract source before model admission", async () => {
    const { service, repository, governance } = fixture();
    repository.source.mockResolvedValue(null);
    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 404,
    });
    expect(governance.assertCanStart).not.toHaveBeenCalled();
  });

  it("refuses unsupported values without saving", async () => {
    const { service, repository, analyzer } = fixture();
    analyzer.analyze.mockResolvedValue({
      ...extraction,
      number: { value: "INVENTED", excerpt: null },
    });
    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 503,
    });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("answers in progress and reads nothing while another instance reads", async () => {
    const { service, repository, analyzer } = fixture();
    repository.claim.mockResolvedValue({ outcome: "busy" });

    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 409,
    });
    expect(analyzer.analyze).not.toHaveBeenCalled();
    expect(repository.release).not.toHaveBeenCalled();
  });

  it("looks again after reserving, so a finished read is not paid twice", async () => {
    const { service, repository, analyzer } = fixture();
    repository.findByDocument
      .mockResolvedValueOnce(null)
      .mockResolvedValue(proposal);

    await expect(service.create(id, userId)).resolves.toEqual(proposal);
    expect(analyzer.analyze).not.toHaveBeenCalled();
    expect(repository.release).toHaveBeenCalledWith(id, "token-1");
  });

  it("counts the limit right before the paid analysis only (88.1)", async () => {
    const { service, repository, analyzer, beforePaidAnalysis } = fixture();

    await service.create(id, userId);
    expect(beforePaidAnalysis).toHaveBeenCalledOnce();
    const [counted] = beforePaidAnalysis.mock.invocationCallOrder;
    const [claimed] = repository.claim.mock.invocationCallOrder;
    const [analyzed] = analyzer.analyze.mock.invocationCallOrder;
    expect(counted).toBeGreaterThan(claimed ?? Infinity);
    expect(counted).toBeLessThan(analyzed ?? -Infinity);

    beforePaidAnalysis.mockClear();
    // A stored proposal, one found after the claim, or a busy claim pays nothing.
    repository.findByDocument.mockResolvedValueOnce(proposal);
    await service.create(id, userId);
    repository.findByDocument
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(proposal);
    await service.create(id, userId);
    repository.claim.mockResolvedValueOnce({ outcome: "busy" });
    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 409,
    });
    expect(beforePaidAnalysis).not.toHaveBeenCalled();
  });

  it("reads nothing and frees the reservation when the limit refuses (88.1)", async () => {
    const { service, repository, analyzer, governance, beforePaidAnalysis } =
      fixture();
    beforePaidAnalysis.mockRejectedValue(
      new HttpProblem(
        429,
        "Too Many Requests",
        "Limite de envios por hora atingido.",
      ),
    );

    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 429,
    });
    expect(governance.assertCanStart).not.toHaveBeenCalled();
    expect(analyzer.analyze).not.toHaveBeenCalled();
    expect(repository.release).toHaveBeenCalledWith(id, "token-1");
  });

  it("logs a reservation that could not be freed, without the error (88.2)", async () => {
    const { service, repository, governance, logger } = fixture();
    governance.execute.mockRejectedValue(new Error("provider down"));
    repository.release.mockRejectedValue(new Error("RELEASE-SECRET"));

    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 503,
      message: "Contract extraction is not available.",
    });
    expect(logger.warn).toHaveBeenCalledWith(
      { code: "CONTRACT_PROPOSAL_RELEASE_FAILED", documentId: id },
      "Contract proposal reservation was not released",
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
      "RELEASE-SECRET",
    );
  });

  it.each(["assertCanStart", "execute"] as const)(
    "says the AI limit was reached when %s refuses the budget",
    async (step) => {
      const { service, governance, repository, logger } = fixture();
      governance[step].mockRejectedValue(new SpendLimitError());

      await expect(service.create(id, userId)).rejects.toMatchObject({
        status: 503,
        message: "Limite de uso da IA atingido",
      });
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        { code: "CONTRACT_EXTRACTION_BUDGET_EXCEEDED", documentId: id },
        "Contract extraction was refused",
      );
      expect(repository.create).not.toHaveBeenCalled();
      expect(repository.release).toHaveBeenCalledWith(id, "token-1");
    },
  );

  it.each([
    [
      new ClaudeAnalysisError("rate_limited", {
        status: 429,
        requestId: "req_1",
      }),
      { category: "rate_limited", status: 429, requestId: "req_1" },
    ],
    [new InvalidStructuredOutputError(), { category: "invalid_output" }],
    [new AiRunExecutionError(true), { category: "run_budget" }],
    [new AiRunExecutionError(), { category: "governance" }],
    [new Error("TRECHO-DO-PDF"), { category: "unknown" }],
  ])("logs the category of %o and no text", async (error, expected) => {
    const { service, governance, logger } = fixture();
    governance.execute.mockRejectedValue(error);

    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 503,
      message: "Contract extraction is not available.",
    });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        code: "CONTRACT_EXTRACTION_FAILED",
        documentId: id,
        durationMs: expect.any(Number),
        ...expected,
      }),
      "Contract extraction failed",
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("TRECHO");
  });

  it("logs a proposal that could not be stored", async () => {
    const { service, repository, logger } = fixture();
    repository.create.mockRejectedValue(new ProposalStorageError());

    await expect(service.create(id, userId)).rejects.toBeInstanceOf(
      ProposalStorageError,
    );
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ category: "storage" }),
      "Contract extraction failed",
    );
  });

  it("returns 503 without a provider call when the shared AI budget refuses", async () => {
    const { service, repository, analyzer, governance } = fixture();
    governance.assertCanStart.mockRejectedValue(new SpendLimitError());
    await expect(service.create(id, userId)).rejects.toMatchObject({
      status: 503,
    });
    expect(governance.execute).not.toHaveBeenCalled();
    expect(analyzer.analyze).not.toHaveBeenCalled();
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("uses 30 days only when proposal and confirmation omit notice", async () => {
    const { service, repository } = fixture();
    const contract = await service.confirm(id, userId, final);
    expect(contract).toMatchObject({
      noticeDays: 30,
      noticeDeadline: "2028-02-03",
      minimumMonthlyCents: 3_500_000,
      customerCode: "C002",
    });
    expect(repository.decide).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "confirm",
        fields: expect.objectContaining({ noticeDays: 30 }),
      }),
    );
  });

  it.each([45, 0])(
    "refuses to confirm without the notice of %s days that was read",
    async (noticeDays) => {
      const { service, repository } = fixture();
      repository.find.mockResolvedValue({ ...proposal, noticeDays });

      await expect(service.confirm(id, userId, final)).rejects.toMatchObject({
        status: 422,
        message: "Confirm the notice days read from the PDF.",
      });
      expect(repository.decide).not.toHaveBeenCalled();
    },
  );

  it("takes the sent notice, equal to or different from the one read", async () => {
    const { service, repository } = fixture();
    repository.find.mockResolvedValue({ ...proposal, noticeDays: 45 });
    expect(
      (await service.confirm(id, userId, { ...final, noticeDays: 45 }))
        .noticeDays,
    ).toBe(45);
    expect(
      (await service.confirm(id, userId, { ...final, noticeDays: 60 }))
        .noticeDays,
    ).toBe(60);
  });

  it("rejects 60 notice days on a contract lasting 30 days", async () => {
    const { service, repository } = fixture();

    await expect(
      service.confirm(id, userId, {
        ...final,
        startsOn: "2026-11-01",
        endsOn: "2026-12-01",
        noticeDays: 60,
      }),
    ).rejects.toMatchObject({
      status: 422,
      message: "Aviso maior que a vigência.",
    });
    expect(repository.decide).not.toHaveBeenCalled();
  });

  it.each([
    { ...final, noticeDays: 900 },
    { ...final, startsOn: "2026-03-05", endsOn: "2026-03-06", noticeDays: 1 },
    { ...final, startsOn: "2028-03-04", endsOn: "2026-03-05" },
    { ...final, startsOn: "2026-02-30" },
  ])("rejects invalid final dates or notice before deciding", async (body) => {
    const { service, repository } = fixture();
    await expect(service.confirm(id, userId, body)).rejects.toMatchObject({
      status: 422,
    });
    expect(repository.decide).not.toHaveBeenCalled();
  });

  it("discards without any contract write", async () => {
    const { service, repository } = fixture();
    repository.decide.mockResolvedValue({ kind: "discarded" });
    await service.discard(id, userId);
    expect(repository.decide).toHaveBeenCalledWith({
      id,
      userId,
      at,
      action: "discard",
    });
  });

  it("rejects a second decision", async () => {
    const { service, repository } = fixture();
    repository.find.mockResolvedValue({ ...proposal, status: "confirmed" });
    await expect(service.confirm(id, userId, final)).rejects.toMatchObject({
      status: 409,
    });
    repository.decide.mockResolvedValue({ kind: "decided" });
    await expect(service.discard(id, userId)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("reports unknown customer as 422 and duplicate contract number as 409", async () => {
    const { service, repository } = fixture();
    repository.decide.mockResolvedValueOnce({ kind: "customer_missing" });
    await expect(service.confirm(id, userId, final)).rejects.toMatchObject({
      status: 422,
    });
    repository.decide.mockResolvedValueOnce({ kind: "duplicate" });
    await expect(service.confirm(id, userId, final)).rejects.toMatchObject({
      status: 409,
    });
  });
});
