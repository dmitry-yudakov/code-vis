import type { GitReviewComparison } from '@/shared/gitChangeGraph';
import type { GitChangedFile, GitFileDiff } from '@/shared/types';
import { parseGitNameStatus } from './gitHistory';
import { runGitRead } from './gitRead';

export const GIT_REVIEW_HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const BASE_REF = /^(?:refs\/(?:heads|remotes|tags)\/)?[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u;

function reviewGit(root: string, args: string[], maxBuffer = 5 * 1024 * 1024, timeout = 8_000) {
  return runGitRead(root, args, { maxBuffer, timeout });
}

async function resolveCommit(root: string, ref: string): Promise<string | undefined> {
  const output = await runGitRead(root, ['rev-parse', '--quiet', '--verify', '--end-of-options', `${ref}^{commit}`],
    { allowedExitCodes: [1], maxBuffer: 1024 });
  const hash = output.trim();
  return GIT_REVIEW_HASH.test(hash) ? hash : undefined;
}

export async function resolveGitReviewComparison(root: string, requested: string): Promise<GitReviewComparison> {
  if (requested && (requested.length > 255 || !BASE_REF.test(requested) || requested.includes('..') || requested === 'HEAD')) {
    throw new Error('Enter a local base ref such as origin/master or main.');
  }
  const head = await resolveCommit(root, 'HEAD');
  if (!head) throw new Error('Branch review requires a committed HEAD.');
  let baseRef = requested;
  let tip: string | undefined;
  for (const candidate of requested ? [requested] : ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    tip = await resolveCommit(root, candidate);
    if (tip) { baseRef = candidate; break; }
  }
  if (!tip) throw new Error(requested ? 'Base ref is unavailable in this checkout.' : 'Choose a base ref available in this checkout.');
  const base = (await runGitRead(root, ['merge-base', tip, head], { allowedExitCodes: [1], maxBuffer: 1024 })).trim();
  if (!GIT_REVIEW_HASH.test(base)) throw new Error('No common ancestor is available for this comparison.');
  return { baseRef, base, head };
}

const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color', '--find-renames'];
const branchStatus: Record<string, GitChangedFile['status']> = {
  A: 'added', D: 'deleted', M: 'modified', T: 'modified', R: 'renamed', C: 'copied',
};

export async function readGitBranchFiles(root: string, { base, head }: Pick<GitReviewComparison, 'base' | 'head'>): Promise<GitChangedFile[]> {
  if (!GIT_REVIEW_HASH.test(base) || !GIT_REVIEW_HASH.test(head)) throw new Error('A pinned Git comparison is required.');
  let output: string;
  try {
    output = await reviewGit(root, ['diff', ...DIFF_FLAGS, '--name-status', '-z', `${base}^{commit}`, `${head}^{commit}`, '--', '.']);
  } catch {
    throw new Error('Could not read the complete branch change list within the Git limits (5 MiB, 8 seconds).');
  }
  return parseGitNameStatus(output).map(({ status: gitStatus, ...file }) => ({
    ...file, gitStatus, status: branchStatus[gitStatus[0]] || 'modified', staged: false, unstaged: false,
  }));
}

function exactPatchPathspec(path: string): string {
  const escaped = path.replace(/[\\*?[\]]/g, character => '\\' + character);
  if (escaped !== path) return ':(glob)' + escaped;
  // A plain pathspec includes descendants. Escaping one character in the basename
  // forces a full glob match while keeping the path literal.
  const basename = path.lastIndexOf('/') + 1;
  return ':(glob)' + path.slice(0, basename) + '\\' + path.slice(basename);
}

/** Only return a patch for an exact member of the pinned comparison. Both rename endpoints are matched as exact paths. */
export async function readGitBranchPatch(root: string, comparison: Pick<GitReviewComparison, 'base' | 'head'>, requestedPath: string): Promise<GitFileDiff | undefined> {
  const file = (await readGitBranchFiles(root, comparison)).find(item => item.path === requestedPath);
  if (!file) return;
  const paths = [file.path, ...(file.previousPath ? [file.previousPath] : [])];
  try {
    const committed = await reviewGit(root, [
      '--no-literal-pathspecs', 'diff', ...DIFF_FLAGS, '--unified=3',
      `${comparison.base}^{commit}`, `${comparison.head}^{commit}`,
      '--', ...paths.map(exactPatchPathspec),
    ], 2 * 1024 * 1024);
    return { path: file.path, committed };
  } catch {
    throw new Error('Could not read this branch patch within the Git limits (2 MiB, 8 seconds).');
  }
}

/** Only regular committed blobs authorize text reads. Other entries can still block ambiguous resolution. */
export async function readGitReviewTree(root: string, head: string) {
  if (!GIT_REVIEW_HASH.test(head)) throw new Error('A pinned Git comparison is required.');
  const output = await reviewGit(root, ['ls-tree', '-r', '-z', head, '--', '.']);
  const entries = new Map<string, string | undefined>();
  for (const record of output.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const match = /^(\d+) (?:blob|commit) ([a-f0-9]+)$/.exec(record.slice(0, tab));
    if (tab < 0 || !match || !GIT_REVIEW_HASH.test(match[2])) throw new Error('Invalid Git tree entry.');
    entries.set(record.slice(tab + 1), /^100[0-7]{3}$/.test(match[1]) ? match[2] : undefined);
  }
  return {
    paths: [...entries.keys()],
    read: async (path: string, bytes: number) => {
      const object = entries.get(path);
      if (!object) throw new Error('A regular committed file is required.');
      const text = await reviewGit(root, ['cat-file', 'blob', object], bytes, 2_000);
      if (/[\0\uFFFD]/.test(text)) throw new Error('A UTF-8 source file is required.');
      return { path, text };
    },
  };
}
