import path from 'node:path';
import ts from 'typescript';
import { namesOpenFiles } from '@/server/boundedTextFile';
import type { GitChangeGraph, GitImportEdge } from '@/shared/gitChangeGraph';
import { readGitIndexStatus } from './gitIndex';
import { listGitFilePaths, readRepositoryFile } from './repositoryFiles';

const MAX_CHANGES = 32;
const MAX_SOURCES = 1_200;
const MAX_SOURCE_BYTES = 96 * 1024;
const TOTAL_SOURCE_BYTES = 12 * 1024 * 1024;
const MAX_EDGES = 64;
const SCAN_MS = 6_000;
const TYPESCRIPT_ALIASES: Record<string, string[]> = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.ts', '.tsx', '.d.ts'],
  '.mjs': ['.mts', '.d.mts'],
  '.cjs': ['.cts', '.d.cts'],
};
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];
// Bundler's default JS/TS fallback for extensionless files and directory indexes.
const EXTENSIONLESS_SUFFIXES = ['.ts', '.tsx', '.d.ts', '.js', '.jsx'];

function isSource(file: string): boolean {
  return SOURCE_EXTENSIONS.includes(path.posix.extname(file))
    && !file.split('/').some(part => part.startsWith('.') || part === 'node_modules');
}

function localImport(from: string, specifier: string, paths: ReadonlySet<string>): string | undefined {
  if (!/^(?:\.\.?\/)/.test(specifier) || /[\u0000-\u0020\u007f\\?#%]/.test(specifier) || specifier.length > 512) return;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  if (target === '..' || target.startsWith('../') || target.endsWith('/')) return;
  const extension = path.posix.extname(target);
  if (paths.has(target)) {
    const stem = target.slice(0, -extension.length);
    if (TYPESCRIPT_ALIASES[extension]?.some(alias => paths.has(stem + alias))) return;
    return isSource(target) ? target : undefined;
  }
  // Extension remaps and directory package entry points need the project's module resolver.
  if (SOURCE_EXTENSIONS.includes(extension) || paths.has(`${target}.json`)
    || paths.has(`${target}/package.json`)) return;
  const matches = EXTENSIONLESS_SUFFIXES.flatMap(extension => [target + extension, `${target}/index${extension}`])
    .filter(candidate => paths.has(candidate));
  return matches.length === 1 && isSource(matches[0]) ? matches[0] : undefined;
}

function* imports(source: ts.SourceFile, from: string, paths: ReadonlySet<string>): Iterable<GitImportEdge> {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const literal = statement.moduleSpecifier;
    if (!literal || !ts.isStringLiteral(literal)) continue;
    const raw = literal.getText(source);
    if (raw !== `'${literal.text}'` && raw !== `"${literal.text}"`) continue;
    const to = localImport(from, literal.text, paths);
    if (to && to !== from) {
      yield { from, to, specifier: literal.text, line: source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1 };
    }
  }
}

/** Git seeds the graph. Evidence comes only from the current contents of verified source files. */
export async function readGitChangeGraph(root: string): Promise<GitChangeGraph> {
  const tree = await readGitIndexStatus(root);
  const changes = tree.files.filter((file, index, files) => index === 0 || file.path !== files[index - 1].path);
  const files = changes.slice(0, MAX_CHANGES);
  const notices: string[] = [];
  if (changes.length > files.length) notices.push(`${changes.length - files.length} more changed files are available in Changes.`);
  const excluded = new Set(changes.filter(file => file.status === 'deleted' || file.status === 'conflicted').map(file => file.path));
  const seeds = new Set(files.filter(file => isSource(file.path) && !excluded.has(file.path)).map(file => file.path));
  if (!seeds.size) return { files, edges: [], notices };
  if (!namesOpenFiles()) return { files, edges: [], notices: [...notices, 'Import evidence requires verified file reads on Linux.'] };

  let inventory: string[];
  try {
    inventory = await listGitFilePaths(root);
  } catch {
    return { files, edges: [], notices: [...notices, 'Could not list Git source paths within the review limits. Refresh to retry.'] };
  }
  const paths = new Set(inventory);
  const hiddenChanges = new Set(changes.slice(MAX_CHANGES).map(file => file.path));
  const candidates = [
    ...[...seeds].filter(file => paths.has(file)),
    ...inventory.filter(file => isSource(file) && !seeds.has(file) && !excluded.has(file) && !hiddenChanges.has(file)),
  ];
  const readable = new Set<string>();
  const edges = new Map<string, GitImportEdge>();
  const deadline = Date.now() + SCAN_MS;
  let bytes = 0;
  let skipped = 0;
  let cappedEdges = false;
  let offset = 0;
  const maxCandidates = Math.min(candidates.length, MAX_SOURCES);
  for (; offset < maxCandidates && Date.now() < deadline && bytes < TOTAL_SOURCE_BYTES; offset += 8) {
    const batch = await Promise.allSettled(candidates.slice(offset, Math.min(offset + 8, maxCandidates))
      .map(file => readRepositoryFile(root, file, MAX_SOURCE_BYTES)));
    for (const result of batch) {
      if (result.status === 'rejected') { skipped++; continue; }
      const { path: from, text } = result.value;
      bytes += Buffer.byteLength(text);
      if (bytes > TOTAL_SOURCE_BYTES) break;
      let source: ts.SourceFile;
      try {
        source = ts.createSourceFile(from, text, ts.ScriptTarget.Latest, false);
      } catch {
        // Excessive nesting can exhaust the parser stack even in a small source file.
        skipped++;
        continue;
      }
      readable.add(from);
      for (const edge of imports(source, from, paths)) {
        if (!(seeds.has(from) || seeds.has(edge.to)) || hiddenChanges.has(edge.to)) continue;
        const key = JSON.stringify([from, edge.to]);
        if (edges.has(key)) continue;
        if (edges.size === MAX_EDGES) { cappedEdges = true; break; }
        edges.set(key, edge);
      }
    }
  }
  if (skipped) notices.push(`${skipped} source ${skipped === 1 ? 'file' : 'files'} skipped (unreadable, unparseable, non-text, linked, or larger than 96 KiB).`);
  if (offset < candidates.length || bytes > TOTAL_SOURCE_BYTES) notices.push('Import scan reached its limit. More relationships may exist.');
  if (cappedEdges) notices.push(`Showing up to ${MAX_EDGES} import relationships.`);
  return { files, edges: [...edges.values()].filter(edge => readable.has(edge.to)), notices };
}
