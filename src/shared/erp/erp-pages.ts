import { ErpRequestError } from "./erp-request-error.js";

interface ErpPage<Item> {
  dados: Item[];
  total: number;
  totalPaginas: number;
}

export function invalidPageError(
  operation: string,
  page: number,
): ErpRequestError {
  return new ErpRequestError(`ERP ${operation} returned an invalid payload.`, {
    kind: "invalid_payload",
    status: 200,
    retryAfterMs: undefined,
    page,
  });
}

/**
 * Every record of a paged listing, or a failure: the pages must keep the same
 * totals, be full except for the last, add up to the total and never repeat a
 * record number. The caller reads the first page, so it can refuse it first.
 */
export async function readAllPages<Item extends { numero: number }>({
  operation,
  pageSize,
  first,
  readPage,
}: {
  operation: string;
  pageSize: number;
  first: ErpPage<Item>;
  readPage: (page: number) => Promise<ErpPage<Item>>;
}): Promise<Item[]> {
  const { total, totalPaginas } = first;
  const pageCount = Math.ceil(total / pageSize);
  if (total === 0 ? totalPaginas > 1 : totalPaginas !== pageCount) {
    throw invalidPageError(operation, 1);
  }

  const records: Item[] = [];
  const numbers = new Set<number>();
  for (let page = 1; page <= Math.max(pageCount, 1); page += 1) {
    const current = page === 1 ? first : await readPage(page);
    const expected = Math.min(pageSize, total - pageSize * (page - 1));
    if (
      current.total !== total ||
      current.totalPaginas !== totalPaginas ||
      current.dados.length !== expected
    ) {
      throw invalidPageError(operation, page);
    }
    for (const record of current.dados) {
      if (numbers.has(record.numero)) throw invalidPageError(operation, page);
      numbers.add(record.numero);
      records.push(record);
    }
  }
  return records;
}
