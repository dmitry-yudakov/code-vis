import type { AgentErrorCode, AgentProcessResult } from '@/shared/types';

export class AgentRunError extends Error {
  constructor(
    public readonly code: AgentErrorCode,
    message: string,
    public readonly delivery: 'not-sent' | 'possibly-sent' = 'possibly-sent',
    public readonly retryable = true,
  ) {
    super(message);
    this.name = 'AgentRunError';
  }
}

/** Only the conversation can publish this answer. Other callers still receive a failed run. */
export class CodexCleanupError extends AgentRunError {
  constructor(readonly answer: AgentProcessResult) {
    super('process-failed', 'Codex could not confirm that delegated commands stopped.', 'possibly-sent', false);
  }
}
