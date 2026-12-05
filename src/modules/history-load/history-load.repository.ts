import type { Database } from "../../shared/database/create-database.js";
import type {
  HistoryLoadIssueQuery,
  HistoryLoadReader,
  ProblemAction,
} from "./history-load.router.js";
import { problemActionSchema } from "./history-load.schemas.js";

const PROBLEM_ACTIONS: ProblemAction[] = [...problemActionSchema.options];

function problemAction(action: string): ProblemAction {
  const known = PROBLEM_ACTIONS.find((candidate) => candidate === action);
  if (!known) throw new Error("A history load issue has an unknown action.");
  return known;
}

export function createHistoryLoadRepository(
  database: Database,
): HistoryLoadReader {
  // The completed load with the highest id, as the production guide selects it
  // (startedAt comes from the operator's clock); its count rows carry the
  // generation whose decisions are current (ADR-0018).
  async function latestRun() {
    const run = await database.syncRun.findFirst({
      where: { kind: "history_load", result: "completed" },
      orderBy: [{ id: "desc" }],
      select: {
        id: true,
        startedAt: true,
        endedAt: true,
        historyCounts: { orderBy: { sourceFile: "asc" } },
      },
    });
    if (!run) return null;
    return {
      ...run,
      generation: run.historyCounts[0]?.generationDigest ?? null,
    };
  }

  function issueFilter(generation: string, query?: HistoryLoadIssueQuery) {
    return {
      generationDigest: generation,
      action: { in: PROBLEM_ACTIONS },
      ...(query?.file === undefined ? {} : { sourceFile: query.file }),
      ...(query?.type === undefined ? {} : { reason: query.type }),
    };
  }

  return {
    async latestReport() {
      const run = await latestRun();
      if (!run) return null;
      const { generation } = run;
      const problems = generation
        ? await database.historyLoadIssue.groupBy({
            by: ["sourceFile", "action", "reason"],
            where: issueFilter(generation),
            _count: { _all: true },
            orderBy: [
              { sourceFile: "asc" },
              { action: "asc" },
              { reason: "asc" },
            ],
          })
        : [];
      return {
        run: {
          id: run.id,
          startedAt: run.startedAt,
          endedAt: run.endedAt,
          generation,
        },
        files: run.historyCounts.map((counts) => ({
          sourceFile: counts.sourceFile,
          read: counts.read,
          loaded: counts.loaded,
          corrected: counts.corrected,
          discarded: counts.discarded,
          pending: counts.pending,
          problems: problems
            .filter((problem) => problem.sourceFile === counts.sourceFile)
            .map((problem) => ({
              action: problemAction(problem.action),
              reason: problem.reason,
              count: problem._count._all,
            })),
        })),
      };
    },

    async listIssues(query) {
      const run = await latestRun();
      if (!run) return { run: null, items: [], total: 0 };
      const summary = { id: run.id, generation: run.generation };
      if (!run.generation) return { run: summary, items: [], total: 0 };
      const where = issueFilter(run.generation, query);
      const [rows, total] = await Promise.all([
        database.historyLoadIssue.findMany({
          where,
          orderBy: [
            { sourceFile: "asc" },
            { sourceLine: "asc" },
            { action: "asc" },
            { reason: "asc" },
          ],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: {
            sourceFile: true,
            sourceLine: true,
            action: true,
            reason: true,
          },
        }),
        database.historyLoadIssue.count({ where }),
      ]);
      return {
        run: summary,
        items: rows.map((row) => ({
          ...row,
          action: problemAction(row.action),
        })),
        total,
      };
    },
  };
}
