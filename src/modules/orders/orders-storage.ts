class OrdersStorageError extends Error {
  override readonly name = "OrdersStorageError";

  constructor() {
    super("Order data could not be read or saved.");
  }
}

// A database error message can carry the values of the query (a company name,
// a code), and the shared error handler logs it. Rethrow a generic error with
// no message of the original and no cause, for reads and for writes.
export async function failSafely<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new OrdersStorageError();
  }
}
