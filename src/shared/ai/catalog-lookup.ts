export interface AiCatalogProduct {
  code: string;
  description: string;
  unit: string;
}

/** The read-only catalog search an AI agent may use. It carries no price. */
export interface AiCatalogLookup {
  search(query: string): Promise<AiCatalogProduct[]>;
}
