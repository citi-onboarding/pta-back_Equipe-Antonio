export interface AiModelUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

export interface AiRunEvents {
  recordModelUsage(usage: AiModelUsage): Promise<void>;
  authorizeTool(name: string, declared: boolean): Promise<boolean>;
}
