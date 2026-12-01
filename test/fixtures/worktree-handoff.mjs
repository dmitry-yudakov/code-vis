import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

/** Exercise the same conversation with both providers' real tool transports. */
export function handoffTurn({ prompt, fresh, offered, call }) {
  if (!offered) return 'This turn can suggest a worktree.';
  if (process.cwd() === process.env.CODEAI_FAKE_HANDOFF_SOURCE) {
    const destination = path.join(process.env.CODEAI_WORKTREES_ROOT, 'calendar');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'calendar', destination], { cwd: process.cwd(), stdio: 'ignore' });
    const receipt = call({ kind: 'directory', path: destination, nextStep: 'Write the arrival marker.' });
    writeFileSync('source-only.txt', receipt);
    return 'Calendar handoff requested.';
  }
  writeFileSync('arrival.json', JSON.stringify({ fresh, prompt }));
  return 'Wrote the arrival marker.';
}
