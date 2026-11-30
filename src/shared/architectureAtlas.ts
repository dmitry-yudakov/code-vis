import { z } from 'zod';

export const atlasObjectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const id = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const text = (max: number) => z.string().trim().min(1).max(max);

const reference = z.strictObject({
  path: text(512).refine(value => !/[\\\x00-\x1f]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..')),
  blob: atlasObjectId,
  start: z.number().int().min(1).max(100_000),
  end: z.number().int().min(1).max(100_000),
}).refine(ref => ref.end >= ref.start && ref.end - ref.start < 200);

const endpoints = z.strictObject({ source: reference, target: reference, routing: reference.optional() });
const edge = z.discriminatedUnion('kind', [
  z.strictObject({
    id, from: id, to: id, kind: z.literal('http'), method: z.enum(['GET', 'POST']),
    route: z.string().regex(/^\/api\/[a-z0-9/-]{1,120}$/),
    proofs: z.array(endpoints).min(1).max(8),
  }),
  z.strictObject({
    id, from: id, to: id, kind: z.enum(['call', 'stream', 'storage', 'process', 'contract']),
    role: text(84), proofs: z.array(endpoints).max(8).optional(),
  }),
]);

/** Blob identity binds a reviewed span to the same source at any commit containing that blob. */
export const architectureManifestSchema = z.strictObject({
  components: z.array(z.strictObject({
    id, name: text(36), role: text(100), spans: z.array(reference).max(24).optional(),
  })).min(1).max(12),
  edges: z.array(edge).max(32),
}).superRefine((manifest, context) => {
  const nodes = new Set(manifest.components.map(component => component.id));
  const ids = new Set(nodes);
  if (nodes.size !== manifest.components.length) context.addIssue({ code: 'custom', message: 'Duplicate component ID.' });
  for (const relation of manifest.edges) {
    if (ids.has(relation.id) || relation.from === relation.to || !nodes.has(relation.from) || !nodes.has(relation.to)) {
      context.addIssue({ code: 'custom', message: 'Invalid architecture edge.' });
    }
    ids.add(relation.id);
  }
});

export type ArchitectureManifest = z.infer<typeof architectureManifestSchema>;
export type AtlasReference = z.infer<typeof reference>;
export type AtlasEdge = Omit<z.infer<typeof edge>, 'proofs'> & {
  label: string;
  evidence?: { revision: string; source: AtlasReference; target: AtlasReference; routing?: AtlasReference };
};
export type AtlasPoint = 'source' | 'target' | 'routing';
export const atlasPoints = ['source', 'target', 'routing'] as const;
export const atlasLimits = { files: 512, patchBytes: 4 * 1024 * 1024, excerptBytes: 256 * 1024, hunks: 12_000, pins: 24 };
export const atlasDigest = z.string().regex(/^[a-f0-9]{64}$/);

export interface AtlasHunk {
  id: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  mapped: string[];
}

export interface AtlasFile {
  id: string;
  path: string;
  previousPath?: string;
  status: string;
  additions: number | null;
  deletions: number | null;
  hunks: AtlasHunk[];
  // Whole-file anchor for a binary, rename-only or mode change.
  patchId?: string;
}

export interface AtlasComparison {
  base: string;
  head: string;
  components: Omit<ArchitectureManifest['components'][number], 'spans'>[];
  edges: AtlasEdge[];
  files: AtlasFile[];
  deferred: boolean;
}

export const atlasPinSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('patch'), file: atlasDigest, anchor: z.union([atlasDigest, z.literal('file')]), expected: atlasDigest.optional() }),
  z.strictObject({ kind: z.literal('evidence'), revision: atlasObjectId, edge: id, point: z.enum(atlasPoints) }),
]);

export type AtlasPin = z.infer<typeof atlasPinSchema>;

export interface AtlasExcerpt {
  text: string;
  digest?: string;
  start?: number;
}
