import { Router } from "express";
import type { output } from "zod";

import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  historyLoadIssueListSchema,
  historyLoadIssuesQuerySchema,
  historyLoadReportSchema,
  type problemActionSchema,
} from "./history-load.schemas.js";

export type ProblemAction = output<typeof problemActionSchema>;

export interface HistoryLoadRunView {
  id: number;
  startedAt: Date;
  endedAt: Date | null;
  generation: string | null;
}

export interface HistoryLoadReportView {
  run: HistoryLoadRunView;
  files: {
    sourceFile: string;
    read: number;
    loaded: number;
    corrected: number;
    discarded: number;
    pending: number;
    problems: { action: ProblemAction; reason: string; count: number }[];
  }[];
}

export type HistoryLoadIssueQuery = output<typeof historyLoadIssuesQuerySchema>;

export interface HistoryLoadIssuePage {
  run: { id: number; generation: string | null } | null;
  items: {
    sourceFile: string;
    sourceLine: number;
    action: ProblemAction;
    reason: string;
  }[];
  total: number;
}

export interface HistoryLoadReader {
  /** The latest completed history load, or null before any completes. */
  latestReport(): Promise<HistoryLoadReportView | null>;
  /** One page of that load's corrected, discarded and pending lines. */
  listIssues(query: HistoryLoadIssueQuery): Promise<HistoryLoadIssuePage>;
}

export function createHistoryLoadRouter(reader: HistoryLoadReader): Router {
  const router = Router();
  router.get("/report", requireRole("ADMIN"), async (_request, response) => {
    const report = await reader.latestReport();
    sendValidated(response, historyLoadReportSchema, {
      run: report
        ? {
            ...report.run,
            startedAt: report.run.startedAt.toISOString(),
            endedAt: report.run.endedAt?.toISOString() ?? null,
          }
        : null,
      files: report?.files ?? [],
    });
  });
  router.get("/issues", requireRole("ADMIN"), async (request, response) => {
    const query = historyLoadIssuesQuerySchema.parse(request.query);
    const page = await reader.listIssues(query);
    sendValidated(response, historyLoadIssueListSchema, {
      ...page,
      page: query.page,
      pageSize: query.pageSize,
    });
  });
  return router;
}
