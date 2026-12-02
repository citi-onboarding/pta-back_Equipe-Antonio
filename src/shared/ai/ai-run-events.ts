export interface AiModelUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

export interface AiRunEvents {
  /** Awaited right before every model call; rejects when none may be made. */
  beforeModelCall(): Promise<void>;
  recordModelUsage(usage: AiModelUsage): Promise<void>;
  authorizeTool(name: string, declared: boolean): Promise<boolean>;
}
