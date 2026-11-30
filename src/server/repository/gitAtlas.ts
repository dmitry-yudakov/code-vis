import { createHash } from 'node:crypto';
import {
  architectureManifestSchema, atlasDigest, atlasLimits, atlasObjectId,
  type ArchitectureManifest, type AtlasComparison, type AtlasEdge, type AtlasExcerpt,
  type AtlasFile, type AtlasHunk, type AtlasPin, type AtlasReference,
} from '@/shared/architectureAtlas';
import codeAiManifest from './codeAiArchitecture.json';
import { runGitRead } from './gitRead';

// The bundled map describes this lineage, including commits before the atlas existed.
const CODEAI_LINEAGE = 'ce2f117894e9216c2e28930ef94995f6d964e6d1';
const manifest = architectureManifestSchema.parse(codeAiManifest);
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const fullHash = (value: string) => atlasObjectId.safeParse(value).success;
const validRef = (value: string) => value === 'HEAD^' ||
  (/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/.test(value) && !value.includes('..'));

async function git(cwd: string, args: string[], maxBuffer = atlasLimits.patchBytes): Promise<string> {
  try { return await runGitRead(cwd, args, { maxBuffer }); }
  catch (error) {
    if ((error as { code?: string }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
    throw new Error('Git could not read this atlas comparison. Check the local refs and try again.');
  }
}

const oversized = (error: unknown) => (error as { code?: string }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
async function resolveCommit(cwd: string, ref: string): Promise<string> {
  if (!validRef(ref)) throw new Error('Enter a local ref or commit ID. HEAD^ selects the first parent.');
  const hash = (await git(cwd, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], 1024)).trim();
  if (!fullHash(hash)) throw new Error('Git did not resolve the ref to a commit.');
  return hash;
}

interface RawFile extends AtlasFile {
  before: string;
  after: string;
}

function parseGitDiff(output: string, includePatch: boolean): { files: RawFile[]; patches: string[][] } {
  const separator = includePatch ? output.indexOf('\0\0') : -1;
  const fields = (separator < 0 ? output : output.slice(0, separator + 1)).split('\0');
  fields.pop();
  const files: RawFile[] = [];
  let cursor = 0;
  while (fields[cursor]?.startsWith(':')) {
    const raw = fields[cursor++];
    const match = /^:\d{6} \d{6} ([a-f0-9]+) ([a-f0-9]+) ([A-Z]\d*)$/.exec(raw);
    if (!match) throw new Error('Git returned invalid atlas file metadata.');
    const [, before, after, status] = match;
    const first = fields[cursor++];
    const renamed = /^[RC]/.test(status);
    const path = renamed ? fields[cursor++] : first;
    if (!first || !path || path.includes('\ufffd') || first.includes('\ufffd')) {
      throw new Error('The comparison contains a path the atlas cannot represent as UTF-8.');
    }
    files.push({ id: digest(raw + '\0' + first + '\0' + path), path, status, before, after,
      ...(renamed ? { previousPath: first } : {}), additions: null, deletions: null, hunks: [] });
  }
  if (files.length > atlasLimits.files) throw new Error('Atlas supports up to 512 changed paths per comparison.');
  for (const file of files) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[cursor++] || '');
    if (!match) throw new Error('Git returned incomplete atlas counts.');
    const [, added, deleted, path] = match;
    const same = file.previousPath
      ? !path && fields[cursor++] === file.previousPath && fields[cursor++] === file.path
      : path === file.path;
    if (!same) throw new Error('Git returned inconsistent atlas paths.');
    file.additions = added === '-' ? null : Number(added);
    file.deletions = deleted === '-' ? null : Number(deleted);
  }
  const sections = separator < 0 ? [] : output.slice(separator + 2).split(/(?<=\n)(?=diff --git )/);
  let section = 0;
  // Git emits deletion and addition sections for one raw type-change record.
  const patches = includePatch ? files.map(file => {
    const count = file.status === 'T' ? 2 : 1;
    const result = sections.slice(section, section + count);
    section += count;
    return result;
  }) : [];
  if (cursor !== fields.length || section !== sections.length) {
    throw new Error('Git returned an incomplete atlas comparison.');
  }
  return { files, patches };
}

async function diff(cwd: string, base: string, head: string, includePatch: boolean, paths: string[] = []) {
  const output = await git(cwd, [
    '-c', 'core.quotePath=true', '-c', 'diff.suppressBlankEmpty=false', 'diff', '--raw', '--numstat', '-z', '--no-abbrev', '--full-index',
    '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--ignore-submodules=none', '--submodule=short',
    '--src-prefix=a/', '--dst-prefix=b/', '--diff-algorithm=myers', '--no-indent-heuristic',
    '--inter-hunk-context=0', '--find-renames=50%', '-l512',
    ...(includePatch ? ['--patch', '--unified=3'] : []), base + '^{commit}', head + '^{commit}', '--', ...paths,
  ]);
  return parseGitDiff(output, includePatch);
}

interface Hunk {
  anchor: Omit<AtlasHunk, 'mapped'>;
  text: string;
  oldLines: number[];
  newLines: number[];
}

function readHunks(patch: string): Hunk[] {
  return patch.split(/(?<=\n)(?=@@ -\d)/).slice(1).map(text => {
    const [header, ...lines] = text.split('\n');
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
    if (!match) throw new Error('Git returned an invalid atlas hunk.');
    const oldStart = Number(match[1]);
    const newStart = Number(match[3]);
    const oldCount = Number(match[2] ?? 1);
    const newCount = Number(match[4] ?? 1);
    const oldLines: number[] = [], newLines: number[] = [];
    let old = oldStart, next = newStart;
    for (const line of lines) {
      if (line.startsWith('-')) oldLines.push(old++);
      else if (line.startsWith('+')) newLines.push(next++);
      else if (line.startsWith(' ')) { old++; next++; }
    }
    if (old - oldStart !== oldCount || next - newStart !== newCount) throw new Error('Git returned incomplete atlas hunk lines.');
    return { anchor: { id: digest(text), oldStart, oldCount, newStart, newCount }, text, oldLines, newLines };
  });
}

function overlaps(file: RawFile, hunk: Hunk, ref: AtlasReference) {
  const within = (line: number) => line >= ref.start && line <= ref.end;
  return ((file.previousPath ?? file.path) === ref.path && file.before === ref.blob && hunk.oldLines.some(within)) ||
    (file.path === ref.path && file.after === ref.blob && hunk.newLines.some(within));
}

async function inCodeAi(cwd: string, head: string): Promise<boolean> {
  // merge-base has no stdout on rejection, so is-ancestor with allowed codes would lose the result.
  const common = await runGitRead(cwd, ['merge-base', CODEAI_LINEAGE, head], { allowedExitCodes: [1, 128], maxBuffer: 1024 });
  return common.trim() === CODEAI_LINEAGE;
}

type Endpoints = NonNullable<ArchitectureManifest['edges'][number]['proofs']>[number];

async function treeBlobs(cwd: string, revision: string, paths: string[]) {
  const output = await git(cwd, ['ls-tree', '-z', revision, '--', ...paths], 256 * 1024);
  const blobs = new Map<string, string>();
  for (const entry of output.split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
    if (match) blobs.set(match[2], match[1]);
  }
  return blobs;
}

function verifiedProof(proofs: Endpoints[], blobs: Map<string, string>): Endpoints | undefined {
  return proofs.find(({ source, target, routing }) =>
    [source, target, ...(routing ? [routing] : [])].every(ref => blobs.get(ref.path) === ref.blob));
}

async function resolveEdges(cwd: string, base: string, head: string): Promise<AtlasEdge[]> {
  const refs = new Set(manifest.edges.flatMap(edge => (edge.proofs ?? []).flatMap(
    ({ source, target, routing }) => [source.path, target.path, ...(routing ? [routing.path] : [])],
  )));
  const [before, after] = await Promise.all([treeBlobs(cwd, base, [...refs]), treeBlobs(cwd, head, [...refs])]);
  return manifest.edges.map(edge => {
    const { proofs = [], ...fields } = edge;
    const headProof = verifiedProof(proofs, after);
    const proof = headProof ?? verifiedProof(proofs, before);
    const label = edge.kind === 'http' ? edge.method + ' ' + edge.route : edge.role;
    return { ...fields, label, ...(proof ? { evidence: { ...proof, revision: headProof ? head : base } } : {}) };
  });
}

export async function readAtlasComparison(cwd: string, baseRef: string, headRef: string): Promise<AtlasComparison> {
  const [base, head] = await Promise.all([resolveCommit(cwd, baseRef), resolveCommit(cwd, headRef)]);
  let data: Awaited<ReturnType<typeof diff>>;
  let deferred = false;
  try { data = await diff(cwd, base, head, true); }
  catch (error) {
    if (!oversized(error)) throw error;
    deferred = true;
    try { data = await diff(cwd, base, head, false); }
    catch (metadataError) {
      if (oversized(metadataError)) throw new Error('Atlas change metadata exceeds 4 MiB. Choose a smaller comparison.');
      throw metadataError;
    }
  }
  const architecture = await inCodeAi(cwd, head);
  const components = architecture ? manifest.components.map(({ id, name, role }) => ({ id, name, role })) : [];
  const edges = architecture ? await resolveEdges(cwd, base, head) : [];
  const mapped = architecture ? [
    ...manifest.components.map(({ id, spans }) => ({ id, spans: spans ?? [] })),
    ...manifest.edges.map(({ id, proofs }) => ({ id, spans: (proofs ?? []).flatMap(({ source, target, routing }) =>
      routing ? [source, target, routing] : [source, target]) })),
  ] : [];

  const files = data.files.map(({ before, after, ...file }, index) => {
    if (deferred) return file;
    const patch = data.patches[index];
    const hunks = patch.flatMap(readHunks).map(hunk => ({ ...hunk.anchor,
      mapped: mapped.filter(group => group.spans.some(ref => overlaps(data.files[index], hunk, ref))).map(group => group.id),
    }));
    return hunks.length ? { ...file, hunks } : { ...file, patchId: digest(patch.join('')) };
  });
  if (files.reduce((count, file) => count + file.hunks.length, 0) > atlasLimits.hunks) {
    // Keep every changed path available even when the hunk index exceeds its display bound.
    return { base, head, components, edges, deferred: true, files: files.map(({ patchId, ...file }) => ({ ...file, hunks: [] })) };
  }
  return { base, head, components, edges, files, deferred };
}

export async function readAtlasExcerpt(cwd: string, base: string, head: string, pin: AtlasPin): Promise<AtlasExcerpt> {
  if (!fullHash(base) || !fullHash(head)) throw new Error('Atlas pins require full comparison commit IDs.');
  if (pin.kind === 'evidence') {
    if (pin.revision !== base && pin.revision !== head) throw new Error('Evidence must belong to the active comparison.');
    if (!await inCodeAi(cwd, head)) throw new Error('Architecture evidence is unavailable in this checkout.');
    const edge = manifest.edges.find(candidate => candidate.id === pin.edge);
    const proofs = edge?.proofs ?? [];
    const paths = [...new Set(proofs.flatMap(({ source, target, routing }) =>
      [source.path, target.path, ...(routing ? [routing.path] : [])]))];
    if (!paths.length) throw new Error('Unknown atlas evidence.');
    const ref = verifiedProof(proofs, await treeBlobs(cwd, pin.revision, paths))?.[pin.point];
    if (!ref) throw new Error('Source evidence drifted or is unavailable at this revision.');
    let source: string;
    try { source = await git(cwd, ['cat-file', 'blob', ref.blob], 1024 * 1024); }
    catch (error) { if (oversized(error)) throw new Error('Atlas source exceeds the 1 MiB evidence limit.'); throw error; }
    const lines = source.replace(/\n$/, '').split('\n');
    if (/[\0\ufffd]/.test(source) || ref.end > lines.length) throw new Error('Source evidence does not resolve to the reviewed lines.');
    const text = lines.slice(ref.start - 1, ref.end).join('\n');
    if (bytes(text) > atlasLimits.excerptBytes) throw new Error('Source evidence exceeds the 256 KiB excerpt limit.');
    return { text, start: ref.start };
  }

  if (!atlasDigest.safeParse(pin.file).success ||
    (pin.anchor !== 'file' && !atlasDigest.safeParse(pin.anchor).success)) throw new Error('Invalid atlas patch anchor.');
  try {
    const { files } = await diff(cwd, base, head, false);
    const file = files.find(candidate => candidate.id === pin.file);
    if (!file) throw new Error('This file is unavailable in the immutable comparison.');
    const paths = file.previousPath ? [file.path, file.previousPath] : [file.path];
    const result = await diff(cwd, base, head, true, paths);
    const index = result.files.findIndex(candidate => candidate.id === file.id);
    if (index < 0) throw new Error('Git did not resolve the same file change.');
    const sections = result.patches[index];
    const patch = sections.join('');
    const text = pin.anchor === 'file' || digest(patch) === pin.anchor ? patch :
      sections.flatMap(readHunks).find(hunk => hunk.anchor.id === pin.anchor)?.text;
    if (text === undefined) throw new Error('The pinned Git patch drifted. Reopen the comparison.');
    if (bytes(text) > atlasLimits.excerptBytes) throw new Error('This excerpt exceeds 256 KiB. Inspect the full patch in Git.');
    return { text, ...(pin.anchor === 'file' ? { digest: digest(text) } : {}) };
  } catch (error) {
    if (oversized(error)) throw new Error('This patch exceeds the 4 MiB read limit. Inspect it in Git.');
    throw error;
  }
}
