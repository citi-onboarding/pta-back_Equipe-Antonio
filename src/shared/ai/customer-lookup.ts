/** Who is asking, so a lookup only reads what that person may see. */
export interface AiCallerScope {
  id: string;
  role: "SELLER" | "MANAGER";
}

export interface AiCustomerMatch {
  code: string;
  companyName: string;
  cnpj: string;
}

/** The read-only customer lookups an AI agent may use. */
export interface AiCustomerLookup {
  findByCnpj(cnpj: string, scope: AiCallerScope): Promise<AiCustomerMatch[]>;
  searchByName(name: string, scope: AiCallerScope): Promise<AiCustomerMatch[]>;
}
