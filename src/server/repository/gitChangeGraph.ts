import path from 'node:path';
import ts from 'typescript';
import { namesOpenFiles } from '@/server/boundedTextFile';
import type { GitChangeGraph, GitImportEdge, GitReviewComparison } from '@/shared/gitChangeGraph';
import { readGitBranchFiles, readGitReviewTree, resolveGitReviewComparison } from './gitBranchReview';
import { readGitIndexStatus } from './gitIndex';
import { listGitFilePaths, readRepositoryFile } from './repositoryFiles';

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

function localImport(from: string, specifier: string, paths: ReadonlySet<string>, alias?: string): string | undefined {
  if (/[\u0000-\u0020\u007f\\?#%]/.test(specifier) || specifier.length > 512) return;
  const relative = /^(?:\.\.?\/)/.test(specifier);
  const mapped = alias && specifier.startsWith('@/') ? specifier.slice(2) : undefined;
  if (!relative && (!mapped || mapped.split('/').some(part => !part || part === '.' || part === '..'))) return;
  const target = relative ? path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier)) : `${alias}${mapped}`;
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

function* imports(source: ts.SourceFile, from: string, paths: ReadonlySet<string>, alias?: string): Iterable<GitImportEdge> {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const literal = statement.moduleSpecifier;
    if (!literal || !ts.isStringLiteral(literal)) continue;
    const raw = literal.getText(source);
    if (raw !== `'${literal.text}'` && raw !== `"${literal.text}"`) continue;
    const to = localImport(from, literal.text, paths, alias);
    if (to && to !== from) {
      yield { from, to, specifier: literal.text, line: source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1 };
    }
  }
}

type SourceInventory = { paths: string[]; read(path: string, bytes: number): Promise<{ path: string; text: string }> };

async function rootAlias(inventory: SourceInventory, paths: ReadonlySet<string>): Promise<string | undefined> {
  if (!paths.has('tsconfig.json')) return;
  try {
    const { text } = await inventory.read('tsconfig.json', 32 * 1024);
    const { config, error } = ts.parseConfigFileTextToJson('tsconfig.json', text);
    const options = config?.compilerOptions;
    const mappings = options?.paths;
    const targets = mappings?.['@/*'];
    if (error || config?.extends || (options?.baseUrl !== undefined && options.baseUrl !== '.')
      || options?.moduleSuffixes || !Array.isArray(targets) || targets.length !== 1 || Object.keys(mappings).length !== 1) return;
    const target: unknown = targets[0];
    if (typeof target === 'string' && /^(?:\.\/)(?:[\w-]+\/)+\*$/.test(target)) return target.slice(2, -1);
  } catch { /* A config that cannot be proved contributes no alias evidence. */ }
}

function usesRootAlias(file: string, paths: ReadonlySet<string>): boolean {
  if (!/\.[cm]?tsx?$/.test(file)) return false;
  for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
    const prefix = file.slice(0, end + 1);
    if (paths.has(prefix + 'tsconfig.json') || paths.has(prefix + 'jsconfig.json')) return false;
  }
  return true;
}

/** The complete Git inventory is independent of the optional, bounded import scan. */
export async function readGitChangeGraph(root: string, options: { baseRef?: string; summary?: boolean; comparison?: GitReviewComparison } = {}): Promise<GitChangeGraph> {
  const comparison = options.comparison ?? (options.baseRef === undefined ? undefined : await resolveGitReviewComparison(root, options.baseRef));
  const changes = comparison ? await readGitBranchFiles(root, comparison) : (await readGitIndexStatus(root)).files;
  const files = changes.filter((file, index) => index === 0 || file.path !== changes[index - 1].path);
  const graph: GitChangeGraph = { files, edges: [], notices: [], ...(comparison ? { comparison } : {}) };
  if (options.summary) return graph;

  const excluded = new Set(files.filter(file => file.status === 'deleted' || file.status === 'conflicted').map(file => file.path));
  const seeds = new Set(files.filter(file => isSource(file.path) && !excluded.has(file.path)).map(file => file.path));
  if (!seeds.size) return graph;
  if (!comparison && !namesOpenFiles()) {
    graph.notices.push('Working-tree import evidence requires verified file reads on Linux.');
    return graph;
  }

  let inventory: SourceInventory;
  try {
    inventory = comparison ? await readGitReviewTree(root, comparison.head) : {
      paths: await listGitFilePaths(root),
      read: (file, bytes) => readRepositoryFile(root, file, bytes),
    };
  } catch {
    graph.notices.push('Could not list source paths within the review limits. Refresh to retry.');
    return graph;
  }
  const paths = new Set(inventory.paths);
  const alias = await rootAlias(inventory, paths);
  const changed = new Set(files.map(file => file.path));
  const candidates = [
    ...[...seeds].filter(file => paths.has(file)),
    ...inventory.paths.filter(file => isSource(file) && !seeds.has(file) && !excluded.has(file)),
  ];
  const readable = new Set<string>();
  const changedEdges = new Map<string, GitImportEdge>();
  const contextEdges = new Map<string, GitImportEdge>();
  const deadline = Date.now() + SCAN_MS;
  let bytes = 0;
  let skipped = 0;
  let cappedEdges = false;
  let offset = 0;
  const maxCandidates = Math.min(candidates.length, MAX_SOURCES);
  for (; offset < maxCandidates && Date.now() < deadline && bytes < TOTAL_SOURCE_BYTES; offset += 8) {
    const batch = await Promise.allSettled(candidates.slice(offset, Math.min(offset + 8, maxCandidates))
      .map(file => inventory.read(file, MAX_SOURCE_BYTES)));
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
      for (const edge of imports(source, from, paths, alias && usesRootAlias(from, paths) ? alias : undefined)) {
        if (!seeds.has(from) && !seeds.has(edge.to)) continue;
        const edges = changed.has(from) && changed.has(edge.to) ? changedEdges : contextEdges;
        const key = JSON.stringify([from, edge.to]);
        if (edges.has(key)) continue;
        if (edges.size === MAX_EDGES) { cappedEdges = true; continue; }
        edges.set(key, edge);
      }
    }
  }
  if (skipped) graph.notices.push(`${skipped} source ${skipped === 1 ? 'file' : 'files'} skipped (unreadable, unparseable, non-text, linked, or larger than 96 KiB).`);
  if (offset < candidates.length || bytes > TOTAL_SOURCE_BYTES) graph.notices.push('Import scan reached its limit. More relationships may exist.');
  if (cappedEdges) graph.notices.push(`The scan shows up to ${MAX_EDGES} changed-file links and ${MAX_EDGES} unchanged-context links.`);
  graph.edges = [...changedEdges.values(), ...contextEdges.values()].filter(edge => readable.has(edge.to));
  return graph;
}
