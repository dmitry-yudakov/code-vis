import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { GitWorkingTree } from '@/shared/types';
import { isNotRepositoryOutput, runGitRead } from './gitRead';
import { DETACHED_HEAD, parseGitStatus } from './gitRepository';

/** Porcelain v2 carries the displayed status, HEAD and staged blob/mode identities in one read.
 * Only staged data enters the token: later working edits must never invalidate a staged commit.
 * Output scales with changed paths rather than all tracked files in a large clean repository. */
export function parseGitIndexStatus(output: string, discardable?: Set<string>): GitWorkingTree {
  const records = output.split('\0');
  const headers = new Map<string, string>();
  const status: string[] = [];
  const staged: string[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    if (record.startsWith('# ')) {
      const separator = record.indexOf(' ', 2);
      headers.set(record.slice(2, separator), record.slice(separator + 1));
      continue;
    }
    if (record.startsWith('? ')) { status.push(`?? ${record.slice(2)}`); continue; }
    const fields = record.split(' ');
    const kind = fields[0];
    if (!['1', '2', 'u'].includes(kind)) throw new Error('Invalid Git status.');
    const filePath = fields.slice(kind === '1' ? 8 : kind === '2' ? 9 : 10).join(' ');
    if (!filePath || fields[1].length !== 2) throw new Error('Invalid Git status.');
    status.push(`${fields[1].replaceAll('.', ' ')} ${filePath}`);
    const previousPath = kind === '2' ? records[++i] : undefined;
    if (kind === '2') {
      if (!previousPath) throw new Error('Invalid renamed path.');
      status.push(previousPath);
    }
    // A restore from the index needs a single regular-file or symlink index entry.
    if (kind !== 'u' && /^[MDT]$/.test(fields[1][1]) && /^(100644|100755|120000)$/.test(fields[4])) {
      discardable?.add(filePath);
    }
    if (fields[1][0] !== '.') staged.push(JSON.stringify(kind === 'u'
      ? [filePath, fields[1][0], ...fields.slice(3, 6), ...fields.slice(7, 10)]
      : [filePath, previousPath, fields[1][0], fields[4], fields[7]]));
  }
  const head = headers.get('branch.head');
  const oid = headers.get('branch.oid');
  if (!head || !oid) throw new Error('Git status omitted HEAD.');
  const tree = parseGitStatus(status.join('\0') + '\0');
  const [ahead, behind] = (headers.get('branch.ab') || '+0 -0').split(' ').map(Number);
  return {
    ...tree, branch: head === '(detached)' ? DETACHED_HEAD : head,
    ...(oid === '(initial)' ? { unborn: true } : {}),
    ...(headers.has('branch.upstream') ? { upstream: headers.get('branch.upstream') } : {}),
    ...(ahead ? { ahead } : {}), ...(behind ? { behind: -behind } : {}),
    indexState: createHash('sha256').update(JSON.stringify([head, oid, staged.sort()])).digest('hex'),
  };
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Use file metadata to detect replaced or edited targets without reading their contents. */
async function workingFileState(cwd: string, filePath: string): Promise<string | undefined> {
  const target = path.resolve(cwd, filePath);
  if (filePath.includes('\uFFFD') || filePath.split('/').some(part => !part || part === '..' || part === '.')
    || path.relative(cwd, target).split(path.sep).join('/') !== filePath) return undefined;
  try {
    // Missing folders can be recreated. A link or file in their place could contain unrelated work.
    for (let parent = path.dirname(target); parent !== cwd; parent = path.dirname(parent)) {
      if (path.dirname(parent) === parent) return undefined;
      const location = await realpath(parent).catch(error => { if (!missing(error)) throw error; });
      const entry = await lstat(parent).catch(error => { if (!missing(error)) throw error; });
      if (entry && (location !== parent || !entry.isDirectory())) return undefined;
      if (entry) break;
    }
    const info = await lstat(target, { bigint: true }).catch(error => { if (!missing(error)) throw error; });
    if (info && !info.isFile() && !info.isSymbolicLink()) return undefined;
    const state = info ? [info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].join(':') : 'missing';
    return createHash('sha256').update(filePath).update('\0').update(state).digest('hex');
  } catch { return undefined; }
}

export async function readGitIndexStatus(cwd: string, checkoutWriteLease?: symbol, discardPaths?: true | ReadonlySet<string>): Promise<GitWorkingTree> {
  try {
    const discardable = discardPaths ? new Set<string>() : undefined;
    const tree = parseGitIndexStatus(await runGitRead(cwd, [
      '-c', 'status.relativePaths=true', 'status', '--porcelain=v2', '-z', '--branch', '--renames', '--untracked-files=all', '--', '.',
    ], { checkoutWriteLease }), discardable);
    if (discardPaths && discardable?.size) {
      const files = tree.files.filter(file => discardable.has(file.path) && (discardPaths === true || discardPaths.has(file.path)));
      for (let offset = 0; offset < files.length; offset += 32) {
        await Promise.all(files.slice(offset, offset + 32).map(async file => {
          const state = await workingFileState(cwd, file.path);
          if (state) file.discardState = state;
        }));
      }
    }
    return tree;
  } catch (error) {
    const failure = error as { code?: number | string; stderr?: string; killed?: boolean };
    if (failure.code === 128 && isNotRepositoryOutput(failure.stderr)) return { isRepository: false, files: [] };
    if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('This working tree has too many changes to display (5 MiB limit).');
    if (failure.killed) throw new Error('Git status timed out. Refresh Changes and retry.');
    throw new Error('Could not read Git status. Refresh Changes and retry.');
  }
}

export async function readGitIndexState(cwd: string, checkoutWriteLease?: symbol): Promise<string> {
  const tree = await readGitIndexStatus(cwd, checkoutWriteLease);
  if (!tree.indexState) throw new Error('This folder is not a Git repository.');
  return tree.indexState;
}
