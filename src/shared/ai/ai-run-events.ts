export const AI_RUN_INACTIVITY_MS = 10 * 60 * 1_000;

export interface AiModelUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

export interface AiRunEvents {
  /** An optional freshness check must run immediately before dispatch. */
  beforeModelCall(): Promise<undefined | (() => void)>;
  recordModelUsage(usage: AiModelUsage): Promise<void>;
  authorizeTool(name: string, declared: boolean): Promise<boolean>;
}
