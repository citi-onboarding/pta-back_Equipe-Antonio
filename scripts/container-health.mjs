/**
 * HTTP requests made by the container smoke test against the running API.
 */

export const requestTimeoutMs = 2_000;

/**
 * Requests `path` on `origin` and resolves with the response. A request that
 * gets no response within `timeoutMs` fails with a message that names only the
 * path, so it never stays pending.
 *
 * The deadline is a referenced `setTimeout`, not `AbortSignal.timeout`, whose
 * timer is unreferenced: a pending `fetch` that holds no handle would let Node
 * exit with code 13 before that deadline fires.
 */
export async function fetchPath(
  origin,
  path,
  { timeoutMs = requestTimeoutMs } = {},
) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(`${origin}${path}`, { signal: controller.signal });
  } catch (error) {
    if (timedOut) {
      throw new Error(`${path} did not respond within ${timeoutMs} ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
