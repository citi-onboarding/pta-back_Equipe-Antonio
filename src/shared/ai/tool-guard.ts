export const aiRunPurposes = [
  "document_triage",
  "order_extraction",
  "contract_extraction",
] as const;

export type AiRunPurpose = (typeof aiRunPurposes)[number];

// The only tools each kind of run may execute, all of them read-only.
const purposeTools: Record<AiRunPurpose, readonly string[]> = {
  document_triage: ["findCustomerByCnpj", "searchCustomers"],
  order_extraction: ["searchCatalog"],
  contract_extraction: [],
};

export function toolsFor(purpose: string): readonly string[] {
  const known = aiRunPurposes.find((candidate) => candidate === purpose);
  return known ? purposeTools[known] : [];
}

export interface ToolDecision {
  kind: "tool";
  toolName: string;
  allowed: boolean;
}

// The model writes the name of a denied tool while reading a document that may be
// hostile. Only a plain identifier is kept, and none that could carry a CNPJ or
// another number copied from the document.
function recordedName(requested: string): string {
  const reduced = requested.replace(/[^A-Za-z0-9_-]/g, "");
  const digits = reduced.replace(/\D/g, "").length;
  if (reduced.length === 0 || digits >= 8) return "unknown_tool";
  return reduced.slice(0, 64);
}

export function createToolGuard(
  purpose: string,
  allowedTools: readonly string[],
  recordDecision: (decision: ToolDecision) => Promise<void>,
) {
  return {
    authorize: async (name: string, declared: boolean) => {
      const allowed =
        declared &&
        allowedTools.includes(name) &&
        toolsFor(purpose).includes(name);
      await recordDecision({
        kind: "tool",
        toolName: allowed ? name : recordedName(name),
        allowed,
      });
      return allowed;
    },
  };
}
