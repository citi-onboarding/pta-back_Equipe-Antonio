/**
 * Ambient type declarations for `container-health.mjs`.
 *
 * The smoke test scripts stay plain JavaScript, but this module is consumed
 * from a TypeScript test file. This declaration lets `tsc` type-check that
 * test without `allowJs`.
 */

export declare const requestTimeoutMs: number;

export interface FetchPathOptions {
  timeoutMs?: number;
}

export declare function fetchPath(
  origin: string,
  path: string,
  options?: FetchPathOptions,
): Promise<Response>;
