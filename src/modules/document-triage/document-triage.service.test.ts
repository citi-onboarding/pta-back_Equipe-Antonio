import { describe, expect, it, vi } from "vitest";
import { HttpProblem } from "../../shared/http/problem.js";

import type { AiRunEvents } from "../../shared/ai/ai-run-events.js";
import type { DocumentTriageRepository } from "./document-triage.repository.js";
import { triageResultSchema } from "./document-triage.schemas.js";
import {
  createDocumentTriageService,
  type DocumentTriageAnalyzer,
} from "./document-triage.service.js";

const userId = "00000000-0000-4000-8000-000000000001";
const documentId = "00000000-0000-4000-8000-000000000002";

/** A stored row whose id breaks the result schema: a server-side defect. */
function setup(outcome: () => Promise<unknown>) {
  const repository = {
    begin: vi.fn().mockResolvedValue({
      id: documentId,
      fileName: null,
      createdAt: new Date("2026-12-06T12:00:00.000Z"),
    }),
    finishClassified: vi.fn().mockResolvedValue(undefined),
    finishUnreadable: vi.fn().mockResolvedValue(undefined),
    finishFailed: vi.fn().mockResolvedValue(undefined),
    failInvalidResult: vi.fn().mockResolvedValue(undefined),
  } as unknown as DocumentTriageRepository;
  const events = {
    beforeModelCall: vi.fn().mockResolvedValue(undefined),
    recordModelUsage: vi.fn().mockResolvedValue(undefined),
    authorizeTool: vi.fn().mockResolvedValue(true),
  };
  const analyzer = {
    analyze: vi.fn<DocumentTriageAnalyzer["analyze"]>(outcome),
  };
  const logger = { warn: vi.fn() };
  const service = createDocumentTriageService(
    repository,
    {
      analyzer,
      governance: {
        assertCanStart: vi.fn().mockResolvedValue(undefined),
        execute: vi.fn(
          (_context, operation: (events: AiRunEvents) => Promise<unknown>) =>
            operation(events),
        ),
      },
      customers: {
        findByCnpj: vi.fn().mockResolvedValue([]),
        searchByName: vi.fn().mockResolvedValue([]),
      },
    },
    logger,
  );
  const classify = () =>
    service.classify(
      {
        content: Buffer.from("%PDF-synthetic"),
        fileName: "private-file-name.pdf",
        pageCount: 1,
      },
      { id: userId, role: "SELLER" },
      new Date("2026-12-06T12:00:00.000Z"),
    );
  return { repository, classify, logger };
}

async function expectResultFault({
  repository,
  classify,
  logger,
}: ReturnType<typeof setup>) {
  const error: unknown = await classify().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(HttpProblem);
  expect(error).toMatchObject({
    status: 500,
    message: "An unexpected error occurred.",
  });
  expect(
    logger.warn.mock.calls.filter(
      ([payload]) => payload.code === "TRIAGE_RESULT_SCHEMA_INVALID",
    ),
  ).toEqual([
    [
      {
        code: "TRIAGE_RESULT_SCHEMA_INVALID",
        documentId,
        paths: [["fileName"]],
      },
      expect.any(String),
    ],
  ]);
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
    "private-file-name.pdf",
  );
  expect(repository.failInvalidResult).toHaveBeenCalledExactlyOnceWith(
    documentId,
  );
  expect(repository.finishFailed).not.toHaveBeenCalled();
  expect(repository.finishClassified).not.toHaveBeenCalled();
  expect(repository.finishUnreadable).not.toHaveBeenCalled();
}

describe("document triage result validation", () => {
  it("fails with a fixed server error, not a ZodError, on an unreadable result", async () => {
    await expectResultFault(
      setup(() => Promise.resolve({ kind: "unreadable" })),
    );
  });

  it("fails with a fixed server error, not a ZodError, on a failed result", async () => {
    await expectResultFault(
      setup(() => Promise.reject(new Error("synthetic provider failure"))),
    );
  });

  it("falls back to the failed result and its fixed error on a classified result", async () => {
    await expectResultFault(
      setup(() =>
        Promise.resolve({
          kind: "classified",
          documentType: "other",
          reason: "Synthetic reason.",
          customerCnpj: null,
          customerSearch: null,
        }),
      ),
    );
  });
});

function setupValid(outcome: Record<string, unknown>) {
  const context = setup(() =>
    Promise.resolve({
      kind: "classified",
      reason: "Comprovante sintético.",
      customerCnpj: null,
      customerSearch: null,
      maliciousInstruction: false,
      ...outcome,
    }),
  );
  (
    context.repository.begin as unknown as ReturnType<typeof vi.fn>
  ).mockResolvedValue({
    id: documentId,
    fileName: "synthetic.pdf",
    createdAt: new Date("2026-12-06T12:00:00.000Z"),
  });
  return context;
}

const twoLines = "Comprovante de pagamento sintético.\nSem pedido associado.";

describe("the summary and destination of an other document", () => {
  it.each([
    ["summary", 42, "finance"],
    ["destination", twoLines, "unrecognized"],
  ])(
    "drops an invalid %s without losing classification",
    async (_field, summary, forwardTo) => {
      const { classify, repository, logger } = setupValid({
        documentType: "other",
        summary,
        forwardTo,
      });

      const result = await classify();

      expect(result).toMatchObject({
        status: "classified",
        documentType: "other",
        forwarding: null,
      });
      expect(repository.finishClassified).toHaveBeenCalledOnce();
      expect(logger.warn.mock.calls).toContainEqual([
        { code: "TRIAGE_FORWARDING_INVALID", documentId },
        expect.any(String),
      ]);
    },
  );

  it("keeps a valid summary and maps the suggested destination", async () => {
    const { classify, repository } = setupValid({
      documentType: "other",
      summary: twoLines,
      forwardTo: "finance",
    });

    const result = await classify();

    expect(result).toMatchObject({
      status: "classified",
      documentType: "other",
      forwarding: { summary: twoLines, suggestedDestination: "FINANCE" },
    });
    expect(result.steps).toContainEqual({
      kind: "forwarding",
      summary: "Resumo e sugestão de encaminhamento prontos.",
    });
    expect(repository.finishClassified).toHaveBeenCalledOnce();
  });

  it.each([
    ["four lines", "a\nb\nc\nd"],
    ["a line of 161 characters", "a".repeat(161)],
    [
      "401 characters",
      `${"a".repeat(160)}\n${"b".repeat(160)}\n${"c".repeat(79)}`,
    ],
    ["a control character", "Linha com \u0007 controle."],
    ["an empty line", "Linha.\n\nOutra."],
  ])("drops %s and keeps the classification", async (_case, summary) => {
    const { classify, logger } = setupValid({
      documentType: "other",
      summary,
      forwardTo: "manager",
    });

    const result = await classify();

    expect(result).toMatchObject({
      status: "classified",
      documentType: "other",
      forwarding: null,
    });
    expect(result.steps).toContainEqual({
      kind: "forwarding",
      summary: "Resumo indisponível.",
    });
    const invalid = logger.warn.mock.calls.filter(
      ([payload]) => payload.code === "TRIAGE_FORWARDING_INVALID",
    );
    expect(invalid).toEqual([
      [{ code: "TRIAGE_FORWARDING_INVALID", documentId }, expect.any(String)],
    ]);
  });

  it("accepts exactly 3 lines of 160 characters within 400 in total", async () => {
    const summary = `${"a".repeat(160)}\n${"b".repeat(160)}\n${"c".repeat(78)}`;
    const { classify } = setupValid({
      documentType: "other",
      summary,
      forwardTo: null,
    });

    const result = await classify();

    expect(result.forwarding).toEqual({ summary, suggestedDestination: null });
  });

  it.each(["order", "contract"] as const)(
    "drops a suggestion on an %s and leaves no forwarding key",
    async (documentType) => {
      const { classify, logger } = setupValid({
        documentType,
        summary: twoLines,
        forwardTo: "finance",
      });

      const result = await classify();

      expect(result).toMatchObject({ status: "classified", documentType });
      expect(result).not.toHaveProperty("forwarding");
      expect(result.steps).toContainEqual({
        kind: "forwarding",
        summary: "Resumo indisponível.",
      });
      expect(
        logger.warn.mock.calls.filter(
          ([payload]) => payload.code === "TRIAGE_FORWARDING_INVALID",
        ),
      ).toHaveLength(1);
    },
  );

  it.each(["order", "contract"] as const)(
    "adds no forwarding to an %s without summary or suggestion",
    async (documentType) => {
      const { classify, logger } = setupValid({
        documentType,
        summary: null,
        forwardTo: null,
      });

      const result = await classify();

      expect(result).not.toHaveProperty("forwarding");
      expect(result.steps.map((step) => step.kind)).not.toContain("forwarding");
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it("drops the summary and suggestion of a PDF with instructions", async () => {
    const { classify, repository, logger } = setupValid({
      documentType: "other",
      summary: "Comprovante de pagamento.",
      forwardTo: "finance",
      maliciousInstruction: true,
    });

    const result = await classify();

    expect(result).toMatchObject({
      status: "classified",
      documentType: "other",
      forwarding: null,
      observations: ["Instruções dentro do PDF foram ignoradas."],
    });
    expect(result.steps).toContainEqual({
      kind: "forwarding",
      summary: "Resumo indisponível.",
    });
    expect(repository.finishClassified).toHaveBeenCalledOnce();
    expect(
      logger.warn.mock.calls.filter(
        ([payload]) => payload.code === "TRIAGE_FORWARDING_INVALID",
      ),
    ).toEqual([
      [{ code: "TRIAGE_FORWARDING_INVALID", documentId }, expect.any(String)],
    ]);
  });

  it.each(["order", "contract"] as const)(
    "adds no forwarding to an %s with instructions and no summary",
    async (documentType) => {
      const { classify, logger } = setupValid({
        documentType,
        summary: null,
        forwardTo: null,
        maliciousInstruction: true,
      });

      const result = await classify();

      expect(result).not.toHaveProperty("forwarding");
      expect(result.steps.map((step) => step.kind)).not.toContain("forwarding");
      expect(result.observations).toEqual([
        "Instruções dentro do PDF foram ignoradas.",
      ]);
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  // Synthetic sample values, not real people or companies.
  it.each([
    ["an e-mail", "Enviado por fulano@example.com."],
    ["a CPF", "Recibo do CPF 123.456.789-09."],
    ["a CNPJ", "Boleto da empresa 11.222.333/0001-81."],
    ["a phone", "Ligar para (81) 99999-0000."],
  ])("drops a summary with %s", async (_case, summary) => {
    const { classify, logger } = setupValid({
      documentType: "other",
      summary,
      forwardTo: "finance",
    });

    const result = await classify();

    expect(result).toMatchObject({
      status: "classified",
      documentType: "other",
      forwarding: null,
    });
    expect(logger.warn.mock.calls).toContainEqual([
      { code: "TRIAGE_FORWARDING_INVALID", documentId },
      expect.any(String),
    ]);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(summary);
  });

  it("keeps a summary with a date and a short number", async () => {
    const summary = "Comprovante de 09/12/2026 da nota 4521.";
    const { classify } = setupValid({
      documentType: "other",
      summary,
      forwardTo: "finance",
    });

    const result = await classify();

    expect(result.forwarding).toEqual({
      summary,
      suggestedDestination: "FINANCE",
    });
  });

  it("never logs the summary", async () => {
    const { classify, logger } = setupValid({
      documentType: "other",
      summary: "Linha secreta sintética.\n".repeat(4).trim(),
      forwardTo: "finance",
    });

    await classify();

    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
      "secreta sintética",
    );
  });
});

describe("the stored triage result", () => {
  const stored = {
    id: documentId,
    fileName: "synthetic.pdf",
    createdAt: "2026-12-06T12:00:00.000Z",
    status: "classified",
    documentType: "other",
    reason: "Documento sintético.",
    customer: null,
    customerOptions: [],
    observations: [],
    steps: [],
  };

  it("still parses a result stored before forwarding existed", () => {
    const parsed = triageResultSchema.parse(stored);
    expect(parsed).not.toHaveProperty("forwarding");
  });

  it("keeps a forwarding with a summary, a null summary, or null", () => {
    for (const forwarding of [
      { summary: "Resumo.", suggestedDestination: "FINANCE" },
      { summary: null, suggestedDestination: "MANAGER" },
      { summary: null, suggestedDestination: null },
      null,
    ]) {
      expect(triageResultSchema.parse({ ...stored, forwarding })).toEqual({
        ...stored,
        forwarding,
      });
    }
  });

  it("refuses a destination that is not FINANCE or MANAGER", () => {
    expect(
      triageResultSchema.safeParse({
        ...stored,
        forwarding: { summary: "Resumo.", suggestedDestination: "ADMIN" },
      }).success,
    ).toBe(false);
  });
});
