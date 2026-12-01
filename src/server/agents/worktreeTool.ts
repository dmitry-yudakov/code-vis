import { changesCheckout } from '@/shared/agentModes';
import type { AgentProcessRun } from '@/shared/types';

export const WORKTREE_TOOL = {
  name: 'use_worktree',
  description: 'List eligible worktrees or request that this conversation continue in one. Use this when adopting a worktree as the session working directory. Supply worktreeId for existing, path for an existing directory, or name for managed creation. Set nextStep to the work to resume there. After a successful request, finish this turn so CodeAI can switch the session.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['list', 'existing', 'directory', 'create'] },
      worktreeId: { type: 'string' },
      path: { type: 'string' },
      name: { type: 'string' },
      nextStep: { type: 'string' },
    },
    required: ['kind'],
    additionalProperties: false,
  },
};

export function worktreeHandler(input: AgentProcessRun) {
  return input.policy.execution !== 'docker' && changesCheckout(input.policy.mode) && !input.backgroundTask
    ? input.useWorktree : undefined;
}

export const CLAUDE_WORKTREE_SERVER = 'codeai_session';
export const CLAUDE_WORKTREE_TOOL = `mcp__${CLAUDE_WORKTREE_SERVER}__${WORKTREE_TOOL.name}`;

/** Claude tunnels its SDK-hosted MCP server over the provider's existing stdio control channel. */
export async function claudeWorktreeResponse(
  message: { id?: unknown; method?: string; params?: Record<string, unknown> },
  call: (toolUseId: unknown, args: unknown) => Promise<string>,
) {
  if (message.id === undefined) return {}; // MCP notifications have no JSON-RPC response.
  const { id, method, params } = message;
  const reply = (result: unknown) => ({ mcp_response: { jsonrpc: '2.0', id, result } });
  if (method === 'initialize') {
    return reply({ protocolVersion: params?.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: CLAUDE_WORKTREE_SERVER, version: '1' } });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: [WORKTREE_TOOL] });
  if (method === 'tools/call' && params?.name === WORKTREE_TOOL.name) {
    try {
      const meta = params._meta as Record<string, unknown> | undefined;
      const text = await call(meta?.['claudecode/toolUseId'], params.arguments);
      return reply({ content: [{ type: 'text', text }] });
    } catch (error) {
      return reply({ isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'Worktree request failed.' }] });
    }
  }
  return { mcp_response: { jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown worktree server method or tool.' } } };
}
