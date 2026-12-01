export interface ToolDecision {
  kind: "tool";
  toolName: string;
  allowed: boolean;
}

export function createToolGuard(
  purpose: string,
  allowedTools: readonly string[],
  recordDecision: (decision: ToolDecision) => Promise<void>,
) {
  return {
    authorize: async (name: string, declared: boolean) => {
      const allowed =
        purpose === "document_triage" &&
        declared &&
        allowedTools.includes(name) &&
        (name === "findCustomerByCnpj" || name === "searchCustomers");
      await recordDecision({
        kind: "tool",
        toolName: allowed ? name : "unknown_tool",
        allowed,
      });
      return allowed;
    },
  };
}
