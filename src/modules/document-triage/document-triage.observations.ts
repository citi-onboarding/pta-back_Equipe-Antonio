const unmatchedCnpjTail =
  " impresso no documento não corresponde a nenhum cliente que você pode consultar. Confira antes de escolher.";

/** Warns that the CNPJ printed in the PDF matches no customer in reach. */
export function unmatchedCnpjObservation(formattedCnpj: string): string {
  return `O CNPJ ${formattedCnpj}${unmatchedCnpjTail}`;
}

/** Texts the history keeps after the PDF purge (ADR-0030, S3-43-A2). */
export const purgedCnpjObservation = "CNPJ apagado";
export const purgedReason = "Motivo apagado";

/** Swaps what the PDF and the AI said about it for fixed texts. */
export function withoutPdfReadings(
  result: Record<string, unknown>,
): Record<string, unknown> {
  const { observations, reason, status } = result;
  return {
    ...result,
    ...(Array.isArray(observations)
      ? {
          observations: observations.map((observation: unknown) =>
            typeof observation === "string" &&
            observation.startsWith("O CNPJ ") &&
            observation.endsWith(unmatchedCnpjTail)
              ? purgedCnpjObservation
              : observation,
          ),
        }
      : {}),
    ...(status === "classified" && typeof reason === "string"
      ? { reason: purgedReason }
      : {}),
  };
}
