import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { readBoundedTextFile } from '@/server/boundedTextFile';
import { worktreeNameSchema } from '@/shared/worktreeHandoff';
import type { SessionWorktree } from '@/shared/types';

// Keep display edits separate from the immutable creation receipt and Git registration.
export async function worktreeNamePath(dataDir: string, worktree: SessionWorktree): Promise<string> {
  const directory = await realpath(path.join(dataDir, 'worktrees'));
  return path.join(directory, `${worktree.id}.name.json`);
}

export async function savedWorktreeName(dataDir: string, worktree: SessionWorktree): Promise<string | undefined> {
  try {
    const file = await readBoundedTextFile(await worktreeNamePath(dataDir, worktree), 1024, { exactly: true });
    if ('text' in file) return worktreeNameSchema.parse(JSON.parse(file.text));
  } catch { /* A missing or damaged label cannot make the checkout unavailable. */ }
  return worktree.name;
}
